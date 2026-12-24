using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using System.Windows;
using System.Windows.Automation;
using MlioNixSync.Models;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

/// <summary>
/// V5 Real-Time &amp; Simulation Input Synchronizer:
/// 1. Full Omnibox Clipboard Paste Sync (Win32 OpenClipboard immune to WH_KEYBOARD_LL 0x8001010D, Ctrl+V, Shift+Insert,
///    deterministic Ctrl+A / Ctrl+L select-all on unfocused Slaves, right-click native menu Paste &amp; Paste-and-Go, and post-Enter reconciliation).
/// 2. Full Browser Extension Side Panel (OKX Wallet sidepanel.html) + Sandboxed OOPIF (ses.html) + Toolbar Popup (popup.html)
///    + Standalone Notification Window (notification.html) + Narrowed Main Web Page synchronization!
/// </summary>
public sealed class SyncReceiptEventDto
{
    public required string Phase { get; init; }
    public required string EventId { get; init; }
    public required string Kind { get; init; }
    public long Ts { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public int? TargetCount { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? DelayRule { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? ProfileId { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public long? Hwnd { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public bool? Ok { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? Code { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? Error { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public int? ElapsedMs { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public int? OkCount { get; init; }

    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public int? FailCount { get; init; }
}

public class GlobalInputSyncService : IDisposable
{
    private enum ActiveHoverSurface
    {
        None,
        MainWeb,
        SidePanel,
        ExtensionPopup,
        ChromeUi,
    }

    private record PendingDelayedPress(
        CdpSurfaceKind? SurfaceKind,
        double MasterCssX,
        double MasterCssY,
        double MasterCssW,
        double MasterCssH,
        double DownNormX,
        double DownNormY,
        Win32.POINT DownScreenPt,
        string Button,
        int ButtonsMask,
        int ClickCount,
        int Modifiers,
        Task<CdpTargetInfo?>? PreTargetTask = null,
        Task<MasterHitElement?>? PreHitTask = null);

    private readonly Func<ProfileItem?> _getMaster;
    private readonly Func<IReadOnlyList<ProfileItem>> _getOrderedSlaves;
    private readonly SyncConfig _config;
    private readonly CdpController _cdp;
    private readonly Action<string> _log;

    private readonly Win32.LowLevelProc _mouseProc;
    private readonly Win32.LowLevelProc _keyboardProc;
    private IntPtr _mouseHook = IntPtr.Zero;
    private IntPtr _keyboardHook = IntPtr.Zero;

    private readonly Channel<Func<Task>> _serialChannel;
    private readonly ConcurrentDictionary<string, Channel<Func<Task>>> _parallelSlaveChannels = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _slaveDispatchLocks = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _omniboxClipboardPasteLock = new(1, 1);

    private volatile bool _isSyncing;
    private volatile bool _isPaused;
    private volatile bool _chromeUiMode;
    private volatile bool _omniboxFocused;
    private volatile bool _omniboxUsedIme;
    private bool _omniboxContextMenuOpen;
    private bool _nativeContextMenuActive;
    private bool _nativeContextMenuFromOmnibox;
    private IntPtr _activeMasterMenuHwnd = IntPtr.Zero;
    private Task<NativeControlHit?>? _pendingNativeDownHitTask;
    private IntPtr _pendingNativeDownHwnd = IntPtr.Zero;
    private int _pendingNativeDownIdx;
    private int _nativeDialogEditSyncGen;
    private volatile bool _masterJsDialogOpen;
    private long _masterJsDialogOpenedTick;
    private CdpSurfaceKind _masterJsDialogSurface = CdpSurfaceKind.MainTab;
    private volatile bool _omniboxNeedsUrlReconcile;
    private bool _omniboxUsedNavKeySincePaste;
    private Task _pendingOmniboxPasteTask = Task.CompletedTask;
    private bool _masterWasDeactivated;
    private bool _surfaceFocusKnownSinceStart;
    private bool _pendingOmniboxFreshSelectAll;
    private int _omniboxClickStreak;
    private long _lastOmniboxClickTick;
    private string? _lastOmniboxPastedText;
    private string? _omniboxPreContextMenuMasterUrl;
    private string? _omniboxPreContextMenuMasterText;

    private bool _sidePanelFocused;
    private CdpTargetInfo? _activeMasterSidePanelTarget;

    private bool _extensionPopupMode;
    private long _popupEpoch;
    private IntPtr _activeMasterPopupHwnd = IntPtr.Zero;
    private CdpTargetInfo? _activeMasterPopupTarget;
    private bool _activeMasterPopupPreferBubble = true;

    private ActiveHoverSurface _lastHoverSurface = ActiveHoverSurface.None;
    private volatile bool _leftButtonDownInMaster;
    private bool _draggedDuringLeftDown;
    private int _currentClickStreak = 1;
    private CancellationTokenSource _delayCts = new();
    private PendingDelayedPress? _pendingDelayedPress;
    private long _lastMouseMoveTick;
    private long _mainWebMouseSeq;
    private long _zoomMetricsRefreshGen;
    private long _wheelCalibrateSeq;
    private long _lastLeftClickTick;
    private long _lastMasterImeProcessKeyTick;
    private Win32.POINT _lastLeftClickPt;
    private Win32.POINT _leftDownScreenPt;

    private enum DirectKeySurface { MainWeb, ExtensionPopup, SidePanel }
    private readonly object _directTypedLock = new();
    private readonly List<(DirectKeySurface Surface, string Text, long Tick)> _recentDirectTypedChars = new();

    public bool IsSyncing => _isSyncing;
    public bool IsPaused => _isPaused;
    public bool IsOmniboxFocused => _chromeUiMode && _omniboxFocused;
    public bool IsSidePanelFocused => _sidePanelFocused;
    public bool IsExtensionPopupActive =>
        _extensionPopupMode &&
        _activeMasterPopupHwnd != IntPtr.Zero &&
        Win32.IsWindow(_activeMasterPopupHwnd) &&
        Win32.IsWindowVisible(_activeMasterPopupHwnd) &&
        WindowTracker.IsWebRenderedPopupWindow(_activeMasterPopupHwnd);

    public event Action? StateChanged;
    public event Action<Win32.POINT>? GlobalLeftClickObserved;
    public event Action<SyncReceiptEventDto>? SyncReceiptEmitted;

    private readonly Channel<SyncReceiptEventDto> _receiptChannel =
        Channel.CreateUnbounded<SyncReceiptEventDto>(new UnboundedChannelOptions { SingleReader = true });

    private void EmitReceipt(SyncReceiptEventDto ev)
    {
        if (SyncReceiptEmitted == null) return;
        _receiptChannel.Writer.TryWrite(ev);
    }

    public GlobalInputSyncService(
        Func<ProfileItem?> getMaster,
        Func<IReadOnlyList<ProfileItem>> getOrderedSlaves,
        SyncConfig config,
        CdpController cdp,
        Action<string> log)
    {
        _getMaster = getMaster;
        _getOrderedSlaves = getOrderedSlaves;
        _config = config;
        _cdp = cdp;
        _log = log;
        // MoreLogin-aligned Win32 window-message backend. It reads the same live SyncConfig
        // instance, so toggling UseWin32Input / wheel options in Settings takes effect at once.
        _cdp.Win32Backend = new Win32InputBackend(_config, log);
        // O12: Win32.SendWindowModifiedKey cannot call DiagLog (static method in
        // another class); route its per-key diagnostics through DiagLog here so
        // they get the same timestamp format and the same file sink. The
        // last-constructed service instance owns the sink.
        Win32.DiagLogSink = line =>
        {
            try
            {
                // Win32 passes "0x<hwnd-hex>|<detail>"; resolve the real slave tag.
                int sep = line.IndexOf('|');
                string tag = "win32";
                string detail = line;
                if (sep > 2 && line.StartsWith("0x", StringComparison.Ordinal) &&
                    long.TryParse(line.AsSpan(2, sep - 2), System.Globalization.NumberStyles.HexNumber, null, out long h))
                {
                    tag = SlaveTag(new IntPtr(h));
                    detail = line[(sep + 1)..];
                }
                DiagLog(tag, "key-modified", detail);
            }
            catch { }
        };
        _mouseProc = MouseHookCallback;
        _keyboardProc = KeyboardHookCallback;

        _cdp.MasterImeCommitted += OnMasterWebImeCommitted;
        _cdp.MasterPopupImeCommitted += OnMasterPopupImeCommitted;
        _cdp.MasterSidePanelImeCommitted += OnMasterSidePanelImeCommitted;
        _cdp.MasterExtensionTargetOpened += OnMasterExtensionTargetOpened;
        _cdp.MasterSidePanelTargetOpened += OnMasterSidePanelTargetOpened;
        _cdp.MasterJsDialogOpening += OnMasterJsDialogOpening;
        _cdp.MasterJsDialogClosed += OnMasterJsDialogClosed;
        _cdp.MasterJsDialogReset += OnMasterJsDialogReset;
        _ = Task.Run(async () =>
        {
            await foreach (var ev in _receiptChannel.Reader.ReadAllAsync())
            {
                try { SyncReceiptEmitted?.Invoke(ev); } catch { }
            }
        });

        _serialChannel = Channel.CreateUnbounded<Func<Task>>(new UnboundedChannelOptions { SingleReader = true });
        _ = Task.Run(async () =>
        {
            await foreach (var job in _serialChannel.Reader.ReadAllAsync())
            {
                try { await job(); } catch { }
            }
        });
    }

    public bool StartSync()
    {
        if (_isSyncing)
        {
            _isPaused = false;
            AttachMasterImeIfPossible();
            WarmUpAllConnections();
            RestoreMasterForegroundFocus();
            StateChanged?.Invoke();
            return true;
        }

        IntPtr hMod = Win32.GetModuleHandle(Process.GetCurrentProcess().MainModule?.ModuleName);
        _mouseHook = Win32.SetWindowsHookEx(Win32.WH_MOUSE_LL, _mouseProc, hMod, 0);
        _keyboardHook = Win32.SetWindowsHookEx(Win32.WH_KEYBOARD_LL, _keyboardProc, hMod, 0);

        if (_mouseHook == IntPtr.Zero || _keyboardHook == IntPtr.Zero)
        {
            StopSync();
            _log("安装系统键鼠钩子失败。");
            return false;
        }

        _isSyncing = true;
        _isPaused = false;
        ResetTransientSurfaceStates();
        AttachMasterImeIfPossible();
        WarmUpAllConnections();
        RestoreMasterForegroundFocus();
        StateChanged?.Invoke();
        return true;
    }

    private void ResetTransientSurfaceStates()
    {
        _chromeUiMode = false;
        _omniboxFocused = false;
        _omniboxUsedIme = false;
        _omniboxContextMenuOpen = false;
        _nativeContextMenuActive = false;
        _nativeContextMenuFromOmnibox = false;
        _activeMasterMenuHwnd = IntPtr.Zero;
        _pendingNativeDownHitTask = null;
        _pendingNativeDownHwnd = IntPtr.Zero;
        _pendingNativeDownIdx = 0;
        _masterJsDialogOpen = false;
        _masterJsDialogOpenedTick = 0;
        _omniboxNeedsUrlReconcile = false;
        _omniboxUsedNavKeySincePaste = false;
        _pendingOmniboxPasteTask = Task.CompletedTask;
        _masterWasDeactivated = false;
        _surfaceFocusKnownSinceStart = false;
        _omniboxClickStreak = 0;
        _lastOmniboxClickTick = 0;
        _lastOmniboxPastedText = null;
        _omniboxPreContextMenuMasterUrl = null;
        _omniboxPreContextMenuMasterText = null;
        _sidePanelFocused = false;
        _activeMasterSidePanelTarget = null;
        _extensionPopupMode = false;
        _activeMasterPopupHwnd = IntPtr.Zero;
        _activeMasterPopupTarget = null;
        _lastHoverSurface = ActiveHoverSurface.None;
        _pendingDelayedPress = null;
        lock (_directTypedLock)
            _recentDirectTypedChars.Clear();
    }

    private void RecordDirectTypedChar(DirectKeySurface surface, string text, long tickOverride = 0)
    {
        if (string.IsNullOrEmpty(text)) return;
        long now = tickOverride > 0 ? tickOverride : Environment.TickCount64;
        lock (_directTypedLock)
        {
            _recentDirectTypedChars.RemoveAll(e => (now - e.Tick) > 2000);
            if (_recentDirectTypedChars.Count >= 32)
                _recentDirectTypedChars.RemoveRange(0, _recentDirectTypedChars.Count - 31);
            _recentDirectTypedChars.Add((surface, text, now));
        }
    }

    private bool TryConsumeRecentDirectTypedText(DirectKeySurface surface, string committedText)
    {
        if (string.IsNullOrEmpty(committedText)) return false;
        long now = Environment.TickCount64;
        lock (_directTypedLock)
        {
            _recentDirectTypedChars.RemoveAll(e => (now - e.Tick) > 2000);
            for (int start = 0; start < _recentDirectTypedChars.Count; start++)
            {
                if (_recentDirectTypedChars[start].Surface != surface) continue;
                var matchedIndices = new List<int>();
                string built = "";
                long prevTick = _recentDirectTypedChars[start].Tick;
                for (int i = start; i < _recentDirectTypedChars.Count; i++)
                {
                    if (_recentDirectTypedChars[i].Surface != surface) continue;
                    if (matchedIndices.Count > 0 && (_recentDirectTypedChars[i].Tick - prevTick) > 1500)
                        break;
                    matchedIndices.Add(i);
                    built += _recentDirectTypedChars[i].Text;
                    prevTick = _recentDirectTypedChars[i].Tick;
                    if (built == committedText)
                    {
                        if ((now - prevTick) <= 400)
                        {
                            for (int k = matchedIndices.Count - 1; k >= 0; k--)
                                _recentDirectTypedChars.RemoveAt(matchedIndices[k]);
                            return true;
                        }
                        break;
                    }
                    if (!committedText.StartsWith(built, StringComparison.Ordinal))
                        break;
                }
            }
        }
        return false;
    }

    private void RestoreMasterForegroundFocus()
    {
        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero || !Win32.IsWindow(master.Hwnd))
            return;
        IntPtr pop = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
        LayoutEngine.ForceForegroundWindow(pop != IntPtr.Zero ? pop : master.Hwnd);
    }

    public void WarmUpAllConnections()
    {
        var master = _getMaster();
        var slaves = _getOrderedSlaves().Where(s => s.IsRunning && s.DebugPort > 0).ToList();

        _ = Task.Run(async () =>
        {
            if (master != null && master.DebugPort > 0)
            {
                await _cdp.HealAndWarmUpTargetAsync(master.DebugPort, master.Hwnd, isMaster: true);

                IntPtr rwh = master.RenderHwnd;
                if (master.Hwnd != IntPtr.Zero &&
                    WindowTracker.TryGetMainWindowSurfaces(master.Hwnd, master.Pid, ref rwh, 0, out var surf) &&
                    surf.HasSidePanel)
                {
                    var spTarget = await _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);
                    if (spTarget != null && _isSyncing && !_isPaused)
                    {
                        _activeMasterSidePanelTarget = spTarget;
                        if (await _cdp.ProbeSidePanelHasFocusAsync(master.DebugPort, spTarget))
                        {
                            _sidePanelFocused = true;
                            _surfaceFocusKnownSinceStart = true;
                        }
                        DispatchToSlaves(isClickAction: false, slave =>
                            _cdp.WarmUpSlaveSidePanelAsync(master.DebugPort, slave.DebugPort, slave.Pid, slave.Hwnd, spTarget));
                    }
                }
            }

            if (slaves.Count > 0)
            {
                await Task.WhenAll(slaves.Select(s =>
                    _cdp.HealAndWarmUpTargetAsync(s.DebugPort, s.Hwnd, isMaster: false)));
            }
        });
    }

    private void CancelPendingDelayedActions()
    {
        var old = Interlocked.Exchange(ref _delayCts, new CancellationTokenSource());
        try { old.Cancel(); old.Dispose(); } catch { }
    }

    public void PauseResumeSync()
    {
        if (!_isSyncing) return;
        _isPaused = !_isPaused;
        _leftButtonDownInMaster = false;
        _draggedDuringLeftDown = false;
        _pendingDelayedPress = null;
        if (_isPaused) CancelPendingDelayedActions();
        else { AttachMasterImeIfPossible(); WarmUpAllConnections(); RestoreMasterForegroundFocus(); }
        StateChanged?.Invoke();
    }

    public void StopSync()
    {
        CancelPendingDelayedActions();
        if (_mouseHook != IntPtr.Zero)
        {
            if (!Win32.UnhookWindowsHookEx(_mouseHook))
                DiagLog("hook", "unhook-mouse-failed", $"err={Marshal.GetLastWin32Error()}");
            _mouseHook = IntPtr.Zero;
        }
        if (_keyboardHook != IntPtr.Zero)
        {
            if (!Win32.UnhookWindowsHookEx(_keyboardHook))
                DiagLog("hook", "unhook-kb-failed", $"err={Marshal.GetLastWin32Error()}");
            _keyboardHook = IntPtr.Zero;
        }
        _leftButtonDownInMaster = false;
        _draggedDuringLeftDown = false;
        ResetTransientSurfaceStates();
        PruneSlaveChannels(Array.Empty<string>());
        _isSyncing = false;
        _isPaused = false;
        StateChanged?.Invoke();
    }

    public void PruneSlaveChannels(IEnumerable<string> activeProfileIds)
    {
        var live = new HashSet<string>(activeProfileIds, StringComparer.Ordinal);
        foreach (var key in _parallelSlaveChannels.Keys.ToList())
        {
            if (!live.Contains(key) && _parallelSlaveChannels.TryRemove(key, out var ch))
                ch.Writer.TryComplete();
        }
    }

    public void AttachMasterImeIfPossible()
    {
        var master = _getMaster();
        if (master != null && master.DebugPort > 0)
            _ = _cdp.EnsureMasterImeListenerAsync(master.DebugPort, master.Hwnd);
    }

    private void TransitionHoverSurface(ActiveHoverSurface nextSurface)
    {
        var prev = _lastHoverSurface;
        if (prev == nextSurface) return;
        _lastHoverSurface = nextSurface;

        CdpSurfaceKind? prevCdpKind = prev switch
        {
            ActiveHoverSurface.MainWeb => CdpSurfaceKind.MainTab,
            ActiveHoverSurface.SidePanel => CdpSurfaceKind.SidePanel,
            ActiveHoverSurface.ExtensionPopup => CdpSurfaceKind.ExtensionPopup,
            _ => null,
        };

        if (prevCdpKind is { } kind)
        {
            DispatchToSlaves(isClickAction: false, slave => _cdp.ClearSurfaceHoverAsync(slave.DebugPort, kind));
        }
    }

    private static bool PtInRect(Win32.RECT rc, Win32.POINT pt)
        => pt.X >= rc.Left && pt.X <= rc.Right && pt.Y >= rc.Top && pt.Y <= rc.Bottom;

    private bool HasMasterSidePanelPhysicallyOpen(ProfileItem master)
    {
        if (master.Hwnd == IntPtr.Zero || !Win32.IsWindow(master.Hwnd)) return false;
        IntPtr rwh = master.RenderHwnd;
        return WindowTracker.TryGetMainWindowSurfaces(master.Hwnd, master.Pid, ref rwh, 0, out var surf) && surf.HasSidePanel;
    }

    /// <summary>
    /// Triggered via CDP when Master opens a Docked Extension Side Panel (e.g. OKX Wallet sidepanel.html).
    /// Automatically pops open the matching Side Panel across all synced Slaves without stealing Master focus!
    /// </summary>
    private void OnMasterSidePanelTargetOpened(CdpTargetInfo spTarget)
    {
        if (!_isSyncing || _isPaused || !_config.SyncMouseClick)
            return;

        var master = _getMaster();
        if (master == null || !master.IsRunning) return;

        _ = Task.Run(async () =>
        {
            bool hasSp = false;
            for (int w = 0; w < 12; w++)
            {
                await Task.Delay(75);
                if (!_isSyncing || _isPaused) return;
                if (HasMasterSidePanelPhysicallyOpen(master))
                {
                    hasSp = true;
                    break;
                }
            }
            if (!hasSp) return;

            var resolved = await _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd) ?? spTarget;
            _activeMasterSidePanelTarget = resolved;
            _sidePanelFocused = true;
            _chromeUiMode = false;
            _omniboxFocused = false;
            _extensionPopupMode = false;
            _surfaceFocusKnownSinceStart = true;

            _ = _cdp.WarmUpMasterSidePanelAsync(master.DebugPort, resolved);
            var syncedTargets = _getOrderedSlaves().Select(s => (s.DebugPort, s.Hwnd)).Append((master.DebugPort, master.Hwnd));
            _cdp.InvalidateAllMetrics(syncedTargets);

            DispatchToSlaves(isClickAction: false, async slave =>
            {
                await _cdp.WarmUpSlaveSidePanelAsync(master.DebugPort, slave.DebugPort, slave.Pid, slave.Hwnd, resolved);
            });
        });
    }

    /// <summary>
    /// Triggered via CDP whenever Master opens a Browser Extension Popup (popup.html) or Standalone Notification Window (notification.html).
    /// </summary>
    private void OnMasterExtensionTargetOpened(CdpTargetInfo extTarget)
    {
        if (!_isSyncing || _isPaused || !_config.SyncMouseClick)
            return;

        var master = _getMaster();
        if (master == null || !master.IsRunning) return;

        _ = Task.Run(async () =>
        {
            IntPtr mPopHwnd = IntPtr.Zero;
            for (int w = 0; w < 10; w++)
            {
                await Task.Delay(75);
                if (!_isSyncing || _isPaused) return;
                mPopHwnd = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
                if (mPopHwnd != IntPtr.Zero) break;
            }

            if (mPopHwnd == IntPtr.Zero)
                return;

            bool preferBubble = string.IsNullOrWhiteSpace(Win32.GetWindowTitle(mPopHwnd));
            long openEpoch = Interlocked.Increment(ref _popupEpoch);
            _extensionPopupMode = true;
            _sidePanelFocused = false;
            _chromeUiMode = false;
            _omniboxFocused = false;
            _surfaceFocusKnownSinceStart = true;
            _activeMasterPopupHwnd = mPopHwnd;
            _activeMasterPopupTarget = extTarget;
            _activeMasterPopupPreferBubble = preferBubble;

            // Warm up Master's own popup socket & layout metrics immediately so GetEffectiveRenderScale & hit-testing are 0ms warm!
            LayoutEngine.ClampAndRaiseExtensionPopup(master.Hwnd, mPopHwnd);
            _ = _cdp.WarmUpMasterExtensionPopupAsync(master.DebugPort, mPopHwnd, extTarget);

            if (!preferBubble)
            {
                // Standalone DApp notification windows (e.g. OKX/MetaMask notification.html): give Slave's own DApp click ~150ms
                // extra to spawn its authentic RPC popup before falling back to chrome.windows.create!
                await Task.Delay(140);
                if (!_isSyncing || _isPaused || Volatile.Read(ref _popupEpoch) != openEpoch) return;
            }

            if (preferBubble || !_config.EnableClickDelay)
            {
                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    if (Volatile.Read(ref _popupEpoch) != openEpoch) return;
                    await _cdp.WarmUpSlaveExtensionPopupAsync(master.DebugPort, mPopHwnd, slave.DebugPort, slave.Pid, slave.Hwnd, extTarget, preferBubble);
                });
            }

            // Settle + slow-Slave badge-1 auto-wake passes:
            // 380ms: align & lift all popups after extension-popup-watcher's 250ms recheck;
            // 500ms -> 1.25s -> 2.25s -> 3.55s -> 5.05s: cover high-latency Slaves (e.g. tail 2 of 14 proxies)
            // whose dApp RPC arrives later and sets extension badge "1" without spawning a visible popup window.
            // Stops immediately as soon as all Slaves have a popup or Master's popup closes.
            _ = Task.Run(async () =>
            {
                await Task.Delay(380);
                if (!_isSyncing || _isPaused || !_extensionPopupMode || Volatile.Read(ref _popupEpoch) != openEpoch) return;
                if (!Win32.IsWindow(mPopHwnd) || !Win32.IsWindowVisible(mPopHwnd)) return;
                LayoutEngine.RaiseAllOpenExtensionPopups(_getMaster(), _getOrderedSlaves());

                if (preferBubble) return;

                foreach (int waitMs in new[] { 120, 750, 1000, 1300, 1500 })
                {
                    await Task.Delay(waitMs);
                    if (!_isSyncing || _isPaused || !_extensionPopupMode || Volatile.Read(ref _popupEpoch) != openEpoch) return;
                    if (!Win32.IsWindow(mPopHwnd) || !Win32.IsWindowVisible(mPopHwnd)) return;

                    var slaves = _getOrderedSlaves();
                    var missing = slaves.Where(s =>
                        s.IsRunning && s.DebugPort > 0 && s.Hwnd != IntPtr.Zero && Win32.IsWindow(s.Hwnd) &&
                        WindowTracker.FindTopSecondaryPopupWindow(s.Pid, s.Hwnd, preferUntitledBubble: false) == IntPtr.Zero).ToList();
                    if (missing.Count == 0) return;

                    var results = await Task.WhenAll(missing.Select(s =>
                        _cdp.EnsurePendingBadgeExtensionPopupOpenAsync(master.DebugPort, mPopHwnd, s.DebugPort, s.Pid, s.Hwnd, extTarget, preferBubble: false)));
                    if (results.Any(opened => opened) && Volatile.Read(ref _popupEpoch) == openEpoch)
                    {
                        await Task.Delay(120);
                        if (_isSyncing && !_isPaused && _extensionPopupMode && Volatile.Read(ref _popupEpoch) == openEpoch)
                            LayoutEngine.RaiseAllOpenExtensionPopups(_getMaster(), _getOrderedSlaves());
                    }
                }
            });
        });
    }

    private void OnMasterWebImeCommitted(string payload)
    {
        if (!_isSyncing || _isPaused || string.IsNullOrEmpty(payload))
            return;

        // O12: per-key diagnostic: payload kind + first 40 chars (S: = dropdown
        // select by rank, C: = committed text, P: = process-key-gated text).
        string imeKind = payload.StartsWith("S:", StringComparison.Ordinal) ? "S:"
            : payload.StartsWith("C:", StringComparison.Ordinal) ? "C:"
            : payload.StartsWith("P:", StringComparison.Ordinal) ? "P:" : "other";
        DiagLog("master", "ime-committed", $"kind={imeKind} payload={QuoteOmni(payload.Length > 40 ? payload[..40] : payload)}");

        if (payload.StartsWith("S:", StringComparison.Ordinal))
        {
            if (!_config.SyncMouseClick && !_config.SyncKeyboard) return;
            if (int.TryParse(payload[2..], out int enabledRank))
            {
                DispatchToSlaves(isClickAction: false, slave => _cdp.SelectFocusedDropdownOptionByRankAsync(slave.DebugPort, enabledRank, slave.Hwnd));
            }
            return;
        }

        if (!_config.SyncKeyboard)
            return;

        string? committedText = ExtractImePayloadText(payload);
        if (string.IsNullOrEmpty(committedText)) return;

        if (!_chromeUiMode && payload.StartsWith("C:", StringComparison.Ordinal) &&
            TryConsumeRecentDirectTypedText(DirectKeySurface.MainWeb, committedText))
        {
            DiagLog("master", "ime-deduped", $"surface=main text={QuoteOmni(committedText)}");
            return;
        }

        Func<int>? delaySampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;

        if (_chromeUiMode)
        {
            DispatchToSlaves(isClickAction: false, slave => SendOmniboxStringAsync(slave.Hwnd, committedText, delaySampler, caller: "ime-web"));
        }
        else
        {
            DispatchToSlaves(isClickAction: false, slave => _cdp.InsertTextAsync(slave.DebugPort, committedText, delaySampler, clearFirst: false, slave.Hwnd));
        }
    }

    private void OnMasterPopupImeCommitted(string payload, CdpTargetInfo? popupInfo)
    {
        if (!_isSyncing || _isPaused || string.IsNullOrEmpty(payload))
            return;

        var popTarget = popupInfo ?? _activeMasterPopupTarget;
        if (popTarget == null) return;
        bool preferBubble = _activeMasterPopupPreferBubble;

        if (payload.StartsWith("S:", StringComparison.Ordinal))
        {
            if (!_config.SyncMouseClick && !_config.SyncKeyboard) return;
            if (int.TryParse(payload[2..], out int enabledRank))
            {
                DispatchToSlaves(isClickAction: false, slave =>
                    _cdp.SelectPopupDropdownOptionByRankAsync(slave.DebugPort, slave.Pid, slave.Hwnd, popTarget, preferBubble, enabledRank));
            }
            return;
        }

        if (!_config.SyncKeyboard) return;
        string? committedText = ExtractImePayloadText(payload);
        if (string.IsNullOrEmpty(committedText)) return;

        if (payload.StartsWith("C:", StringComparison.Ordinal) &&
            TryConsumeRecentDirectTypedText(DirectKeySurface.ExtensionPopup, committedText))
        {
            DiagLog("master", "ime-deduped", $"surface=popup text={QuoteOmni(committedText)}");
            return;
        }

        Func<int>? delaySampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
        DispatchToSlaves(isClickAction: false, slave =>
            _cdp.InsertPopupTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, popTarget, preferBubble, committedText, delaySampler, clearFirst: false));
    }

    private bool IsMasterJsDialogActive()
        => _masterJsDialogOpen && (Environment.TickCount64 - _masterJsDialogOpenedTick) < 120_000;

    private void OnMasterJsDialogOpening(CdpSurfaceKind surface, string dialogType, string? sessionId)
    {
        _masterJsDialogOpen = true;
        _masterJsDialogOpenedTick = Environment.TickCount64;
        _masterJsDialogSurface = surface;
        DiagLog("master", "js-dialog-open", $"surface={surface} type={dialogType} sid={sessionId ?? "<main>"}");
    }

    private void OnMasterJsDialogReset(CdpSurfaceKind surface)
    {
        if (_masterJsDialogSurface == surface)
            _masterJsDialogOpen = false;
    }

    private void OnMasterJsDialogClosed(CdpSurfaceKind surface, bool accept, string? userInput, string? sessionId)
    {
        _masterJsDialogOpen = false;
        if (!_isSyncing || _isPaused) return;
        DiagLog("master", "js-dialog-close", $"surface={surface} accept={accept} inputLen={(userInput?.Length ?? -1)} sid={sessionId ?? "<main>"}");
        DispatchToSlaves(isClickAction: false, async slave =>
        {
            bool ok = await _cdp.HandleJavaScriptDialogAsync(slave.DebugPort, slave.Hwnd, surface, accept, userInput);
            DiagLog(SlaveTag(slave.Hwnd), "js-dialog-close", $"ok={ok} surface={surface} accept={accept}");
        });
    }

    private void OnMasterSidePanelImeCommitted(string payload, CdpTargetInfo? spInfo)
    {
        if (!_isSyncing || _isPaused || string.IsNullOrEmpty(payload))
            return;

        var spTarget = spInfo ?? _activeMasterSidePanelTarget;
        if (spTarget == null) return;

        if (payload.StartsWith("S:", StringComparison.Ordinal))
        {
            if (!_config.SyncMouseClick && !_config.SyncKeyboard) return;
            if (int.TryParse(payload[2..], out int enabledRank))
            {
                DispatchToSlaves(isClickAction: false, slave =>
                    _cdp.SelectSidePanelDropdownOptionByRankAsync(slave.DebugPort, slave.Pid, slave.Hwnd, spTarget, enabledRank));
            }
            return;
        }

        if (!_config.SyncKeyboard) return;
        string? committedText = ExtractImePayloadText(payload);
        if (string.IsNullOrEmpty(committedText)) return;

        if (payload.StartsWith("C:", StringComparison.Ordinal) &&
            TryConsumeRecentDirectTypedText(DirectKeySurface.SidePanel, committedText))
        {
            DiagLog("master", "ime-deduped", $"surface=sidepanel text={QuoteOmni(committedText)}");
            return;
        }

        Func<int>? delaySampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
        DispatchToSlaves(isClickAction: false, slave =>
            _cdp.InsertSidePanelTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, spTarget, committedText, delaySampler, clearFirst: false));
    }

    private string? ExtractImePayloadText(string payload)
    {
        if (payload.StartsWith("C:", StringComparison.Ordinal))
            return payload[2..];
        if (payload.StartsWith("P:", StringComparison.Ordinal))
        {
            if (Environment.TickCount64 - Interlocked.Read(ref _lastMasterImeProcessKeyTick) > 600)
                return null;
            return payload[2..];
        }
        return payload;
    }

    public async Task PrepareBatchTargetsAsync(IEnumerable<ProfileItem> targets)
    {
        var master = _getMaster();
        if (_chromeUiMode && _omniboxFocused) return;
        if (IsExtensionPopupActive) return;
        if (_sidePanelFocused && master != null && HasMasterSidePanelPhysicallyOpen(master)) return;
        await Task.WhenAll(targets
            .Where(t => t.IsRunning && t.DebugPort > 0)
            .Select(t => _cdp.PrepareBatchInputTargetAsync(t.DebugPort, t.Hwnd)));
    }

    public async Task SendBatchTextToProfileAsync(ProfileItem target, string text, bool clearFirst, bool useInputDelay)
    {
        if (!target.IsRunning) return;
        Func<int>? sampler = useInputDelay ? _config.SampleInputDelayMs : null;

        var master = _getMaster();
        if (master != null)
        {
            // 1. Active Extension Popup / Notification Window Mode!
            IntPtr liveMasterPop = IsExtensionPopupActive
                ? _activeMasterPopupHwnd
                : WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);

            if (liveMasterPop != IntPtr.Zero)
            {
                var popTarget = _activeMasterPopupTarget ?? await _cdp.ResolveMasterPopupTargetAsync(master.DebugPort, master.Hwnd, liveMasterPop);
                if (popTarget != null)
                {
                    bool preferBubble = string.IsNullOrWhiteSpace(Win32.GetWindowTitle(liveMasterPop));
                    await _cdp.InsertPopupTextAsync(target.DebugPort, target.Pid, target.Hwnd, popTarget, preferBubble, text, sampler, clearFirst, preferCdp: true);
                    return;
                }
            }

            // 2. Active Docked Side Panel Mode (e.g. OKX Wallet sidepanel.html + ses.html)!
            if (_sidePanelFocused && HasMasterSidePanelPhysicallyOpen(master))
            {
                var spTarget = _activeMasterSidePanelTarget ?? await _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);
                if (spTarget != null)
                {
                    _activeMasterSidePanelTarget = spTarget;
                    await _cdp.InsertSidePanelTextAsync(target.DebugPort, target.Pid, target.Hwnd, spTarget, text, sampler, clearFirst, preferCdp: true);
                    return;
                }
            }
        }

        // 3. Active Omnibox Mode!
        if (_chromeUiMode && _omniboxFocused && target.Hwnd != IntPtr.Zero && Win32.IsWindow(target.Hwnd))
        {
            DiagLog(SlaveTag(target.Hwnd), "batch-omnibox-entry", $"len={text.Length} clear={clearFirst}");
            string sanitized = SanitizeOmniboxPasteText(text);
            if (clearFirst && string.IsNullOrEmpty(sanitized))
            {
                FocusAndSelectAllSlaveOmnibox(target.Hwnd, activateWindow: false);
                SendOmniboxKeyQuiet(target.Hwnd, 0x08);
                return;
            }

            if (!useInputDelay && !string.IsNullOrEmpty(sanitized))
            {
                if (clearFirst)
                    FocusAndSelectAllSlaveOmnibox(target.Hwnd, activateWindow: false);
                else
                    Win32.SendMessageTimeout(target.Hwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, 0x0002, 150, out _);

                bool pasteOk = false;
                await _omniboxClipboardPasteLock.WaitAsync();
                try
                {
                    string? savedClip = Win32.TryGetClipboardUnicodeText();
                    bool needRestore = !string.Equals(savedClip, sanitized, StringComparison.Ordinal);
                    if (!needRestore || Win32.TrySetClipboardUnicodeText(sanitized))
                    {
                        Win32.SendWindowModifiedKey(target.Hwnd, 0x56, ctrl: true, activateWindow: false);
                        if (needRestore && savedClip != null)
                        {
                            await Task.Delay(6);
                            Win32.TrySetClipboardUnicodeText(savedClip);
                        }
                        pasteOk = true;
                    }
                }
                finally
                {
                    _omniboxClipboardPasteLock.Release();
                }

                if (pasteOk)
                {
                    await Task.Delay(12);
                    if (!clearFirst ||
                        (OmniboxAutomationHelper.TryGetOmniboxText(target.Hwnd, out string verifiedOmni) &&
                         string.Equals(verifiedOmni, sanitized, StringComparison.Ordinal)))
                    {
                        return;
                    }
                }
            }

            if (clearFirst)
            {
                FocusAndSelectAllSlaveOmnibox(target.Hwnd, activateWindow: false);
                await SendOmniboxStringAsync(target.Hwnd, sanitized, sampler, stripInlineAutocomplete: true, clearCtrlState: true, caller: "batch", activateWindow: false, clearBeforeTyping: true);
                return;
            }
            if (!string.IsNullOrEmpty(sanitized))
                await SendOmniboxStringAsync(target.Hwnd, sanitized, sampler, stripInlineAutocomplete: true, clearCtrlState: false, caller: "batch", activateWindow: false);
            return;
        }

        // 4. Default Main Web Page / Full-Tab Extension Mode!
        await _cdp.InsertTextAsync(target.DebugPort, text, sampler, clearFirst, target.Hwnd, preferCdp: true);
    }

