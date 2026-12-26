using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

public sealed class SidecarHotkeysDto
{
    public string StartPause { get; set; } = SyncConfig.DefaultHotkeyStartPause;
    public string StopSync { get; set; } = SyncConfig.DefaultHotkeyStopSync;
    public string ToggleBar { get; set; } = SyncConfig.DefaultHotkeyToggleBar;
    public string ShowWindows { get; set; } = SyncConfig.DefaultHotkeyShowWindows;
}

public sealed class SidecarAvoidRegionDto
{
    public int Left { get; set; }
    public int Top { get; set; }
    public int Width { get; set; }
    public int Height { get; set; }
}

public sealed class SidecarCustomLayoutDto
{
    public bool Advanced { get; set; }
    public bool FollowMasterMove { get; set; }
    public int Rows { get; set; } = 2;
    public int Cols { get; set; } = 2;
    public bool AllowOverflowX { get; set; }
    public bool AllowOverflowY { get; set; }
    public int GapPx { get; set; }
    public int GapYPx { get; set; }
    public int StartX { get; set; }
    public int StartY { get; set; }
    public int Width { get; set; } = 800;
    public int Height { get; set; } = 600;
}

public sealed class SidecarWireConfig
{
    public bool SyncKeyboard { get; set; } = true;
    public bool SyncMouseClick { get; set; } = true;
    public bool SyncMouseWheel { get; set; } = true;
    public bool SyncMouseMove { get; set; } = true;
    public string InputMode { get; set; } = "Hybrid";
    public bool UseWin32Input { get; set; } = true;
    public bool EnableWheelMerge { get; set; } = true;
    public int WheelMergeTimeoutMs { get; set; } = 20;
    public bool SuppressCtrlCX { get; set; } = true;
    public bool EnableScrollCombination { get; set; } = true;
    public bool EnableWheelCalibration { get; set; } = false;
    public int WheelCalibrationDelayMs { get; set; } = 180;
    public double WheelCalibrationTolerancePx { get; set; } = 2.0;
    public bool EnableClickDelay { get; set; }
    public double ClickDelayMinSec { get; set; } = 0.05;
    public double ClickDelayMaxSec { get; set; } = 0.30;
    public string DelayRule { get; set; } = "Serial";
    public bool EnableTypeDelay { get; set; }
    public double TypeDelayMinSec { get; set; } = 0.02;
    public double TypeDelayMaxSec { get; set; } = 0.10;
    public string SortRule { get; set; } = "SerialAsc";
    public string AutoTileOnStart { get; set; } = "Uniform";
    public bool ShowFloatingBar { get; set; } = true;
    public string MasterPosition { get; set; } = "AlwaysFirst";
    public int MasterFixedIndex { get; set; } = 1;
    public SidecarHotkeysDto Hotkeys { get; set; } = new();
    public SidecarAvoidRegionDto AvoidRegion { get; set; } = new();
    public SidecarCustomLayoutDto CustomLayout { get; set; } = new();
    public string DisplaySelectMode { get; set; } = DisplaySelectModes.Single;
    public List<string> SelectedDisplayIds { get; set; } = new();
    public string MainDisplayId { get; set; } = "";
    public string LastLayoutMethod { get; set; } = "";
}

public sealed class SyncRosterEntryDto
{
    public string ProfileId { get; set; } = "";
    public int SerialNumber { get; set; }
    public string DisplayNo { get; set; } = "";
    public string Name { get; set; } = "";
    public int Pid { get; set; }
    public int DebugPort { get; set; }
    public int FpMaxWidthDip { get; set; }
    public int FpMaxHeightDip { get; set; }
}

public sealed class SyncStateSnapshotDto
{
    public string Status { get; set; } = "stopped";
    public string? MasterProfileId { get; set; }
    public List<string> SlaveProfileIds { get; set; } = new();
    public int ActiveSlaveCount { get; set; }
    public bool FloatingBarVisible { get; set; }
    public SidecarWireConfig Config { get; set; } = new();
    public string? LastError { get; set; }
}

public sealed class BatchInputEntryDto
{
    public string ProfileId { get; set; } = "";
    public string Text { get; set; } = "";
}

internal sealed class SidecarResponseEnvelope
{
    public string Type => "response";
    public string Id { get; init; } = "";
    public bool Ok { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Error { get; init; }

    public required SyncStateSnapshotDto State { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public object? Data { get; init; }
}

internal sealed class SidecarEventEnvelope
{
    public string Type => "event";
    public required string Event { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Reason { get; init; }

    public required SyncStateSnapshotDto State { get; init; }
}

internal sealed class SidecarSyncEventEnvelope
{
    public string Type => "event";
    public string Event => "syncEvent";
    public required SyncReceiptEventDto Payload { get; init; }
}

/// <summary>
/// Headless STA UI Sidecar Host for mlio (`--sidecar [--parent-pid &lt;pid&gt;]`).
/// Runs WH_MOUSE_LL / WH_KEYBOARD_LL hooks, FloatingBarWindow (WS_EX_NOACTIVATE), and auxiliary dialogs
/// cleanly on the WPF STA dispatcher while communicating over UTF-8 JSON-Lines stdin/stdout.
/// </summary>
public sealed class SidecarHost : ISyncBarHost, IDisposable
{
    private static readonly JsonSerializerOptions JsonOutOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
        WriteIndented = false,
    };

    private static readonly JsonSerializerOptions JsonInOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly System.Windows.Application _app;
    private readonly int _parentPid;
    private readonly WindowTracker _tracker = new();
    private readonly CdpController _cdp = new();
    private readonly GlobalInputSyncService _syncService;
    private readonly DispatcherTimer _windowMonitorTimer;
    private readonly MasterResizeFollowWatcher _masterResizeWatcher;
    private readonly MasterWindowIndicatorService _masterIndicator = new();
    private readonly CancellationTokenSource _shutdownCts = new();
    private readonly object _stdoutLock = new();
    private readonly StreamReader _stdinReader;
    private readonly StreamWriter _stdoutWriter;

    private GlobalHotkeyManager? _hotkeyManager;
    private FloatingBarWindow? _floatingBar;
    private BatchInputDialog? _batchInputDialog;
    private ProfileItem? _master;
    private List<ProfileItem> _slaves = new();
    private string? _lastError;
    private int _suppressConfigEventDepth;
    private int _shuttingDown;
    private int _monitorBusy;

    public SyncConfig Config { get; }

    public SidecarHost(System.Windows.Application app, int parentPid)
    {
        _app = app;
        _parentPid = parentPid;

        var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
        try
        {
            Console.InputEncoding = utf8NoBom;
            Console.OutputEncoding = utf8NoBom;
        }
        catch (IOException)
        {
            // Expected on WinExe without an attached console buffer when spawned with redirected pipes.
        }

        _stdinReader = new StreamReader(Console.OpenStandardInput(), utf8NoBom, detectEncodingFromByteOrderMarks: false);
        _stdoutWriter = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom)
        {
            NewLine = "\n",
            AutoFlush = true,
        };

        Config = new SyncConfig
        {
            SyncKeyboard = true,
            SyncMouseClick = true,
            SyncMouseWheel = true,
            SyncMouseMove = true,
            EnableClickDelay = false,
            ClickDelayMinSec = 0.05,
            ClickDelayMaxSec = 0.30,
            DelayRule = ClickDelayRule.Serial,
            EnableLiveInputDelay = false,
            InputDelayMinSec = 0.02,
            InputDelayMaxSec = 0.10,
            SortOrder = WindowSortOrder.BySerialAsc,
            AutoTileOnStart = "Uniform",
            ShowFloatingBar = true,
        };
        Config.PropertyChanged += OnConfigPropertyChanged;

        _syncService = new GlobalInputSyncService(
            GetMasterProfile,
            GetOrderedActiveSlaves,
            Config,
            _cdp,
            _ => { });

        _windowMonitorTimer = new DispatcherTimer(DispatcherPriority.Background, _app.Dispatcher)
        {
            Interval = TimeSpan.FromMilliseconds(600),
        };
        _windowMonitorTimer.Tick += (_, _) => ReconcileLiveWindowsTick();
        _masterResizeWatcher = new MasterResizeFollowWatcher(
            _app.Dispatcher,
            GetMasterProfile,
            OnMasterWindowResized,
            OnMasterWindowMoved);
    }

    private void OnMasterWindowResized(int newX, int newY, int newW, int newH)
    {
        if (!_syncService.IsSyncing)
        {
            _masterResizeWatcher.Stop();
            return;
        }
        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;

        var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
            synced,
            Config,
            Config.CustomLayoutRows,
            Config.CustomLayoutAllowOverflowX,
            Config.CustomLayoutAllowOverflowY,
            overrideMasterW: newW,
            overrideMasterH: newH,
            floatingBarHwnd: FloatingBarHwnd,
            instant: true,
            originX: Config.CustomLayoutFollowMasterMove ? newX : null,
            originY: Config.CustomLayoutFollowMasterMove ? newY : null);
        _masterResizeWatcher.NotifyProgrammaticLayout(ax, ay, aw, ah);
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
    }

    private void OnMasterWindowMoved(int newX, int newY, int newW, int newH)
    {
        if (!_syncService.IsSyncing)
        {
            _masterResizeWatcher.Stop();
            return;
        }
        if (!Config.CustomLayoutFollowMasterMove) return;

        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;

        int ax, ay, aw, ah;
        if (!Config.CustomLayoutAdvanced)
        {
            (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                synced,
                Config,
                Config.CustomLayoutRows,
                allowOverflowX: true,
                allowOverflowY: true,
                overrideMasterW: newW,
                overrideMasterH: newH,
                floatingBarHwnd: FloatingBarHwnd,
                instant: true,
                originX: newX,
                originY: newY);
        }
        else
        {
            (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                synced,
                Config,
                Config.CustomLayoutCols,
                Config.CustomLayoutStartX,
                Config.CustomLayoutStartY,
                Config.CustomLayoutWidth,
                Config.CustomLayoutHeight,
                Config.CustomLayoutGapPx,
                Config.CustomLayoutGapYPx,
                floatingBarHwnd: FloatingBarHwnd,
                absoluteOriginX: newX,
                absoluteOriginY: newY,
                instant: true);
        }

        _masterResizeWatcher.NotifyProgrammaticLayout(ax, ay, aw, ah);
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
    }

    public void Start()
    {
        _syncService.SyncReceiptEmitted += OnSyncReceiptEmitted;
        RegisterMessageOnlyHotkeys();
        WriteEvent("ready", reason: null);

        if (_parentPid > 0)
        {
            _ = Task.Run(() => MonitorParentProcessAsync(_parentPid, _shutdownCts.Token));
        }

        _ = Task.Run(() => ReadStdinLoopAsync(_shutdownCts.Token));
    }

    private void OnConfigPropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (Volatile.Read(ref _suppressConfigEventDepth) > 0 || Volatile.Read(ref _shuttingDown) != 0)
            return;

        _app.Dispatcher.BeginInvoke(() =>
        {
            if (Volatile.Read(ref _shuttingDown) != 0) return;
            _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
            WriteEvent("stateChanged", "floatingBarConfigChanged");
        });
    }

    private void RegisterMessageOnlyHotkeys()
    {
        Interlocked.Increment(ref _suppressConfigEventDepth);
        try
        {
            var disk = SyncConfig.LoadOrDefault();
            Config.HotkeyStartPause = disk.HotkeyStartPause;
            Config.HotkeyStopSync = disk.HotkeyStopSync;
            Config.HotkeyToggleBar = disk.HotkeyToggleBar;
            Config.HotkeyShowWindows = disk.HotkeyShowWindows;
            Config.AvoidRegionLeft = disk.AvoidRegionLeft;
            Config.AvoidRegionTop = disk.AvoidRegionTop;
            Config.AvoidRegionWidth = disk.AvoidRegionWidth;
            Config.AvoidRegionHeight = disk.AvoidRegionHeight;
            Config.CustomLayoutAdvanced = disk.CustomLayoutAdvanced;
            Config.CustomLayoutFollowMasterMove = disk.CustomLayoutFollowMasterMove;
            Config.CustomLayoutRows = disk.CustomLayoutRows;
            Config.CustomLayoutAllowOverflowY = disk.CustomLayoutAllowOverflowY;
            Config.CustomLayoutAllowOverflowX = disk.CustomLayoutAllowOverflowX;
            Config.CustomLayoutCols = disk.CustomLayoutCols;
            Config.CustomLayoutStartX = disk.CustomLayoutStartX;
            Config.CustomLayoutStartY = disk.CustomLayoutStartY;
            Config.CustomLayoutWidth = disk.CustomLayoutWidth;
            Config.CustomLayoutHeight = disk.CustomLayoutHeight;
            Config.CustomLayoutGapPx = disk.CustomLayoutGapPx;
            Config.CustomLayoutGapYPx = disk.CustomLayoutGapYPx;

            _hotkeyManager ??= new GlobalHotkeyManager(_app.Dispatcher, OnGlobalHotkeyTriggered);
            _hotkeyManager.UpdateBindings(
                Config.HotkeyStartPause,
                Config.HotkeyStopSync,
                Config.HotkeyToggleBar,
                Config.HotkeyShowWindows);
        }
        catch { }
        finally
        {
            Interlocked.Decrement(ref _suppressConfigEventDepth);
        }
    }

    private void UnregisterMessageOnlyHotkeys()
    {
        try
        {
            _hotkeyManager?.Dispose();
            _hotkeyManager = null;
        }
        catch { }
    }

    private void OnGlobalHotkeyTriggered(SyncHotkeyAction action)
    {
        if (Volatile.Read(ref _shuttingDown) != 0) return;
        switch (action)
        {
            case SyncHotkeyAction.StartPause:
                if (_syncService.IsSyncing)
                {
                    _syncService.PauseResumeSync();
                    _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
                    RefreshMasterIndicator();
                    WriteEvent("stateChanged", _syncService.IsPaused ? "hotkeyPaused" : "hotkeyResumed");
                }
                break;

            case SyncHotkeyAction.StopSync:
                if (_syncService.IsSyncing)
                {
                    StopSyncCore();
                    _lastError = null;
                    WriteEvent("stateChanged", "hotkeyStopped");
                }
                break;

            case SyncHotkeyAction.ToggleBar:
                {
                    bool nextVis = !IsFloatingBarVisible();
                    SetFloatingBarVisibleCore(nextVis, updateConfigPref: true);
                    WriteEvent("stateChanged", "hotkeyFloatingBar");
                }
                break;

            case SyncHotkeyAction.ShowWindows:
                {
                    var synced = GetOrderedSyncedProfiles();
                    if (synced.Count > 0)
                    {
                        LayoutEngine.BringAllToFront(synced, FloatingBarHwnd);
                        WriteEvent("stateChanged", "hotkeyBringToFront");
                    }
                }
                break;
        }
    }

    private async Task MonitorParentProcessAsync(int parentPid, CancellationToken ct)
    {
        try
        {
            Process? proc = null;
            try
            {
                proc = Process.GetProcessById(parentPid);
            }
            catch (ArgumentException)
            {
                await InitiateShutdownAsync(writeResponseId: null);
                return;
            }

            using (proc)
            {
                try
                {
                    await proc.WaitForExitAsync(ct);
                    if (!ct.IsCancellationRequested)
                        await InitiateShutdownAsync(writeResponseId: null);
                    return;
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch
                {
                    // Fallback polling if process wait handle is restricted
                }
            }

            while (!ct.IsCancellationRequested)
            {
                if (!Win32.IsProcessAlive((uint)parentPid))
                {
                    await InitiateShutdownAsync(writeResponseId: null);
                    return;
                }
                await Task.Delay(500, ct);
            }
        }
        catch (OperationCanceledException) { }
        catch
        {
            if (!ct.IsCancellationRequested)
                await InitiateShutdownAsync(writeResponseId: null);
        }
    }

    private async Task ReadStdinLoopAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                string? line = await _stdinReader.ReadLineAsync();
                if (line == null)
                {
                    await InitiateShutdownAsync(writeResponseId: null);
                    return;
                }

                if (string.IsNullOrWhiteSpace(line))
                    continue;

                await ProcessRequestLineAsync(line);
            }
        }
        catch (OperationCanceledException) { }
        catch
        {
            if (!ct.IsCancellationRequested)
                await InitiateShutdownAsync(writeResponseId: null);
        }
    }

    private async Task ProcessRequestLineAsync(string rawLine)
    {
        string reqId = "";
        string cmd = "";
        JsonElement paramsEl = default;
        bool hasParams = false;

        try
        {
            using var doc = JsonDocument.Parse(rawLine);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                await WriteErrorFromDispatcherAsync("", "Request root must be a JSON object.");
                return;
            }

            if (root.TryGetProperty("id", out var idProp))
            {
                reqId = idProp.ValueKind == JsonValueKind.String
                    ? (idProp.GetString() ?? "")
                    : idProp.GetRawText();
            }

            if (root.TryGetProperty("cmd", out var cmdProp) && cmdProp.ValueKind == JsonValueKind.String)
            {
                cmd = cmdProp.GetString() ?? "";
            }

            if (root.TryGetProperty("params", out var pProp) && pProp.ValueKind == JsonValueKind.Object)
            {
                paramsEl = pProp.Clone();
                hasParams = true;
            }
        }
        catch (Exception ex)
        {
            await WriteErrorFromDispatcherAsync(reqId, $"Invalid JSON request: {ex.Message}");
            return;
        }

        if (string.IsNullOrWhiteSpace(cmd))
        {
            await WriteErrorFromDispatcherAsync(reqId, "Missing 'cmd' field in request.");
            return;
        }

        if (string.Equals(cmd, "shutdown", StringComparison.OrdinalIgnoreCase))
        {
            await InitiateShutdownAsync(writeResponseId: reqId);
            return;
        }

        try
        {
            var op = await _app.Dispatcher.InvokeAsync(() => DispatchCommandOnStaAsync(reqId, cmd, hasParams ? paramsEl : null));
            await op;
        }
        catch (Exception ex)
        {
            await WriteErrorFromDispatcherAsync(reqId, ex.Message);
        }
    }

    private async Task WriteErrorFromDispatcherAsync(string reqId, string errorMsg)
    {
        try
        {
            var snap = await _app.Dispatcher.InvokeAsync(BuildStateSnapshot);
            WriteJsonLine(new SidecarResponseEnvelope
            {
                Id = reqId,
                Ok = false,
                Error = errorMsg,
                State = snap,
            });
        }
        catch { }
    }

    private async Task DispatchCommandOnStaAsync(string id, string cmd, JsonElement? paramsEl)
    {
        try
        {
            switch (cmd)
            {
                case "status":
                {
                    ReconcileSyncedWindowsSilent();
                    WriteOkResponse(id);
                    return;
                }

                case "start":
                {
                    await HandleStartCommandAsync(id, paramsEl);
                    return;
                }

                case "updateRoster":
                {
                    await HandleUpdateRosterCommandAsync(id, paramsEl);
                    return;
                }

                case "pause":
                {
                    if (!_syncService.IsSyncing)
                    {
                        FailCommand(id, "Synchronizer is not currently running.");
                        return;
                    }
                    if (!_syncService.IsPaused)
                        _syncService.PauseResumeSync();

                    _lastError = null;
                    _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
                    RefreshMasterIndicator();
                    WriteOkResponse(id);
                    return;
                }

                case "resume":
                {
                    if (!_syncService.IsSyncing)
                    {
                        FailCommand(id, "Synchronizer is not currently paused or running.");
                        return;
                    }
                    if (_syncService.IsPaused)
                        _syncService.PauseResumeSync();

                    _lastError = null;
                    _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
                    RefreshMasterIndicator();
                    WriteOkResponse(id);
                    return;
                }

                case "stop":
                {
                    StopSyncCore();
                    _lastError = null;
                    WriteOkResponse(id);
                    return;
                }

                case "updateConfig":
                {
                    HandleUpdateConfigCommand(id, paramsEl);
                    return;
                }

                case "layout":
                {
                    await HandleLayoutCommandAsync(id, paramsEl);
                    return;
                }

                case "batchInput":
                {
                    await HandleBatchInputCommandAsync(id, paramsEl);
                    return;
                }

                case "tabs":
                {
                    await HandleTabsCommandAsync(id, paramsEl);
                    return;
                }

                case "floatingBar":
                {
                    HandleFloatingBarCommand(id, paramsEl);
                    return;
                }

                default:
                {
                    WriteJsonLine(new SidecarResponseEnvelope
                    {
                        Id = id,
                        Ok = false,
                        Error = $"Unknown command: '{cmd}'.",
                        State = BuildStateSnapshot(),
                    });
                    return;
                }
            }
        }
        catch (Exception ex)
        {
            FailCommand(id, ex.Message);
        }
    }

    // ==================== COMMAND IMPLEMENTATIONS ====================

    private async Task HandleStartCommandAsync(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'start'.");
            return;
        }

        if (!TryGetPropertyCaseInsensitive(pObj, "master", out var masterEl) || masterEl.ValueKind != JsonValueKind.Object)
        {
            FailCommand(id, "Missing valid 'master' roster entry.");
            return;
        }

        if (!TryGetPropertyCaseInsensitive(pObj, "slaves", out var slavesEl) || slavesEl.ValueKind != JsonValueKind.Array)
        {
            FailCommand(id, "Missing valid 'slaves' roster array.");
            return;
        }

        var masterEntry = JsonSerializer.Deserialize<SyncRosterEntryDto>(masterEl.GetRawText(), JsonInOptions);
        var slaveEntries = JsonSerializer.Deserialize<List<SyncRosterEntryDto>>(slavesEl.GetRawText(), JsonInOptions) ?? new();

        if (masterEntry == null || string.IsNullOrWhiteSpace(masterEntry.ProfileId))
        {
            FailCommand(id, "Master profileId is required.");
            return;
        }

        slaveEntries = slaveEntries
            .Where(s => !string.IsNullOrWhiteSpace(s.ProfileId) && !string.Equals(s.ProfileId, masterEntry.ProfileId, StringComparison.Ordinal))
            .ToList();

        if (slaveEntries.Count == 0)
        {
            FailCommand(id, "At least one slave browser profile is required to start synchronization.");
            return;
        }

        if (TryGetPropertyCaseInsensitive(pObj, "config", out var cfgEl) && cfgEl.ValueKind == JsonValueKind.Object)
        {
            MergePartialConfig(cfgEl);
        }

        var masterItem = await BindProfileAsync(masterEntry, isMaster: true, maxWaitMs: 1500);
        if (masterItem == null || !masterItem.IsRunning || masterItem.Hwnd == IntPtr.Zero)
        {
            FailCommand(id, $"Could not resolve live browser window for master profile '{masterEntry.ProfileId}' (PID {masterEntry.Pid}).");
            return;
        }

        var boundSlaves = await Task.WhenAll(slaveEntries.Select(s => BindProfileAsync(s, isMaster: false, maxWaitMs: 1500)));
        var liveSlaves = boundSlaves.Where(s => s != null && s.IsRunning && s.Hwnd != IntPtr.Zero).Cast<ProfileItem>().ToList();
        if (liveSlaves.Count == 0)
        {
            FailCommand(id, "Could not resolve any live slave browser windows.");
            return;
        }

        _master = masterItem;
        _slaves = liveSlaves;

        var synced = GetOrderedSyncedProfiles();
        foreach (var item in synced)
        {
            item.RenderHwnd = WindowTracker.FindLargestRenderWidgetForProcess(item.Pid);
        }

        SetFloatingBarVisibleCore(Config.ShowFloatingBar, updateConfigPref: false);
        IntPtr barHwnd = FloatingBarHwnd;

        await Task.Run(() => ApplyAutoTileMode(Config.AutoTileOnStart, synced, barHwnd));

        _cdp.PruneClosedPorts(synced.Select(p => p.DebugPort).Where(port => port > 0));

        if (!_syncService.StartSync())
        {
            SetFloatingBarVisibleCore(false, updateConfigPref: false);
            _master = null;
            _slaves.Clear();
            FailCommand(id, "Failed to install global Windows low-level keyboard/mouse hooks.");
            return;
        }

        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        _floatingBar?.RefreshStatus(synced.Count, _syncService.IsPaused);
        RefreshMasterIndicator();
        _windowMonitorTimer.Start();
        _lastError = null;
        WriteOkResponse(id);
    }

    private async Task HandleUpdateRosterCommandAsync(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'updateRoster'.");
            return;
        }

        SyncRosterEntryDto? masterEntry = null;
        if (TryGetPropertyCaseInsensitive(pObj, "master", out var masterEl) && masterEl.ValueKind == JsonValueKind.Object)
        {
            masterEntry = JsonSerializer.Deserialize<SyncRosterEntryDto>(masterEl.GetRawText(), JsonInOptions);
        }

        var slaveEntries = new List<SyncRosterEntryDto>();
        if (TryGetPropertyCaseInsensitive(pObj, "slaves", out var slavesEl) && slavesEl.ValueKind == JsonValueKind.Array)
        {
            slaveEntries = JsonSerializer.Deserialize<List<SyncRosterEntryDto>>(slavesEl.GetRawText(), JsonInOptions) ?? new();
        }

        if (masterEntry == null || string.IsNullOrWhiteSpace(masterEntry.ProfileId) || slaveEntries.Count == 0)
        {
            StopSyncCore();
            _lastError = null;
            WriteOkResponse(id);
            return;
        }

        slaveEntries = slaveEntries
            .Where(s => !string.IsNullOrWhiteSpace(s.ProfileId) && !string.Equals(s.ProfileId, masterEntry.ProfileId, StringComparison.Ordinal))
            .ToList();

        if (slaveEntries.Count == 0)
        {
            StopSyncCore();
            _lastError = null;
            WriteOkResponse(id);
            return;
        }

        var masterItem = await BindProfileAsync(masterEntry, isMaster: true, maxWaitMs: 600);
        var boundSlaves = await Task.WhenAll(slaveEntries.Select(s => BindProfileAsync(s, isMaster: false, maxWaitMs: 600)));
        var liveSlaves = boundSlaves.Where(s => s != null && s.IsRunning && s.Hwnd != IntPtr.Zero).Cast<ProfileItem>().ToList();

        if (masterItem == null || !masterItem.IsRunning || liveSlaves.Count == 0)
        {
            StopSyncCore();
            _lastError = null;
            WriteOkResponse(id);
            return;
        }

        _master = masterItem;
        _slaves = liveSlaves;

        var synced = GetOrderedSyncedProfiles();
        _cdp.PruneClosedPorts(synced.Select(p => p.DebugPort).Where(port => port > 0));

        if (_syncService.IsSyncing && !_syncService.IsPaused)
        {
            _syncService.AttachMasterImeIfPossible();
            _syncService.WarmUpAllConnections();
        }

        _floatingBar?.RefreshStatus(synced.Count, _syncService.IsPaused);
        RefreshMasterIndicator();
        _batchInputDialog?.ReloadTargetRows();
        _lastError = null;
        WriteOkResponse(id);
    }

    private void HandleUpdateConfigCommand(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'updateConfig'.");
            return;
        }

        JsonElement cfgEl = pObj;
        if (TryGetPropertyCaseInsensitive(pObj, "config", out var nestedCfg) && nestedCfg.ValueKind == JsonValueKind.Object)
        {
            cfgEl = nestedCfg;
        }

        bool hadShowBar = TryGetPropertyCaseInsensitive(cfgEl, "showFloatingBar", out _);
        MergePartialConfig(cfgEl);

        if (hadShowBar && _syncService.IsSyncing)
        {
            SetFloatingBarVisibleCore(Config.ShowFloatingBar, updateConfigPref: false);
        }

        _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
        _lastError = null;
        WriteOkResponse(id);
    }

    private async Task HandleLayoutCommandAsync(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'layout'.");
            return;
        }

        string mode = GetStringProp(pObj, "mode") ?? "Uniform";
        string? masterProfileId = GetStringProp(pObj, "masterProfileId");
        int? rows = GetIntProp(pObj, "rows");
        int? cols = GetIntProp(pObj, "cols");
        int? startX = GetIntProp(pObj, "startX");
        int? startY = GetIntProp(pObj, "startY");
        int? gapX = GetIntProp(pObj, "gapX");
        int? gapY = GetIntProp(pObj, "gapY");

        List<ProfileItem> items = await ResolveTargetItemsAsync(pObj, masterProfileId, maxWaitMs: 1200);
        if (items.Count == 0)
        {
            FailCommand(id, "No live browser windows found to arrange.");
            return;
        }

        EnsureOneMasterMarked(items, masterProfileId ?? _master?.ProfileId);
        IntPtr barHwnd = FloatingBarHwnd;
        string normalizedMode = mode.Trim().ToLowerInvariant();
        if (normalizedMode is not ("uniform" or "fullscreen" or "avoidregion" or "cascade" or "masterleft" or "custom" or "unifysize" or "bringalltofront"))
        {
            FailCommand(id, $"Unsupported layout mode: '{mode}'.");
            return;
        }

        await Task.Run(() =>
        {
            switch (normalizedMode)
            {
                case "uniform":
                    _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                    LayoutEngine.TileUniform(items, Config, floatingBarHwnd: barHwnd, targetDisplays: ResolveTargetDisplays());
                    break;

                case "fullscreen":
                    _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                    LayoutEngine.TileFullScreen(items, Config, floatingBarHwnd: barHwnd, targetDisplays: ResolveTargetDisplays());
                    break;

                case "avoidregion":
                    _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                    if (Config.HasAvoidRegion)
                    {
                        var avoid = new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight);
                        LayoutEngine.TileAvoidingRegion(items, Config, avoid, floatingBarHwnd: barHwnd);
                    }
                    else
                    {
                        LayoutEngine.TileFullScreen(items, Config, floatingBarHwnd: barHwnd);
                    }
                    break;

                case "cascade":
                    _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                    LayoutEngine.CascadeStack(items, Config, floatingBarHwnd: barHwnd);
                    break;

                case "masterleft":
                    _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                    LayoutEngine.TileMasterLeftSlavesRight(items, Config, gapPx: Math.Max(0, gapX ?? 0), floatingBarHwnd: barHwnd);
                    break;

                case "custom":
                    if (cols.HasValue || gapX.HasValue || gapY.HasValue || startX.HasValue || startY.HasValue)
                    {
                        _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                        LayoutEngine.TileUniform(
                            items,
                            Config,
                            customRows: Math.Max(0, rows ?? 0),
                            customCols: Math.Max(0, cols ?? 0),
                            gapPx: Math.Max(0, gapX ?? 0),
                            startXOverride: startX ?? -1,
                            startYOverride: startY ?? -1,
                            floatingBarHwnd: barHwnd,
                            gapYPx: gapY.HasValue ? Math.Max(0, gapY.Value) : -1);
                    }
                    else if (!Config.CustomLayoutAdvanced)
                    {
                        int targetRows = Math.Max(1, rows ?? Config.CustomLayoutRows);
                        var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                            items,
                            Config,
                            targetRows,
                            Config.CustomLayoutAllowOverflowX,
                            Config.CustomLayoutAllowOverflowY,
                            floatingBarHwnd: barHwnd,
                            instant: true);
                        bool followMove = Config.CustomLayoutFollowMasterMove;
                        _app.Dispatcher.BeginInvoke(() =>
                        {
                            if (aw > 0 && ah > 0)
                                _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: true, watchMove: followMove);
                            else
                                _masterResizeWatcher.Stop();
                        });
                    }
                    else
                    {
                        var (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                            items,
                            Config,
                            Config.CustomLayoutCols,
                            Config.CustomLayoutStartX,
                            Config.CustomLayoutStartY,
                            Config.CustomLayoutWidth,
                            Config.CustomLayoutHeight,
                            Config.CustomLayoutGapPx,
                            Config.CustomLayoutGapYPx,
                            barHwnd);
                        bool followMove = Config.CustomLayoutFollowMasterMove;
                        _app.Dispatcher.BeginInvoke(() =>
                        {
                            if (followMove && aw > 0 && ah > 0)
                                _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                            else
                                _masterResizeWatcher.Stop();
                        });
                    }
                    break;

                case "unifysize":
                    LayoutEngine.UnifySizeToMaster(items, floatingBarHwnd: barHwnd);
                    break;

                case "bringalltofront":
                    LayoutEngine.BringAllToFront(items, barHwnd);
                    break;
            }
        });

        _cdp.InvalidateAllMetrics(items.Select(p => (p.DebugPort, p.Hwnd)));
        _lastError = null;
        WriteOkResponse(id);
    }

    private async Task HandleBatchInputCommandAsync(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'batchInput'.");
            return;
        }

        string mode = GetStringProp(pObj, "mode") ?? "Same";
        bool clearFirst = GetBoolProp(pObj, "clearFirst") ?? false;
        bool pressEnter = GetBoolProp(pObj, "pressEnter") ?? false;
        bool useDelay = Config.EnableLiveInputDelay;

        List<ProfileItem> targets = await ResolveTargetItemsAsync(pObj, _master?.ProfileId, maxWaitMs: 1000);
        targets = LayoutEngine.OrderForLayout(targets, Config);
        if (targets.Count == 0)
        {
            FailCommand(id, "No running browser windows available for batch input.");
            return;
        }

        // Ensure active page tab connection + focus emulation + fallback input focus if activeElement is body
        if (!(_syncService.IsOmniboxFocused || _syncService.IsSidePanelFocused || _syncService.IsExtensionPopupActive))
        {
            await Task.WhenAll(targets.Select(t => _cdp.PrepareBatchInputTargetAsync(t.DebugPort, t.Hwnd)));
        }

        switch (mode.Trim().ToLowerInvariant())
        {
            case "sequential":
            {
                var entries = new List<BatchInputEntryDto>();
                if (TryGetPropertyCaseInsensitive(pObj, "entries", out var entriesEl) && entriesEl.ValueKind == JsonValueKind.Array)
                {
                    entries = JsonSerializer.Deserialize<List<BatchInputEntryDto>>(entriesEl.GetRawText(), JsonInOptions) ?? new();
                }

                var byProfileId = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var e in entries)
                {
                    if (!string.IsNullOrWhiteSpace(e.ProfileId))
                        byProfileId[e.ProfileId] = e.Text ?? "";
                }

                var tasks = new List<Task>(targets.Count);
                for (int i = 0; i < targets.Count; i++)
                {
                    var target = targets[i];
                    string? text = null;
                    if (byProfileId.TryGetValue(target.ProfileId, out var matchedText))
                    {
                        text = matchedText;
                    }
                    else if (i < entries.Count && string.IsNullOrWhiteSpace(entries[i].ProfileId))
                    {
                        text = entries[i].Text ?? "";
                    }

                    if (text != null || clearFirst)
                    {
                        tasks.Add(SendBatchTextWithTabsAsync(target, text ?? "", clearFirst, useDelay));
                    }
                }
                await Task.WhenAll(tasks);
                break;
            }

            case "same":
            {
                string sameText = GetStringProp(pObj, "sameText") ?? "";
                await Task.WhenAll(targets.Select(t => SendBatchTextWithTabsAsync(t, sameText, clearFirst, useDelay)));
                break;
            }

            case "randomnumber":
            {
                double rMin = GetDoubleProp(pObj, "randomMin") ?? 0.0;
                double rMax = GetDoubleProp(pObj, "randomMax") ?? 1.0;
                int decimals = Math.Clamp(GetIntProp(pObj, "randomDecimals") ?? 2, 0, 10);
                decimal minDec = (decimal)Math.Min(rMin, rMax);
                decimal maxDec = (decimal)Math.Max(rMin, rMax);

                await Task.WhenAll(targets.Select(t =>
                {
                    string randText = SampleRandomDecimalString(minDec, maxDec, decimals);
                    return _syncService.SendBatchTextToProfileAsync(t, randText, clearFirst, useDelay);
                }));
                break;
            }

            default:
                FailCommand(id, $"Unsupported batchInput mode: '{mode}'.");
                return;
        }

        if (pressEnter)
        {
            await Task.Delay(40);
            await Task.WhenAll(targets.Select(t => _syncService.SendBatchSpecialKeyToProfileAsync(t, 0x0D, "Enter", "Enter")));
        }

        _lastError = null;
        WriteOkResponse(id);
    }

    private async Task SendBatchTextWithTabsAsync(ProfileItem target, string text, bool clearFirst, bool useDelay)
    {
        if (!text.Contains('\t'))
        {
            await _syncService.SendBatchTextToProfileAsync(target, text, clearFirst, useDelay);
            return;
        }

        string[] segments = text.Split('\t');
        for (int i = 0; i < segments.Length; i++)
        {
            if (i > 0)
            {
                await Task.Delay(45);
                await _syncService.SendBatchSpecialKeyToProfileAsync(target, 0x09, "Tab", "Tab");
                await Task.Delay(45);
            }
            if (!string.IsNullOrEmpty(segments[i]) || clearFirst)
            {
                await _syncService.SendBatchTextToProfileAsync(target, segments[i], clearFirst, useDelay);
            }
        }
    }

    private async Task HandleTabsCommandAsync(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj)
        {
            FailCommand(id, "Missing params object for 'tabs'.");
            return;
        }

        string action = GetStringProp(pObj, "action") ?? "";
        if (string.IsNullOrWhiteSpace(action))
        {
            FailCommand(id, "Missing 'action' for 'tabs'.");
            return;
        }

        ProfileItem? masterItem = _master;
        if (TryGetPropertyCaseInsensitive(pObj, "master", out var masterEl) && masterEl.ValueKind == JsonValueKind.Object)
        {
            var dto = JsonSerializer.Deserialize<SyncRosterEntryDto>(masterEl.GetRawText(), JsonInOptions);
            if (dto != null && !string.IsNullOrWhiteSpace(dto.ProfileId))
                masterItem = await BindProfileAsync(dto, isMaster: true, maxWaitMs: 1000);
        }

        List<ProfileItem> targets = await ResolveTargetItemsAsync(pObj, masterItem?.ProfileId, maxWaitMs: 1000);
        targets = LayoutEngine.OrderForLayout(targets, Config);

        switch (action.Trim().ToLowerInvariant())
        {
            case "unifytomaster":
            {
                masterItem ??= targets.FirstOrDefault(t => t.IsMaster) ?? targets.FirstOrDefault();
                if (masterItem == null || masterItem.DebugPort <= 0)
                {
                    FailCommand(id, "Master browser profile is required for UnifyToMaster.");
                    return;
                }
                var slaves = targets
                    .Where(t => t.DebugPort > 0 && t.DebugPort != masterItem.DebugPort && !string.Equals(t.ProfileId, masterItem.ProfileId, StringComparison.Ordinal))
                    .ToList();
                await _cdp.UnifyTabsToMasterAsync(masterItem.DebugPort, masterItem.Hwnd, slaves.Select(s => (s.DebugPort, s.Hwnd)));
                break;
            }

            case "closeother":
            {
                if (targets.Count == 0) { FailCommand(id, "No target windows for CloseOther."); return; }
                await Task.WhenAll(targets.Select(t => _cdp.CloseOtherTabsAsync(t.DebugPort, t.Hwnd)));
                break;
            }

            case "closecurrent":
            {
                if (targets.Count == 0) { FailCommand(id, "No target windows for CloseCurrent."); return; }
                await Task.WhenAll(targets.Select(t => _cdp.CloseCurrentTabAsync(t.DebugPort, t.Hwnd)));
                break;
            }

            case "closeblank":
            {
                if (targets.Count == 0) { FailCommand(id, "No target windows for CloseBlank."); return; }
                await Task.WhenAll(targets.Select(t => _cdp.CloseBlankTabsAsync(t.DebugPort)));
                break;
            }

            case "opensameurl":
            {
                if (targets.Count == 0) { FailCommand(id, "No target windows for OpenSameUrl."); return; }
                string? url = GetStringProp(pObj, "url");
                var urls = GetStringListProp(pObj, "urls");
                if (!string.IsNullOrWhiteSpace(url))
                {
                    string cleanUrl = url.Trim();
                    await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, cleanUrl, inNewTab: true, t.Hwnd)));
                    await Task.WhenAll(targets.Select(t => _cdp.WaitForTabReadyAfterOpenAsync(t.DebugPort)));
                }
                else if (urls.Count > 0)
                {
                    foreach (string u in urls.Where(x => !string.IsNullOrWhiteSpace(x)))
                    {
                        await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, u.Trim(), inNewTab: true, t.Hwnd)));
                    }
                    await Task.WhenAll(targets.Select(t => _cdp.WaitForTabReadyAfterOpenAsync(t.DebugPort)));
                }
                else
                {
                    FailCommand(id, "URL is required for OpenSameUrl.");
                    return;
                }
                break;
            }

            case "opendifferenturls":
            {
                if (targets.Count == 0) { FailCommand(id, "No target windows for OpenDifferentUrls."); return; }
                var urls = GetStringListProp(pObj, "urls").Where(u => !string.IsNullOrWhiteSpace(u)).Select(u => u.Trim()).ToList();
                if (urls.Count == 0)
                {
                    FailCommand(id, "Non-empty 'urls' array is required for OpenDifferentUrls.");
                    return;
                }
                int count = Math.Min(targets.Count, urls.Count);
                var openTasks = new List<Task>(count);
                var waitPorts = new List<int>(count);
                for (int i = 0; i < count; i++)
                {
                    openTasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, urls[i], inNewTab: true, targets[i].Hwnd));
                    waitPorts.Add(targets[i].DebugPort);
                }
                await Task.WhenAll(openTasks);
                await Task.WhenAll(waitPorts.Select(port => _cdp.WaitForTabReadyAfterOpenAsync(port)));
                break;
            }

            default:
                FailCommand(id, $"Unsupported tabs action: '{action}'.");
                return;
        }

        _lastError = null;
        WriteOkResponse(id);
    }

    private void HandleFloatingBarCommand(string id, JsonElement? paramsEl)
    {
        if (paramsEl is not { ValueKind: JsonValueKind.Object } pObj || GetBoolProp(pObj, "visible") is not { } vis)
        {
            FailCommand(id, "Missing boolean 'visible' field for 'floatingBar'.");
            return;
        }

        SetFloatingBarVisibleCore(vis, updateConfigPref: true);
        _lastError = null;
        WriteOkResponse(id);
    }

    // ==================== ROSTER & LIVE WINDOW RECONCILIATION ====================

    private async Task<ProfileItem?> BindProfileAsync(SyncRosterEntryDto entry, bool isMaster, int maxWaitMs)
    {
        if (string.IsNullOrWhiteSpace(entry.ProfileId))
            return null;

        uint pid = entry.Pid > 0 ? (uint)entry.Pid : 0u;
        var win = await _tracker.ResolveRosterWindowWithRetryAsync(
            entry.ProfileId,
            pid,
            entry.DebugPort,
            entry.FpMaxWidthDip,
            entry.FpMaxHeightDip,
            maxWaitMs);

        if (win == null && entry.DebugPort <= 0)
            return null;

        return new ProfileItem
        {
            ProfileId = entry.ProfileId,
            SerialNumber = entry.SerialNumber,
            DisplayNo = entry.DisplayNo ?? "",
            Name = string.IsNullOrWhiteSpace(entry.Name) ? entry.ProfileId : entry.Name,
            IsRunning = win != null && win.MainHwnd != IntPtr.Zero && Win32.IsWindow(win.MainHwnd),
            IsMaster = isMaster,
            IsSelected = true,
            IsSynced = true,
            Pid = win?.Pid ?? pid,
            DebugPort = win != null && win.DebugPort > 0 ? win.DebugPort : entry.DebugPort,
            Hwnd = win?.MainHwnd ?? IntPtr.Zero,
            RenderHwnd = win?.RenderHwnd ?? IntPtr.Zero,
            PopupHwnd = win?.PopupHwnd ?? IntPtr.Zero,
            WindowTitle = win?.Title ?? "",
            LaunchSequence = win?.FirstSeenSequence ?? 0,
            MaxFpWidthPx = win != null && win.MaxFpWidthDip > 0 ? win.MaxFpWidthDip : entry.FpMaxWidthDip,
            MaxFpHeightPx = win != null && win.MaxFpHeightDip > 0 ? win.MaxFpHeightDip : entry.FpMaxHeightDip,
        };
    }

    private async Task<List<ProfileItem>> ResolveTargetItemsAsync(JsonElement pObj, string? masterProfileId, int maxWaitMs)
    {
        if (TryGetPropertyCaseInsensitive(pObj, "targets", out var targetsEl) && targetsEl.ValueKind == JsonValueKind.Array)
        {
            var entries = JsonSerializer.Deserialize<List<SyncRosterEntryDto>>(targetsEl.GetRawText(), JsonInOptions) ?? new();
            if (entries.Count > 0)
            {
                var bound = await Task.WhenAll(entries.Select(e =>
                    BindProfileAsync(e, isMaster: !string.IsNullOrEmpty(masterProfileId) && string.Equals(e.ProfileId, masterProfileId, StringComparison.Ordinal), maxWaitMs)));
                return bound.Where(b => b != null && b.IsRunning && b.Hwnd != IntPtr.Zero).Cast<ProfileItem>().ToList();
            }
        }

        ReconcileSyncedWindowsSilent();
        return GetOrderedSyncedProfiles().ToList();
    }

    private static void EnsureOneMasterMarked(List<ProfileItem> items, string? preferredMasterId)
    {
        if (items.Count == 0) return;
        ProfileItem? chosen = !string.IsNullOrEmpty(preferredMasterId)
            ? items.FirstOrDefault(p => string.Equals(p.ProfileId, preferredMasterId, StringComparison.Ordinal))
            : null;
        chosen ??= items.FirstOrDefault(p => p.IsMaster) ?? items[0];

        foreach (var item in items)
            item.IsMaster = ReferenceEquals(item, chosen);
    }

    private void ReconcileLiveWindowsTick()
    {
        if (Volatile.Read(ref _shuttingDown) != 0 || !_syncService.IsSyncing)
            return;

        if (Interlocked.Exchange(ref _monitorBusy, 1) == 1)
            return;

        try
        {
            int prevSlaves = _slaves.Count(s => s.IsRunning);
            bool masterAlive = RefreshProfileWindowLive(_master);

            foreach (var s in _slaves)
                RefreshProfileWindowLive(s);

            _slaves = _slaves.Where(s => s.IsRunning).ToList();

            if (!masterAlive || _slaves.Count == 0)
            {
                StopSyncCore();
                WriteEvent("stateChanged", "windowsClosed");
                return;
            }

            if (_slaves.Count != prevSlaves)
            {
                var synced = GetOrderedSyncedProfiles();
                _cdp.PruneClosedPorts(synced.Select(p => p.DebugPort).Where(port => port > 0));
                _syncService.PruneSlaveChannels(synced.Select(p => p.ProfileId));
                OmniboxAutomationHelper.PruneDeadWindows(synced.Select(p => p.Hwnd).Where(h => h != IntPtr.Zero));
                _floatingBar?.RefreshStatus(synced.Count, _syncService.IsPaused);
                _batchInputDialog?.ReloadTargetRows();
                WriteEvent("stateChanged", "slaveWindowClosed");
            }
        }
        finally
        {
            Interlocked.Exchange(ref _monitorBusy, 0);
        }
    }

    private void ReconcileSyncedWindowsSilent()
    {
        if (!_syncService.IsSyncing)
            return;

        bool masterAlive = RefreshProfileWindowLive(_master);
        foreach (var s in _slaves)
            RefreshProfileWindowLive(s);
        _slaves = _slaves.Where(s => s.IsRunning).ToList();

        if (!masterAlive || _slaves.Count == 0)
            StopSyncCore();
    }

    private bool RefreshProfileWindowLive(ProfileItem? item)
    {
        if (item == null) return false;
        if (item.Hwnd != IntPtr.Zero && Win32.IsWindow(item.Hwnd) && (Win32.IsWindowVisible(item.Hwnd) || Win32.IsIconic(item.Hwnd)))
        {
            item.IsRunning = true;
            return true;
        }

        var reResolved = _tracker.ResolveRosterWindow(item.ProfileId, item.Pid, item.DebugPort, item.MaxFpWidthPx, item.MaxFpHeightPx);
        if (reResolved != null && reResolved.MainHwnd != IntPtr.Zero && Win32.IsWindow(reResolved.MainHwnd))
        {
            item.Pid = reResolved.Pid;
            item.Hwnd = reResolved.MainHwnd;
            item.RenderHwnd = reResolved.RenderHwnd;
            item.PopupHwnd = reResolved.PopupHwnd;
            item.IsRunning = true;
            return true;
        }

        item.IsRunning = false;
        item.Hwnd = IntPtr.Zero;
        item.RenderHwnd = IntPtr.Zero;
        item.PopupHwnd = IntPtr.Zero;
        return false;
    }

    private void ApplyAutoTileMode(string? mode, IReadOnlyList<ProfileItem> synced, IntPtr barHwnd)
    {
        if (synced.Count == 0) return;
        var displays = ResolveTargetDisplays();
        string raw = (mode ?? "Uniform").Trim();
        if (displays.Count > 1 && raw.Equals("Cascade", StringComparison.OrdinalIgnoreCase))
            raw = "Uniform";
        switch (raw.ToLowerInvariant())
        {
            case "uniform":
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;
            case "fullscreen":
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                LayoutEngine.TileFullScreen(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;
            case "masterleft":
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                LayoutEngine.TileMasterLeftSlavesRight(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;
            case "cascade":
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                LayoutEngine.CascadeStack(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;
            case "custom":
                if (!Config.CustomLayoutAdvanced)
                {
                    var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                        synced,
                        Config,
                        Config.CustomLayoutRows,
                        Config.CustomLayoutAllowOverflowX,
                        Config.CustomLayoutAllowOverflowY,
                        floatingBarHwnd: barHwnd,
                        instant: true);
                    bool followMove = Config.CustomLayoutFollowMasterMove;
                    _app.Dispatcher.BeginInvoke(() =>
                    {
                        if (aw > 0 && ah > 0)
                            _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: true, watchMove: followMove);
                        else
                            _masterResizeWatcher.Stop();
                    });
                }
                else
                {
                    var (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                        synced,
                        Config,
                        Config.CustomLayoutCols,
                        Config.CustomLayoutStartX,
                        Config.CustomLayoutStartY,
                        Config.CustomLayoutWidth,
                        Config.CustomLayoutHeight,
                        Config.CustomLayoutGapPx,
                        Config.CustomLayoutGapYPx,
                        barHwnd);
                    bool followMove = Config.CustomLayoutFollowMasterMove;
                    _app.Dispatcher.BeginInvoke(() =>
                    {
                        if (followMove && aw > 0 && ah > 0)
                            _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                        else
                            _masterResizeWatcher.Stop();
                    });
                }
                break;
            case "avoidregion":
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                if (Config.HasAvoidRegion)
                {
                    var avoid = new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight);
                    LayoutEngine.TileAvoidingRegion(synced, Config, avoid, floatingBarHwnd: barHwnd);
                }
                else
                {
                    LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: ResolveTargetDisplays());
                }
                break;
            default:
                _app.Dispatcher.BeginInvoke(() => _masterResizeWatcher.Stop());
                LayoutEngine.BringAllToFront(synced, barHwnd);
                break;
        }
    }

    private void StopSyncCore()
    {
        _masterResizeWatcher.Stop();
        _windowMonitorTimer.Stop();
        _masterIndicator.Clear();
        _syncService.StopSync();
        _cdp.CloseAllPools();
        OmniboxAutomationHelper.PruneDeadWindows(Array.Empty<IntPtr>());
        _master = null;
        _slaves.Clear();
        _batchInputDialog?.Hide();
        if (_floatingBar != null && _floatingBar.IsVisible)
            _floatingBar.Hide();
    }

    private ProfileItem? GetMasterProfile()
        => _master is { IsRunning: true } m ? m : null;

    private IReadOnlyList<ProfileItem> GetOrderedSyncedProfiles()
    {
        var raw = new List<ProfileItem>();
        if (_master is { IsRunning: true }) raw.Add(_master);
        raw.AddRange(_slaves.Where(s => s.IsRunning));
        return LayoutEngine.OrderForLayout(raw, Config);
    }

    private IReadOnlyList<ProfileItem> GetOrderedActiveSlaves()
        => GetOrderedSyncedProfiles().Where(p => !p.IsMaster).ToList();

    private IntPtr FloatingBarHwnd
        => _floatingBar is { IsVisible: true } fb ? new WindowInteropHelper(fb).Handle : IntPtr.Zero;

    private bool IsFloatingBarVisible()
        => _floatingBar is { IsVisible: true };

    private void SetFloatingBarVisibleCore(bool visible, bool updateConfigPref)
    {
        Interlocked.Increment(ref _suppressConfigEventDepth);
        try
        {
            if (updateConfigPref)
                Config.ShowFloatingBar = visible;

            if (visible)
            {
                if (_floatingBar == null)
                {
                    _floatingBar = new FloatingBarWindow(this);
                    _floatingBar.Closed += (_, _) => _floatingBar = null;
                }
                _floatingBar.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
                if (!_floatingBar.IsVisible)
                    _floatingBar.Show();
            }
            else
            {
                if (_floatingBar is { IsVisible: true })
                    _floatingBar.Hide();
            }
        }
        finally
        {
            Interlocked.Decrement(ref _suppressConfigEventDepth);
        }
    }

    // ==================== ISyncBarHost (FLOATING BAR INTERACTIVE CALLBACKS) ====================

    public void OpenBatchInputDialog()
    {
        if (_batchInputDialog == null)
        {
            _batchInputDialog = new BatchInputDialog(GetOrderedSyncedProfiles, _syncService, _cdp);
            _batchInputDialog.Closed += (_, _) => _batchInputDialog = null;
        }
        _batchInputDialog.ReloadTargetRows();
        _batchInputDialog.Show();
        _batchInputDialog.Activate();
    }

    public void BringSyncedWindowsToFront()
    {
        LayoutEngine.BringAllToFront(GetOrderedSyncedProfiles(), FloatingBarHwnd);
        WriteEvent("stateChanged", "floatingBarBringToFront");
    }

    private void RefreshMasterIndicator()
        => _masterIndicator.Apply(GetMasterProfile(), GetOrderedActiveSlaves(), _syncService.IsSyncing, _syncService.IsPaused);

    public void PauseOrResumeSync()
    {
        if (!_syncService.IsSyncing) return;
        _syncService.PauseResumeSync();
        _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
        RefreshMasterIndicator();
        WriteEvent("stateChanged", _syncService.IsPaused ? "floatingBarPaused" : "floatingBarResumed");
    }

    public void OpenSettingsDialog()
    {
        Interlocked.Increment(ref _suppressConfigEventDepth);
        if (_hotkeyManager != null) _hotkeyManager.IsSuspended = true;
        bool saved;
        try
        {
            var dlg = new SettingsDialog(Config);
            saved = dlg.ShowDialog() == true;
        }
        finally
        {
            if (_hotkeyManager != null) _hotkeyManager.IsSuspended = false;
            Interlocked.Decrement(ref _suppressConfigEventDepth);
        }

        if (saved)
        {
            Config.SaveToDisk();
            _hotkeyManager?.UpdateBindings(
                Config.HotkeyStartPause,
                Config.HotkeyStopSync,
                Config.HotkeyToggleBar,
                Config.HotkeyShowWindows);
            _floatingBar?.RefreshHotkeyTooltips();
            _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
            WriteEvent("stateChanged", "floatingBarSettingsSaved");
        }
    }

    public void StopSyncFromBar()
    {
        StopSyncCore();
        _lastError = null;
        WriteEvent("stateChanged", "floatingBarStopped");
    }

    public void ApplyUniformTile()
    {
        _masterResizeWatcher.Stop();
        var synced = GetOrderedSyncedProfiles();
        Config.LastLayoutMethod = "Uniform"; LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutUniform");
    }

    public void ApplyFullScreenTile()
    {
        _masterResizeWatcher.Stop();
        var synced = GetOrderedSyncedProfiles();
        Config.LastLayoutMethod = "FullScreen"; LayoutEngine.TileFullScreen(synced, Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutFullScreen");
    }

    public void ApplyAvoidRegionTile()
    {
        _masterResizeWatcher.Stop();
        if (!Config.HasAvoidRegion)
        {
            SelectAvoidRegionAndTile();
            return;
        }
        var synced = GetOrderedSyncedProfiles();
        var avoid = new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight);
        LayoutEngine.TileAvoidingRegion(synced, Config, avoid, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutAvoidRegion");
    }

    public void SelectAvoidRegionAndTile()
    {
        bool barWasVisible = _floatingBar?.IsVisible == true;
        if (barWasVisible) _floatingBar?.Hide();
        if (_hotkeyManager != null) _hotkeyManager.IsSuspended = true;

        bool picked = false;
        System.Drawing.Rectangle chosen = default;
        try
        {
            System.Drawing.Rectangle? existing = Config.HasAvoidRegion
                ? new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight)
                : null;
            var selector = new RegionSelectorWindow(existing);
            if (selector.ShowDialog() == true)
            {
                chosen = selector.SelectedPhysicalRect;
                picked = true;
            }
        }
        finally
        {
            if (_hotkeyManager != null) _hotkeyManager.IsSuspended = false;
            if (barWasVisible) _floatingBar?.Show();
        }

        if (picked)
        {
            _masterResizeWatcher.Stop();
            Config.AvoidRegionLeft = chosen.Left;
            Config.AvoidRegionTop = chosen.Top;
            Config.AvoidRegionWidth = chosen.Width;
            Config.AvoidRegionHeight = chosen.Height;
            Config.SaveToDisk();
            _floatingBar?.RefreshAvoidRegionTooltip();
            var synced = GetOrderedSyncedProfiles();
            LayoutEngine.TileAvoidingRegion(synced, Config, chosen, floatingBarHwnd: FloatingBarHwnd);
            _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
            WriteEvent("stateChanged", "floatingBarLayoutAvoidRegion");
        }
    }

    public void ApplyCascadeStack()
    {
        _masterResizeWatcher.Stop();
        var synced = GetOrderedSyncedProfiles();
        var d = ResolveTargetDisplays(); if (d.Count > 1) { Config.LastLayoutMethod = "Uniform"; LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: d); } else { Config.LastLayoutMethod = "Cascade"; LayoutEngine.CascadeStack(synced, Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: d); }
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutCascade");
    }

    public void ApplyMasterLeftTile()
    {
        _masterResizeWatcher.Stop();
        var synced = GetOrderedSyncedProfiles();
        Config.LastLayoutMethod = "MasterLeft"; LayoutEngine.TileMasterLeftSlavesRight(synced, Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutMasterLeft");
    }

    public void OpenCustomLayoutDialog()
    {
        if (_hotkeyManager != null) _hotkeyManager.IsSuspended = true;
        bool? ok;
        CustomLayoutDialog dlg;
        try
        {
            dlg = new CustomLayoutDialog(Config);
            ok = dlg.ShowDialog();
        }
        finally
        {
            if (_hotkeyManager != null) _hotkeyManager.IsSuspended = false;
        }

        if (ok == true)
        {
            Interlocked.Increment(ref _suppressConfigEventDepth);
            try
            {
                Config.CustomLayoutAdvanced = dlg.IsAdvancedMode;
                Config.CustomLayoutFollowMasterMove = dlg.FollowMasterMove;
                Config.CustomLayoutRows = dlg.Rows;
                Config.CustomLayoutAllowOverflowY = dlg.AllowOverflowY;
                Config.CustomLayoutAllowOverflowX = dlg.AllowOverflowX;
                Config.CustomLayoutCols = dlg.Cols;
                Config.CustomLayoutStartX = dlg.StartX;
                Config.CustomLayoutStartY = dlg.StartY;
                Config.CustomLayoutWidth = dlg.WinWidth;
                Config.CustomLayoutHeight = dlg.WinHeight;
                Config.CustomLayoutGapPx = dlg.GapX;
                Config.DisplaySelectMode = dlg.SelectedDisplayMode;
                if (dlg.SelectedDisplayIds.Count > 0)
                    Config.SelectedDisplayIds = dlg.SelectedDisplayIds;
                Config.LastLayoutMethod = "Custom";
                Config.CustomLayoutGapYPx = dlg.GapY;
                Config.AutoTileOnStart = "Custom";
                Config.SaveToDisk();
            }
            finally
            {
                Interlocked.Decrement(ref _suppressConfigEventDepth);
            }
            _floatingBar?.RefreshLayoutSelection();

            var synced = GetOrderedSyncedProfiles();
            if (!dlg.IsAdvancedMode)
            {
                var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                    synced,
                    Config,
                    dlg.Rows,
                    dlg.AllowOverflowX,
                    dlg.AllowOverflowY,
                    floatingBarHwnd: FloatingBarHwnd,
                    instant: true);
                if (aw > 0 && ah > 0)
                    _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: true, watchMove: Config.CustomLayoutFollowMasterMove);
                else
                    _masterResizeWatcher.Stop();
            }
            else
            {
                var (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                    synced,
                    Config,
                    dlg.Cols,
                    dlg.StartX,
                    dlg.StartY,
                    dlg.WinWidth,
                    dlg.WinHeight,
                    dlg.GapX,
                    dlg.GapY,
                    FloatingBarHwnd);
                if (Config.CustomLayoutFollowMasterMove && aw > 0 && ah > 0)
                    _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                else
                    _masterResizeWatcher.Stop();
            }

            _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
            WriteEvent("stateChanged", "floatingBarLayoutCustom");
        }
    }

    private List<DisplayInfo> ResolveTargetDisplays()
        => DisplayService.ResolveTargetDisplays(Config.SelectedDisplayIds, mainDisplayId: Config.MainDisplayId);

    public void OnDisplayModeChanged(string mode)
    {
        Config.DisplaySelectMode = mode;
        Config.SaveToDisk();
        WriteEvent("stateChanged", "displayModeChanged");
    }

    public void OnDisplaySelectionChanged(string mode, IReadOnlyList<string> rawSelectedIds)
    {
        var displays = DisplayService.GetAllDisplays();
        var resolvedIds = DisplayService.ResolveSelectionChange(rawSelectedIds, displays, out bool scaleMismatch);
        Config.DisplaySelectMode = mode;
        Config.SelectedDisplayIds = resolvedIds;
        Config.SaveToDisk();
        _floatingBar?.RefreshLayoutSelection();

        _ = scaleMismatch; // Handled inline via DisplaySelector non-blocking amber banner & DIP-unified layout

        string last = !string.IsNullOrWhiteSpace(Config.LastLayoutMethod)
            ? Config.LastLayoutMethod
            : (Config.AutoTileOnStart ?? "Uniform");
        if (string.IsNullOrWhiteSpace(last) ||
            (resolvedIds.Count > 1 && last.Equals("Cascade", StringComparison.OrdinalIgnoreCase)))
        {
            ApplyUniformTile();
        }
        else
        {
            var synced = GetOrderedSyncedProfiles();
            ApplyAutoTileMode(last, synced, FloatingBarHwnd);
            _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        }
        WriteEvent("stateChanged", "displaySelectionChanged");
    }

    public void ApplyUnifyWindowSize()
    {
        var synced = GetOrderedSyncedProfiles();
        LayoutEngine.UnifySizeToMaster(synced, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        WriteEvent("stateChanged", "floatingBarLayoutUnifySize");
    }

    public async Task UnifyTabsToMasterAsync()
    {
        var master = GetMasterProfile();
        if (master == null) return;
        var slaves = GetOrderedActiveSlaves();
        await _cdp.UnifyTabsToMasterAsync(master.DebugPort, master.Hwnd, slaves.Select(s => (s.DebugPort, s.Hwnd)));
    }

    public async Task CloseOtherTabsAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseOtherTabsAsync(t.DebugPort, t.Hwnd)));
    }

    public async Task CloseCurrentTabAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseCurrentTabAsync(t.DebugPort, t.Hwnd)));
    }

    public async Task CloseBlankTabsAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseBlankTabsAsync(t.DebugPort)));
    }

    public async Task OpenBatchUrlDialogAsync()
    {
        var initialTargets = GetOrderedSyncedProfiles();
        var dlg = new BatchUrlDialog(Config, initialTargets.Count);
        if (dlg.ShowDialog() != true) return;
        var targets = GetOrderedSyncedProfiles();
        if (targets.Count == 0) return;

        int intervalMs = Math.Max(0, dlg.IntervalMs);
        if (dlg.PerEnvironmentMode)
        {
            int n = Math.Min(targets.Count, dlg.Urls.Count);
            var tasks = new List<Task>(n);
            for (int i = 0; i < n; i++)
            {
                if (i > 0 && intervalMs > 0) await Task.Delay(intervalMs);
                tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, dlg.Urls[i], dlg.OpenInNewTab, targets[i].Hwnd));
            }
            await Task.WhenAll(tasks);
        }
        else
        {
            foreach (string url in dlg.Urls)
            {
                if (intervalMs <= 0)
                {
                    await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, url, dlg.OpenInNewTab, t.Hwnd)));
                }
                else
                {
                    var tasks = new List<Task>(targets.Count);
                    for (int i = 0; i < targets.Count; i++)
                    {
                        if (i > 0) await Task.Delay(intervalMs);
                        tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, url, dlg.OpenInNewTab, targets[i].Hwnd));
                    }
                    await Task.WhenAll(tasks);
                }
            }
        }
    }

    // ==================== CONFIG & SNAPSHOT SERIALIZATION ====================

    private void MergePartialConfig(JsonElement cfgEl)
    {
        Interlocked.Increment(ref _suppressConfigEventDepth);
        try
        {
            if (GetBoolProp(cfgEl, "syncKeyboard") is { } sk) Config.SyncKeyboard = sk;
            if (GetBoolProp(cfgEl, "syncMouseClick") is { } smc) Config.SyncMouseClick = smc;
            if (GetBoolProp(cfgEl, "syncMouseWheel") is { } smw) Config.SyncMouseWheel = smw;
            if (GetBoolProp(cfgEl, "syncMouseMove") is { } smm) Config.SyncMouseMove = smm;
            if (GetStringProp(cfgEl, "inputMode") is { } im) Config.InputMode = im;
            if (GetBoolProp(cfgEl, "useWin32Input") is { } uw32) Config.UseWin32Input = uw32;
            if (GetBoolProp(cfgEl, "enableWheelCalibration") is { } ewc) Config.EnableWheelCalibration = ewc;
            if (GetIntProp(cfgEl, "wheelCalibrationDelayMs") is { } wcd) Config.WheelCalibrationDelayMs = wcd;
            if (GetDoubleProp(cfgEl, "wheelCalibrationTolerancePx") is { } wct) Config.WheelCalibrationTolerancePx = wct;
            if (GetBoolProp(cfgEl, "enableWheelMerge") is { } ewm) Config.EnableWheelMerge = ewm;
            if (GetIntProp(cfgEl, "wheelMergeTimeoutMs") is { } wmt) Config.WheelMergeTimeoutMs = wmt;
            if (GetBoolProp(cfgEl, "suppressCtrlCX") is { } scc) Config.SuppressCtrlCX = scc;
            if (GetBoolProp(cfgEl, "enableScrollCombination") is { } esc) Config.EnableScrollCombination = esc;
            if (GetBoolProp(cfgEl, "enableClickDelay") is { } ecd) Config.EnableClickDelay = ecd;
            if (GetDoubleProp(cfgEl, "clickDelayMinSec") is { } cdMin) Config.ClickDelayMinSec = cdMin;
            if (GetDoubleProp(cfgEl, "clickDelayMaxSec") is { } cdMax) Config.ClickDelayMaxSec = cdMax;
            if (GetStringProp(cfgEl, "delayRule") is { } dr)
            {
                Config.DelayRule = string.Equals(dr.Trim(), "Random", StringComparison.OrdinalIgnoreCase) ||
                                   string.Equals(dr.Trim(), "Parallel", StringComparison.OrdinalIgnoreCase)
                    ? ClickDelayRule.Parallel
                    : ClickDelayRule.Serial;
            }
            if (GetBoolProp(cfgEl, "enableTypeDelay") is { } etd) Config.EnableLiveInputDelay = etd;
            if (GetDoubleProp(cfgEl, "typeDelayMinSec") is { } tdMin) Config.InputDelayMinSec = tdMin;
            if (GetDoubleProp(cfgEl, "typeDelayMaxSec") is { } tdMax) Config.InputDelayMaxSec = tdMax;
            if (GetStringProp(cfgEl, "sortRule") is { } sr)
            {
                Config.SortOrder = sr.Trim().ToLowerInvariant() switch
                {
                    "serialdesc" or "byserialdesc" => WindowSortOrder.BySerialDesc,
                    "launchorder" or "bylaunchorder" => WindowSortOrder.ByLaunchOrder,
                    "random" => WindowSortOrder.Random,
                    _ => WindowSortOrder.BySerialAsc,
                };
            }
            if (GetStringProp(cfgEl, "autoTileOnStart") is { } tile)
            {
                Config.AutoTileOnStart = NormalizeAutoTile(tile);
            }
            if (GetBoolProp(cfgEl, "showFloatingBar") is { } sfb)
            {
                Config.ShowFloatingBar = sfb;
            }
            if (GetStringProp(cfgEl, "masterPosition") is { } mp)
            {
                Config.MasterPosition = mp.Trim().ToLowerInvariant() switch
                {
                    "followsortorder" => MasterWindowPosition.FollowSortOrder,
                    "fixedindex" => MasterWindowPosition.FixedIndex,
                    _ => MasterWindowPosition.AlwaysFirst,
                };
            }
            if (GetIntProp(cfgEl, "masterFixedIndex") is { } mfi)
            {
                Config.MasterFixedIndex = Math.Max(1, mfi);
            }
            if (TryGetPropertyCaseInsensitive(cfgEl, "hotkeys", out var hkEl) && hkEl.ValueKind == JsonValueKind.Object)
            {
                if (GetStringProp(hkEl, "startPause") is { } hkSp) Config.HotkeyStartPause = hkSp;
                if (GetStringProp(hkEl, "stopSync") is { } hkSt) Config.HotkeyStopSync = hkSt;
                if (GetStringProp(hkEl, "toggleBar") is { } hkTb) Config.HotkeyToggleBar = hkTb;
                if (GetStringProp(hkEl, "showWindows") is { } hkSw) Config.HotkeyShowWindows = hkSw;
            }
            if (TryGetPropertyCaseInsensitive(cfgEl, "avoidRegion", out var arEl) && arEl.ValueKind == JsonValueKind.Object)
            {
                if (GetIntProp(arEl, "left") is { } arL) Config.AvoidRegionLeft = arL;
                if (GetIntProp(arEl, "top") is { } arT) Config.AvoidRegionTop = arT;
                if (GetIntProp(arEl, "width") is { } arW) Config.AvoidRegionWidth = Math.Max(0, arW);
                if (GetIntProp(arEl, "height") is { } arH) Config.AvoidRegionHeight = Math.Max(0, arH);
            }
            if (TryGetPropertyCaseInsensitive(cfgEl, "customLayout", out var clEl) && clEl.ValueKind == JsonValueKind.Object)
            {
                if (GetBoolProp(clEl, "advanced") is { } clAdv) Config.CustomLayoutAdvanced = clAdv;
                if (GetBoolProp(clEl, "followMasterMove") is { } clFm) Config.CustomLayoutFollowMasterMove = clFm;
                if (GetIntProp(clEl, "rows") is { } clR) Config.CustomLayoutRows = Math.Max(1, clR);
                if (GetIntProp(clEl, "cols") is { } clC) Config.CustomLayoutCols = Math.Max(1, clC);
                if (GetBoolProp(clEl, "allowOverflowX") is { } clOx) Config.CustomLayoutAllowOverflowX = clOx;
                if (GetBoolProp(clEl, "allowOverflowY") is { } clOy) Config.CustomLayoutAllowOverflowY = clOy;
                if (GetIntProp(clEl, "gapPx") is { } clGx) Config.CustomLayoutGapPx = Math.Max(0, clGx);
                if (GetIntProp(clEl, "gapYPx") is { } clGy) Config.CustomLayoutGapYPx = Math.Max(0, clGy);
                if (GetIntProp(clEl, "startX") is { } clSx) Config.CustomLayoutStartX = Math.Max(0, clSx);
                if (GetIntProp(clEl, "startY") is { } clSy) Config.CustomLayoutStartY = Math.Max(0, clSy);
                if (GetIntProp(clEl, "width") is { } clW) Config.CustomLayoutWidth = Math.Max(500, clW);
                if (GetIntProp(clEl, "height") is { } clH) Config.CustomLayoutHeight = Math.Max(200, clH);
            }
            if (GetStringProp(cfgEl, "displaySelectMode") is { } dsm)
                Config.DisplaySelectMode = DisplaySelectModes.Normalize(dsm);
            if (TryGetPropertyCaseInsensitive(cfgEl, "selectedDisplayIds", out var sdiEl) && sdiEl.ValueKind == JsonValueKind.Array)
                Config.SelectedDisplayIds = GetStringListProp(cfgEl, "selectedDisplayIds");
            if (GetStringProp(cfgEl, "mainDisplayId") is { } mdi)
                Config.MainDisplayId = mdi;
            if (GetStringProp(cfgEl, "lastLayoutMethod") is { } llm)
                Config.LastLayoutMethod = llm;
        }
        finally
        {
            Interlocked.Decrement(ref _suppressConfigEventDepth);
        }
    }

    private static string NormalizeAutoTile(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "Uniform";
        return raw.Trim().ToLowerInvariant() switch
        {
            "none" => "None",
            "masterleft" => "MasterLeft",
            "cascade" => "Cascade",
            _ => "Uniform",
        };
    }

    private void OnSyncReceiptEmitted(SyncReceiptEventDto receipt)
    {
        if (Volatile.Read(ref _shuttingDown) != 0) return;
        WriteJsonLine(new SidecarSyncEventEnvelope { Payload = receipt });
    }

    private SidecarWireConfig BuildWireConfig()
        => new()
        {
            SyncKeyboard = Config.SyncKeyboard,
            SyncMouseClick = Config.SyncMouseClick,
            SyncMouseWheel = Config.SyncMouseWheel,
            SyncMouseMove = Config.SyncMouseMove,
            InputMode = Config.InputMode,
            UseWin32Input = Config.UseWin32Input,
            EnableWheelMerge = Config.EnableWheelMerge,
            WheelMergeTimeoutMs = Config.WheelMergeTimeoutMs,
            SuppressCtrlCX = Config.SuppressCtrlCX,
            EnableScrollCombination = Config.EnableScrollCombination,
            EnableWheelCalibration = Config.EnableWheelCalibration,
            WheelCalibrationDelayMs = Config.WheelCalibrationDelayMs,
            WheelCalibrationTolerancePx = Config.WheelCalibrationTolerancePx,
            EnableClickDelay = Config.EnableClickDelay,
            ClickDelayMinSec = Config.ClickDelayMinSec,
            ClickDelayMaxSec = Config.ClickDelayMaxSec,
            DelayRule = Config.DelayRule == ClickDelayRule.Parallel ? "Random" : "Serial",
            EnableTypeDelay = Config.EnableLiveInputDelay,
            TypeDelayMinSec = Config.InputDelayMinSec,
            TypeDelayMaxSec = Config.InputDelayMaxSec,
            SortRule = Config.SortOrder switch
            {
                WindowSortOrder.BySerialDesc => "SerialDesc",
                WindowSortOrder.ByLaunchOrder => "LaunchOrder",
                WindowSortOrder.Random => "Random",
                _ => "SerialAsc",
            },
            AutoTileOnStart = NormalizeAutoTile(Config.AutoTileOnStart),
            ShowFloatingBar = Config.ShowFloatingBar,
            MasterPosition = Config.MasterPosition switch
            {
                MasterWindowPosition.FollowSortOrder => "FollowSortOrder",
                MasterWindowPosition.FixedIndex => "FixedIndex",
                _ => "AlwaysFirst",
            },
            MasterFixedIndex = Math.Max(1, Config.MasterFixedIndex),
            Hotkeys = new SidecarHotkeysDto
            {
                StartPause = Config.HotkeyStartPause,
                StopSync = Config.HotkeyStopSync,
                ToggleBar = Config.HotkeyToggleBar,
                ShowWindows = Config.HotkeyShowWindows,
            },
            AvoidRegion = new SidecarAvoidRegionDto
            {
                Left = Config.AvoidRegionLeft,
                Top = Config.AvoidRegionTop,
                Width = Math.Max(0, Config.AvoidRegionWidth),
                Height = Math.Max(0, Config.AvoidRegionHeight),
            },
            CustomLayout = new SidecarCustomLayoutDto
            {
                Advanced = Config.CustomLayoutAdvanced,
                FollowMasterMove = Config.CustomLayoutFollowMasterMove,
                Rows = Math.Max(1, Config.CustomLayoutRows),
                Cols = Math.Max(1, Config.CustomLayoutCols),
                AllowOverflowX = Config.CustomLayoutAllowOverflowX,
                AllowOverflowY = Config.CustomLayoutAllowOverflowY,
                GapPx = Math.Max(0, Config.CustomLayoutGapPx),
                GapYPx = Math.Max(0, Config.CustomLayoutGapYPx),
                StartX = Math.Max(0, Config.CustomLayoutStartX),
                StartY = Math.Max(0, Config.CustomLayoutStartY),
                Width = Math.Max(500, Config.CustomLayoutWidth),
                Height = Math.Max(200, Config.CustomLayoutHeight),
            },
            DisplaySelectMode = DisplaySelectModes.Normalize(Config.DisplaySelectMode),
            SelectedDisplayIds = Config.SelectedDisplayIds.ToList(),
            MainDisplayId = Config.MainDisplayId ?? "",
            LastLayoutMethod = Config.LastLayoutMethod ?? "", 
        };

    private SyncStateSnapshotDto BuildStateSnapshot()
    {
        string status = !_syncService.IsSyncing
            ? "stopped"
            : (_syncService.IsPaused ? "paused" : "running");

        var master = status == "stopped" ? null : GetMasterProfile();
        var activeSlaves = status == "stopped"
            ? Array.Empty<ProfileItem>()
            : GetOrderedActiveSlaves();

        return new SyncStateSnapshotDto
        {
            Status = status,
            MasterProfileId = master?.ProfileId,
            SlaveProfileIds = activeSlaves.Select(s => s.ProfileId).ToList(),
            ActiveSlaveCount = activeSlaves.Count,
            FloatingBarVisible = IsFloatingBarVisible(),
            Config = BuildWireConfig(),
            LastError = _lastError,
        };
    }

    private void WriteOkResponse(string id, object? data = null)
    {
        WriteJsonLine(new SidecarResponseEnvelope
        {
            Id = id,
            Ok = true,
            State = BuildStateSnapshot(),
            Data = data,
        });
    }

    private void FailCommand(string id, string error)
    {
        _lastError = error;
        WriteJsonLine(new SidecarResponseEnvelope
        {
            Id = id,
            Ok = false,
            Error = error,
            State = BuildStateSnapshot(),
        });
    }

    private void WriteEvent(string eventName, string? reason)
    {
        WriteJsonLine(new SidecarEventEnvelope
        {
            Event = eventName,
            Reason = reason,
            State = BuildStateSnapshot(),
        });
    }

    private void WriteJsonLine<T>(T payload)
    {
        try
        {
            string json = JsonSerializer.Serialize(payload, JsonOutOptions);
            lock (_stdoutLock)
            {
                _stdoutWriter.WriteLine(json);
                _stdoutWriter.Flush();
            }
        }
        catch { }
    }

    // ==================== CLEAN SHUTDOWN & TEARDOWN ====================

    private async Task InitiateShutdownAsync(string? writeResponseId)
    {
        if (Interlocked.Exchange(ref _shuttingDown, 1) == 1)
            return;

        try { _shutdownCts.Cancel(); } catch { }

        // Always unhook low-level hooks immediately even before STA dispatch completes so zero orphan hooks can remain
        try { _syncService.SyncReceiptEmitted -= OnSyncReceiptEmitted; } catch { }
        try { _syncService.StopSync(); } catch { }

        try
        {
            var staCleanup = _app.Dispatcher.InvokeAsync(() =>
            {
                try { _masterResizeWatcher.Dispose(); } catch { }
                try { _windowMonitorTimer.Stop(); } catch { }
                UnregisterMessageOnlyHotkeys();
                try { _batchInputDialog?.Close(); } catch { }
                try { _floatingBar?.Close(); } catch { }
                try
                {
                    foreach (Window win in _app.Windows.Cast<Window>().ToList())
                    {
                        try { win.Close(); } catch { }
                    }
                }
                catch { }

                _master = null;
                _slaves.Clear();
                _lastError = null;

                if (writeResponseId != null)
                {
                    WriteJsonLine(new SidecarResponseEnvelope
                    {
                        Id = writeResponseId,
                        Ok = true,
                        State = BuildStateSnapshot(),
                    });
                }

                try { _masterIndicator.Dispose(); } catch { }
                try { _syncService.Dispose(); } catch { }
                try { _cdp.Dispose(); } catch { }
                _app.Shutdown(0);
            }, DispatcherPriority.Send);

            await Task.WhenAny(staCleanup.Task, Task.Delay(1200));
        }
        catch { }

        try { _masterIndicator.Dispose(); } catch { }
        try { _syncService.Dispose(); } catch { }
        try { _cdp.Dispose(); } catch { }
        Environment.Exit(0);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _shuttingDown, 1) == 0)
        {
            try { _shutdownCts.Cancel(); } catch { }
        }
        try { _windowMonitorTimer.Stop(); } catch { }
        UnregisterMessageOnlyHotkeys();
        try { _masterIndicator.Dispose(); } catch { }
        try { _batchInputDialog?.Close(); } catch { }
        try { _floatingBar?.Close(); } catch { }
        try { _syncService.Dispose(); } catch { }
        try { _cdp.Dispose(); } catch { }
        try { _shutdownCts.Dispose(); } catch { }
    }

    // ==================== JSON & RANDOM HELPERS ====================

    private static bool TryGetPropertyCaseInsensitive(JsonElement obj, string name, out JsonElement value)
    {
        if (obj.ValueKind == JsonValueKind.Object)
        {
            if (obj.TryGetProperty(name, out value))
                return true;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase))
                {
                    value = prop.Value;
                    return true;
                }
            }
        }
        value = default;
        return false;
    }

    private static string? GetStringProp(JsonElement obj, string name)
    {
        if (!TryGetPropertyCaseInsensitive(obj, name, out var el)) return null;
        return el.ValueKind == JsonValueKind.String ? el.GetString() : null;
    }

    private static bool? GetBoolProp(JsonElement obj, string name)
    {
        if (!TryGetPropertyCaseInsensitive(obj, name, out var el)) return null;
        return el.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };
    }

    private static int? GetIntProp(JsonElement obj, string name)
    {
        if (!TryGetPropertyCaseInsensitive(obj, name, out var el)) return null;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out int v)) return v;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetDouble(out double d)) return (int)Math.Round(d);
        return null;
    }

    private static double? GetDoubleProp(JsonElement obj, string name)
    {
        if (!TryGetPropertyCaseInsensitive(obj, name, out var el)) return null;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetDouble(out double d) && double.IsFinite(d)) return d;
        return null;
    }

    private static List<string> GetStringListProp(JsonElement obj, string name)
    {
        var list = new List<string>();
        if (!TryGetPropertyCaseInsensitive(obj, name, out var el) || el.ValueKind != JsonValueKind.Array)
            return list;
        foreach (var item in el.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String && item.GetString() is { } s)
                list.Add(s);
        }
        return list;
    }

    private static string SampleRandomDecimalString(decimal min, decimal max, int decimals)
    {
        if (max <= min) return min.ToString($"F{decimals}", CultureInfo.InvariantCulture);
        decimal factor = 1m;
        for (int i = 0; i < decimals; i++) factor *= 10m;

        decimal minStepsDec = Math.Ceiling(min * factor);
        decimal maxStepsDec = Math.Floor(max * factor);
        if (maxStepsDec >= minStepsDec && maxStepsDec - minStepsDec <= long.MaxValue - 2)
        {
            long lo = (long)minStepsDec;
            long hi = (long)maxStepsDec;
            long pick = Random.Shared.NextInt64(lo, hi + 1);
            decimal res = pick / factor;
            return res.ToString($"F{decimals}", CultureInfo.InvariantCulture);
        }

        double u = Random.Shared.NextDouble();
        decimal val = min + (decimal)u * (max - min);
        return Math.Round(val, decimals).ToString($"F{decimals}", CultureInfo.InvariantCulture);
    }
}