    public async Task SendBatchSpecialKeyToProfileAsync(ProfileItem target, int vkCode, string key, string code)
    {
        if (!target.IsRunning) return;

        var master = _getMaster();
        if (master != null)
        {
            IntPtr liveMasterPop = IsExtensionPopupActive
                ? _activeMasterPopupHwnd
                : WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
            if (liveMasterPop != IntPtr.Zero)
            {
                var popTarget = _activeMasterPopupTarget ?? await _cdp.ResolveMasterPopupTargetAsync(master.DebugPort, master.Hwnd, liveMasterPop);
                if (popTarget != null)
                {
                    bool preferBubble = string.IsNullOrWhiteSpace(Win32.GetWindowTitle(liveMasterPop));
                    await _cdp.DispatchPopupSpecialKeyAsync(target.DebugPort, target.Pid, target.Hwnd, popTarget, preferBubble, vkCode, key, code, 0, preferCdp: true);
                    return;
                }
            }

            if (_sidePanelFocused && HasMasterSidePanelPhysicallyOpen(master))
            {
                var spTarget = _activeMasterSidePanelTarget ?? await _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);
                if (spTarget != null)
                {
                    _activeMasterSidePanelTarget = spTarget;
                    await _cdp.DispatchSidePanelSpecialKeyAsync(target.DebugPort, target.Pid, target.Hwnd, spTarget, vkCode, key, code, 0, preferCdp: true);
                    return;
                }
            }
        }

        if (_chromeUiMode && _omniboxFocused && target.Hwnd != IntPtr.Zero && Win32.IsWindow(target.Hwnd))
        {
            SendOmniboxKey(target.Hwnd, vkCode);
            return;
        }

        await _cdp.DispatchSpecialKeyAsync(target.DebugPort, vkCode, key, code, 0, null, target.Hwnd, preferCdp: true);
    }

    private static bool ValidateSlaveHwnd(ProfileItem slave)
    {
        if (!slave.IsRunning || slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd))
            return false;
        if (slave.Pid > 0)
        {
            Win32.GetWindowThreadProcessId(slave.Hwnd, out uint pid);
            if (pid != slave.Pid) return false;
        }
        return true;
    }

    private async Task RunWithSlaveLockAsync(ProfileItem slave, Func<ProfileItem, Task> action)
    {
        var gate = _slaveDispatchLocks.GetOrAdd(slave.ProfileId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();
        try
        {
            await action(slave);
        }
        finally
        {
            gate.Release();
        }
    }

    private void DispatchToSlaves(bool isClickAction, Func<ProfileItem, Task> action, string? eventKind = null)
    {
        var slaves = _getOrderedSlaves();
        if (slaves.Count == 0) return;
        // Keep the Win32 backend's scroll-combination peer list fresh (MoreLogin scroll_combination).
        _cdp.Win32Backend?.SetSyncedPeers(slaves.Select(s => (s.DebugPort, s.Hwnd)));

        bool useDelay = isClickAction && _config.EnableClickDelay;
        var ct = _delayCts.Token;

        string? receiptKind = eventKind ?? (isClickAction ? "mouse_click" : null);
        bool trackReceipt = receiptKind != null && SyncReceiptEmitted != null;
        string eventId = trackReceipt ? Guid.NewGuid().ToString("N")[..12] : "";
        long batchStartMs = trackReceipt ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : 0;

        if (useDelay && _config.DelayRule == ClickDelayRule.Serial)
        {
            var snapshot = slaves.ToList();
            if (trackReceipt)
            {
                EmitReceipt(new SyncReceiptEventDto
                {
                    Phase = "sync.before",
                    EventId = eventId,
                    Kind = receiptKind!,
                    Ts = batchStartMs,
                    TargetCount = snapshot.Count,
                    DelayRule = "Serial",
                });
            }
            _serialChannel.Writer.TryWrite(async () =>
            {
                int okCount = 0;
                int failCount = 0;
                foreach (var slave in snapshot)
                {
                    if (ct.IsCancellationRequested || !_isSyncing || _isPaused)
                    {
                        if (trackReceipt)
                        {
                            failCount++;
                            EmitReceipt(new SyncReceiptEventDto
                            {
                                Phase = "sync.window.after",
                                EventId = eventId,
                                Kind = receiptKind!,
                                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                ProfileId = slave.ProfileId,
                                Hwnd = slave.Hwnd.ToInt64(),
                                Ok = false,
                                Code = "CANCELED",
                                ElapsedMs = 0,
                            });
                        }
                        continue;
                    }
                    if (!slave.IsRunning || (slave.Hwnd != IntPtr.Zero && !Win32.IsWindow(slave.Hwnd)))
                    {
                        if (trackReceipt)
                        {
                            failCount++;
                            EmitReceipt(new SyncReceiptEventDto
                            {
                                Phase = "sync.window.after",
                                EventId = eventId,
                                Kind = receiptKind!,
                                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                ProfileId = slave.ProfileId,
                                Hwnd = slave.Hwnd.ToInt64(),
                                Ok = false,
                                Code = "WINDOW_GONE",
                                Error = "Target window is no longer valid",
                                ElapsedMs = 0,
                            });
                        }
                        continue;
                    }
                    int d = _config.SampleClickDelayMs();
                    if (d > 0)
                    {
                        try { await Task.Delay(d, ct); }
                        catch (OperationCanceledException)
                        {
                            if (trackReceipt)
                            {
                                failCount++;
                                EmitReceipt(new SyncReceiptEventDto
                                {
                                    Phase = "sync.window.after",
                                    EventId = eventId,
                                    Kind = receiptKind!,
                                    Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                    ProfileId = slave.ProfileId,
                                    Hwnd = slave.Hwnd.ToInt64(),
                                    Ok = false,
                                    Code = "CANCELED",
                                    ElapsedMs = 0,
                                });
                            }
                            continue;
                        }
                    }
                    var sw = trackReceipt ? Stopwatch.StartNew() : null;
                    try
                    {
                        await RunWithSlaveLockAsync(slave, action);
                        if (trackReceipt)
                        {
                            okCount++;
                            EmitReceipt(new SyncReceiptEventDto
                            {
                                Phase = "sync.window.after",
                                EventId = eventId,
                                Kind = receiptKind!,
                                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                ProfileId = slave.ProfileId,
                                Hwnd = slave.Hwnd.ToInt64(),
                                Ok = true,
                                Code = "OK",
                                ElapsedMs = (int)(sw?.ElapsedMilliseconds ?? 0),
                            });
                        }
                    }
                    catch (Exception ex)
                    {
                        DiagLog(SlaveTag(slave.Hwnd), "serial-dispatch-err", ex.Message);
                        if (trackReceipt)
                        {
                            failCount++;
                            EmitReceipt(new SyncReceiptEventDto
                            {
                                Phase = "sync.window.after",
                                EventId = eventId,
                                Kind = receiptKind!,
                                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                ProfileId = slave.ProfileId,
                                Hwnd = slave.Hwnd.ToInt64(),
                                Ok = false,
                                Code = ex is TimeoutException ? "TIMEOUT" : "CDP_ERROR",
                                Error = ex.Message,
                                ElapsedMs = (int)(sw?.ElapsedMilliseconds ?? 0),
                            });
                        }
                    }
                }
                if (trackReceipt)
                {
                    long doneMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    EmitReceipt(new SyncReceiptEventDto
                    {
                        Phase = "sync.after",
                        EventId = eventId,
                        Kind = receiptKind!,
                        Ts = doneMs,
                        OkCount = okCount,
                        FailCount = failCount,
                        ElapsedMs = (int)Math.Max(0, doneMs - batchStartMs),
                    });
                }
            });
            return;
        }

        var targets = slaves.Where(s => s.IsRunning).ToList();
        if (targets.Count == 0) return;

        int remaining = targets.Count;
        int parallelOk = 0;
        int parallelFail = 0;

        if (trackReceipt)
        {
            EmitReceipt(new SyncReceiptEventDto
            {
                Phase = "sync.before",
                EventId = eventId,
                Kind = receiptKind!,
                Ts = batchStartMs,
                TargetCount = targets.Count,
                DelayRule = _config.DelayRule == ClickDelayRule.Parallel ? "Random" : "Serial",
            });
        }

        void RecordParallelDone(bool ok)
        {
            if (!trackReceipt) return;
            if (ok) Interlocked.Increment(ref parallelOk);
            else Interlocked.Increment(ref parallelFail);
            if (Interlocked.Decrement(ref remaining) == 0)
            {
                long doneMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                EmitReceipt(new SyncReceiptEventDto
                {
                    Phase = "sync.after",
                    EventId = eventId,
                    Kind = receiptKind!,
                    Ts = doneMs,
                    OkCount = Volatile.Read(ref parallelOk),
                    FailCount = Volatile.Read(ref parallelFail),
                    ElapsedMs = (int)Math.Max(0, doneMs - batchStartMs),
                });
            }
        }

        foreach (var slave in targets)
        {
            var target = slave;
            int delayMs = useDelay ? _config.SampleClickDelayMs() : 0;

            var ch = _parallelSlaveChannels.GetOrAdd(target.ProfileId, _id =>
            {
                var c = Channel.CreateUnbounded<Func<Task>>(new UnboundedChannelOptions { SingleReader = true });
                _ = Task.Run(async () =>
                {
                    await foreach (var job in c.Reader.ReadAllAsync())
                    {
                        try { await job(); } catch (Exception ex) { DiagLog("slave", "parallel-dispatch-err", ex.Message); }
                    }
                });
                return c;
            });

            ch.Writer.TryWrite(async () =>
            {
                if (delayMs > 0)
                {
                    try { await Task.Delay(delayMs, ct); }
                    catch (OperationCanceledException)
                    {
                        if (trackReceipt)
                        {
                            EmitReceipt(new SyncReceiptEventDto
                            {
                                Phase = "sync.window.after",
                                EventId = eventId,
                                Kind = receiptKind!,
                                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                ProfileId = target.ProfileId,
                                Hwnd = target.Hwnd.ToInt64(),
                                Ok = false,
                                Code = "CANCELED",
                                ElapsedMs = 0,
                            });
                            RecordParallelDone(false);
                        }
                        return;
                    }
                }
                if (ct.IsCancellationRequested || !_isSyncing || _isPaused)
                {
                    if (trackReceipt)
                    {
                        EmitReceipt(new SyncReceiptEventDto
                        {
                            Phase = "sync.window.after",
                            EventId = eventId,
                            Kind = receiptKind!,
                            Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                            ProfileId = target.ProfileId,
                            Hwnd = target.Hwnd.ToInt64(),
                            Ok = false,
                            Code = "CANCELED",
                            ElapsedMs = 0,
                        });
                        RecordParallelDone(false);
                    }
                    return;
                }
                if (!target.IsRunning || (target.Hwnd != IntPtr.Zero && !Win32.IsWindow(target.Hwnd)))
                {
                    if (trackReceipt)
                    {
                        EmitReceipt(new SyncReceiptEventDto
                        {
                            Phase = "sync.window.after",
                            EventId = eventId,
                            Kind = receiptKind!,
                            Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                            ProfileId = target.ProfileId,
                            Hwnd = target.Hwnd.ToInt64(),
                            Ok = false,
                            Code = "WINDOW_GONE",
                            Error = "Target window is no longer valid",
                            ElapsedMs = 0,
                        });
                        RecordParallelDone(false);
                    }
                    return;
                }

                var sw = trackReceipt ? Stopwatch.StartNew() : null;
                try
                {
                    await RunWithSlaveLockAsync(target, action);
                    if (trackReceipt)
                    {
                        EmitReceipt(new SyncReceiptEventDto
                        {
                            Phase = "sync.window.after",
                            EventId = eventId,
                            Kind = receiptKind!,
                            Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                            ProfileId = target.ProfileId,
                            Hwnd = target.Hwnd.ToInt64(),
                            Ok = true,
                            Code = "OK",
                            ElapsedMs = (int)(sw?.ElapsedMilliseconds ?? 0),
                        });
                        RecordParallelDone(true);
                    }
                }
                catch (Exception ex)
                {
                    DiagLog(SlaveTag(target.Hwnd), "parallel-dispatch-err", ex.Message);
                    if (trackReceipt)
                    {
                        EmitReceipt(new SyncReceiptEventDto
                        {
                            Phase = "sync.window.after",
                            EventId = eventId,
                            Kind = receiptKind!,
                            Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                            ProfileId = target.ProfileId,
                            Hwnd = target.Hwnd.ToInt64(),
                            Ok = false,
                            Code = ex is TimeoutException ? "TIMEOUT" : "CDP_ERROR",
                            Error = ex.Message,
                            ElapsedMs = (int)(sw?.ElapsedMilliseconds ?? 0),
                        });
                        RecordParallelDone(false);
                    }
                }
            });
        }
    }

    private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        try
        {
            if (nCode >= 0 && _isSyncing && !_isPaused)
            {
                int msg = wParam.ToInt32();
                if (msg == Win32.WM_LBUTTONDOWN)
                {
                    var hsClick = Marshal.PtrToStructure<Win32.MSLLHOOKSTRUCT>(lParam);
                    try { GlobalLeftClickObserved?.Invoke(hsClick.pt); }
                    catch (Exception ex) { DiagLog("hook", "left-click-event-err", ex.Message); }
                    HandleMouseEvent(msg, hsClick);
                }
                else if (msg is Win32.WM_LBUTTONUP
                        or Win32.WM_RBUTTONDOWN or Win32.WM_RBUTTONUP
                        or Win32.WM_MBUTTONDOWN or Win32.WM_MBUTTONUP
                        or Win32.WM_MOUSEWHEEL or Win32.WM_MOUSEHWHEEL or Win32.WM_MOUSEMOVE)
                {
                    var hs = Marshal.PtrToStructure<Win32.MSLLHOOKSTRUCT>(lParam);
                    HandleMouseEvent(msg, hs);
                }
            }
        }
        catch (Exception ex)
        {
            DiagLog("hook", "mouse-hook-err", ex.Message);
        }
        return Win32.CallNextHookEx(_mouseHook, nCode, wParam, lParam);
    }

    private void HandleMouseEvent(int msg, Win32.MSLLHOOKSTRUCT hs)
    {
        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero) return;

        bool isMove = msg == Win32.WM_MOUSEMOVE;
        bool isHWheel = msg == Win32.WM_MOUSEHWHEEL;
        bool isWheel = msg == Win32.WM_MOUSEWHEEL || isHWheel;
        bool isButtonDown = msg is Win32.WM_LBUTTONDOWN or Win32.WM_RBUTTONDOWN or Win32.WM_MBUTTONDOWN;
        bool isButtonUp = msg is Win32.WM_LBUTTONUP or Win32.WM_RBUTTONUP or Win32.WM_MBUTTONUP;

        if (isMove)
        {
            if (_config.EnableClickDelay && _pendingDelayedPress != null) return;
            bool forceMenuTrack = _nativeContextMenuActive;
            if (!forceMenuTrack && !_leftButtonDownInMaster && !_config.SyncMouseMove) return;
            long now = Environment.TickCount64;
            int throttleMs = forceMenuTrack ? 12 : 18;
            if (now - _lastMouseMoveTick < throttleMs) return;
            _lastMouseMoveTick = now;
        }
        else if (isWheel)
        {
            if (!_config.SyncMouseWheel) return;
        }
        else
        {
            if (!_config.SyncMouseClick) return;
        }

        IntPtr hitHwnd = Win32.WindowFromPoint(hs.pt);
        if (hitHwnd == IntPtr.Zero) return;
        IntPtr rootHwnd = Win32.GetAncestor(hitHwnd, Win32.GA_ROOT);
        if (rootHwnd == IntPtr.Zero) rootHwnd = hitHwnd;

        Win32.GetWindowThreadProcessId(rootHwnd, out uint hitPid);
        if (hitPid != master.Pid)
        {
            if (isButtonDown)
            {
                _masterWasDeactivated = true;
                if (_nativeContextMenuActive || _omniboxContextMenuOpen)
                {
                    _nativeContextMenuActive = false;
                    _nativeContextMenuFromOmnibox = false;
                    _omniboxContextMenuOpen = false;
                    _activeMasterMenuHwnd = IntPtr.Zero;
                    DismissSlaveNativeMenus();
                }
            }
            if (isButtonUp)
            {
                if (msg == Win32.WM_LBUTTONUP && _config.EnableClickDelay &&
                    _pendingDelayedPress is { SurfaceKind: CdpSurfaceKind.ExtensionPopup } closedPopPress)
                {
                    _leftButtonDownInMaster = false;
                    _draggedDuringLeftDown = false;
                    _pendingDelayedPress = null;
                    DispatchDelayedPopupReleaseAfterClose(closedPopPress, _activeMasterPopupPreferBubble);
                    return;
                }

                _leftButtonDownInMaster = false;
                _draggedDuringLeftDown = false;
                _pendingDelayedPress = null;
            }
            return;
        }

        if (msg == Win32.WM_LBUTTONUP && rootHwnd == master.Hwnd && _config.EnableClickDelay &&
            _pendingDelayedPress is { SurfaceKind: CdpSurfaceKind.ExtensionPopup } vanishedPopPress &&
            (_activeMasterPopupHwnd == IntPtr.Zero || !Win32.IsWindow(_activeMasterPopupHwnd) || !Win32.IsWindowVisible(_activeMasterPopupHwnd)))
        {
            _leftButtonDownInMaster = false;
            _draggedDuringLeftDown = false;
            _pendingDelayedPress = null;
            DispatchDelayedPopupReleaseAfterClose(vanishedPopPress, _activeMasterPopupPreferBubble);
            return;
        }

        bool masterWasInactiveBeforeClick = false;
        if (isButtonDown)
        {
            IntPtr fgNow = Win32.GetForegroundWindow();
            uint fgPidNow = 0;
            if (fgNow != IntPtr.Zero) Win32.GetWindowThreadProcessId(fgNow, out fgPidNow);
            masterWasInactiveBeforeClick = _masterWasDeactivated || (fgNow != IntPtr.Zero && fgPidNow != 0 && fgPidNow != master.Pid);
            _masterWasDeactivated = false;
        }

        if (msg == Win32.WM_LBUTTONDOWN)
        {
            _leftButtonDownInMaster = true;
            _draggedDuringLeftDown = false;
            _leftDownScreenPt = hs.pt;
        }
        else if (isMove && _leftButtonDownInMaster &&
                 (Math.Abs(hs.pt.X - _leftDownScreenPt.X) > 4 || Math.Abs(hs.pt.Y - _leftDownScreenPt.Y) > 4))
        {
            _draggedDuringLeftDown = true;
        }

        bool wasDraggingBeforeUp = _draggedDuringLeftDown;
        if (msg == Win32.WM_LBUTTONUP)
        {
            _leftButtonDownInMaster = false;
            _draggedDuringLeftDown = false;
        }

        if (IsMasterJsDialogActive())
            return;

        // ==================== 1. SECONDARY POPUP WINDOW (EXTENSION BUBBLE / NOTIFICATION / NATIVE VIEWS MENU) ====================
        bool isChildNativeDialog = rootHwnd == master.Hwnd &&
            hitHwnd != master.Hwnd &&
            hitHwnd != master.RenderHwnd &&
            Win32.GetWindowClass(hitHwnd) is "Chrome_WidgetWin_1" or "Chrome_WidgetWin_2" &&
            !WindowTracker.IsWebRenderedPopupWindow(hitHwnd);
        if (rootHwnd != master.Hwnd || isChildNativeDialog)
        {
            HandleSecondaryPopupMouseEvent(master, isChildNativeDialog ? hitHwnd : rootHwnd, msg, hs, isMove, isWheel, isHWheel, isButtonDown, isButtonUp, wasDraggingBeforeUp);
            return;
        }

        // Clicking back onto Master's main window dismisses any open context menu or lingering Slave extension bubbles!
        if (isMove && _nativeContextMenuActive && FindOpenNativeMenus(master.Pid, master.Hwnd).Count == 0)
        {
            _nativeContextMenuActive = false;
            _nativeContextMenuFromOmnibox = false;
            _omniboxContextMenuOpen = false;
            _activeMasterMenuHwnd = IntPtr.Zero;
        }
        if (isButtonDown)
        {
            if (_nativeContextMenuActive || _omniboxContextMenuOpen)
            {
                _omniboxContextMenuOpen = false;
                _nativeContextMenuActive = false;
                _nativeContextMenuFromOmnibox = false;
                _activeMasterMenuHwnd = IntPtr.Zero;
                DismissSlaveNativeMenus();
            }
            if (_extensionPopupMode)
            {
                bool masterBubbleGone = _activeMasterPopupHwnd == IntPtr.Zero ||
                                        !Win32.IsWindow(_activeMasterPopupHwnd) ||
                                        !Win32.IsWindowVisible(_activeMasterPopupHwnd);
                long closeEpoch = Interlocked.Increment(ref _popupEpoch);
                _extensionPopupMode = false;
                _activeMasterPopupHwnd = IntPtr.Zero;
                _activeMasterPopupTarget = null;

                if (masterBubbleGone && !_config.EnableClickDelay)
                {
                    DispatchToSlaves(isClickAction: false, async slave =>
                    {
                        if (Volatile.Read(ref _popupEpoch) != closeEpoch) return;
                        DiagLog(SlaveTag(slave.Hwnd), "close-lingering-popup", $"epoch={closeEpoch}");
                        await _cdp.CloseLingeringExtensionPopupsAsync(slave.DebugPort);
                    });
                }
            }
        }

        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(master.Hwnd) / 96.0);
        var (masterCssW, masterCssH) = _cdp.GetCachedViewportCssSize(master.DebugPort, master.Hwnd);
        IntPtr renderHwnd = master.RenderHwnd;
        bool hasSurfaces = WindowTracker.TryGetMainWindowSurfaces(master.Hwnd, master.Pid, ref renderHwnd, masterCssH, out var surfaces);
        master.RenderHwnd = renderHwnd;

        if (!surfaces.HasSidePanel && _sidePanelFocused && isButtonDown)
            _sidePanelFocused = false;

        // ==================== 2A. DOCKED CHROMIUM SIDE PANEL (OKX WALLET sidepanel.html + ses.html OOPIF) ====================
        if (hasSurfaces && surfaces.HasSidePanel && PtInRect(surfaces.SidePanelRect, hs.pt))
        {
            TransitionHoverSurface(ActiveHoverSurface.SidePanel);
            HandleSidePanelMouseEvent(master, surfaces.SidePanelRect, dpiScale, msg, hs, isMove, isWheel, isHWheel, isButtonDown, isButtonUp, wasDraggingBeforeUp);
            return;
        }

        // ==================== 2B. DOCKED SIDE PANEL NATIVE HEADER BAR ([OKX Wallet] [Pin] [X Close]) ====================
        if (hasSurfaces && surfaces.HasSidePanel && PtInRect(surfaces.SidePanelHeaderRect, hs.pt))
        {
            TransitionHoverSurface(ActiveHoverSurface.ChromeUi);
            if (isMove || isWheel) return;

            int distFromSpRight = surfaces.SidePanelHeaderRect.Right - hs.pt.X;
            int offsetFromSpTop = hs.pt.Y - surfaces.SidePanelHeaderRect.Top;

            DispatchToSlaves(isClickAction: false, async slave =>
            {
                if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
                IntPtr sRwh = slave.RenderHwnd;
                if (WindowTracker.TryGetMainWindowSurfaces(slave.Hwnd, slave.Pid, ref sRwh, 0, out var sSurf) && sSurf.HasSidePanel)
                {
                    var sPt = new Win32.POINT
                    {
                        X = Math.Clamp(sSurf.SidePanelHeaderRect.Right - distFromSpRight, sSurf.SidePanelHeaderRect.Left + 4, sSurf.SidePanelHeaderRect.Right - 4),
                        Y = Math.Clamp(sSurf.SidePanelHeaderRect.Top + offsetFromSpTop, sSurf.SidePanelHeaderRect.Top + 2, sSurf.SidePanelHeaderRect.Bottom - 2),
                    };
                    Win32.ScreenToClient(slave.Hwnd, ref sPt);
                    Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                    PostWin32ClientMouse(slave.Hwnd, msg, sPt.X, sPt.Y, hs.mouseData, _leftButtonDownInMaster);
                }
                await Task.CompletedTask;
            });

            if (msg == Win32.WM_LBUTTONUP)
            {
                _ = Task.Run(async () =>
                {
                    await Task.Delay(170);
                    if (!_isSyncing || _isPaused) return;
                    if (!HasMasterSidePanelPhysicallyOpen(master))
                    {
                        _sidePanelFocused = false;
                        _activeMasterSidePanelTarget = null;
                        var syncedTargets = _getOrderedSlaves().Select(s => (s.DebugPort, s.Hwnd)).Append((master.DebugPort, master.Hwnd));
                        _cdp.InvalidateAllMetrics(syncedTargets);
                        DispatchToSlaves(isClickAction: false, slave => _cdp.CloseSlaveSidePanelAsync(slave.DebugPort, slave.Hwnd, slave.Pid));
                    }
                });
            }
            return;
        }

        // ==================== 2C. MAIN WEB PAGE VIEWPORT (AUTO-NARROWED WHEN SIDE PANEL IS OPEN!) ====================
        if (hasSurfaces && surfaces.HasMainWeb && PtInRect(surfaces.MainWebRect, hs.pt))
        {
            TransitionHoverSurface(ActiveHoverSurface.MainWeb);
            var vpRect = surfaces.MainWebRect;

            if (isButtonDown)
            {
                _chromeUiMode = false;
                _omniboxFocused = false;
                _omniboxUsedIme = false;
                _sidePanelFocused = false;
                _surfaceFocusKnownSinceStart = true;
                AttachMasterImeIfPossible();
            }

            if (isButtonDown || isButtonUp || isWheel)
                Interlocked.Increment(ref _mainWebMouseSeq);

            double webScale = _cdp.GetEffectiveRenderScale(master.DebugPort, CdpSurfaceKind.MainTab, vpRect, master.Hwnd);
            double contentPhysW = _cdp.GetContentPhysicalWidth(master.DebugPort, master.Hwnd, vpRect.Width, vpRect.Height);
            double normX = (hs.pt.X - vpRect.Left) / contentPhysW;
            double normY = (hs.pt.Y - vpRect.Top) / (double)vpRect.Height;
            double masterCssX = (hs.pt.X - vpRect.Left) / webScale;
            double masterCssY = (hs.pt.Y - vpRect.Top) / webScale;
            double actualVpCssW = contentPhysW / webScale;
            double effMasterCssW = masterCssW > 50 && Math.Abs(masterCssW - actualVpCssW) <= 30 ? masterCssW : actualVpCssW;
            double effMasterCssH = masterCssH > 50 ? masterCssH : vpRect.Height / webScale;
            int modifiers = CurrentCdpModifiers();

            if (isWheel)
            {
                short wheelDelta = unchecked((short)((hs.mouseData >> 16) & 0xFFFF));
                bool isCtrlZoom = !isHWheel && (modifiers & 2) != 0 && (modifiers & 1) == 0 && wheelDelta != 0;
                if (isCtrlZoom)
                {
                    int zoomVk = wheelDelta > 0 ? 0xBB : 0xBD;
                    int steps = Math.Clamp(Math.Max(1, Math.Abs(wheelDelta) / 120), 1, 5);
                    DispatchToSlaves(isClickAction: false, async slave =>
                    {
                        if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
                        // O11: a Ctrl+'=' zoom key (vk 0xBB) whose Ctrl is lost is typed as '='
                        // into whatever has focus. Snapshot the Omnibox text first; if the
                        // zoom key corrupted it, restore the exact text and log it.
                        OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string beforeZoom);
                        bool zoomAttached = true;
                        for (int i = 0; i < steps; i++)
                            zoomAttached &= Win32.SendWindowModifiedKey(slave.Hwnd, zoomVk, ctrl: true);
                        DiagLog(SlaveTag(slave.Hwnd), "zoom-wheel", $"vk=0x{zoomVk:X2} steps={steps} attach-ok={zoomAttached} omni-before={QuoteOmni(beforeZoom)}");
                        if (_chromeUiMode && !string.IsNullOrEmpty(beforeZoom))
                        {
                            await Task.Delay(50);
                            await VerifyAndRestoreSlaveOmniboxTextAsync(slave.Hwnd, beforeZoom, "zoom-wheel");
                        }
                    });
                    SchedulePostZoomMetricsRefresh(master);
                    return;
                }

                // WM_MOUSEWHEEL: positive delta = wheel up = scroll up (negative CSS deltaY).
                // WM_MOUSEHWHEEL: positive delta = wheel right = scroll right (positive CSS deltaX);
                // Win32.WheelDeltaToCssPixels negates, so negate again for horizontal.
                double cdpDeltaY = isHWheel ? 0 : Win32.WheelDeltaToCssPixels(wheelDelta, effMasterCssH);
                double cdpDeltaX = isHWheel ? -Win32.WheelDeltaToCssPixels(wheelDelta, effMasterCssH) : 0;
                DispatchToSlaves(isClickAction: false, slave =>
                    _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, "mouseWheel",
                        masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY,
                        "none", 0, 0, modifiers, null, false, cdpDeltaX, cdpDeltaY));
                SchedulePostWheelScrollCalibration(master, masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY);
                return;
            }

            // Right-click on web page viewport -> dispatch native Win32 WM_RBUTTONDOWN/UP to Slave's Chrome_RenderWidgetHostHWND
            // so BOTH JS contextmenu handlers AND Chromium's real native right-click menu open simultaneously on every Slave (MoreLogin parity!).
            if (msg is Win32.WM_RBUTTONDOWN or Win32.WM_RBUTTONUP)
            {
                double rNx = Math.Clamp((hs.pt.X - vpRect.Left) / (double)Math.Max(1, vpRect.Width), 0.01, 0.99);
                double rNy = Math.Clamp((hs.pt.Y - vpRect.Top) / (double)Math.Max(1, vpRect.Height), 0.01, 0.99);

                if (msg == Win32.WM_RBUTTONUP)
                {
                    _nativeContextMenuActive = true;
                    _nativeContextMenuFromOmnibox = false;
                    _omniboxContextMenuOpen = false;
                }

                if (_config.EnableClickDelay)
                {
                    if (msg == Win32.WM_RBUTTONDOWN)
                    {
                        _pendingDelayedPress = new PendingDelayedPress(CdpSurfaceKind.MainTab, masterCssX, masterCssY, effMasterCssW, effMasterCssH, rNx, rNy, hs.pt, "right_win32", 2, 1, modifiers);
                        return;
                    }
                    var rPress = _pendingDelayedPress;
                    _pendingDelayedPress = null;
                    double useNx = rPress?.Button == "right_win32" ? rPress.DownNormX : rNx;
                    double useNy = rPress?.Button == "right_win32" ? rPress.DownNormY : rNy;
                    DispatchToSlaves(isClickAction: true, async slave =>
                    {
                        SendNativeWebRightClick(slave, useNx, useNy, Win32.WM_RBUTTONDOWN, isSidePanel: false);
                        await Task.Delay(32);
                        SendNativeWebRightClick(slave, useNx, useNy, Win32.WM_RBUTTONUP, isSidePanel: false);
                    });
                    return;
                }

                int capturedMsg = msg;
                DispatchToSlaves(isClickAction: false, slave =>
                {
                    SendNativeWebRightClick(slave, rNx, rNy, capturedMsg, isSidePanel: false);
                    return Task.CompletedTask;
                });
                return;
            }

            var (cdpType, button, buttonsMask, clickCount) = MapCdpMouseAction(msg, hs.pt);

            if (_config.EnableClickDelay && (isButtonDown || isButtonUp))
            {
                if (isButtonDown)
                {
                    var preHit = _cdp.ResolveMasterHitElementAsync(master.DebugPort, master.Hwnd, masterCssX, masterCssY, isHover: false);
                    _pendingDelayedPress = new PendingDelayedPress(CdpSurfaceKind.MainTab, masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, hs.pt, button, buttonsMask, clickCount, modifiers, null, preHit);
                    return;
                }

                var press = _pendingDelayedPress;
                _pendingDelayedPress = null;
                bool matchedKind = press?.SurfaceKind == CdpSurfaceKind.MainTab;
                double dCssX = matchedKind ? press!.MasterCssX : masterCssX;
                double dCssY = matchedKind ? press!.MasterCssY : masterCssY;
                double dCssW = matchedKind ? press!.MasterCssW : effMasterCssW;
                double dCssH = matchedKind ? press!.MasterCssH : effMasterCssH;
                double dNx = matchedKind ? press!.DownNormX : normX;
                double dNy = matchedKind ? press!.DownNormY : normY;
                string btn = press?.Button ?? MapReleaseButtonName(msg);
                int mask = press?.ButtonsMask ?? 1;
                int cc = press?.ClickCount ?? 1;
                int mods = press?.Modifiers ?? modifiers;
                bool isDrag = press != null && (Math.Abs(hs.pt.X - press.DownScreenPt.X) > 14 || Math.Abs(hs.pt.Y - press.DownScreenPt.Y) > 14);

                Task<MasterHitElement?>? hitTask = !isDrag
                    ? (matchedKind && press?.PreHitTask != null
                        ? press.PreHitTask
                        : _cdp.ResolveMasterHitElementAsync(master.DebugPort, master.Hwnd, dCssX, dCssY, isHover: false))
                    : null;

                DispatchToSlaves(isClickAction: true, async slave =>
                {
                    var hit = hitTask != null ? await hitTask : null;
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, "mousePressed", dCssX, dCssY, dCssW, dCssH, dNx, dNy, btn, mask, cc, mods, hit);
                    if (isDrag)
                    {
                        for (int s = 1; s <= 4; s++)
                        {
                            double t = s / 4.0;
                            await Task.Delay(14);
                            await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, "mouseMoved",
                                dCssX + (masterCssX - dCssX) * t, dCssY + (masterCssY - dCssY) * t, dCssW, dCssH,
                                dNx + (normX - dNx) * t, dNy + (normY - dNy) * t, btn, mask, 0, mods);
                        }
                    }
                    else
                    {
                        await Task.Delay(Random.Shared.Next(32, 68));
                    }
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, "mouseReleased", masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, btn, 0, cc, mods, null, isClickReleaseWithoutDrag: !isDrag);
                });
                return;
            }

            if (isMove && buttonsMask == 0)
            {
                long moveSeq = Interlocked.Increment(ref _mainWebMouseSeq);
                Task<MasterHitElement?> sharedHitTask = _cdp.ResolveMasterHitElementAsync(master.DebugPort, master.Hwnd, masterCssX, masterCssY, isHover: true);

                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    if (Volatile.Read(ref _mainWebMouseSeq) != moveSeq) return;
                    var hit = await sharedHitTask;
                    if (Volatile.Read(ref _mainWebMouseSeq) != moveSeq) return;
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, cdpType,
                        masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, button, buttonsMask, clickCount, modifiers, hit);
                });
                return;
            }

            if (isButtonDown)
            {
                Task<MasterHitElement?> sharedHitTask = _cdp.ResolveMasterHitElementAsync(master.DebugPort, master.Hwnd, masterCssX, masterCssY, isHover: false);

                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    var hit = await sharedHitTask;
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, cdpType,
                        masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, button, buttonsMask, clickCount, modifiers, hit);
                });
                return;
            }

            if (msg == Win32.WM_LBUTTONUP && wasDraggingBeforeUp)
            {
                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, "mouseMoved",
                        masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, "left", 1, 0, modifiers);
                    await _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, cdpType,
                        masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY, button, buttonsMask, clickCount, modifiers);
                });
                return;
            }

            DispatchToSlaves(isClickAction: false, slave =>
                _cdp.DispatchSmartMouseAsync(slave.DebugPort, slave.Hwnd, cdpType,
                    masterCssX, masterCssY, effMasterCssW, effMasterCssH, normX, normY,
                    button, buttonsMask, clickCount, modifiers, null, isClickReleaseWithoutDrag: isButtonUp && !wasDraggingBeforeUp));
            return;
        }

        // ==================== 3. CHROME TOP UI (CAPTION BUTTONS, TABS, OMNIBOX, PINNED EXTENSION ICONS) ====================
        TransitionHoverSurface(ActiveHoverSurface.ChromeUi);

        if (!Win32.GetClientRect(master.Hwnd, out var mClient) || mClient.Width <= 50)
            return;

        var clientPt = hs.pt;
        Win32.ScreenToClient(master.Hwnd, ref clientPt);
        if (clientPt.Y < -8 || clientPt.X < 0 || clientPt.X > mClient.Width + 8)
            return;

        // Chromium's native top chrome (tabs, toolbar, Omnibox) always scales strictly with Windows DPI, never web page zoom.
        double uiScale = dpiScale;

        int singleCaptionBtnW = (int)Math.Round(46 * uiScale);
        int captionBtnsTotalW = singleCaptionBtnW * 3;
        int captionHeight = (int)Math.Round(38 * uiScale);

        if (clientPt.Y <= captionHeight && clientPt.X >= mClient.Width - captionBtnsTotalW)
        {
            if (msg != Win32.WM_LBUTTONUP)
                return;

            int distFromRight = mClient.Width - clientPt.X;
            int ncHit = Win32.SendMessageTimeout(master.Hwnd, Win32.WM_NCHITTEST, IntPtr.Zero, Win32.MakeLParam(hs.pt.X, hs.pt.Y), Win32.SMTO_ABORTIFHUNG, 120, out IntPtr ncHitRes) != IntPtr.Zero
                ? ncHitRes.ToInt32()
                : 0;

            if (ncHit == Win32.HTCLOSE)
            {
                foreach (var slave in _getOrderedSlaves())
                {
                    if (ValidateSlaveHwnd(slave))
                        Win32.PostMessage(slave.Hwnd, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                }
            }
            else if (ncHit == Win32.HTMAXBUTTON || distFromRight <= singleCaptionBtnW * 2)
            {
                bool willMaximize = !Win32.IsZoomed(master.Hwnd);
                int cmd = willMaximize ? Win32.SW_MAXIMIZE : Win32.SW_RESTORE;
                foreach (var slave in _getOrderedSlaves())
                {
                    if (slave.IsRunning && slave.Hwnd != IntPtr.Zero && Win32.IsWindow(slave.Hwnd))
                        Win32.ShowWindow(slave.Hwnd, cmd);
                }
                _cdp.InvalidateAllMetrics();
            }
            else if (ncHit == Win32.HTMINBUTTON || distFromRight <= captionBtnsTotalW)
            {
                foreach (var slave in _getOrderedSlaves())
                {
                    if (slave.IsRunning && slave.Hwnd != IntPtr.Zero && Win32.IsWindow(slave.Hwnd))
                        Win32.ShowWindow(slave.Hwnd, Win32.SW_MINIMIZE);
                }
            }
            return;
        }

        int tabStripBottom = (int)Math.Round(40 * uiScale);
        int omniboxBottom = (int)Math.Round(88 * uiScale);
        if (hasSurfaces && surfaces.HasMainWeb)
        {
            var vpTopPt = new Win32.POINT { X = surfaces.MainWebRect.Left, Y = surfaces.MainWebRect.Top };
            if (Win32.ScreenToClient(master.Hwnd, ref vpTopPt) && vpTopPt.Y > tabStripBottom + 20 && vpTopPt.Y <= (int)Math.Round(104 * uiScale))
                omniboxBottom = Math.Max(omniboxBottom, vpTopPt.Y);
        }
        int leftNavWidth = (int)Math.Round(116 * uiScale);
        int rightMenuWidth = Math.Min((int)Math.Round(210 * uiScale), Math.Max((int)Math.Round(76 * uiScale), mClient.Width - leftNavWidth - (int)Math.Round(180 * uiScale)));

        bool inTabStrip = clientPt.Y >= 0 && clientPt.Y <= tabStripBottom;
        bool inOmnibox = clientPt.Y > tabStripBottom && clientPt.Y <= omniboxBottom &&
                         clientPt.X >= leftNavWidth && clientPt.X <= (mClient.Width - rightMenuWidth);
        bool inRightToolbarIcons = clientPt.Y > tabStripBottom && clientPt.Y <= omniboxBottom &&
                                   clientPt.X > (mClient.Width - rightMenuWidth);
        bool hadSidePanelBeforeClick = surfaces.HasSidePanel;

        // Right-clicking Omnibox / Chrome Top UI opens the REAL native Chromium context menu on ALL Slaves simultaneously
        // at the exact matching cursor location (MoreLogin parity!), while also recording pre-menu Omnibox state for Paste reconciliation.
        if (msg is Win32.WM_RBUTTONDOWN or Win32.WM_RBUTTONUP)
        {
            if (inOmnibox)
            {
                _chromeUiMode = true;
                _omniboxFocused = true;
                _omniboxUsedIme = false;
                _sidePanelFocused = false;
                _surfaceFocusKnownSinceStart = true;
                _omniboxContextMenuOpen = true;
                _nativeContextMenuFromOmnibox = true;
            }
            if (msg == Win32.WM_RBUTTONUP)
            {
                _nativeContextMenuActive = true;
                if (inOmnibox)
                {
                    _ = Task.Run(async () =>
                    {
                        _omniboxPreContextMenuMasterUrl = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                        if (OmniboxAutomationHelper.TryGetOmniboxText(master.Hwnd, out string preTxt))
                            _omniboxPreContextMenuMasterText = preTxt;
                    });
                }
            }

            double masterOmniRatioX = 0.5;
            if (inOmnibox && OmniboxAutomationHelper.TryGetOmniboxClientRect(master.Hwnd, out var mOmniRc) && mOmniRc.Width > 10)
                masterOmniRatioX = Math.Clamp((clientPt.X - mOmniRc.Left) / (double)mOmniRc.Width, 0.08, 0.92);

            double relDipY = Math.Max(1.0, clientPt.Y) / uiScale;
            int capMasterW = mClient.Width;
            int capMasterX = clientPt.X;
            int capMsg = msg;
            uint capMouseData = hs.mouseData;

            DispatchToSlaves(isClickAction: false, slave =>
            {
                if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return Task.CompletedTask;
                if (!Win32.GetClientRect(slave.Hwnd, out var sClient) || sClient.Width <= 50) return Task.CompletedTask;
                double sDpi = Math.Max(1.0, Win32.GetDpiForWindow(slave.Hwnd) / 96.0);

                int tx;
                int ty = Math.Max(1, (int)Math.Round(relDipY * sDpi));
                if (inOmnibox && OmniboxAutomationHelper.TryGetOmniboxClientRect(slave.Hwnd, out var sOmniRc) && sOmniRc.Width > 10)
                {
                    tx = Math.Clamp(sOmniRc.Left + (int)Math.Round(masterOmniRatioX * sOmniRc.Width), sOmniRc.Left + 4, sOmniRc.Right - 4);
                    ty = Math.Clamp(sOmniRc.Top + sOmniRc.Height / 2, sOmniRc.Top + 2, sOmniRc.Bottom - 2);
                }
                else
                {
                    int sCapBtnW = (int)Math.Round(46 * sDpi) * 3;
                    int sLeftNav = (int)Math.Round(116 * sDpi);
                    int sRightMenu = Math.Min((int)Math.Round(210 * sDpi), Math.Max((int)Math.Round(76 * sDpi), sClient.Width - sLeftNav - (int)Math.Round(180 * sDpi)));
                    if (inTabStrip)
                    {
                        int maxSafeTabX = Math.Max(40, sClient.Width - sCapBtnW - 10);
                        int scaledX = (int)Math.Round((capMasterX / uiScale) * sDpi);
                        tx = scaledX <= maxSafeTabX
                            ? scaledX
                            : (int)Math.Round((capMasterX / (double)Math.Max(1, capMasterW - captionBtnsTotalW)) * maxSafeTabX);
                    }
                    else if (capMasterX < leftNavWidth)
                    {
                        tx = (int)Math.Round((capMasterX / uiScale) * sDpi);
                    }
                    else if (capMasterX > capMasterW - rightMenuWidth)
                    {
                        int distR = (int)Math.Round(((capMasterW - capMasterX) / uiScale) * sDpi);
                        tx = Math.Max(10, sClient.Width - distR);
                    }
                    else
                    {
                        double ratio = Math.Clamp((capMasterX - leftNavWidth) / Math.Max(1.0, capMasterW - leftNavWidth - rightMenuWidth), 0.15, 0.85);
                        tx = sLeftNav + (int)Math.Round(ratio * Math.Max(30.0, sClient.Width - sLeftNav - sRightMenu));
                    }
                }

                if (capMsg == Win32.WM_RBUTTONDOWN)
                {
                    Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 120, out _);
                    Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, 0x0002, 120, out _);
                }
                PostWin32ClientMouse(slave.Hwnd, capMsg, tx, ty, capMouseData);
                return Task.CompletedTask;
            });
            return;
        }

        bool enteringOmniboxFresh = false;
        bool omniTripleSelectAll = false;
        if (isButtonDown)
        {
            _chromeUiMode = true;
            _sidePanelFocused = false;
            _surfaceFocusKnownSinceStart = true;
            if (inOmnibox)
            {
                long nowOmni = Environment.TickCount64;
                uint dblMs = Math.Clamp(Win32.GetDoubleClickTime(), 250u, 800u);
                _omniboxClickStreak = (nowOmni - _lastOmniboxClickTick <= dblMs) ? Math.Min(3, _omniboxClickStreak + 1) : 1;
                _lastOmniboxClickTick = nowOmni;

                if (!_omniboxFocused || masterWasInactiveBeforeClick)
                {
                    enteringOmniboxFresh = true;
                    _pendingOmniboxFreshSelectAll = true;
                    _omniboxFocused = true;
                    _omniboxUsedIme = false;
                }
                else if (_omniboxClickStreak >= 3)
                {
                    omniTripleSelectAll = true;
                    _pendingOmniboxFreshSelectAll = true;
                }
            }
            else
            {
                _omniboxFocused = false;
                _omniboxUsedIme = false;
                _omniboxClickStreak = 0;
                _pendingOmniboxFreshSelectAll = false;
            }
        }
        else if (msg == Win32.WM_LBUTTONUP && inOmnibox && (_pendingOmniboxFreshSelectAll || _omniboxClickStreak >= 3))
        {
            omniTripleSelectAll = true;
            _pendingOmniboxFreshSelectAll = false;
        }

        int mWidth = mClient.Width;
        int capturedClientX = clientPt.X;
        int capturedClientY = Math.Max(1, clientPt.Y);

        int ComputeSlaveToolbarX(int sClientWidth)
        {
            if (inTabStrip)
            {
                int maxSafeTabX = Math.Max(40, sClientWidth - captionBtnsTotalW - 10);
                return capturedClientX <= maxSafeTabX
                    ? capturedClientX
                    : (int)Math.Round((capturedClientX / (double)Math.Max(1, mWidth - captionBtnsTotalW)) * maxSafeTabX);
            }
            if (capturedClientX < leftNavWidth)
                return capturedClientX;
            if (capturedClientX > mWidth - rightMenuWidth)
                return Math.Max(10, sClientWidth - (mWidth - capturedClientX));

            int sRightMenu = Math.Min((int)(210 * uiScale), Math.Max((int)(76 * uiScale), sClientWidth - leftNavWidth - (int)(180 * uiScale)));
            double masterOmniSpan = Math.Max(1.0, mWidth - leftNavWidth - rightMenuWidth);
            double slaveOmniSpan = Math.Max(30.0, sClientWidth - leftNavWidth - sRightMenu);
            double omniRatio = Math.Clamp((capturedClientX - leftNavWidth) / masterOmniSpan, 0.05, 0.95);
            return leftNavWidth + (int)Math.Round(omniRatio * slaveOmniSpan);
        }

        if (_config.EnableClickDelay && (isButtonDown || isButtonUp))
        {
            if (isButtonDown)
            {
                _pendingDelayedPress = new PendingDelayedPress(null, 0, 0, 0, 0, 0, 0, hs.pt, (enteringOmniboxFresh || omniTripleSelectAll) ? "omni_fresh" : "", 0, 1, 0);
                return;
            }
            bool wasFresh = _pendingDelayedPress?.Button == "omni_fresh" || enteringOmniboxFresh || omniTripleSelectAll;
            _pendingDelayedPress = null;

            DispatchToSlaves(isClickAction: true, async slave =>
            {
                if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
                if (!Win32.GetClientRect(slave.Hwnd, out var sClient) || sClient.Width <= 50) return;
                int targetX = ComputeSlaveToolbarX(sClient.Width);

                if (inOmnibox && wasFresh && msg == Win32.WM_LBUTTONUP)
                {
                    FocusAndSelectAllSlaveOmnibox(slave.Hwnd, activateWindow: false);
                    return;
                }

                if (!inOmnibox)
                {
                    if (wasFresh)
                        Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_INACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                    Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                    Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                }

                PostWin32ClientMouse(slave.Hwnd, PairDownMsg(msg), targetX, capturedClientY, 0);
                await Task.Delay(35);
                PostWin32ClientMouse(slave.Hwnd, msg, targetX, capturedClientY, 0);

                if (inTabStrip)
                {
                    await Task.Delay(120);
                    await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
                }
            });
            if (inRightToolbarIcons && msg == Win32.WM_LBUTTONUP)
                MonitorToolbarSidePanelToggle(master, hadSidePanelBeforeClick);
            return;
        }

        DispatchToSlaves(isClickAction: false, async slave =>
        {
            if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
            if (!Win32.GetClientRect(slave.Hwnd, out var sClient) || sClient.Width <= 50) return;
            int targetX = ComputeSlaveToolbarX(sClient.Width);

            if (inOmnibox && (enteringOmniboxFresh || omniTripleSelectAll))
            {
                if (msg == Win32.WM_LBUTTONUP)
                    FocusAndSelectAllSlaveOmnibox(slave.Hwnd, activateWindow: false);
                return;
            }

            if (isButtonDown && !inOmnibox)
            {
                Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
            }

            PostWin32ClientMouse(slave.Hwnd, msg, targetX, capturedClientY, hs.mouseData, _leftButtonDownInMaster);

            if (inTabStrip && msg == Win32.WM_LBUTTONUP)
            {
                await Task.Delay(120);
                await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
            }
        });

        if (inRightToolbarIcons && msg == Win32.WM_LBUTTONUP)
            MonitorToolbarSidePanelToggle(master, hadSidePanelBeforeClick);
    }

    private void MonitorToolbarSidePanelToggle(ProfileItem master, bool hadSidePanelBeforeClick)
    {
        _ = Task.Run(async () =>
        {
            await Task.Delay(210);
            if (!_isSyncing || _isPaused) return;
            bool hasNow = HasMasterSidePanelPhysicallyOpen(master);
            if (hadSidePanelBeforeClick && !hasNow)
            {
                _sidePanelFocused = false;
                _activeMasterSidePanelTarget = null;
                var syncedTargets = _getOrderedSlaves().Select(s => (s.DebugPort, s.Hwnd)).Append((master.DebugPort, master.Hwnd));
                _cdp.InvalidateAllMetrics(syncedTargets);
                DispatchToSlaves(isClickAction: false, slave => _cdp.CloseSlaveSidePanelAsync(slave.DebugPort, slave.Hwnd, slave.Pid));
            }
            else if (!hadSidePanelBeforeClick && hasNow)
            {
                var spTarget = await _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);
                if (spTarget != null)
                {
                    _activeMasterSidePanelTarget = spTarget;
                    _sidePanelFocused = true;
                    _chromeUiMode = false;
                    _omniboxFocused = false;
                    var syncedTargets = _getOrderedSlaves().Select(s => (s.DebugPort, s.Hwnd)).Append((master.DebugPort, master.Hwnd));
                    _cdp.InvalidateAllMetrics(syncedTargets);
                    DispatchToSlaves(isClickAction: false, slave =>
                        _cdp.WarmUpSlaveSidePanelAsync(master.DebugPort, slave.DebugPort, slave.Pid, slave.Hwnd, spTarget));
                }
            }
        });
    }

    private void HandleSidePanelMouseEvent(
        ProfileItem master,
        Win32.RECT spRect,
        double dpiScale,
        int msg,
        Win32.MSLLHOOKSTRUCT hs,
        bool isMove,
        bool isWheel,
        bool isHWheel,
        bool isButtonDown,
        bool isButtonUp,
        bool wasDraggingBeforeUp)
    {
        if (isButtonDown)
        {
            _sidePanelFocused = true;
            _chromeUiMode = false;
            _omniboxFocused = false;
            _omniboxUsedIme = false;
            _omniboxContextMenuOpen = false;
            _surfaceFocusKnownSinceStart = true;
        }

        var (spCssW, spCssH) = _cdp.GetCachedSidePanelViewportCssSize(master.DebugPort);
        double spScale = _cdp.GetEffectiveRenderScale(master.DebugPort, CdpSurfaceKind.SidePanel, spRect, master.Hwnd);
        double normX = Math.Clamp((hs.pt.X - spRect.Left) / (double)Math.Max(1, spRect.Width), 0.0, 1.0);
        double normY = Math.Clamp((hs.pt.Y - spRect.Top) / (double)Math.Max(1, spRect.Height), 0.0, 1.0);
        double masterCssX = (hs.pt.X - spRect.Left) / spScale;
        double masterCssY = (hs.pt.Y - spRect.Top) / spScale;
        double effCssW = spCssW > 30 ? spCssW : spRect.Width / spScale;
        double effCssH = spCssH > 30 ? spCssH : spRect.Height / spScale;
        int modifiers = CurrentCdpModifiers();

        Task<CdpTargetInfo?> spTargetTask = _cdp.TryGetCachedMasterSidePanelTarget(master.DebugPort, out var fastSp) && fastSp != null
            ? Task.FromResult<CdpTargetInfo?>(fastSp)
            : _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);

        if (isWheel)
        {
            short wheelDelta = unchecked((short)((hs.mouseData >> 16) & 0xFFFF));
            double cdpDeltaY = isHWheel ? 0 : Win32.WheelDeltaToCssPixels(wheelDelta, effCssH);
            double cdpDeltaX = isHWheel ? -Win32.WheelDeltaToCssPixels(wheelDelta, effCssH) : 0;
            DispatchToSlaves(isClickAction: false, async slave =>
            {
                var spTarget = await spTargetTask;
                if (spTarget != null)
                {
                    _activeMasterSidePanelTarget = spTarget;
                    await _cdp.DispatchSmartSidePanelMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, spTarget,
                        "mouseWheel", masterCssX, masterCssY, effCssW, effCssH, normX, normY, "none", 0, 0, modifiers, null, false, cdpDeltaX, cdpDeltaY);
                }
            });
            return;
        }

        if (msg is Win32.WM_RBUTTONDOWN or Win32.WM_RBUTTONUP)
        {
            if (msg == Win32.WM_RBUTTONUP)
            {
                _nativeContextMenuActive = true;
                _nativeContextMenuFromOmnibox = false;
                _omniboxContextMenuOpen = false;
            }
            int capMsg = msg;
            DispatchToSlaves(isClickAction: false, slave =>
            {
                SendNativeWebRightClick(slave, normX, normY, capMsg, isSidePanel: true);
                return Task.CompletedTask;
            });
            return;
        }

        var (cdpType, button, buttonsMask, clickCount) = MapCdpMouseAction(msg, hs.pt);

        if (_config.EnableClickDelay && (isButtonDown || isButtonUp))
        {
            if (isButtonDown)
            {
                double capX = masterCssX, capY = masterCssY;
                Task<MasterHitElement?> preSpHit = Task.Run(async () =>
                {
                    var st = await spTargetTask;
                    if (st == null) return null;
                    _activeMasterSidePanelTarget = st;
                    return await _cdp.ResolveMasterSidePanelHitElementAsync(master.DebugPort, st, capX, capY, isHover: false);
                });
                _pendingDelayedPress = new PendingDelayedPress(CdpSurfaceKind.SidePanel, masterCssX, masterCssY, effCssW, effCssH, normX, normY, hs.pt, button, buttonsMask, clickCount, modifiers, spTargetTask, preSpHit);
                return;
            }

            var press = _pendingDelayedPress;
            _pendingDelayedPress = null;
            bool matchedKind = press?.SurfaceKind == CdpSurfaceKind.SidePanel;
            double dCssX = matchedKind ? press!.MasterCssX : masterCssX;
            double dCssY = matchedKind ? press!.MasterCssY : masterCssY;
            double dCssW = matchedKind ? press!.MasterCssW : effCssW;
            double dCssH = matchedKind ? press!.MasterCssH : effCssH;
            double dNx = matchedKind ? press!.DownNormX : normX;
            double dNy = matchedKind ? press!.DownNormY : normY;
            string btn = press?.Button ?? MapReleaseButtonName(msg);
            int mask = press?.ButtonsMask ?? 1;
            int cc = press?.ClickCount ?? 1;
            int mods = press?.Modifiers ?? modifiers;

            Task<(CdpTargetInfo? Target, MasterHitElement? Hit)> sharedSpHit = Task.Run(async () =>
            {
                var st = (matchedKind && press?.PreTargetTask != null ? await press.PreTargetTask : null) ?? await spTargetTask;
                if (st == null) return ((CdpTargetInfo?)null, (MasterHitElement?)null);
                _activeMasterSidePanelTarget = st;
                var hit = (matchedKind && press?.PreHitTask != null ? await press.PreHitTask : null)
                       ?? await _cdp.ResolveMasterSidePanelHitElementAsync(master.DebugPort, st, dCssX, dCssY, isHover: false);
                return (st, hit);
            });

            DispatchToSlaves(isClickAction: true, async slave =>
            {
                var (st, hit) = await sharedSpHit;
                if (st == null) return;
                await _cdp.DispatchSmartSidePanelMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st,
                    "mousePressed", dCssX, dCssY, dCssW, dCssH, dNx, dNy, btn, mask, cc, mods, hit);
                await Task.Delay(Random.Shared.Next(32, 68));
                await _cdp.DispatchSmartSidePanelMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st,
                    "mouseReleased", masterCssX, masterCssY, effCssW, effCssH, normX, normY, btn, 0, cc, mods, null, isClickReleaseWithoutDrag: true);
            });
            return;
        }

        Task<(CdpTargetInfo? Target, MasterHitElement? Hit)> liveSpHit = Task.Run(async () =>
        {
            var st = await spTargetTask;
            if (st == null) return ((CdpTargetInfo?)null, (MasterHitElement?)null);
            _activeMasterSidePanelTarget = st;
            MasterHitElement? hit = null;
            if (isButtonDown || (isMove && buttonsMask == 0))
            {
                hit = await _cdp.ResolveMasterSidePanelHitElementAsync(master.DebugPort, st, masterCssX, masterCssY, isHover: isMove);
            }
            return (st, hit);
        });

        DispatchToSlaves(isClickAction: false, async slave =>
        {
            var (st, hit) = await liveSpHit;
            if (st == null) return;
            if (msg == Win32.WM_LBUTTONUP && wasDraggingBeforeUp)
            {
                await _cdp.DispatchSmartSidePanelMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st,
                    "mouseMoved", masterCssX, masterCssY, effCssW, effCssH, normX, normY, "left", 1, 0, modifiers);
            }
            await _cdp.DispatchSmartSidePanelMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st,
                cdpType, masterCssX, masterCssY, effCssW, effCssH, normX, normY, button, buttonsMask, clickCount, modifiers,
                hit, isClickReleaseWithoutDrag: isButtonUp && !wasDraggingBeforeUp);
        });
    }

    private void HandleSecondaryPopupMouseEvent(
        ProfileItem master,
        IntPtr masterPopupHwnd,
        int msg,
        Win32.MSLLHOOKSTRUCT hs,
        bool isMove,
        bool isWheel,
        bool isHWheel,
        bool isButtonDown,
        bool isButtonUp,
        bool wasDraggingBeforeUp)
    {
        if (!Win32.GetClientRect(masterPopupHwnd, out var rawPopClient) || rawPopClient.Width <= 15 || rawPopClient.Height <= 15)
            return;

        // ==================== NATIVE CHROME VIEWS POPUP (DIALOG / BUBBLE / CONTEXT MENU) ====================
        if (!WindowTracker.IsWebRenderedPopupWindow(masterPopupHwnd))
        {
            TransitionHoverSurface(ActiveHoverSurface.ChromeUi);
            _activeMasterMenuHwnd = masterPopupHwnd;
            _nativeContextMenuActive = true;

            var mOrigin = new Win32.POINT { X = 0, Y = 0 };
            if (!Win32.ClientToScreen(masterPopupHwnd, ref mOrigin)) return;
            double mNx = Math.Clamp((hs.pt.X - mOrigin.X) / (double)Math.Max(1, rawPopClient.Width), 0.01, 0.99);
            double mNy = Math.Clamp((hs.pt.Y - mOrigin.Y) / (double)Math.Max(1, rawPopClient.Height), 0.01, 0.99);

            // Match Z-order index so nested right-click submenus and stacked bubbles strictly follow Master!
            var masterMenus = FindOpenNativeMenus(master.Pid, master.Hwnd);
            int masterMenuIdx = masterMenus.IndexOf(masterPopupHwnd);
            if (masterMenuIdx < 0) masterMenuIdx = 0;

            int capMsg = msg;
            uint capData = hs.mouseData;
            bool leftDown = _leftButtonDownInMaster;

            // Hover / wheel events keep the synchronous relative-coordinate forwarding path (no UIA on hook thread).
            if (!isButtonDown && !isButtonUp)
            {
                DispatchToSlaves(isClickAction: false, slave =>
                {
                    var slaveMenus = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                    if (slaveMenus.Count == 0) return Task.CompletedTask;
                    IntPtr sMenuHwnd = slaveMenus[Math.Min(masterMenuIdx, slaveMenus.Count - 1)];
                    if (Win32.GetClientRect(sMenuHwnd, out var sMenuRc) && sMenuRc.Width > 10 && sMenuRc.Height > 10)
                    {
                        int tx = Math.Clamp((int)Math.Round(mNx * sMenuRc.Width), 1, sMenuRc.Width - 1);
                        int ty = Math.Clamp((int)Math.Round(mNy * sMenuRc.Height), 1, sMenuRc.Height - 1);
                        PostWin32ClientMouse(sMenuHwnd, capMsg, tx, ty, capData, leftDown);
                    }
                    return Task.CompletedTask;
                });
                return;
            }

            // Snapshot the clicked UIA control immediately on LBUTTONDOWN while Master's dialog/menu is guaranteed open.
            if (msg == Win32.WM_LBUTTONDOWN)
            {
                IntPtr capHwnd = masterPopupHwnd;
                Win32.POINT capPt = hs.pt;
                _pendingNativeDownHwnd = capHwnd;
                _pendingNativeDownIdx = masterMenuIdx;
                _pendingNativeDownHitTask = Task.Run(() => TryHitNativeControlAtPoint(capHwnd, capPt, mNx, mNy));
                return;
            }

            // Non-left clicks (right/middle) keep lightweight forwarding.
            if (msg != Win32.WM_LBUTTONUP)
            {
                if (msg == Win32.WM_RBUTTONUP)
                {
                    IntPtr capHwnd = masterPopupHwnd;
                    int capIdx = masterMenuIdx;
                    DispatchToSlaves(isClickAction: false, slave =>
                    {
                        var slaveMenus = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                        if (slaveMenus.Count == 0) return Task.CompletedTask;
                        IntPtr sMenuHwnd = slaveMenus[Math.Min(capIdx, slaveMenus.Count - 1)];
                        if (Win32.GetClientRect(sMenuHwnd, out var sMenuRc) && sMenuRc.Width > 10 && sMenuRc.Height > 10)
                        {
                            int tx = Math.Clamp((int)Math.Round(mNx * sMenuRc.Width), 1, sMenuRc.Width - 1);
                            int ty = Math.Clamp((int)Math.Round(mNy * sMenuRc.Height), 1, sMenuRc.Height - 1);
                            PostWin32ClientMouse(sMenuHwnd, Win32.WM_RBUTTONDOWN, tx, ty, capData, false);
                            PostWin32ClientMouse(sMenuHwnd, Win32.WM_RBUTTONUP, tx, ty, capData, false);
                        }
                        return Task.CompletedTask;
                    });
                }
                return;
            }

            // WM_LBUTTONUP: consume the snapshotted UIA hit (or probe immediately if UP arrived without DOWN).
            IntPtr upHwnd = masterPopupHwnd;
            int upIdx = masterMenuIdx;
            Win32.POINT upPt = hs.pt;
            Task<NativeControlHit?> hitTask = (_pendingNativeDownHitTask != null && _pendingNativeDownHwnd == upHwnd)
                ? _pendingNativeDownHitTask
                : Task.Run(() => TryHitNativeControlAtPoint(upHwnd, upPt, mNx, mNy));
            int hitIdx = (_pendingNativeDownHitTask != null && _pendingNativeDownHwnd == upHwnd)
                ? _pendingNativeDownIdx
                : upIdx;
            _pendingNativeDownHitTask = null;
            _pendingNativeDownHwnd = IntPtr.Zero;
            _pendingNativeDownIdx = 0;

            bool wasOmniMenu = _omniboxContextMenuOpen || _nativeContextMenuFromOmnibox;
            string? clipSnapshot = wasOmniMenu ? Win32.TryGetClipboardUnicodeText() : null;
            string? preUrlSnapshot = wasOmniMenu ? _omniboxPreContextMenuMasterUrl : null;
            string? preTextSnapshot = wasOmniMenu ? _omniboxPreContextMenuMasterText : null;
            double menuNy = 0.0;
            if (wasOmniMenu && Win32.GetWindowRect(masterPopupHwnd, out var menuWinRc) && menuWinRc.Height > 20)
                menuNy = Math.Clamp((hs.pt.Y - menuWinRc.Top) / (double)menuWinRc.Height, 0.0, 1.0);

            _ = Task.Run(async () =>
            {
                if (!_isSyncing || _isPaused) return;
                NativeControlHit? hit = null;
                try { hit = await hitTask; } catch { }

                if (hit is { IsDialogControl: true })
                {
                    DiagLog("master", "dialog-click", $"type={hit.ControlType.ProgrammaticName} name={QuoteOmni(hit.Name)} ord={hit.OrdinalAmongSameType} editLen={(hit.EditTextSnapshot?.Length ?? -1)} rel=({hit.RelX:F2},{hit.RelY:F2})");
                    DispatchToSlaves(isClickAction: false, async slave =>
                    {
                        var slaveDialogs = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                        if (slaveDialogs.Count == 0)
                        {
                            DiagLog(SlaveTag(slave.Hwnd), "dialog-click", "no slave native dialog open; skipped");
                            return;
                        }
                        IntPtr sDialogHwnd = slaveDialogs[Math.Min(hitIdx, slaveDialogs.Count - 1)];
                        bool ok = await TryInvokeSlaveNativeControlAsync(sDialogHwnd, hit);
                        DiagLog(SlaveTag(slave.Hwnd), "dialog-click", $"ok={ok} name={QuoteOmni(hit.Name)} type={hit.ControlType.ProgrammaticName}");
                    });

                    // Clean up tracking flags once Master's dialog closes — NEVER send ESC to Slave dialogs!
                    await Task.Delay(250);
                    if (!_isSyncing || _isPaused) return;
                    if (FindOpenNativeMenus(master.Pid, master.Hwnd).Count == 0)
                    {
                        _nativeContextMenuActive = false;
                        _nativeContextMenuFromOmnibox = false;
                        _omniboxContextMenuOpen = false;
                        _activeMasterMenuHwnd = IntPtr.Zero;
                    }
                    return;
                }

                // True native context menu (MenuItem) or fallback: click atomically by name (DOWN+UP on one thread, zero race).
                string? clickedItem = (hit != null && hit.ControlType == ControlType.MenuItem && !string.IsNullOrEmpty(hit.Name))
                    ? hit.Name
                    : TryGetMenuItemNameAtPoint(upHwnd, upPt);
                string? masterMenuText = null;
                if (TryReadNativeMenuItems(upHwnd, out var mItems))
                    masterMenuText = MenuItemsSummary(mItems);
                DiagLog("master", "menu-click", $"menu=[{masterMenuText ?? "<unreadable>"}] clicked-item={QuoteOmni(clickedItem)} rel=({mNx:F2},{mNy:F2})");
                if (string.IsNullOrEmpty(clickedItem))
                    DiagLog("master", "menu-click-no-name", "could not resolve clicked item by UIA; falling back to relative coordinates");

                DispatchToSlaves(isClickAction: false, slave =>
                {
                    var slaveMenus = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                    if (slaveMenus.Count == 0)
                    {
                        DiagLog(SlaveTag(slave.Hwnd), "menu-click", "no slave menu open; skipped");
                        return Task.CompletedTask;
                    }
                    IntPtr sMenuHwnd = slaveMenus[Math.Min(hitIdx, slaveMenus.Count - 1)];
                    if (!Win32.GetClientRect(sMenuHwnd, out var sMenuRc) || sMenuRc.Width <= 10 || sMenuRc.Height <= 10) return Task.CompletedTask;
                    int tx;
                    int ty;
                    bool byName = false;
                    if (!string.IsNullOrEmpty(clickedItem) && TryFindMenuItemCenter(sMenuHwnd, clickedItem, out int cx, out int cy))
                    {
                        tx = cx;
                        ty = cy;
                        byName = true;
                    }
                    else
                    {
                        tx = Math.Clamp((int)Math.Round(mNx * sMenuRc.Width), 1, sMenuRc.Width - 1);
                        ty = Math.Clamp((int)Math.Round(mNy * sMenuRc.Height), 1, sMenuRc.Height - 1);
                    }
                    bool isRealMenu = TryReadNativeMenuItems(sMenuHwnd, out var sItems) && sItems.Count > 0;
                    if (isRealMenu)
                        DiagLog(SlaveTag(slave.Hwnd), "menu-click", $"by-name={byName} item={QuoteOmni(clickedItem)} slave-menu=[{MenuItemsSummary(sItems)}] master-menu=[{masterMenuText ?? "<unreadable>"}]");
                    else
                        Win32.SendMessageTimeout(sMenuHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                    PostWin32ClientMouse(sMenuHwnd, Win32.WM_MOUSEMOVE, tx, ty, 0, false);
                    PostWin32ClientMouse(sMenuHwnd, Win32.WM_LBUTTONDOWN, tx, ty, capData, true);
                    PostWin32ClientMouse(sMenuHwnd, Win32.WM_LBUTTONUP, tx, ty, capData, false);
                    return Task.CompletedTask;
                });

                if (wasOmniMenu)
                {
                    _omniboxContextMenuOpen = false;
                    _nativeContextMenuFromOmnibox = false;
                    _pendingOmniboxPasteTask = HandleOmniboxContextMenuSelectionAsync(master, preUrlSnapshot, preTextSnapshot, clipSnapshot, menuNy);
                }

                await Task.Delay(400);
                if (!_isSyncing || _isPaused) return;
                if (FindOpenNativeMenus(master.Pid, master.Hwnd).Count == 0)
                {
                    bool shouldDismissSlaveMenus = wasOmniMenu || !string.IsNullOrEmpty(masterMenuText);
                    _nativeContextMenuActive = false;
                    _nativeContextMenuFromOmnibox = false;
                    _omniboxContextMenuOpen = false;
                    _activeMasterMenuHwnd = IntPtr.Zero;
                    if (shouldDismissSlaveMenus)
                        DismissSlaveNativeMenus();
                }
            });
            return;
        }

        // ==================== WEB-RENDERED EXTENSION POPUP / STANDALONE NOTIFICATION WINDOW ====================
        TransitionHoverSurface(ActiveHoverSurface.ExtensionPopup);

        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(masterPopupHwnd) / 96.0);
        bool preferBubble = string.IsNullOrWhiteSpace(Win32.GetWindowTitle(masterPopupHwnd));

        if (!preferBubble && Win32.GetWindowRect(masterPopupHwnd, out var popWinRc))
        {
            int ncHit = Win32.SendMessageTimeout(masterPopupHwnd, Win32.WM_NCHITTEST, IntPtr.Zero, Win32.MakeLParam(hs.pt.X, hs.pt.Y), Win32.SMTO_ABORTIFHUNG, 120, out IntPtr popupHitRes) != IntPtr.Zero ? popupHitRes.ToInt32() : 0;
            int capBtnW = (int)Math.Round(48 * dpiScale);
            int capH = (int)Math.Round(42 * dpiScale);
            bool inTopRightClose = hs.pt.Y >= popWinRc.Top && hs.pt.Y <= popWinRc.Top + capH && hs.pt.X >= popWinRc.Right - capBtnW;

            if (ncHit == Win32.HTCLOSE || inTopRightClose)
            {
                if (msg == Win32.WM_LBUTTONUP)
                {
                    _extensionPopupMode = false;
                    _activeMasterPopupHwnd = IntPtr.Zero;
                    _activeMasterPopupTarget = null;
                    foreach (var slave in _getOrderedSlaves())
                    {
                        IntPtr sPop = WindowTracker.FindTopSecondaryPopupWindow(slave.Pid, slave.Hwnd, preferUntitledBubble: false);
                        if (sPop != IntPtr.Zero)
                            Win32.PostMessage(sPop, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                    }
                }
                return;
            }
        }

        var (popCssW, popCssH) = _cdp.GetCachedPopupViewportCssSize(master.DebugPort, masterPopupHwnd);
        if (!WindowTracker.TryGetPopupViewportScreenRect(masterPopupHwnd, popCssW, popCssH, out var popVpRect))
            return;

        if (hs.pt.Y < popVpRect.Top)
            return;

        _extensionPopupMode = true;
        _activeMasterPopupHwnd = masterPopupHwnd;
        _activeMasterPopupPreferBubble = preferBubble;
        if (isButtonDown)
        {
            _chromeUiMode = false;
            _omniboxFocused = false;
            _omniboxUsedIme = false;
            _sidePanelFocused = false;
            _surfaceFocusKnownSinceStart = true;
        }

        double popScale = _cdp.GetEffectiveRenderScale(master.DebugPort, CdpSurfaceKind.ExtensionPopup, popVpRect, masterPopupHwnd);
        double normX = Math.Clamp((hs.pt.X - popVpRect.Left) / (double)Math.Max(1, popVpRect.Width), 0.0, 1.0);
        double normY = Math.Clamp((hs.pt.Y - popVpRect.Top) / (double)Math.Max(1, popVpRect.Height), 0.0, 1.0);
        double masterCssX = (hs.pt.X - popVpRect.Left) / popScale;
        double masterCssY = (hs.pt.Y - popVpRect.Top) / popScale;
        double effCssW = popCssW > 30 ? popCssW : popVpRect.Width / popScale;
        double effCssH = popCssH > 30 ? popCssH : popVpRect.Height / popScale;
        int modifiers = CurrentCdpModifiers();

        Task<CdpTargetInfo?> popupTargetTask = _cdp.TryGetCachedMasterPopupTarget(master.DebugPort, masterPopupHwnd, out var fastTarget) && fastTarget != null
            ? Task.FromResult<CdpTargetInfo?>(fastTarget)
            : _cdp.ResolveMasterPopupTargetAsync(master.DebugPort, master.Hwnd, masterPopupHwnd);

        if (isWheel)
        {
            short wheelDelta = unchecked((short)((hs.mouseData >> 16) & 0xFFFF));
            double cdpDeltaY = isHWheel ? 0 : Win32.WheelDeltaToCssPixels(wheelDelta, effCssH);
            double cdpDeltaX = isHWheel ? -Win32.WheelDeltaToCssPixels(wheelDelta, effCssH) : 0;
            DispatchToSlaves(isClickAction: false, async slave =>
            {
                var popTarget = await popupTargetTask;
                if (popTarget != null)
                {
                    _activeMasterPopupTarget = popTarget;
                    await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, popTarget, preferBubble,
                        "mouseWheel", masterCssX, masterCssY, effCssW, effCssH, normX, normY, "none", 0, 0, modifiers, null, false, cdpDeltaX, cdpDeltaY);
                }
            });
            return;
        }

        var (cdpType, button, buttonsMask, clickCount) = MapCdpMouseAction(msg, hs.pt);

        if (_config.EnableClickDelay && (isButtonDown || isButtonUp))
        {
            if (isButtonDown)
            {
                double capX = masterCssX, capY = masterCssY;
                Task<MasterHitElement?> prePopHit = Task.Run(async () =>
                {
                    var pt = await popupTargetTask;
                    if (pt == null) return null;
                    _activeMasterPopupTarget = pt;
                    return await _cdp.ResolveMasterPopupHitElementAsync(master.DebugPort, master.Hwnd, masterPopupHwnd, pt, capX, capY, isHover: false);
                });
                _pendingDelayedPress = new PendingDelayedPress(CdpSurfaceKind.ExtensionPopup, masterCssX, masterCssY, effCssW, effCssH, normX, normY, hs.pt, button, buttonsMask, clickCount, modifiers, popupTargetTask, prePopHit);
                return;
            }

            var press = _pendingDelayedPress;
            _pendingDelayedPress = null;
            bool matchedKind = press?.SurfaceKind == CdpSurfaceKind.ExtensionPopup;
            double dCssX = matchedKind ? press!.MasterCssX : masterCssX;
            double dCssY = matchedKind ? press!.MasterCssY : masterCssY;
            double dCssW = matchedKind ? press!.MasterCssW : effCssW;
            double dCssH = matchedKind ? press!.MasterCssH : effCssH;
            double dNx = matchedKind ? press!.DownNormX : normX;
            double dNy = matchedKind ? press!.DownNormY : normY;
            string btn = press?.Button ?? MapReleaseButtonName(msg);
            int mask = press?.ButtonsMask ?? 1;
            int cc = press?.ClickCount ?? 1;
            int mods = press?.Modifiers ?? modifiers;

            Task<(CdpTargetInfo? Target, MasterHitElement? Hit)> sharedPopupHit = Task.Run(async () =>
            {
                var pt = (matchedKind && press?.PreTargetTask != null ? await press.PreTargetTask : null) ?? await popupTargetTask;
                if (pt == null) return ((CdpTargetInfo?)null, (MasterHitElement?)null);
                _activeMasterPopupTarget = pt;
                var hit = (matchedKind && press?.PreHitTask != null ? await press.PreHitTask : null)
                       ?? await _cdp.ResolveMasterPopupHitElementAsync(master.DebugPort, master.Hwnd, masterPopupHwnd, pt, dCssX, dCssY, isHover: false);
                return (pt, hit);
            });

            DispatchToSlaves(isClickAction: true, async slave =>
            {
                var (pt, hit) = await sharedPopupHit;
                if (pt == null) return;
                await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                    "mousePressed", dCssX, dCssY, dCssW, dCssH, dNx, dNy, btn, mask, cc, mods, hit);
                await Task.Delay(Random.Shared.Next(32, 68));
                await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                    "mouseReleased", masterCssX, masterCssY, effCssW, effCssH, normX, normY, btn, 0, cc, mods, null, isClickReleaseWithoutDrag: true);
            });
            return;
        }

        Task<(CdpTargetInfo? Target, MasterHitElement? Hit)> livePopupHit = Task.Run(async () =>
        {
            var pt = await popupTargetTask;
            if (pt == null) return ((CdpTargetInfo?)null, (MasterHitElement?)null);
            _activeMasterPopupTarget = pt;
            MasterHitElement? hit = null;
            if (isButtonDown || (isMove && buttonsMask == 0))
            {
                hit = await _cdp.ResolveMasterPopupHitElementAsync(master.DebugPort, master.Hwnd, masterPopupHwnd, pt, masterCssX, masterCssY, isHover: isMove);
            }
            return (pt, hit);
        });

        DispatchToSlaves(isClickAction: false, async slave =>
        {
            var (pt, hit) = await livePopupHit;
            if (pt == null) return;
            if (msg == Win32.WM_LBUTTONUP && wasDraggingBeforeUp)
            {
                await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                    "mouseMoved", masterCssX, masterCssY, effCssW, effCssH, normX, normY, "left", 1, 0, modifiers);
            }
            await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                cdpType, masterCssX, masterCssY, effCssW, effCssH, normX, normY, button, buttonsMask, clickCount, modifiers,
                hit, isClickReleaseWithoutDrag: isButtonUp && !wasDraggingBeforeUp);
        });
    }

    private async Task HandleOmniboxContextMenuSelectionAsync(
        ProfileItem master,
        string? preMenuMasterUrl,
        string? preMenuMasterText,
        string? clipBeforeClick,
        double menuRelativeY)
    {
        try
        {
            DiagLog("master", "menu-select-begin", $"pre-url={QuoteOmni(preMenuMasterUrl)} pre-text={QuoteOmni(preMenuMasterText)} clip={QuoteOmni(clipBeforeClick)} menu-rel-y={menuRelativeY:F2}");
            await Task.Delay(170);
            if (!_isSyncing || _isPaused) return;

            string? urlCheck1 = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
            bool navigated = !string.IsNullOrWhiteSpace(urlCheck1) &&
                             !string.Equals(urlCheck1, preMenuMasterUrl, StringComparison.Ordinal);

            if (!navigated)
            {
                await Task.Delay(180);
                urlCheck1 = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                navigated = !string.IsNullOrWhiteSpace(urlCheck1) &&
                            !string.Equals(urlCheck1, preMenuMasterUrl, StringComparison.Ordinal);
            }

            if (navigated && !string.IsNullOrWhiteSpace(urlCheck1))
            {
                // User clicked "粘贴并转到 / 粘贴并搜索"! Reconcile any Slave whose own menu click lost OpenClipboard contention.
                _chromeUiMode = false;
                _omniboxFocused = false;
                string navUrl = urlCheck1;
                DiagLog("master", "menu-select-navigated", $"master-url={QuoteOmni(navUrl)}");
                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    string? sUrl = await _cdp.GetActiveTabUrlAsync(slave.DebugPort, slave.Hwnd);
                    DiagLog(SlaveTag(slave.Hwnd), "menu-select-navigate", $"slave-url={QuoteOmni(sUrl)} target={QuoteOmni(navUrl)} equal={string.Equals(sUrl, navUrl, StringComparison.Ordinal)}");
                    if (!string.Equals(sUrl, navUrl, StringComparison.Ordinal))
                    {
                        await _cdp.OpenUrlAsync(slave.DebugPort, navUrl, inNewTab: false, slave.Hwnd);
                        await Task.Delay(220);
                        await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
                    }
                });
                return;
            }

            // Reconcile Master's live Omnibox text (e.g. if user clicked "粘贴" and some Slaves lost Windows OpenClipboard lock!)
            if (OmniboxAutomationHelper.TryGetOmniboxText(master.Hwnd, out string afterText) &&
                !string.Equals(afterText, preMenuMasterText, StringComparison.Ordinal))
            {
                string targetText = afterText;
                DiagLog("master", "menu-select-text-changed", $"pre={QuoteOmni(preMenuMasterText)} after={QuoteOmni(afterText)}");
                _chromeUiMode = true;
                _omniboxFocused = true;
                _omniboxNeedsUrlReconcile = !string.IsNullOrWhiteSpace(targetText);
                _omniboxUsedNavKeySincePaste = false;
                _lastOmniboxPastedText = targetText;
                bool clipMatches = string.Equals(SanitizeOmniboxPasteText(clipBeforeClick), targetText, StringComparison.Ordinal);
                DispatchToSlaves(isClickAction: false, async slave =>
                {
                    OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string sCur);
                    DiagLog(SlaveTag(slave.Hwnd), "menu-select-text", $"slave-text={QuoteOmni(sCur)} target={QuoteOmni(targetText)} equal={string.Equals(sCur, targetText, StringComparison.Ordinal)}");
                    if (!string.Equals(sCur, targetText, StringComparison.Ordinal))
                    {
                        await PasteTextIntoSlaveOmniboxAsync(slave.Hwnd, targetText, clipboardMatchesText: clipMatches);
                    }
                });
                return;
            }

            // Fallback when UIA could not read Master Omnibox
            string? clipAfterClick = Win32.TryGetClipboardUnicodeText();
            if (!string.IsNullOrEmpty(clipBeforeClick) &&
                string.Equals(clipBeforeClick, clipAfterClick, StringComparison.Ordinal) &&
                menuRelativeY is >= 0.24 and <= 0.72)
            {
                string sanitized = SanitizeOmniboxPasteText(clipBeforeClick);
                if (!string.IsNullOrEmpty(sanitized))
                {
                    _chromeUiMode = true;
                    _omniboxFocused = true;
                    _omniboxNeedsUrlReconcile = true;
                    _omniboxUsedNavKeySincePaste = false;
                    _lastOmniboxPastedText = sanitized;
                    DispatchToSlaves(isClickAction: false, async slave =>
                    {
                        await PasteTextIntoSlaveOmniboxAsync(slave.Hwnd, sanitized, clipboardMatchesText: true);
                    });
                }
            }
        }
        catch { }
    }

    /// <summary>
    /// O11: reads a native Chromium menu (TYPE_MENU popup) via UIA: the visible menu
    /// items in order, with names, enabled state and screen bounds. Chromium builds
    /// this menu per window from that window's own Omnibox text / selection /
    /// clipboard, so two windows can legitimately show different items; comparing the
    /// lists is the only way to prove the menus are identical instead of assuming it
    /// from the click position. Must only be called off the hook threads (the
    /// per-slave channel tasks, or a Task.Run) -- never synchronously from
    /// WH_KEYBOARD_LL / WH_MOUSE_LL.
    /// </summary>
    private static bool TryReadNativeMenuItems(IntPtr menuHwnd, out List<(string Name, bool Enabled, Rect Bounds)> items)
    {
        items = new List<(string, bool, Rect)>();
        if (menuHwnd == IntPtr.Zero || !Win32.IsWindow(menuHwnd)) return false;
        try
        {
            var root = AutomationElement.FromHandle(menuHwnd);
            if (root == null) return false;
            var found = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
            foreach (AutomationElement el in found)
            {
                try
                {
                    string name = el.Current.Name ?? string.Empty;
                    if (string.IsNullOrWhiteSpace(name)) continue;
                    items.Add((name, el.Current.IsEnabled, el.Current.BoundingRectangle));
                }
                catch { }
            }
            return items.Count > 0;
        }
        catch { return false; }
    }

    private static string MenuItemsSummary(List<(string Name, bool Enabled, Rect Bounds)> items)
        => string.Join(" | ", items.Select(i => (i.Enabled ? "" : "[disabled]") + i.Name));

    private static bool TryFindMenuItemCenter(IntPtr menuHwnd, string name, out int clientX, out int clientY)
    {
        clientX = 0;
        clientY = 0;
        if (!TryReadNativeMenuItems(menuHwnd, out var items)) return false;
        foreach (var it in items)
        {
            if (!string.Equals(it.Name, name, StringComparison.Ordinal)) continue;
            if (it.Bounds.IsEmpty) return false;
            var pt = new Win32.POINT { X = (int)Math.Round(it.Bounds.Left + it.Bounds.Width / 2), Y = (int)Math.Round(it.Bounds.Top + it.Bounds.Height / 2) };
            if (!Win32.ScreenToClient(menuHwnd, ref pt)) return false;
            clientX = pt.X;
            clientY = pt.Y;
            return true;
        }
        return false;
    }

    private static string? TryGetMenuItemNameAtPoint(IntPtr menuHwnd, Win32.POINT screenPt)
    {
        if (!TryReadNativeMenuItems(menuHwnd, out var items)) return null;
        foreach (var it in items)
        {
            if (!it.Bounds.IsEmpty && screenPt.X >= it.Bounds.Left && screenPt.X <= it.Bounds.Right &&
                screenPt.Y >= it.Bounds.Top && screenPt.Y <= it.Bounds.Bottom)
                return it.Name;
        }
        return null;
    }

    private sealed record NativeControlHit(
        bool IsDialogControl,
        ControlType ControlType,
        string Name,
        string AutomationId,
        int OrdinalAmongSameType,
        double RelX,
        double RelY,
        string? EditTextSnapshot);

    private static readonly ControlType[] InteractiveDialogControlTypes =
    [
        ControlType.Button,
        ControlType.CheckBox,
        ControlType.RadioButton,
        ControlType.Hyperlink,
        ControlType.TabItem,
        ControlType.Edit,
        ControlType.MenuItem,
    ];

    private static bool IsDialogControlType(ControlType ct) =>
        ct == ControlType.Button ||
        ct == ControlType.CheckBox ||
        ct == ControlType.RadioButton ||
        ct == ControlType.Hyperlink ||
        ct == ControlType.TabItem ||
        ct == ControlType.Edit;

    private static string? TryReadDialogEditText(AutomationElement root)
    {
        try
        {
            var edit = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
            if (edit != null && edit.TryGetCurrentPattern(ValuePattern.Pattern, out object vpObj) && vpObj is ValuePattern vp)
                return vp.Current.Value ?? string.Empty;
        }
        catch { }
        return null;
    }

    private static void TryWriteDialogEditText(AutomationElement root, string text)
    {
        try
        {
            var edit = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
            if (edit != null && edit.TryGetCurrentPattern(ValuePattern.Pattern, out object vpObj) && vpObj is ValuePattern vp && !vp.Current.IsReadOnly)
                vp.SetValue(text);
        }
        catch { }
    }

    private static int ComputeOrdinalAmongSameType(AutomationElement root, AutomationElement target, ControlType ct)
    {
        try
        {
            var all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
            for (int i = 0; i < all.Count; i++)
            {
                if (Automation.Compare(all[i], target))
                    return i;
            }
        }
        catch { }
        return -1;
    }

    private static NativeControlHit? TryHitNativeControlAtPoint(IntPtr popupHwnd, Win32.POINT screenPt, double relX, double relY)
    {
        if (popupHwnd == IntPtr.Zero || !Win32.IsWindow(popupHwnd)) return null;
        try
        {
            var root = AutomationElement.FromHandle(popupHwnd);
            if (root == null) return null;

            AutomationElement? matched = null;
            ControlType? matchedType = null;

            // 1. Fast path: FromPoint + walk up to nearest interactive ancestor inside this popup HWND.
            try
            {
                var el = AutomationElement.FromPoint(new System.Windows.Point(screenPt.X, screenPt.Y));
                var walker = TreeWalker.ControlViewWalker;
                for (int depth = 0; el != null && depth < 12; depth++)
                {
                    if (Automation.Compare(el, root)) break;
                    var ct = el.Current.ControlType;
                    if (Array.IndexOf(InteractiveDialogControlTypes, ct) >= 0)
                    {
                        matched = el;
                        matchedType = ct;
                        break;
                    }
                    el = walker.GetParent(el);
                }
            }
            catch { }

            // 2. Fallback: scan interactive descendants inside popupHwnd whose bounding rect contains screenPt.
            if (matched == null)
            {
                double bestArea = double.MaxValue;
                foreach (var ct in InteractiveDialogControlTypes)
                {
                    try
                    {
                        var found = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
                        foreach (AutomationElement cand in found)
                        {
                            try
                            {
                                var rc = cand.Current.BoundingRectangle;
                                if (rc.IsEmpty) continue;
                                if (screenPt.X >= rc.Left - 4 && screenPt.X <= rc.Right + 4 &&
                                    screenPt.Y >= rc.Top - 4 && screenPt.Y <= rc.Bottom + 4)
                                {
                                    double area = rc.Width * rc.Height;
                                    if (area < bestArea)
                                    {
                                        bestArea = area;
                                        matched = cand;
                                        matchedType = ct;
                                    }
                                }
                            }
                            catch { }
                        }
                    }
                    catch { }
                }
            }

            if (matched == null || matchedType == null) return null;
            string name = string.Empty;
            string automationId = string.Empty;
            try { name = matched.Current.Name ?? string.Empty; } catch { }
            try { automationId = matched.Current.AutomationId ?? string.Empty; } catch { }
            bool isDialogCtrl = IsDialogControlType(matchedType);
            int ord = ComputeOrdinalAmongSameType(root, matched, matchedType);
            string? editSnap = isDialogCtrl ? TryReadDialogEditText(root) : null;
            return new NativeControlHit(isDialogCtrl, matchedType, name, automationId, ord, relX, relY, editSnap);
        }
        catch { return null; }
    }

    private static async Task<bool> TryInvokeSlaveNativeControlAsync(IntPtr slaveDialogHwnd, NativeControlHit hit)
    {
        if (slaveDialogHwnd == IntPtr.Zero || !Win32.IsWindow(slaveDialogHwnd)) return false;
        try
        {
            var root = AutomationElement.FromHandle(slaveDialogHwnd);
            if (root != null)
            {
                if (hit.EditTextSnapshot != null)
                    TryWriteDialogEditText(root, hit.EditTextSnapshot);

                AutomationElement? target = null;
                var candidates = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, hit.ControlType));

                if (!string.IsNullOrEmpty(hit.Name))
                {
                    foreach (AutomationElement cand in candidates)
                    {
                        try
                        {
                            if (string.Equals(cand.Current.Name, hit.Name, StringComparison.Ordinal))
                            {
                                target = cand;
                                break;
                            }
                        }
                        catch { }
                    }
                    if (target == null)
                    {
                        string trimmedHitName = hit.Name.Trim();
                        foreach (AutomationElement cand in candidates)
                        {
                            try
                            {
                                if (string.Equals((cand.Current.Name ?? string.Empty).Trim(), trimmedHitName, StringComparison.OrdinalIgnoreCase))
                                {
                                    target = cand;
                                    break;
                                }
                            }
                            catch { }
                        }
                    }
                }
                if (target == null && !string.IsNullOrEmpty(hit.AutomationId))
                {
                    foreach (AutomationElement cand in candidates)
                    {
                        try
                        {
                            if (string.Equals(cand.Current.AutomationId, hit.AutomationId, StringComparison.Ordinal))
                            {
                                target = cand;
                                break;
                            }
                        }
                        catch { }
                    }
                }
                if (target == null && hit.OrdinalAmongSameType >= 0 && hit.OrdinalAmongSameType < candidates.Count)
                {
                    target = candidates[hit.OrdinalAmongSameType];
                }

                if (target != null)
                {
                    // Prefer background UIA patterns — zero focus steal and works even when Slave dialog is inactive.
                    if (hit.ControlType == ControlType.CheckBox)
                    {
                        if (target.TryGetCurrentPattern(TogglePattern.Pattern, out object tpObj) && tpObj is TogglePattern tp)
                        {
                            tp.Toggle();
                            return true;
                        }
                    }
                    else if (hit.ControlType == ControlType.RadioButton || hit.ControlType == ControlType.TabItem)
                    {
                        if (target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out object spObj) && spObj is SelectionItemPattern sp)
                        {
                            sp.Select();
                            return true;
                        }
                    }
                    if (hit.ControlType != ControlType.Edit &&
                        target.TryGetCurrentPattern(InvokePattern.Pattern, out object ipObj) && ipObj is InvokePattern ip)
                    {
                        ip.Invoke();
                        if (hit.ControlType != ControlType.Button)
                            return true;

                        await Task.Delay(50);
                        if (!Win32.IsWindow(slaveDialogHwnd) || !Win32.IsWindowVisible(slaveDialogHwnd))
                            return true;

                        bool buttonStillPresent = false;
                        try
                        {
                            var rcCheck = target.Current.BoundingRectangle;
                            if (!rcCheck.IsEmpty && rcCheck.Width > 0 && rcCheck.Height > 0)
                                buttonStillPresent = true;
                        }
                        catch (ElementNotAvailableException)
                        {
                            return true;
                        }
                        catch { }

                        if (!buttonStillPresent)
                            return true;
                    }
                    if (hit.ControlType == ControlType.Edit)
                    {
                        try { target.SetFocus(); } catch { }
                        return true;
                    }

                    // Pattern unavailable or dropped by inactive-widget guard — fallback to activated atomic client click at UIA control center.
                    var rc = target.Current.BoundingRectangle;
                    if (!rc.IsEmpty)
                    {
                        var pt = new Win32.POINT { X = (int)Math.Round(rc.Left + rc.Width / 2), Y = (int)Math.Round(rc.Top + rc.Height / 2) };
                        if (Win32.ScreenToClient(slaveDialogHwnd, ref pt))
                        {
                            Win32.SendMessageTimeout(slaveDialogHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
                            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_MOUSEMOVE, pt.X, pt.Y, 0, false);
                            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_LBUTTONDOWN, pt.X, pt.Y, 0, true);
                            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_LBUTTONUP, pt.X, pt.Y, 0, false);
                            return true;
                        }
                    }
                }
            }
        }
        catch { }

        // Final fallback: activated relative coordinate atomic click.
        if (Win32.GetClientRect(slaveDialogHwnd, out var sRc) && sRc.Width > 10 && sRc.Height > 10)
        {
            int tx = Math.Clamp((int)Math.Round(hit.RelX * sRc.Width), 1, sRc.Width - 1);
            int ty = Math.Clamp((int)Math.Round(hit.RelY * sRc.Height), 1, sRc.Height - 1);
            Win32.SendMessageTimeout(slaveDialogHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 150, out _);
            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_MOUSEMOVE, tx, ty, 0, false);
            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_LBUTTONDOWN, tx, ty, 0, true);
            PostWin32ClientMouse(slaveDialogHwnd, Win32.WM_LBUTTONUP, tx, ty, 0, false);
            return true;
        }
        return false;
    }

    private static readonly string[] NativeDialogAcceptLabels =
    [
        "确定", "确认", "允许", "始终允许", "本次允许", "保存", "继续", "是", "好的", "打开", "安装", "添加",
        "OK", "Ok", "Confirm", "Allow", "Save", "Continue", "Yes", "Open", "Add", "Accept",
    ];

    private static readonly string[] NativeDialogCancelLabels =
    [
        "取消", "阻止", "拒绝", "不允许", "关闭", "否", "以后再说", "不保存", "暂不",
        "Cancel", "Block", "Deny", "Close", "No", "Never", "Dismiss", "Don't save",
    ];

    private static bool TryInvokeDialogActionButton(IntPtr slaveDialogHwnd, bool accept, string? editTextSnapshot)
    {
        if (slaveDialogHwnd == IntPtr.Zero || !Win32.IsWindow(slaveDialogHwnd)) return false;
        try
        {
            var root = AutomationElement.FromHandle(slaveDialogHwnd);
            if (root != null)
            {
                if (accept && editTextSnapshot != null)
                    TryWriteDialogEditText(root, editTextSnapshot);

                var buttons = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                var labels = accept ? NativeDialogAcceptLabels : NativeDialogCancelLabels;
                AutomationElement? chosen = null;
                foreach (var label in labels)
                {
                    foreach (AutomationElement btn in buttons)
                    {
                        try
                        {
                            if (!btn.Current.IsEnabled) continue;
                            if (string.Equals((btn.Current.Name ?? string.Empty).Trim(), label, StringComparison.OrdinalIgnoreCase))
                            {
                                chosen = btn;
                                break;
                            }
                        }
                        catch { }
                    }
                    if (chosen != null) break;
                }
                if (chosen != null && chosen.TryGetCurrentPattern(InvokePattern.Pattern, out object ipObj) && ipObj is InvokePattern ip)
                {
                    ip.Invoke();
                    return true;
                }
            }
        }
        catch { }

        // Fallback: post VK_RETURN / VK_ESCAPE directly to the Slave dialog HWND.
        uint vk = accept ? 0x0Du : 0x1Bu;
        uint scan = Win32.MapVirtualKey(vk, 0);
        Win32.SendMessageTimeout(slaveDialogHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, Win32.SMTO_ABORTIFHUNG, 120, out _);
        Win32.PostMessage(slaveDialogHwnd, Win32.WM_KEYDOWN, (IntPtr)vk, Win32.BuildKeyLParam(scan, keyUp: false));
        Win32.PostMessage(slaveDialogHwnd, Win32.WM_KEYUP, (IntPtr)vk, Win32.BuildKeyLParam(scan, keyUp: true));
        return true;
    }

    private void ScheduleNativeDialogEditSync(IntPtr masterDialogHwnd, int dialogIdx)
    {
        int gen = Interlocked.Increment(ref _nativeDialogEditSyncGen);
        _ = Task.Run(async () =>
        {
            await Task.Delay(50);
            if (!_isSyncing || _isPaused) return;
            if (Volatile.Read(ref _nativeDialogEditSyncGen) != gen) return;
            if (masterDialogHwnd == IntPtr.Zero || !Win32.IsWindow(masterDialogHwnd)) return;
            string? text = null;
            try
            {
                var root = AutomationElement.FromHandle(masterDialogHwnd);
                if (root != null) text = TryReadDialogEditText(root);
            }
            catch { }
            if (text == null) return;
            string capText = text;
            DispatchToSlaves(isClickAction: false, slave =>
            {
                var slaveDialogs = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                if (slaveDialogs.Count == 0) return Task.CompletedTask;
                IntPtr sDialogHwnd = slaveDialogs[Math.Min(dialogIdx, slaveDialogs.Count - 1)];
                try
                {
                    var sRoot = AutomationElement.FromHandle(sDialogHwnd);
                    if (sRoot != null) TryWriteDialogEditText(sRoot, capText);
                }
                catch { }
                return Task.CompletedTask;
            });
        });
    }

    private static List<IntPtr> FindOpenNativeMenus(uint pid, IntPtr mainHwnd)
    {
        var all = WindowTracker.FindSecondaryPopupWindows(pid, mainHwnd, requireRenderWidget: false);
        var menus = new List<IntPtr>(all.Count);
        var seen = new HashSet<IntPtr>();
        foreach (var h in all)
        {
            if (!WindowTracker.IsWebRenderedPopupWindow(h) && seen.Add(h))
                menus.Add(h);
        }
        if (mainHwnd != IntPtr.Zero && Win32.IsWindow(mainHwnd))
        {
            Win32.EnumChildWindows(mainHwnd, (child, _) =>
            {
                if (!Win32.IsWindowVisible(child)) return true;
                string cls = Win32.GetWindowClass(child);
                if (cls is not ("Chrome_WidgetWin_1" or "Chrome_WidgetWin_2")) return true;
                if (Win32.GetWindowRect(child, out var rc) && rc.Width >= 40 && rc.Height >= 40 &&
                    !WindowTracker.IsWebRenderedPopupWindow(child) && seen.Add(child))
                {
                    menus.Add(child);
                }
                return true;
            }, IntPtr.Zero);
        }
        return menus;
    }

    private void DismissSlaveNativeMenus()
    {
        var slaves = _getOrderedSlaves();
        foreach (var slave in slaves)
        {
            if (!slave.IsRunning || slave.Hwnd == IntPtr.Zero) continue;
            var menus = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
            foreach (var m in menus)
            {
                Win32.PostMessage(m, Win32.WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                uint escScan = Win32.MapVirtualKey(0x1B, 0);
                Win32.PostMessage(m, Win32.WM_KEYDOWN, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, keyUp: false));
                Win32.PostMessage(m, Win32.WM_KEYUP, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, keyUp: true));
            }
        }
    }

    private static void SendNativeWebRightClick(ProfileItem slave, double normX, double normY, int msg, bool isSidePanel)
    {
        if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
        IntPtr sRwh = slave.RenderHwnd;
        if (!WindowTracker.TryGetMainWindowSurfaces(slave.Hwnd, slave.Pid, ref sRwh, 0, out var sSurf))
            return;

        IntPtr targetHwnd = IntPtr.Zero;
        if (isSidePanel)
        {
            if (!sSurf.HasSidePanel) return;
            Win32.EnumChildWindows(slave.Hwnd, (child, _) =>
            {
                if (!Win32.IsWindowVisible(child)) return true;
                if (!string.Equals(Win32.GetWindowClass(child), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                    return true;
                if (Win32.GetWindowRect(child, out var rc) &&
                    Math.Abs(rc.Left - sSurf.SidePanelRect.Left) <= 4 &&
                    Math.Abs(rc.Top - sSurf.SidePanelRect.Top) <= 4)
                {
                    targetHwnd = child;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }
        else
        {
            if (!sSurf.HasMainWeb) return;
            slave.RenderHwnd = sRwh;
            targetHwnd = sRwh;
        }

        if (targetHwnd == IntPtr.Zero || !Win32.IsWindow(targetHwnd)) return;
        if (!Win32.GetClientRect(targetHwnd, out var rcClient) || rcClient.Width <= 10 || rcClient.Height <= 10)
            return;

        int tx = Math.Clamp((int)Math.Round(normX * rcClient.Width), 1, rcClient.Width - 1);
        int ty = Math.Clamp((int)Math.Round(normY * rcClient.Height), 1, rcClient.Height - 1);

        if (msg == Win32.WM_RBUTTONDOWN)
        {
            Win32.SendMessageTimeout(slave.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 120, out _);
        }
        PostWin32ClientMouse(targetHwnd, msg, tx, ty, 0);
    }

    private void DispatchDelayedPopupReleaseAfterClose(PendingDelayedPress press, bool preferBubble)
    {
        if (press.PreTargetTask == null) return;
        DispatchToSlaves(isClickAction: true, async slave =>
        {
            var pt = await press.PreTargetTask;
            if (pt == null) return;
            var hit = press.PreHitTask != null ? await press.PreHitTask : null;
            await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                "mousePressed", press.MasterCssX, press.MasterCssY, press.MasterCssW, press.MasterCssH,
                press.DownNormX, press.DownNormY, press.Button, press.ButtonsMask, press.ClickCount, press.Modifiers, hit);
            await Task.Delay(Random.Shared.Next(32, 68));
            await _cdp.DispatchSmartPopupMouseAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble,
                "mouseReleased", press.MasterCssX, press.MasterCssY, press.MasterCssW, press.MasterCssH,
                press.DownNormX, press.DownNormY, press.Button, 0, press.ClickCount, press.Modifiers, null, isClickReleaseWithoutDrag: true);
        });
    }

    private static string SanitizeOmniboxPasteText(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) return string.Empty;
        return raw.Replace("\r\n", " ").Replace('\r', ' ').Replace('\n', ' ').Trim();
    }

    // ==================== O11 DIAGNOSTIC LOG + EXACT-MATCH STATE ALIGNMENT ====================
    // All diagnostic output goes through the existing _log channel (in the audit it
    // lands in audit_<round>.log as "[SYNC] [DIAG ...]"; in production it lands in
    // the sync log). Never Console.WriteLine: the audit verdict comes from the report
    // file, and a stray console write is invisible there.
    // Every line carries a millisecond timestamp, a slave tag and an event name, so a
    // ';'/'=' corruption can be pinned to the exact step that produced it.
    // O12: file sink for DiagLog. Every line is also appended to a per-day file
    // under AppContext.BaseDirectory (the sync engine exe directory) through a
    // static background writer task, so no calling thread -- especially never a
    // hook thread -- ever blocks on file I/O. The writer is lazily started once
    // per process and drains the queue in order; the file name rolls over at
    // midnight because it is computed per batch. A failed append (locked file,
    // full disk) drops that batch rather than taking down the sync service.
    private static readonly ConcurrentQueue<string> _diagFileQueue = new();
    private static readonly bool _diagFileEnabled =
        string.Equals(Environment.GetEnvironmentVariable("MLIONIX_SYNC_DIAG"), "1", StringComparison.Ordinal);
    private const int MaxDiagQueueLines = 2000;
    private const long MaxDiagFileBytesPerDay = 20L * 1024 * 1024;
    private static int _diagFileWriterStarted;

    private static void CleanupOldDiagLogs()
    {
        try
        {
            var cutoff = DateTime.UtcNow.AddDays(-3);
            foreach (var file in Directory.EnumerateFiles(AppContext.BaseDirectory, "sync-diag-*.log"))
            {
                try
                {
                    if (File.GetLastWriteTimeUtc(file) < cutoff)
                        File.Delete(file);
                }
                catch { }
            }
        }
        catch { }
    }

    private static void EnqueueDiagFileLine(string line)
    {
        if (!_diagFileEnabled) return;
        if (_diagFileQueue.Count >= MaxDiagQueueLines) return;
        try
        {
            _diagFileQueue.Enqueue(line);
            if (Interlocked.CompareExchange(ref _diagFileWriterStarted, 1, 0) == 0)
                _ = Task.Run(DiagFileWriterLoopAsync);
        }
        catch { }
    }

    private static async Task DiagFileWriterLoopAsync()
    {
        CleanupOldDiagLogs();
        var batch = new List<string>(200);
        while (true)
        {
            try
            {
                batch.Clear();
                while (batch.Count < 200 && _diagFileQueue.TryDequeue(out string? line))
                    batch.Add(line);
                if (batch.Count > 0)
                {
                    string path = Path.Combine(AppContext.BaseDirectory, "sync-diag-" + DateTime.Now.ToString("yyyyMMdd") + ".log");
                    var info = new FileInfo(path);
                    if (!info.Exists || info.Length < MaxDiagFileBytesPerDay)
                        File.AppendAllLines(path, batch);
                }
                await Task.Delay(batch.Count > 0 ? 50 : 200).ConfigureAwait(false);
            }
            catch
            {
                try { await Task.Delay(500).ConfigureAwait(false); } catch { }
            }
        }
    }

    private void DiagLog(string slaveTag, string evt, string detail)
    {
        string line;
        try { line = $"[DIAG {DateTime.Now:HH:mm:ss.fff} slave={slaveTag} {evt}] {detail}"; }
        catch { return; }
        EnqueueDiagFileLine(line);
    }

    private string SlaveTag(IntPtr hwnd)
    {
        try
        {
            foreach (var s in _getOrderedSlaves())
                if (s.Hwnd == hwnd) return s.ProfileId + "#" + s.SerialNumber;
        }
        catch { }
        return "hwnd=0x" + hwnd.ToInt64().ToString("X");
    }

    private static string QuoteOmni(string? text) => "'" + (text ?? "<null>") + "'";

    // O12: printable chars are logged as 'x'; control chars (CR/LF/TAB ...) as
    // U+XXXX so a stray control char is visible in the log instead of silently
    // shifting the line.
    private static string ReadableKeyChar(char ch)
        => char.IsControl(ch) ? "U+" + ((int)ch).ToString("X4") : "'" + ch + "'";

    private bool FocusAndSelectAllSlaveOmnibox(IntPtr slaveHwnd, bool activateWindow = true)
    {
        if (slaveHwnd == IntPtr.Zero || !Win32.IsWindow(slaveHwnd)) return false;

        // Always use true Windows DPI scale (Chromium's top toolbar never scales with web page zoom)
        double sDpi = Math.Max(1.0, Win32.GetDpiForWindow(slaveHwnd) / 96.0);

        if (Win32.GetClientRect(slaveHwnd, out var sClient) && sClient.Width > 80)
        {
            int omniX;
            int omniY;
            if (OmniboxAutomationHelper.TryGetOmniboxClientRect(slaveHwnd, out var omniRc) && omniRc.Width > 10)
            {
                omniX = omniRc.Left + omniRc.Width / 2;
                omniY = omniRc.Top + omniRc.Height / 2;
            }
            else
            {
                int leftSafe = (int)Math.Round(135 * sDpi);
                int rightSafe = Math.Max(leftSafe + 10, sClient.Width - (int)Math.Round(140 * sDpi));
                omniX = Math.Clamp(sClient.Width / 2, leftSafe, rightSafe);
                omniY = (int)Math.Round(54 * sDpi);
            }

            IntPtr lp = Win32.MakeLParam(omniX, omniY);
            if (activateWindow)
            {
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_INACTIVE, IntPtr.Zero, 0x0002, 150, out _);
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 150, out _);
            }
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, 0x0002, 150, out _);
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_LBUTTONDOWN, (IntPtr)Win32.MK_LBUTTON, lp, 0x0002, 150, out _);
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_LBUTTONUP, IntPtr.Zero, lp, 0x0002, 150, out _);
        }

        // Ctrl+L guarantees OmniboxViewViews focus + select-all regardless of site-info chips or prior WebContents focus.
        // O11: the return value matters now (see Win32.SendWindowModifiedKey): a false
        // return means the chord may have landed as a bare key and typed a character.
        bool lOk = Win32.SendWindowModifiedKey(slaveHwnd, 0x4C, ctrl: true, activateWindow: activateWindow);
        bool aOk = Win32.SendWindowModifiedKey(slaveHwnd, 0x41, ctrl: true, activateWindow: activateWindow);
        DiagLog(SlaveTag(slaveHwnd), "focus-select-all", $"ctrlL-attached={lOk} ctrlA-attached={aOk} (false = chord may have landed as a bare key)");
        return lOk && aOk;
    }

    private static int PairDownMsg(int upMsg) => upMsg switch
    {
        Win32.WM_RBUTTONUP => Win32.WM_RBUTTONDOWN,
        Win32.WM_MBUTTONUP => Win32.WM_MBUTTONDOWN,
        _ => Win32.WM_LBUTTONDOWN,
    };

    private static string MapReleaseButtonName(int upMsg) => upMsg switch
    {
        Win32.WM_RBUTTONUP => "right",
        Win32.WM_MBUTTONUP => "middle",
        _ => "left",
    };

    private static void PostWin32ClientMouse(IntPtr hwnd, int msg, int clientX, int clientY, uint mouseData, bool leftDown = false)
    {
        IntPtr lParam = Win32.MakeLParam(clientX, clientY);
        IntPtr wParam = msg switch
        {
            Win32.WM_LBUTTONDOWN => (IntPtr)Win32.MK_LBUTTON,
            Win32.WM_RBUTTONDOWN => (IntPtr)Win32.MK_RBUTTON,
            Win32.WM_MBUTTONDOWN => (IntPtr)Win32.MK_MBUTTON,
            Win32.WM_MOUSEMOVE => leftDown ? (IntPtr)Win32.MK_LBUTTON : IntPtr.Zero,
            Win32.WM_MOUSEWHEEL => (IntPtr)(unchecked((int)mouseData) & ~0xFFFF),
            _ => IntPtr.Zero,
        };
        Win32.PostMessage(hwnd, msg, wParam, lParam);
    }

    /// <summary>
    /// O11 fix (replaces the O10 Ensure): HasKeyboardFocus is almost always false for
    /// a background slave (only one window in the system can hold keyboard focus), so
    /// it must NOT be the only verdict and must NOT be retried into a select-all loop.
    /// New verdict: a slave is "ready" when its UIA Omnibox text equals the expected
    /// text AND no stray character appeared while focusing. The Omnibox is NEVER left
    /// select-all: after any Ctrl+L/Ctrl+A the caret is collapsed to the end (End key)
    /// so a later stray key can append at most one character instead of replacing the
    /// whole text, and the caller then re-verifies the text and restores it on mismatch.
    /// Only ONE focus attempt is made per call; the old 2-attempt retry loop is gone.
    /// MUST only be called off the low-level hook threads (paste/Enter dispatch tasks),
    /// never synchronously from WH_KEYBOARD_LL / WH_MOUSE_LL, and never uses UIA
    /// SetFocus() / SetForegroundWindow() on a slave window.
    /// </summary>
    private async Task<bool> EnsureSlaveOmniboxReadyAsync(IntPtr slaveHwnd, string expectedText, string context)
    {
        string tag = SlaveTag(slaveHwnd);
        if (slaveHwnd == IntPtr.Zero || !Win32.IsWindow(slaveHwnd)) return false;
        OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string beforeText);
        DiagLog(tag, "ensure-begin", $"ctx={context} expect={QuoteOmni(expectedText)} before={QuoteOmni(beforeText)}");
        bool uiFocused = OmniboxAutomationHelper.IsOmniboxFocused(slaveHwnd);
        DiagLog(tag, "ensure-focus-check", $"ctx={context} hasKeyboardFocus={uiFocused} (false is NORMAL for a background slave; not a failure by itself)");
        if (!uiFocused)
        {
            bool delivered = FocusAndSelectAllSlaveOmnibox(slaveHwnd);
            await Task.Delay(60);
            SendOmniboxKey(slaveHwnd, 0x23); // VK_END: collapse select-all to end
            await Task.Delay(30);
            uiFocused = OmniboxAutomationHelper.IsOmniboxFocused(slaveHwnd);
            DiagLog(tag, "ensure-focus-attempt", $"ctx={context} attach-delivered={delivered} hasKeyboardFocus-after={uiFocused}");
        }
        OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string afterText);
        bool textOk = string.Equals(afterText, expectedText, StringComparison.Ordinal);
        DiagLog(tag, "ensure-end", $"ctx={context} after={QuoteOmni(afterText)} text-ok={textOk} hasKeyboardFocus={uiFocused}");
        if (!textOk)
        {
            // A stray key landed while focusing (this is how ";=" appeared): restore the exact text once.
            DiagLog(tag, "ensure-text-restore", $"ctx={context} restoring expected text; before-restore={QuoteOmni(afterText)}");
            TrySetSlaveOmniboxTextSafe(slaveHwnd, expectedText);
            SendOmniboxKey(slaveHwnd, 0x23); // VK_END: collapse selection after restore SetValue
            await Task.Delay(30);
            OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string restored);
            DiagLog(tag, "ensure-restored", $"ctx={context} restored={QuoteOmni(restored)} ok={string.Equals(restored, expectedText, StringComparison.Ordinal)}");
            return string.Equals(restored, expectedText, StringComparison.Ordinal);
        }
        return true;
    }

    /// <summary>
    /// O11: re-reads a slave Omnibox and restores the exact expected text if it
    /// differs (e.g. a stray ';'/'=' landed). Returns true only when the text matches
    /// afterwards. Every mismatch is logged with before/after text -- never silent.
    /// </summary>
    private async Task<bool> VerifyAndRestoreSlaveOmniboxTextAsync(IntPtr slaveHwnd, string expectedText, string context)
    {
        string tag = SlaveTag(slaveHwnd);
        OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string cur);
        if (string.Equals(cur, expectedText, StringComparison.Ordinal)) return true;
        DiagLog(tag, "text-mismatch", $"ctx={context} expected={QuoteOmni(expectedText)} actual={QuoteOmni(cur)}; restoring");
        if (!TrySetSlaveOmniboxTextSafe(slaveHwnd, expectedText))
        {
            DiagLog(tag, "text-restore-failed", $"ctx={context} TrySetOmniboxText returned false");
            return false;
        }
        await Task.Delay(30);
        OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string after);
        bool ok = string.Equals(after, expectedText, StringComparison.Ordinal);
        DiagLog(tag, "text-restored", $"ctx={context} after={QuoteOmni(after)} ok={ok}");
        return ok;
    }

    /// <summary>
    /// O11 state alignment: makes one slave's Omnibox match the Master's text and
    /// selection BEFORE an action (Enter / right-click) is dispatched to it. Text is
    /// compared character by character via UIA and rewritten on mismatch; selection is
    /// compared via the selected text (TextPattern) and aligned with Ctrl+A when the
    /// Master has everything selected, otherwise by collapsing to the end (End key).
    /// Runs synchronously (no awaits) so it can be called from dispatch tasks; it does
    /// NOT run on a hook thread. Every mismatch is logged; false means "do not send
    /// the native key/click, use the CDP path instead".
    /// </summary>
    private bool AlignSlaveOmnibox(ProfileItem master, ProfileItem slave, string context)
    {
        string tag = SlaveTag(slave.Hwnd);
        OmniboxAutomationHelper.TryGetOmniboxText(master.Hwnd, out string masterText);
        OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string slaveText);
        bool textOk = string.Equals(masterText, slaveText, StringComparison.Ordinal);
        DiagLog(tag, "align-text", $"ctx={context} master={QuoteOmni(masterText)} slave={QuoteOmni(slaveText)} equal={textOk}");
        if (!textOk)
        {
            if (!TrySetSlaveOmniboxTextSafe(slave.Hwnd, masterText))
            {
                DiagLog(tag, "align-text-failed", $"ctx={context} TrySetOmniboxText returned false");
                return false;
            }
            OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out slaveText);
            textOk = string.Equals(masterText, slaveText, StringComparison.Ordinal);
            DiagLog(tag, "align-text-after", $"ctx={context} slave={QuoteOmni(slaveText)} equal={textOk}");
            if (!textOk) return false;
        }
        OmniboxAutomationHelper.TryGetOmniboxSelectedText(master.Hwnd, out string masterSel);
        OmniboxAutomationHelper.TryGetOmniboxSelectedText(slave.Hwnd, out string slaveSel);
        bool selOk = string.Equals(masterSel, slaveSel, StringComparison.Ordinal);
        DiagLog(tag, "align-selection", $"ctx={context} master-sel={QuoteOmni(masterSel)} slave-sel={QuoteOmni(slaveSel)} equal={selOk}");
        if (!selOk)
        {
            if (!string.IsNullOrEmpty(masterSel) && string.Equals(masterSel, masterText, StringComparison.Ordinal))
                Win32.SendWindowModifiedKey(slave.Hwnd, 0x41, ctrl: true); // Ctrl+A: Master has everything selected
            else
                SendOmniboxKey(slave.Hwnd, 0x23); // VK_END: collapse selection to match Master
            // Re-verify the text after the selection key: a lost Ctrl must never silently rewrite it.
            OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string afterSel);
            if (!string.Equals(afterSel, masterText, StringComparison.Ordinal))
            {
                DiagLog(tag, "align-selection-corrupted-text", $"ctx={context} expected={QuoteOmni(masterText)} actual={QuoteOmni(afterSel)}; restoring");
                if (!TrySetSlaveOmniboxTextSafe(slave.Hwnd, masterText)) return false;
                SendOmniboxKey(slave.Hwnd, 0x23); // VK_END: collapse selection after restore
            }
        }
        return true;
    }

    /// <summary>
    /// O10 fix: turn pasted Omnibox text into a navigation fallback target. Only bare
    /// domains / URLs qualify ("baidu.com" -> "https://baidu.com" via
    /// CdpController.NormalizeUrl); search queries (spaces, no dot) return null so the
    /// master's real final URL stays the only reconcile target.
    /// </summary>
    private static string? NormalizePastedUrlTarget(string? pastedText)
    {
        if (string.IsNullOrWhiteSpace(pastedText)) return null;
        string s = pastedText.Trim();
        if (s.Contains(' ') || s.Contains('\t')) return null;
        if (s.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
            s.StartsWith("chrome://", StringComparison.OrdinalIgnoreCase)) return null;
        if (!s.Contains('.')) return null;
        return CdpController.NormalizeUrl(s);
    }

    /// <summary>
    /// Restores foreground focus to Master ONLY if one of our own slave windows stole it
    /// (e.g. during a UIA ValuePattern.SetValue fallback). Never steals focus from unrelated apps.
    /// </summary>
    private void RestoreMasterFocusIfStolen()
    {
        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero || !Win32.IsWindow(master.Hwnd))
            return;

        IntPtr fg = Win32.GetForegroundWindow();
        if (fg == IntPtr.Zero || fg == master.Hwnd) return;

        Win32.GetWindowThreadProcessId(fg, out uint fgPid);
        if (fgPid == 0 || fgPid == master.Pid) return;

        bool stolenBySlave = false;
        foreach (var s in _getOrderedSlaves())
        {
            if (s.IsRunning && s.Pid == fgPid)
            {
                stolenBySlave = true;
                break;
            }
        }
        if (!stolenBySlave) return;

        LayoutEngine.ForceForegroundWindow(master.Hwnd);
        DiagLog("master", "master-focus-restored", $"stolen-by-hwnd=0x{fg.ToInt64():X} pid={fgPid}");
    }

    private bool TrySetSlaveOmniboxTextSafe(IntPtr slaveHwnd, string text)
    {
        bool ok = OmniboxAutomationHelper.TrySetOmniboxText(slaveHwnd, text);
        RestoreMasterFocusIfStolen();
        return ok;
    }

    private static async Task<string> ResolveMasterPastedOmniboxTextAsync(IntPtr masterHwnd, string sanitizedClip)
    {
        string lastRead = string.Empty;
        for (int attempt = 0; attempt < 4; attempt++)
        {
            await Task.Delay(20);
            if (OmniboxAutomationHelper.TryGetOmniboxText(masterHwnd, out string omni) && !string.IsNullOrEmpty(omni))
            {
                lastRead = omni;
                if (string.IsNullOrEmpty(sanitizedClip) ||
                    omni.Contains(sanitizedClip, StringComparison.Ordinal))
                {
                    return omni;
                }
            }
        }
        return !string.IsNullOrEmpty(sanitizedClip) ? sanitizedClip : lastRead;
    }

    private async Task PasteTextIntoSlaveOmniboxAsync(IntPtr slaveHwnd, string sanitizedText, bool clipboardMatchesText = false)
    {
        if (slaveHwnd == IntPtr.Zero || !Win32.IsWindow(slaveHwnd) || string.IsNullOrEmpty(sanitizedText)) return;
        string text = sanitizedText.Length > 2048 ? sanitizedText[..2048] : sanitizedText;
        string tag = SlaveTag(slaveHwnd);
        DiagLog(tag, "paste-begin", $"text={QuoteOmni(text)} clipMatch={clipboardMatchesText}");

        // Primary path: instant serialized atomic native Ctrl+V (MoreLogin-style OmniboxViewViews::OnPaste).
        // 1) Master reads clipboard ONCE (zero concurrent OpenClipboard() calls from slaves).
        // 2) Focus/select-all and post-paste UIA verification run IN PARALLEL outside the lock.
        // 3) SemaphoreSlim(1,1) wraps ONLY the synchronous ~1-2ms SendWindowModifiedKey(VK_V) call so
        //    all slaves finish pasting inside a single frame with zero UIA SetValue focus steal and zero
        //    inline autocomplete flash.
        if (clipboardMatchesText)
        {
            bool focusDelivered = FocusAndSelectAllSlaveOmnibox(slaveHwnd, activateWindow: false);
            bool pasteSent;
            await _omniboxClipboardPasteLock.WaitAsync();
            try
            {
                pasteSent = Win32.SendWindowModifiedKey(slaveHwnd, 0x56, ctrl: true, activateWindow: false);
            }
            finally
            {
                _omniboxClipboardPasteLock.Release();
            }

            await Task.Delay(12);
            if (OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string afterPaste) &&
                string.Equals(afterPaste, text, StringComparison.Ordinal))
            {
                DiagLog(tag, "paste-ctrlv-quiet-ok", $"focus={focusDelivered} sent={pasteSent} text={QuoteOmni(afterPaste)}");
                return;
            }

            bool retryFocus = FocusAndSelectAllSlaveOmnibox(slaveHwnd, activateWindow: true);
            bool retryPaste;
            await _omniboxClipboardPasteLock.WaitAsync();
            try
            {
                retryPaste = Win32.SendWindowModifiedKey(slaveHwnd, 0x56, ctrl: true, activateWindow: true);
            }
            finally
            {
                _omniboxClipboardPasteLock.Release();
            }

            await Task.Delay(15);
            if (OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string afterRetry) &&
                string.Equals(afterRetry, text, StringComparison.Ordinal))
            {
                DiagLog(tag, "paste-ctrlv-retry-ok", $"focus={retryFocus} sent={retryPaste} text={QuoteOmni(afterRetry)}");
                return;
            }

            DiagLog(tag, "paste-ctrlv-mismatch", $"focus={focusDelivered}/{retryFocus} sent={pasteSent}/{retryPaste} expected={QuoteOmni(text)}; falling back to WM_CHAR");
        }

        // Fallback path (mid-URL splice paste or Ctrl+V mismatch): pure Win32 WM_CHAR (zero UIA SetValue).
        bool quietFocus = FocusAndSelectAllSlaveOmnibox(slaveHwnd, activateWindow: false);
        await SendOmniboxStringAsync(slaveHwnd, text, perCharDelaySampler: null, stripInlineAutocomplete: true, clearCtrlState: true, caller: "paste-wmchar-quiet", activateWindow: false, clearBeforeTyping: true);
        SendOmniboxKeyQuiet(slaveHwnd, 0x23); // VK_END
        if (OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string afterQuiet) &&
            string.Equals(afterQuiet, text, StringComparison.Ordinal))
        {
            DiagLog(tag, "paste-wmchar-quiet-ok", $"focus-delivered={quietFocus} text={QuoteOmni(afterQuiet)}");
            return;
        }
        DiagLog(tag, "paste-wmchar-quiet-mismatch", $"focus-delivered={quietFocus} expected={QuoteOmni(text)}; retrying with activate");

        bool fallbackFocus = FocusAndSelectAllSlaveOmnibox(slaveHwnd, activateWindow: true);
        await Task.Delay(15);
        await SendOmniboxStringAsync(slaveHwnd, text, perCharDelaySampler: null, stripInlineAutocomplete: true, clearCtrlState: true, caller: "paste-wmchar-fallback", activateWindow: true, clearBeforeTyping: true);
        SendOmniboxKeyQuiet(slaveHwnd, 0x23);
        await Task.Delay(25);
        if (OmniboxAutomationHelper.TryGetOmniboxText(slaveHwnd, out string afterWmChar) &&
            string.Equals(afterWmChar, text, StringComparison.Ordinal))
        {
            DiagLog(tag, "paste-wmchar-fallback-ok", $"focus-delivered={fallbackFocus} text={QuoteOmni(afterWmChar)}");
        }
        else
        {
            DiagLog(tag, "paste-wmchar-fallback-mismatch", $"focus-delivered={fallbackFocus} expected={QuoteOmni(text)} actual={QuoteOmni(afterWmChar)}");
        }
    }

    private async Task SendOmniboxStringAsync(
        IntPtr slaveHwnd,
        string text,
        Func<int>? perCharDelaySampler = null,
        bool stripInlineAutocomplete = false,
        bool clearCtrlState = false,
        string caller = "unknown",
        bool activateWindow = true,
        bool clearBeforeTyping = false)
    {
        if (slaveHwnd == IntPtr.Zero || string.IsNullOrEmpty(text)) return;

        uint targetTid = 0;
        uint curTid = 0;
        bool attached = false;
        byte[]? origState = null;

        try
        {
            if (clearCtrlState)
            {
                Win32.IsGUIThread(true);
                targetTid = Win32.GetWindowThreadProcessId(slaveHwnd, out _);
                curTid = Win32.GetCurrentThreadId();
                if (targetTid != 0 && targetTid != curTid)
                    attached = Win32.AttachThreadInput(curTid, targetTid, true);
                if (attached)
                {
                    origState = new byte[256];
                    var clean = new byte[256];
                    Win32.GetKeyboardState(origState);
                    Array.Copy(origState, clean, 256);
                    clean[Win32.VK_CONTROL] = 0;
                    clean[0xA2] = 0;
                    clean[0xA3] = 0;
                    Win32.SetKeyboardState(clean);
                }
            }

            if (activateWindow)
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 150, out _);
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, 0x0002, 150, out _);
            if (clearBeforeTyping)
            {
                uint backScan = Win32.MapVirtualKey(0x08, 0);
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYDOWN, (IntPtr)0x08, Win32.BuildKeyLParam(backScan, keyUp: false), 0x0002, 150, out _);
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYUP, (IntPtr)0x08, Win32.BuildKeyLParam(backScan, keyUp: true), 0x0002, 150, out _);
            }
            if (perCharDelaySampler == null)
            {
                foreach (char ch in text)
                {
                    DiagLog(SlaveTag(slaveHwnd), "key-wmchar", $"ch={ReadableKeyChar(ch)} caller={caller}");
                    Win32.PostMessageW(slaveHwnd, Win32.WM_CHAR, (IntPtr)ch, (IntPtr)1);
                }
                if (stripInlineAutocomplete)
                    await Task.Delay(12);
            }
            else
            {
                foreach (char ch in text)
                {
                    // O12: per-key diagnostic: one line per WM_CHAR, control chars as U+XXXX.
                    DiagLog(SlaveTag(slaveHwnd), "key-wmchar", $"ch={ReadableKeyChar(ch)} caller={caller}");
                    Win32.SendMessageTimeout(slaveHwnd, Win32.WM_CHAR, (IntPtr)ch, (IntPtr)1, 0x0002, 150, out _);
                    int d = perCharDelaySampler();
                    if (d > 0) await Task.Delay(d);
                }
            }
            if (stripInlineAutocomplete)
            {
                uint delScan = Win32.MapVirtualKey(0x2E, 0);
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYDOWN, (IntPtr)0x2E, Win32.BuildKeyLParam(delScan, keyUp: false, extended: true), 0x0002, 150, out _);
                Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYUP, (IntPtr)0x2E, Win32.BuildKeyLParam(delScan, keyUp: true, extended: true), 0x0002, 150, out _);
            }
        }
        finally
        {
            if (attached)
            {
                if (origState != null) Win32.SetKeyboardState(origState);
                Win32.AttachThreadInput(curTid, targetTid, false);
            }
        }
    }

    private void SendOmniboxKey(IntPtr slaveHwnd, int vk, uint scanCode = 0)
    {
        if (slaveHwnd == IntPtr.Zero) return;
        // O12: per-key diagnostic (vk only; the send itself is unchanged).
        DiagLog(SlaveTag(slaveHwnd), "key-omnibox", $"vk=0x{vk:X2}");
        if (scanCode == 0) scanCode = Win32.MapVirtualKey((uint)vk, 0);
        bool ext = vk is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E;
        Win32.SendMessageTimeout(slaveHwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero, 0x0002, 150, out _);
        Win32.SendMessageTimeout(slaveHwnd, Win32.WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero, 0x0002, 150, out _);
        if (vk == 0x0D)
        {
            Win32.PostMessage(slaveHwnd, Win32.WM_KEYDOWN, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: false, extended: ext));
            Win32.PostMessage(slaveHwnd, Win32.WM_KEYUP, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: true, extended: ext));
        }
        else
        {
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYDOWN, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: false, extended: ext), 0x0002, 150, out _);
            Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYUP, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: true, extended: ext), 0x0002, 150, out _);
        }
    }

    private void SendOmniboxKeyQuiet(IntPtr slaveHwnd, int vk, uint scanCode = 0)
    {
        if (slaveHwnd == IntPtr.Zero) return;
        DiagLog(SlaveTag(slaveHwnd), "key-omnibox-quiet", $"vk=0x{vk:X2}");
        if (scanCode == 0) scanCode = Win32.MapVirtualKey((uint)vk, 0);
        bool ext = vk is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E;
        Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYDOWN, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: false, extended: ext), 0x0002, 150, out _);
        Win32.SendMessageTimeout(slaveHwnd, Win32.WM_KEYUP, (IntPtr)vk, Win32.BuildKeyLParam(scanCode, keyUp: true, extended: ext), 0x0002, 150, out _);
    }

    internal void SimulateMasterMouseForTest(int msg, int screenX, int screenY, uint mouseData = 0)
    {
        HandleMouseEvent(msg, new Win32.MSLLHOOKSTRUCT { pt = new Win32.POINT { X = screenX, Y = screenY }, mouseData = mouseData });
    }

    internal void SimulateMasterKeyForTest(uint vkCode, IntPtr foregroundOverride = default)
    {
        uint scan = Win32.MapVirtualKey(vkCode, 0);
        ProcessMasterKeyCore(new Win32.KBDLLHOOKSTRUCT { vkCode = vkCode, scanCode = scan }, false, false, false, false, foregroundOverride);
    }

    internal void SimulateMasterKeyWithModsForTest(uint vkCode, bool ctrl = false, bool alt = false, bool shift = false, IntPtr foregroundOverride = default)
    {
        uint scan = Win32.MapVirtualKey(vkCode, 0);
        ProcessMasterKeyCore(new Win32.KBDLLHOOKSTRUCT { vkCode = vkCode, scanCode = scan }, ctrl, alt, shift, false, foregroundOverride);
    }

    private IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        try
        {
            if (nCode >= 0 && _isSyncing && !_isPaused && _config.SyncKeyboard)
            {
                int msg = wParam.ToInt32();
                if (msg is Win32.WM_KEYDOWN or Win32.WM_SYSKEYDOWN)
                {
                    var kb = Marshal.PtrToStructure<Win32.KBDLLHOOKSTRUCT>(lParam);
                    HandleKeyDown(kb);
                }
            }
        }
        catch (Exception ex)
        {
            DiagLog("hook", "kb-hook-err", ex.Message);
        }
        return Win32.CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
    }

    private void HandleKeyDown(Win32.KBDLLHOOKSTRUCT kb)
    {
        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero) return;

        IntPtr fg = Win32.GetForegroundWindow();
        if (fg == IntPtr.Zero) return;
        Win32.GetWindowThreadProcessId(fg, out uint fgPid);
        if (fgPid != master.Pid)
        {
            _masterWasDeactivated = true;
            return;
        }
        _masterWasDeactivated = false;

        ProcessMasterKeyCore(kb, null, null, null, null, fg);
    }

    private void ProcessMasterKeyCore(
        Win32.KBDLLHOOKSTRUCT kb,
        bool? ctrlOverride,
        bool? altOverride,
        bool? shiftOverride,
        bool? capsOverride,
        IntPtr fgHwnd)
    {
        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero) return;

        if (fgHwnd != IntPtr.Zero && fgHwnd != master.Hwnd && WindowTracker.IsWebRenderedPopupWindow(fgHwnd))
        {
            _extensionPopupMode = true;
            _activeMasterPopupHwnd = fgHwnd;
            _activeMasterPopupPreferBubble = string.IsNullOrWhiteSpace(Win32.GetWindowTitle(fgHwnd));
            _chromeUiMode = false;
            _omniboxFocused = false;
            _sidePanelFocused = false;
        }
        else if (_extensionPopupMode &&
                 (_activeMasterPopupHwnd == IntPtr.Zero ||
                  !Win32.IsWindow(_activeMasterPopupHwnd) ||
                  !Win32.IsWindowVisible(_activeMasterPopupHwnd) ||
                  !WindowTracker.IsWebRenderedPopupWindow(_activeMasterPopupHwnd)))
        {
            _extensionPopupMode = false;
            _activeMasterPopupHwnd = IntPtr.Zero;
            _activeMasterPopupTarget = null;
        }

        int vk = (int)kb.vkCode;

        if (vk == Win32.VK_PROCESSKEY)
        {
            DiagLog("master", "master-key-ime", $"vk=0x{vk:X2} scan=0x{kb.scanCode:X2} flags=0x{kb.flags:X2} ui={(_chromeUiMode ? 1 : 0)} omni={(_omniboxFocused ? 1 : 0)}");
            Interlocked.Exchange(ref _lastMasterImeProcessKeyTick, Environment.TickCount64);
            if (_chromeUiMode && _omniboxFocused)
                _omniboxUsedIme = true;
            return;
        }

        if (vk is Win32.VK_SHIFT or 0xA0 or 0xA1
               or Win32.VK_CONTROL or 0xA2 or 0xA3
               or Win32.VK_MENU or 0xA4 or 0xA5)
        {
            return;
        }

        bool ctrl = ctrlOverride ?? ((Win32.GetAsyncKeyState(Win32.VK_CONTROL) & 0x8000) != 0);
        bool alt = altOverride ?? ((Win32.GetAsyncKeyState(Win32.VK_MENU) & 0x8000) != 0);
        bool shift = shiftOverride ?? ((Win32.GetAsyncKeyState(Win32.VK_SHIFT) & 0x8000) != 0);
        bool caps = capsOverride ?? ((Win32.GetKeyState(Win32.VK_CAPITAL) & 0x0001) != 0);
        bool isPasteChord = (ctrl && !alt && vk == 0x56) || (!ctrl && !alt && shift && vk == 0x2D);
        bool diagInjected = (kb.flags & 0x10) != 0;
        bool diagLowerIlInjected = (kb.flags & 0x02) != 0;
        DiagLog("master", "master-key", $"vk=0x{vk:X2} scan=0x{kb.scanCode:X2} flags=0x{kb.flags:X2} inj={diagInjected} lowInj={diagLowerIlInjected} extra=0x{kb.dwExtraInfo.ToInt64():X} c={(ctrl ? 1 : 0)} a={(alt ? 1 : 0)} s={(shift ? 1 : 0)} caps={(caps ? 1 : 0)} ui={(_chromeUiMode ? 1 : 0)} omni={(_omniboxFocused ? 1 : 0)} pop={(IsExtensionPopupActive ? 1 : 0)} sp={(_sidePanelFocused ? 1 : 0)} paste={(isPasteChord ? 1 : 0)}");

        // Root-cause fix for phantom ";=" / "=;" in slave Omnibox:
        // Concurrent UIA ValuePattern.SetValue calls on Chromium trigger synthetic LLKHF_INJECTED
        // key events (vk=0xB9/0xBA/0xBB, scanCode=0, dwExtraInfo=0) that Master never types,
        // while WH_KEYBOARD_LL previously forwarded 0xBA (';') and 0xBB ('=') to slaves.
        // Real keyboards, remote-desktop tools (e.g. scan>0 / extra!=0), VK_PACKET (scan>0),
        // and AuditTestRunner (MapVirtualKey -> scan>0) are unaffected.
        if (vk is 0xB8 or 0xB9)
        {
            DiagLog("master", "master-key-suppressed", $"reason=unassigned-vk vk=0x{vk:X2} scan=0x{kb.scanCode:X2} flags=0x{kb.flags:X2}");
            return;
        }
        if (diagInjected && kb.scanCode == 0 && kb.dwExtraInfo == IntPtr.Zero && vk != Win32.VK_PACKET)
        {
            if (OmniboxAutomationHelper.IsSetValueActiveOrRecent(350))
            {
                DiagLog("master", "master-key-suppressed", $"reason=uia-setvalue-ghost vk=0x{vk:X2} scan=0x00 flags=0x{kb.flags:X2}");
                return;
            }
            if (!ctrl && !alt && !shift && vk is 0xBA or 0xBB or 0xBC or 0xBD)
            {
                DiagLog("master", "master-key-suppressed", $"reason=zero-scan-injected-oem vk=0x{vk:X2} scan=0x00 flags=0x{kb.flags:X2}");
                return;
            }
        }

        if (_config.MatchesAnyGlobalHotkey(ctrl, alt, shift, (uint)vk)) return;

        if (IsMasterJsDialogActive()) return;

        // Native Chromium Views dialog/bubble focused in Master (e.g. window.confirm / alert / prompt / permissions)
        if (fgHwnd != IntPtr.Zero && fgHwnd != master.Hwnd && !WindowTracker.IsWebRenderedPopupWindow(fgHwnd))
        {
            var openDialogs = FindOpenNativeMenus(master.Pid, master.Hwnd);
            int dialogIdx = openDialogs.IndexOf(fgHwnd);
            if (dialogIdx < 0) dialogIdx = 0;

            if (vk == 0x0D) // Enter -> mirror prompt text (if any) and accept dialog on Slaves
            {
                IntPtr capDlg = fgHwnd;
                int capIdx = dialogIdx;
                _ = Task.Run(() =>
                {
                    if (!_isSyncing || _isPaused) return;
                    string? editSnap = null;
                    try
                    {
                        var mRoot = AutomationElement.FromHandle(capDlg);
                        if (mRoot != null) editSnap = TryReadDialogEditText(mRoot);
                    }
                    catch { }
                    DispatchToSlaves(isClickAction: false, slave =>
                    {
                        var slaveDialogs = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                        if (slaveDialogs.Count == 0) return Task.CompletedTask;
                        IntPtr sDlg = slaveDialogs[Math.Min(capIdx, slaveDialogs.Count - 1)];
                        TryInvokeDialogActionButton(sDlg, accept: true, editSnap);
                        return Task.CompletedTask;
                    });
                });
                return;
            }
            if (vk == 0x1B) // Escape -> cancel dialog / dismiss menu on Slaves
            {
                int capIdx = dialogIdx;
                _nativeContextMenuActive = false;
                _nativeContextMenuFromOmnibox = false;
                _omniboxContextMenuOpen = false;
                _activeMasterMenuHwnd = IntPtr.Zero;
                DispatchToSlaves(isClickAction: false, slave =>
                {
                    var slaveDialogs = FindOpenNativeMenus(slave.Pid, slave.Hwnd);
                    if (slaveDialogs.Count == 0) return Task.CompletedTask;
                    IntPtr sDlg = slaveDialogs[Math.Min(capIdx, slaveDialogs.Count - 1)];
                    TryInvokeDialogActionButton(sDlg, accept: false, null);
                    return Task.CompletedTask;
                });
                return;
            }
            // Mirror typed/pasted text in prompt dialogs cleanly to all Slaves.
            ScheduleNativeDialogEditSync(fgHwnd, dialogIdx);
            return;
        }

        // Pressing Escape while a native right-click context menu is open dismisses menus on all Slaves cleanly
        if (vk == 0x1B && (_nativeContextMenuActive || _omniboxContextMenuOpen))
        {
            _nativeContextMenuActive = false;
            _nativeContextMenuFromOmnibox = false;
            _omniboxContextMenuOpen = false;
            _activeMasterMenuHwnd = IntPtr.Zero;
            DismissSlaveNativeMenus();
            return;
        }

        if (alt && !ctrl && vk == 0x73) // Alt+F4
        {
            if (IsExtensionPopupActive)
            {
                foreach (var slave in _getOrderedSlaves())
                {
                    IntPtr sPop = WindowTracker.FindTopSecondaryPopupWindow(slave.Pid, slave.Hwnd);
                    if (sPop != IntPtr.Zero)
                        Win32.PostMessage(sPop, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                }
                return;
            }

            foreach (var slave in _getOrderedSlaves())
            {
                if (slave.IsRunning && slave.Hwnd != IntPtr.Zero && Win32.IsWindow(slave.Hwnd))
                    Win32.PostMessage(slave.Hwnd, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            }
            return;
        }

        // ==================== MODE P: BROWSER EXTENSION POPUP / NOTIFICATION WINDOW ====================
        if (IsExtensionPopupActive)
        {
            IntPtr capturedPopHwnd = _activeMasterPopupHwnd;
            bool preferBubble = _activeMasterPopupPreferBubble;
            int popMods = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);

            Task<CdpTargetInfo?> popTargetTask = _activeMasterPopupTarget != null &&
                                                 _cdp.TryGetCachedMasterPopupTarget(master.DebugPort, capturedPopHwnd, out var fastPop) && fastPop != null
                ? Task.FromResult<CdpTargetInfo?>(fastPop)
                : _cdp.ResolveMasterPopupTargetAsync(master.DebugPort, master.Hwnd, capturedPopHwnd);

            if (vk == Win32.VK_PACKET && kb.scanCode > 0)
            {
                string unicodeStr = ((char)kb.scanCode).ToString();
                RecordDirectTypedChar(DirectKeySurface.ExtensionPopup, unicodeStr);
                Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
                DispatchToSlaves(false, async slave =>
                {
                    var pt = await popTargetTask;
                    if (pt != null)
                        await _cdp.InsertPopupTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, unicodeStr, sampler, false);
                });
                return;
            }

            if (isPasteChord)
            {
                string? clipPop = Win32.TryGetClipboardUnicodeText();
                DispatchToSlaves(false, async slave =>
                {
                    var pt = await popTargetTask;
                    if (pt != null)
                        await _cdp.DispatchPopupPasteAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, clipPop);
                });
                return;
            }

            if (ctrl && !alt)
            {
                switch (vk)
                {
                    case 0x41:
                        DispatchToSlaves(false, async slave => { var pt = await popTargetTask; if (pt != null) await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, 0x41, "a", "KeyA", popMods, new[] { "selectAll" }); });
                        return;
                    case 0x58:
                        DispatchToSlaves(false, async slave => { var pt = await popTargetTask; if (pt != null) await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, 0x58, "x", "KeyX", popMods, new[] { "cut" }); });
                        return;
                    case 0x5A:
                        DispatchToSlaves(false, async slave => { var pt = await popTargetTask; if (pt != null) await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, 0x5A, "z", "KeyZ", popMods, new[] { "undo" }); });
                        return;
                    case 0x59:
                        DispatchToSlaves(false, async slave => { var pt = await popTargetTask; if (pt != null) await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, 0x59, "y", "KeyY", popMods, new[] { "redo" }); });
                        return;
                    case 0x08:
                        DispatchToSlaves(false, async slave => { var pt = await popTargetTask; if (pt != null) await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, 0x08, "Backspace", "Backspace", popMods, new[] { "deleteWordBackward" }); });
                        return;
                }
            }

            if (TryMapSpecialKey(vk, out string popKeyName, out string popKeyCode))
            {
                DispatchToSlaves(false, async slave =>
                {
                    var pt = await popTargetTask;
                    if (pt != null)
                        await _cdp.DispatchPopupSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, vk, popKeyName, popKeyCode, popMods);
                });
                return;
            }

            if (!ctrl && !alt)
            {
                string? ch = Win32.TranslateVirtualKeyToChar((uint)vk, kb.scanCode, shift, caps);
                if (!string.IsNullOrEmpty(ch))
                {
                    string chCopy = ch;
                    RecordDirectTypedChar(DirectKeySurface.ExtensionPopup, chCopy);
                    Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
                    DispatchToSlaves(false, async slave =>
                    {
                        var pt = await popTargetTask;
                        if (pt == null) return;
                        if (sampler != null)
                        {
                            int d = sampler();
                            if (d > 0) await Task.Delay(d);
                        }
                        await _cdp.InsertPopupTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, pt, preferBubble, chCopy, null, false);
                    });
                }
            }
            return;
        }

        // Ctrl+L / Ctrl+K / Ctrl+E / F6 / Alt+D focuses & selects-all Omnibox across all windows (even if SidePanel was previously active)
        if ((ctrl && !alt && !shift && vk is 0x4C or 0x4B or 0x45) || (!ctrl && !alt && vk == 0x75) || (!ctrl && alt && vk == 0x44))
        {
            _chromeUiMode = true;
            _omniboxFocused = true;
            _omniboxUsedIme = false;
            _sidePanelFocused = false;
            _surfaceFocusKnownSinceStart = true;
            DispatchToSlaves(isClickAction: false, slave =>
            {
                FocusAndSelectAllSlaveOmnibox(slave.Hwnd);
                return Task.CompletedTask;
            });
            return;
        }

        // ==================== MODE S: DOCKED CHROMIUM SIDE PANEL (OKX WALLET sidepanel.html + ses.html OOPIF) ====================
        if (_sidePanelFocused && !_omniboxFocused)
        {
            if (!HasMasterSidePanelPhysicallyOpen(master))
            {
                _sidePanelFocused = false;
            }
            else
            {
                int spMods = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
                Task<CdpTargetInfo?> spTargetTask = _cdp.TryGetCachedMasterSidePanelTarget(master.DebugPort, out var fastSp) && fastSp != null
                    ? Task.FromResult<CdpTargetInfo?>(fastSp)
                    : _cdp.ResolveMasterSidePanelTargetAsync(master.DebugPort, master.Hwnd);

                if (vk == Win32.VK_PACKET && kb.scanCode > 0)
                {
                    string unicodeStr = ((char)kb.scanCode).ToString();
                    RecordDirectTypedChar(DirectKeySurface.SidePanel, unicodeStr);
                    Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
                    DispatchToSlaves(false, async slave =>
                    {
                        var st = await spTargetTask;
                        if (st != null)
                            await _cdp.InsertSidePanelTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, unicodeStr, sampler, false);
                    });
                    return;
                }

                if (isPasteChord)
                {
                    string? clipSp = Win32.TryGetClipboardUnicodeText();
                    DispatchToSlaves(false, async slave =>
                    {
                        var st = await spTargetTask;
                        if (st != null)
                            await _cdp.DispatchSidePanelPasteAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, clipSp);
                    });
                    return;
                }

                if (ctrl && !alt)
                {
                    switch (vk)
                    {
                        case 0x41:
                            DispatchToSlaves(false, async slave => { var st = await spTargetTask; if (st != null) await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, 0x41, "a", "KeyA", spMods, new[] { "selectAll" }); });
                            return;
                        case 0x58:
                            DispatchToSlaves(false, async slave => { var st = await spTargetTask; if (st != null) await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, 0x58, "x", "KeyX", spMods, new[] { "cut" }); });
                            return;
                        case 0x5A:
                            DispatchToSlaves(false, async slave => { var st = await spTargetTask; if (st != null) await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, 0x5A, "z", "KeyZ", spMods, new[] { "undo" }); });
                            return;
                        case 0x59:
                            DispatchToSlaves(false, async slave => { var st = await spTargetTask; if (st != null) await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, 0x59, "y", "KeyY", spMods, new[] { "redo" }); });
                            return;
                        case 0x08:
                            DispatchToSlaves(false, async slave => { var st = await spTargetTask; if (st != null) await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, 0x08, "Backspace", "Backspace", spMods, new[] { "deleteWordBackward" }); });
                            return;
                    }
                }

                if (TryMapSpecialKey(vk, out string spKeyName, out string spKeyCode))
                {
                    DispatchToSlaves(false, async slave =>
                    {
                        var st = await spTargetTask;
                        if (st != null)
                            await _cdp.DispatchSidePanelSpecialKeyAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, vk, spKeyName, spKeyCode, spMods);
                    });
                    return;
                }

                if (!ctrl && !alt)
                {
                    string? ch = Win32.TranslateVirtualKeyToChar((uint)vk, kb.scanCode, shift, caps);
                    if (!string.IsNullOrEmpty(ch))
                    {
                        string chCopy = ch;
                        RecordDirectTypedChar(DirectKeySurface.SidePanel, chCopy);
                        Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
                        DispatchToSlaves(false, async slave =>
                        {
                            var st = await spTargetTask;
                            if (st == null) return;
                            if (sampler != null)
                            {
                                int d = sampler();
                                if (d > 0) await Task.Delay(d);
                            }
                            await _cdp.InsertSidePanelTextAsync(slave.DebugPort, slave.Pid, slave.Hwnd, st, chCopy, null, false);
                        });
                    }
                }
                return;
            }
        }

        if (vk == Win32.VK_PACKET && kb.scanCode > 0)
        {
            string unicodeStr = ((char)kb.scanCode).ToString();
            Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
            DiagLog("master", "master-dispatch", $"branch=vk-packet ch={ReadableKeyChar((char)kb.scanCode)} ui={(_chromeUiMode ? 1 : 0)}");
            if (_chromeUiMode)
                DispatchToSlaves(false, slave => SendOmniboxStringAsync(slave.Hwnd, unicodeStr, sampler, caller: "vk-packet"));
            else
            {
                RecordDirectTypedChar(DirectKeySurface.MainWeb, unicodeStr);
                DispatchToSlaves(false, slave => _cdp.InsertTextAsync(slave.DebugPort, unicodeStr, sampler, false, slave.Hwnd));
            }
            return;
        }

        // Browser-wide tab & reload shortcuts
        if (ctrl && !alt)
        {
            if (vk is >= 0x31 and <= 0x39)
            {
                _chromeUiMode = false;
                _omniboxFocused = false;
                _surfaceFocusKnownSinceStart = true;
                int tabIdx = vk == 0x39 ? -1 : (vk - 0x31);
                _cdp.MarkPortNeedsTabRefresh(master.DebugPort);
                DispatchToSlaves(false, slave => _cdp.SwitchTabByIndexAsync(slave.DebugPort, tabIdx));
                return;
            }
            if (vk == 0x52) // Ctrl+R
            {
                _chromeUiMode = false;
                _omniboxFocused = false;
                DispatchToSlaves(false, slave => _cdp.ReloadAsync(slave.DebugPort, slave.Hwnd));
                return;
            }
            if (vk == 0x54) // Ctrl+T (opens a New Tab AND auto-focuses Omnibox in Chrome!)
            {
                _chromeUiMode = true;
                _omniboxFocused = true;
                _omniboxUsedIme = false;
                _sidePanelFocused = false;
                _surfaceFocusKnownSinceStart = true;
                _cdp.MarkPortNeedsTabRefresh(master.DebugPort);
                DispatchToSlaves(false, async slave =>
                {
                    await _cdp.OpenUrlAsync(slave.DebugPort, "about:blank", inNewTab: true, slave.Hwnd);
                    await Task.Delay(50);
                    FocusAndSelectAllSlaveOmnibox(slave.Hwnd);
                });
                return;
            }
            if (vk is 0xBB or 0x6B or 0xBD or 0x6D or 0x30 or 0x60) // Ctrl + '+' / '-' / '0' page zoom
            {
                int zoomVk = vk switch
                {
                    0xBB or 0x6B => 0xBB, // VK_OEM_PLUS
                    0xBD or 0x6D => 0xBD, // VK_OEM_MINUS
                    _ => 0x30,            // '0' reset zoom to 100%
                };
                DispatchToSlaves(false, async slave =>
                {
                    if (slave.Hwnd == IntPtr.Zero || !Win32.IsWindow(slave.Hwnd)) return;
                    // O11: same stray-key guard as the Ctrl+wheel zoom path above.
                    OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string beforeZoom);
                    bool zoomAttached = Win32.SendWindowModifiedKey(slave.Hwnd, zoomVk, ctrl: true);
                    DiagLog(SlaveTag(slave.Hwnd), "zoom-key", $"vk=0x{zoomVk:X2} attach-ok={zoomAttached} omni-before={QuoteOmni(beforeZoom)}");
                    if (_chromeUiMode && !string.IsNullOrEmpty(beforeZoom))
                    {
                        await Task.Delay(50);
                        await VerifyAndRestoreSlaveOmniboxTextAsync(slave.Hwnd, beforeZoom, "zoom-key");
                    }
                });
                SchedulePostZoomMetricsRefresh(master);
                return;
            }
            if (vk == 0x57) // Ctrl+W
            {
                _cdp.MarkPortNeedsTabRefresh(master.DebugPort);
                DispatchToSlaves(false, slave => _cdp.CloseCurrentTabAsync(slave.DebugPort, slave.Hwnd));
                return;
            }
        }

        // ==================== MODE A: CHROME TOP UI / OMNIBOX ADDRESS BAR ====================
        if (_chromeUiMode)
        {
            if (isPasteChord)
            {
                string? clip = Win32.TryGetClipboardUnicodeText();
                string sanitized = SanitizeOmniboxPasteText(clip);
                if (!string.IsNullOrEmpty(sanitized))
                {
                    _omniboxFocused = true;
                    _omniboxNeedsUrlReconcile = true;
                    _omniboxUsedNavKeySincePaste = false;
                    _lastOmniboxPastedText = sanitized;
                    IntPtr masterHwndSnap = master.Hwnd;
                    _pendingOmniboxPasteTask = Task.Run(async () =>
                    {
                        // Poll Master's Omnibox until the pasted text appears (up to 4x20ms) so Ctrl+V mirrors
                        // both full-replace paste AND mid-URL splice paste accurately via UIA ValuePattern.SetValue.
                        if (!_isSyncing || _isPaused) return;
                        string targetText = await ResolveMasterPastedOmniboxTextAsync(masterHwndSnap, sanitized);
                        if (!_isSyncing || _isPaused || string.IsNullOrEmpty(targetText)) return;
                        _lastOmniboxPastedText = targetText;
                        bool clipMatches = string.Equals(targetText, sanitized, StringComparison.Ordinal);
                        DispatchToSlaves(false, async slave =>
                        {
                            await PasteTextIntoSlaveOmniboxAsync(slave.Hwnd, targetText, clipboardMatchesText: clipMatches);
                        });
                    });
                }
                return;
            }

            if (ctrl && !alt)
            {
                if (vk is 0x41 or 0x5A or 0x58 or 0x08)
                {
                    int modVk = vk;
                    DispatchToSlaves(false, slave =>
                    {
                        Win32.SendWindowModifiedKey(slave.Hwnd, modVk, ctrl: true);
                        return Task.CompletedTask;
                    });
                    return;
                }
            }

            if (vk == 0x0D) // Enter in Omnibox!
            {
                bool usedImeInOmnibox = _omniboxUsedIme;
                bool needsUrlReconcile = _omniboxNeedsUrlReconcile;
                bool usedNavKeySincePaste = _omniboxUsedNavKeySincePaste;
                string? pastedOmniText = _lastOmniboxPastedText;
                Task pendingPaste = _pendingOmniboxPasteTask;
                // O10 fix: capture the pre-Enter Master URL NOW, at key-down time. The
                // physical Enter already navigates the Master, so fetching it after the
                // pending-paste wait (inside ExecuteOmniboxEnterAsync) returns the NEW url
                // and the reconcile safety net sees "no change" and never fires.
                Task<string?> masterBeforeEnterTask = _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                _chromeUiMode = false;
                _omniboxFocused = false;
                _omniboxUsedIme = false;
                _omniboxContextMenuOpen = false;
                _omniboxNeedsUrlReconcile = false;
                _omniboxUsedNavKeySincePaste = false;
                _lastOmniboxPastedText = null;

                _ = ExecuteOmniboxEnterAsync(
                    master,
                    kb.scanCode,
                    usedImeInOmnibox,
                    needsUrlReconcile,
                    usedNavKeySincePaste,
                    pastedOmniText,
                    pendingPaste,
                    masterBeforeEnterTask);
                return;
            }

            if (vk is 0x08 or 0x2E or 0x1B or 0x25 or 0x26 or 0x27 or 0x28 or 0x23 or 0x24 or 0x09)
            {
                if (vk is 0x26 or 0x28)
                    _omniboxUsedNavKeySincePaste = true;
                DispatchToSlaves(false, slave => { SendOmniboxKey(slave.Hwnd, vk, kb.scanCode); return Task.CompletedTask; });
                return;
            }

            if (!ctrl && !alt)
            {
                string? ch = Win32.TranslateVirtualKeyToChar((uint)vk, kb.scanCode, shift, caps);
                if (!string.IsNullOrEmpty(ch))
                {
                    string chCopy = ch;
                    Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;
                    DiagLog("master", "master-dispatch", $"branch=modeA-char vk=0x{vk:X2} scan=0x{kb.scanCode:X2} ch={QuoteOmni(chCopy)}");
                    DispatchToSlaves(false, slave => SendOmniboxStringAsync(slave.Hwnd, chCopy, sampler, caller: "modeA-char"));
                }
            }
            return;
        }

        // ==================== MODE B: MAIN WEB PAGE / FULL-TAB EXTENSION VIEWPORT ====================
        int modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);

        if (isPasteChord)
        {
            // Snapshot OS clipboard text ONCE on the synchronizer process (zero OpenClipboard contention across slaves!)
            string? clipText = Win32.TryGetClipboardUnicodeText();
            string sanitizedPre = SanitizeOmniboxPasteText(clipText);
            IntPtr masterHwndPre = master.Hwnd;
            bool focusWasUnknown = !_surfaceFocusKnownSinceStart;

            // Off the WH_KEYBOARD_LL thread, verify via UIA HasKeyboardFocus (and CDP when focus is unknown)
            // whether Master's Omnibox actually has focus so Ctrl+V is never misrouted to the web body.
            _pendingOmniboxPasteTask = Task.Run(async () =>
            {
                bool omniHasFocus = OmniboxAutomationHelper.IsOmniboxFocused(masterHwndPre);
                if (!omniHasFocus && focusWasUnknown)
                {
                    bool mainHasFocus = await _cdp.ProbeMainPageHasFocusAsync(master.DebugPort, master.Hwnd);
                    omniHasFocus = !mainHasFocus && !_surfaceFocusKnownSinceStart;
                }

                if (omniHasFocus)
                {
                    _chromeUiMode = true;
                    _omniboxFocused = true;
                    _surfaceFocusKnownSinceStart = true;
                    if (!string.IsNullOrEmpty(sanitizedPre))
                    {
                        if (!_isSyncing || _isPaused) return;
                        string targetText = await ResolveMasterPastedOmniboxTextAsync(masterHwndPre, sanitizedPre);
                        if (!_isSyncing || _isPaused || string.IsNullOrEmpty(targetText)) return;
                        _omniboxNeedsUrlReconcile = true;
                        _omniboxUsedNavKeySincePaste = false;
                        _lastOmniboxPastedText = targetText;
                        bool clipMatches = string.Equals(targetText, sanitizedPre, StringComparison.Ordinal);
                        DispatchToSlaves(false, async slave =>
                        {
                            await PasteTextIntoSlaveOmniboxAsync(slave.Hwnd, targetText, clipboardMatchesText: clipMatches);
                        });
                    }
                }
                else
                {
                    _surfaceFocusKnownSinceStart = true;
                    DispatchToSlaves(false, slave => _cdp.DispatchPasteAsync(slave.DebugPort, slave.Hwnd, clipText));
                }
            });
            return;
        }

        if (ctrl && !alt)
        {
            switch (vk)
            {
                case 0x41: // Ctrl+A
                    DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, 0x41, "a", "KeyA", modifiers, new[] { "selectAll" }, slave.Hwnd));
                    return;
                case 0x58: // Ctrl+X
                    DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, 0x58, "x", "KeyX", modifiers, new[] { "cut" }, slave.Hwnd));
                    return;
                case 0x5A: // Ctrl+Z
                    DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, 0x5A, "z", "KeyZ", modifiers, new[] { "undo" }, slave.Hwnd));
                    return;
                case 0x59: // Ctrl+Y
                    DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, 0x59, "y", "KeyY", modifiers, new[] { "redo" }, slave.Hwnd));
                    return;
                case 0x08: // Ctrl+Backspace
                    DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, 0x08, "Backspace", "Backspace", modifiers, new[] { "deleteWordBackward" }, slave.Hwnd));
                    return;
            }
        }

        if (TryMapSpecialKey(vk, out string keyName, out string keyCode))
        {
            if (vk == 0x74) // F5
            {
                DispatchToSlaves(false, slave => _cdp.ReloadAsync(slave.DebugPort, slave.Hwnd));
                return;
            }
            if (vk == 0x0D)
            {
                uint entScan = kb.scanCode;
                Task pendingPaste = _pendingOmniboxPasteTask;
                bool focusWasUnknown = !_surfaceFocusKnownSinceStart;
                Task<string?> masterBeforeEnterTask = _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                _ = Task.Run(async () =>
                {
                    if (pendingPaste != null && !pendingPaste.IsCompleted)
                    {
                        await Task.WhenAny(pendingPaste, Task.Delay(500));
                        if (!_isSyncing || _isPaused) return;
                    }

                    bool omniFocusedNow = _chromeUiMode || _omniboxNeedsUrlReconcile || OmniboxAutomationHelper.IsOmniboxFocused(master.Hwnd);
                    if (!omniFocusedNow && focusWasUnknown)
                    {
                        bool mainHasFocus = await _cdp.ProbeMainPageHasFocusAsync(master.DebugPort, master.Hwnd);
                        omniFocusedNow = !mainHasFocus;
                    }

                    if (omniFocusedNow)
                    {
                        bool usedIme = _omniboxUsedIme;
                        bool usedNav = _omniboxUsedNavKeySincePaste;
                        string? pastedTxt = _lastOmniboxPastedText;
                        _chromeUiMode = false;
                        _omniboxFocused = false;
                        _omniboxUsedIme = false;
                        _omniboxContextMenuOpen = false;
                        _omniboxNeedsUrlReconcile = false;
                        _omniboxUsedNavKeySincePaste = false;
                        _lastOmniboxPastedText = null;
                        _surfaceFocusKnownSinceStart = true;
                        await ExecuteOmniboxEnterAsync(
                            master,
                            entScan,
                            usedIme,
                            needsUrlReconcile: true,
                            usedNav,
                            pastedTxt,
                            Task.CompletedTask,
                            masterBeforeEnterTask);
                    }
                    else
                    {
                        _surfaceFocusKnownSinceStart = true;
                        DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, vk, keyName, keyCode, modifiers, null, slave.Hwnd));
                    }
                });
                return;
            }
            DispatchToSlaves(false, slave => _cdp.DispatchSpecialKeyAsync(slave.DebugPort, vk, keyName, keyCode, modifiers, null, slave.Hwnd));
            return;
        }

        if (!ctrl && !alt)
        {
            string? ch = Win32.TranslateVirtualKeyToChar((uint)vk, kb.scanCode, shift, caps);
            if (!string.IsNullOrEmpty(ch))
            {
                string chCopy = ch;
                long keyTick = Environment.TickCount64;
                Func<int>? sampler = _config.EnableLiveInputDelay ? _config.SampleInputDelayMs : null;

                if (!_surfaceFocusKnownSinceStart)
                {
                    _ = Task.Run(async () =>
                    {
                        bool mainHasFocus = await _cdp.ProbeMainPageHasFocusAsync(master.DebugPort, master.Hwnd);
                        if (!mainHasFocus && !_surfaceFocusKnownSinceStart)
                        {
                            _chromeUiMode = true;
                            _omniboxFocused = true;
                            _surfaceFocusKnownSinceStart = true;
                            DispatchToSlaves(false, async slave =>
                            {
                                FocusAndSelectAllSlaveOmnibox(slave.Hwnd);
                                await Task.Delay(15);
                                DiagLog(SlaveTag(slave.Hwnd), "master-dispatch", $"branch=modeB-char vk=0x{vk:X2} scan=0x{kb.scanCode:X2} ch={QuoteOmni(chCopy)}");
                                await SendOmniboxStringAsync(slave.Hwnd, chCopy, sampler, caller: "modeB-char");
                            });
                        }
                        else
                        {
                            _surfaceFocusKnownSinceStart = true;
                            RecordDirectTypedChar(DirectKeySurface.MainWeb, chCopy, keyTick);
                            DispatchToSlaves(false, async slave =>
                            {
                                if (sampler != null)
                                {
                                    int d = sampler();
                                    if (d > 0) await Task.Delay(d);
                                }
                                await _cdp.InsertTextAsync(slave.DebugPort, chCopy, null, false, slave.Hwnd);
                            });
                        }
                    });
                    return;
                }

                RecordDirectTypedChar(DirectKeySurface.MainWeb, chCopy, keyTick);
                DispatchToSlaves(false, async slave =>
                {
                    if (sampler != null)
                    {
                        int d = sampler();
                        if (d > 0) await Task.Delay(d);
                    }
                    await _cdp.InsertTextAsync(slave.DebugPort, chCopy, null, false, slave.Hwnd);
                });
            }
        }
    }

    private async Task ExecuteOmniboxEnterAsync(
        ProfileItem master,
        uint enterScan,
        bool usedImeInOmnibox,
        bool needsUrlReconcile,
        bool usedNavKeySincePaste,
        string? pastedOmniText,
        Task pendingPasteTask,
        Task<string?>? preCapturedMasterBeforeEnterTask = null)
    {
        try
        {
            Task<string?> masterBeforeEnterTask = preCapturedMasterBeforeEnterTask
                ?? _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);

            if (pendingPasteTask != null && !pendingPasteTask.IsCompleted)
            {
                await Task.WhenAny(pendingPasteTask, Task.Delay(500));
                if (!_isSyncing || _isPaused) return;
                if (_omniboxNeedsUrlReconcile) needsUrlReconcile = true;
                if (!string.IsNullOrEmpty(_lastOmniboxPastedText)) pastedOmniText = _lastOmniboxPastedText;
                _omniboxNeedsUrlReconcile = false;
                _lastOmniboxPastedText = null;
            }

            if (usedImeInOmnibox)
            {
                string? navUrl = null;
                for (int attempt = 0; attempt < 6; attempt++)
                {
                    await Task.Delay(350);
                    if (!_isSyncing || _isPaused) return;
                    string? masterUrl = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                    if (!string.IsNullOrWhiteSpace(masterUrl) && !masterUrl.StartsWith("chrome://newtab", StringComparison.OrdinalIgnoreCase))
                    {
                        navUrl = masterUrl;
                        break;
                    }
                }
                if (string.IsNullOrWhiteSpace(navUrl) && !string.IsNullOrWhiteSpace(pastedOmniText))
                    navUrl = NormalizePastedUrlTarget(pastedOmniText);
                if (!string.IsNullOrWhiteSpace(navUrl))
                {
                    string targetNav = navUrl;
                    DispatchToSlaves(false, async slave =>
                    {
                        await _cdp.OpenUrlAsync(slave.DebugPort, targetNav, inNewTab: false, slave.Hwnd);
                        await Task.Delay(250);
                        await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
                    });
                }
                return;
            }

            var preEnterUrls = new ConcurrentDictionary<int, string>();
            var slaveSnapshotTasks = new List<Task>();
            foreach (var s in _getOrderedSlaves())
            {
                if (s.IsRunning && s.DebugPort > 0)
                {
                    var slaveSnap = s;
                    slaveSnapshotTasks.Add(Task.Run(async () =>
                    {
                        try { preEnterUrls[slaveSnap.DebugPort] = await _cdp.GetActiveTabUrlAsync(slaveSnap.DebugPort, slaveSnap.Hwnd) ?? ""; }
                        catch { }
                    }));
                }
            }
            if (slaveSnapshotTasks.Count > 0)
                await Task.WhenAny(Task.WhenAll(slaveSnapshotTasks), Task.Delay(120));

            // O11: snapshot the Master Omnibox text once, before any slave work, so the
            // per-slave decisions below all compare against the same target.
            OmniboxAutomationHelper.TryGetOmniboxText(master.Hwnd, out string masterOmniText);
            if (string.IsNullOrEmpty(masterOmniText)) masterOmniText = pastedOmniText ?? string.Empty;
            DiagLog("master", "enter-master-text", $"omnibox={QuoteOmni(masterOmniText)} pasted={QuoteOmni(pastedOmniText)}");
            DispatchToSlaves(false, async slave =>
            {
                // O11: align the slave Omnibox to the Master (text + selection) BEFORE
                // sending Enter, then verify the text is still intact. A native Enter is
                // only sent when the text matches the Master exactly; otherwise the
                // reconcile pass below navigates via CDP instead of risking a stray key.
                bool aligned = AlignSlaveOmnibox(master, slave, "enter");
                bool ready = aligned && await EnsureSlaveOmniboxReadyAsync(slave.Hwnd, masterOmniText, "enter");
                DiagLog(SlaveTag(slave.Hwnd), "enter-decision", $"aligned={aligned} ready={ready} send-native-enter={ready}");
                if (ready)
                {
                    // DIAG BUILD: snapshot Omnibox text at the exact moment before native Enter.
                    OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string preEnterText);
                    DiagLog(SlaveTag(slave.Hwnd), "diag-enter-pre", $"expected={QuoteOmni(masterOmniText)} pre-enter={QuoteOmni(preEnterText)}");
                    SendOmniboxKey(slave.Hwnd, 0x0D, enterScan);
                    string? slaveAfterUrl = null;
                    string? masterAfterUrl = null;
                    bool navigatedSame = false;
                    for (int poll = 0; poll < 3; poll++)
                    {
                        await Task.Delay(300);
                        try { slaveAfterUrl = await _cdp.GetActiveTabUrlAsync(slave.DebugPort, slave.Hwnd); } catch { }
                        try { masterAfterUrl = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd); } catch { }
                        if (!string.IsNullOrEmpty(slaveAfterUrl) && !string.IsNullOrEmpty(masterAfterUrl) &&
                            string.Equals(slaveAfterUrl, masterAfterUrl, StringComparison.Ordinal))
                        {
                            navigatedSame = true;
                            break;
                        }
                    }
                    if (navigatedSame)
                    {
                        DiagLog(SlaveTag(slave.Hwnd), "enter-navigated", $"slave-url={QuoteOmni(slaveAfterUrl)} master-url={QuoteOmni(masterAfterUrl)}; navigated to the same URL, skipping stale pre-Enter text check");
                    }
                    else
                    {
                        OmniboxAutomationHelper.TryGetOmniboxText(master.Hwnd, out string liveMasterText);
                        string restoreTarget = !string.IsNullOrWhiteSpace(liveMasterText) ? liveMasterText : masterOmniText;
                        await VerifyAndRestoreSlaveOmniboxTextAsync(slave.Hwnd, restoreTarget, "enter-after-key");
                    }
                    // DIAG BUILD: navigation completes only later; log the Omnibox text at +1s/+3s
                    // so the log shows whether a dirty suffix appears after navigation.
                    _ = Task.Run(async () =>
                    {
                        await Task.Delay(1000);
                        OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string t1s);
                        DiagLog(SlaveTag(slave.Hwnd), "diag-enter-plus1s", $"expected={QuoteOmni(masterOmniText)} text={QuoteOmni(t1s)}");
                        await Task.Delay(2000);
                        OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string t3s);
                        DiagLog(SlaveTag(slave.Hwnd), "diag-enter-plus3s", $"expected={QuoteOmni(masterOmniText)} text={QuoteOmni(t3s)}");
                    });
                }
                await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
            });

            // Also refresh Master's active tab binding & viewport metrics after Omnibox Enter navigation
            _ = Task.Run(async () =>
            {
                await Task.Delay(320);
                if (_isSyncing && !_isPaused)
                    await _cdp.RefreshActiveTabBindingAsync(master.DebugPort, master.Hwnd);
            });

            // Always run post-Enter URL reconciliation as a safety net (no-op if Slave already navigated natively)
            _ = Task.Run(async () =>
            {
                string? masterBeforeEnterUrl = null;
                try { masterBeforeEnterUrl = await masterBeforeEnterTask; } catch { }
                await Task.Delay(60);
                await ReconcileOmniboxNavigationAfterPasteAsync(master, masterBeforeEnterUrl, pastedOmniText, preEnterUrls);
            });
        }
        catch { }
    }

    private async Task ReconcileOmniboxNavigationAfterPasteAsync(
        ProfileItem master,
        string? masterBeforeEnterUrl,
        string? pastedText,
        ConcurrentDictionary<int, string> preEnterSlaveUrls)
    {
        try
        {
            string? masterAfterUrl = null;
            for (int attempt = 0; attempt < 12; attempt++)
            {
                await Task.Delay(350);
                if (!_isSyncing || _isPaused) return;
                masterAfterUrl = await _cdp.GetActiveTabUrlAsync(master.DebugPort, master.Hwnd);
                if (!string.IsNullOrWhiteSpace(masterAfterUrl) &&
                    !string.Equals(masterAfterUrl, masterBeforeEnterUrl, StringComparison.Ordinal))
                {
                    break;
                }
            }

            // O10 fix: the pasted text is a usable fallback target when the Master URL
            // cannot be used (Master still on newtab / navigation slower than the poll
            // window / pre-Enter snapshot already equal to the new URL). "baidu.com"
            // normalizes to https://www.baidu.com/; search queries return null.
            string? fallbackUrl = NormalizePastedUrlTarget(pastedText);
            string? targetUrl = masterAfterUrl;
            bool masterMoved = !string.IsNullOrWhiteSpace(masterAfterUrl) &&
                               !string.Equals(masterAfterUrl, masterBeforeEnterUrl, StringComparison.Ordinal) &&
                               !masterAfterUrl.StartsWith("chrome://newtab", StringComparison.OrdinalIgnoreCase);
            if (!masterMoved)
            {
                if (string.IsNullOrWhiteSpace(fallbackUrl) ||
                    (!string.IsNullOrEmpty(masterBeforeEnterUrl) &&
                     string.Equals(CdpController.NormalizeUrl(fallbackUrl), CdpController.NormalizeUrl(masterBeforeEnterUrl), StringComparison.OrdinalIgnoreCase)))
                {
                    // Never reconcile against a stale pre-Enter Master URL if Master is still resolving slow DNS/TLS!
                    return;
                }
                targetUrl = fallbackUrl;
            }
            if (string.IsNullOrWhiteSpace(targetUrl)) return;

            bool masterIsSearch = IsSearchEngineResultsUrl(targetUrl);

            DispatchToSlaves(false, async slave =>
            {
                string? slaveAfterUrl = await _cdp.GetActiveTabUrlAsync(slave.DebugPort, slave.Hwnd);
                preEnterSlaveUrls.TryGetValue(slave.DebugPort, out string? slaveBeforeUrl);

                bool slaveStillOnBlankOrBefore =
                    (!string.IsNullOrEmpty(slaveBeforeUrl) && string.Equals(slaveAfterUrl, slaveBeforeUrl, StringComparison.Ordinal)) ||
                    (string.IsNullOrEmpty(slaveBeforeUrl) &&
                     (string.IsNullOrEmpty(slaveAfterUrl) ||
                      slaveAfterUrl.StartsWith("chrome://newtab", StringComparison.OrdinalIgnoreCase) ||
                      string.Equals(slaveAfterUrl, "about:blank", StringComparison.OrdinalIgnoreCase) ||
                      (!string.IsNullOrEmpty(masterBeforeEnterUrl) && string.Equals(slaveAfterUrl, masterBeforeEnterUrl, StringComparison.Ordinal))));

                bool slaveStuck = slaveStillOnBlankOrBefore &&
                                  !string.Equals(targetUrl, slaveAfterUrl, StringComparison.Ordinal);
                bool searchMismatch = !string.IsNullOrEmpty(slaveAfterUrl) &&
                                      IsSearchEngineResultsUrl(slaveAfterUrl) != masterIsSearch;

                if (slaveStuck || searchMismatch)
                {
                    // Always navigate to Master's actual final URL (preserving any post-paste edits such as Backspace/suffix changes!),
                    // or to the normalized pasted URL when the Master URL itself was unusable.
                    await _cdp.OpenUrlAsync(slave.DebugPort, targetUrl, inNewTab: false, slave.Hwnd);
                    await Task.Delay(220);
                    await _cdp.RefreshActiveTabBindingAsync(slave.DebugPort, slave.Hwnd);
                    OmniboxAutomationHelper.TryGetOmniboxText(slave.Hwnd, out string afterNavText);
                    DiagLog(SlaveTag(slave.Hwnd), "reconcile-navigated", $"target={QuoteOmni(targetUrl)} omni-after={QuoteOmni(afterNavText)}");
                }
                else
                {
                    DiagLog(SlaveTag(slave.Hwnd), "reconcile-noop", $"slave-url={QuoteOmni(slaveAfterUrl)} target={QuoteOmni(targetUrl)}");
                }
            });
        }
        catch { }
    }

    private void SchedulePostZoomMetricsRefresh(ProfileItem master)
    {
        long gen = Interlocked.Increment(ref _zoomMetricsRefreshGen);
        _ = Task.Run(async () =>
        {
            await Task.Delay(120);
            if (Volatile.Read(ref _zoomMetricsRefreshGen) != gen || !_isSyncing || _isPaused)
                return;
            var targets = _getOrderedSlaves()
                .Where(s => s.IsRunning && s.DebugPort > 0)
                .Select(s => (s.DebugPort, s.Hwnd))
                .Append((master.DebugPort, master.Hwnd))
                .ToList();
            _cdp.InvalidateAllMetrics(targets);
        });
    }

    private void SchedulePostWheelScrollCalibration(
        ProfileItem master,
        double masterCssX,
        double masterCssY,
        double masterCssW,
        double masterCssH,
        double normX,
        double normY)
    {
        if (master.DebugPort <= 0) return;
        // A: configurable/optional post-wheel calibration (was hard-coded 180ms + 2px).
        if (!_config.EnableWheelCalibration) return;
        int delayMs = Math.Clamp(_config.WheelCalibrationDelayMs, 30, 2000);
        double tolerancePx = Math.Clamp(_config.WheelCalibrationTolerancePx, 0.0, 200.0);
        long seq = Interlocked.Increment(ref _wheelCalibrateSeq);
        _ = Task.Run(async () =>
        {
            await Task.Delay(delayMs);
            if (Volatile.Read(ref _wheelCalibrateSeq) != seq || !_isSyncing || _isPaused)
                return;

            var snap = await _cdp.ReadMasterScrollSnapshotAsync(master.DebugPort, master.Hwnd, masterCssX, masterCssY);
            if (snap == null || Volatile.Read(ref _wheelCalibrateSeq) != seq || !_isSyncing || _isPaused)
                return;

            var slaves = _getOrderedSlaves()
                .Where(s => s.IsRunning && s.DebugPort > 0 && ValidateSlaveHwnd(s))
                .ToList();
            if (slaves.Count == 0) return;

            await Task.WhenAll(slaves.Select(s =>
                _cdp.AlignSlaveScrollSnapshotAsync(
                    s.DebugPort, s.Hwnd, snap,
                    masterCssX, masterCssY, masterCssW, masterCssH, normX, normY, tolerancePx)));
        });
    }

    private static bool IsSearchEngineResultsUrl(string url)
        => url.Contains("google.com/search", StringComparison.OrdinalIgnoreCase) ||
           url.Contains("bing.com/search", StringComparison.OrdinalIgnoreCase) ||
           url.Contains("baidu.com/s?", StringComparison.OrdinalIgnoreCase) ||
           url.Contains("duckduckgo.com/?q=", StringComparison.OrdinalIgnoreCase);

    private (string Type, string Button, int ButtonsMask, int ClickCount) MapCdpMouseAction(int msg, Win32.POINT pt)
    {
        if (msg == Win32.WM_LBUTTONDOWN)
        {
            long now = Environment.TickCount64;
            uint dblMs = Math.Clamp(Win32.GetDoubleClickTime(), 250u, 800u);
            if (now - _lastLeftClickTick <= dblMs &&
                Math.Abs(pt.X - _lastLeftClickPt.X) <= 6 &&
                Math.Abs(pt.Y - _lastLeftClickPt.Y) <= 6)
            {
                _currentClickStreak = Math.Min(3, _currentClickStreak + 1);
            }
            else
            {
                _currentClickStreak = 1;
            }
            _lastLeftClickTick = now;
            _lastLeftClickPt = pt;
            return ("mousePressed", "left", 1, _currentClickStreak);
        }
        return msg switch
        {
            Win32.WM_LBUTTONUP => ("mouseReleased", "left", 0, _currentClickStreak),
            Win32.WM_RBUTTONDOWN => ("mousePressed", "right", 2, 1),
            Win32.WM_RBUTTONUP => ("mouseReleased", "right", 0, 1),
            Win32.WM_MBUTTONDOWN => ("mousePressed", "middle", 4, 1),
            Win32.WM_MBUTTONUP => ("mouseReleased", "middle", 0, 1),
            _ => ("mouseMoved", _leftButtonDownInMaster ? "left" : "none", _leftButtonDownInMaster ? 1 : 0, 0),
        };
    }

    private static int CurrentCdpModifiers()
    {
        bool alt = (Win32.GetAsyncKeyState(Win32.VK_MENU) & 0x8000) != 0;
        bool ctrl = (Win32.GetAsyncKeyState(Win32.VK_CONTROL) & 0x8000) != 0;
        bool shift = (Win32.GetAsyncKeyState(Win32.VK_SHIFT) & 0x8000) != 0;
        return (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
    }

    private static bool TryMapSpecialKey(int vk, out string key, out string code)
    {
        (key, code) = vk switch
        {
            0x08 => ("Backspace", "Backspace"),
            0x09 => ("Tab", "Tab"),
            0x0D => ("Enter", "Enter"),
            0x1B => ("Escape", "Escape"),
            0x20 => (" ", "Space"),
            0x21 => ("PageUp", "PageUp"),
            0x22 => ("PageDown", "PageDown"),
            0x23 => ("End", "End"),
            0x24 => ("Home", "Home"),
            0x25 => ("ArrowLeft", "ArrowLeft"),
            0x26 => ("ArrowUp", "ArrowUp"),
            0x27 => ("ArrowRight", "ArrowRight"),
            0x28 => ("ArrowDown", "ArrowDown"),
            0x2D => ("Insert", "Insert"),
            0x2E => ("Delete", "Delete"),
            0x74 => ("F5", "F5"),
            _ => ("", ""),
        };
        return !string.IsNullOrEmpty(key);
    }

    public void Dispose()
    {
        StopSync();
        _serialChannel.Writer.TryComplete();
        foreach (var kv in _parallelSlaveChannels)
            kv.Value.Writer.TryComplete();
    }
}
