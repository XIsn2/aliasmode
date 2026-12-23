using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using MlioNixSync.Native;
using MlioNixSync.Models;

namespace MlioNixSync.Services;

/// <summary>
/// MoreLogin-aligned Win32 window-message input backend.
///
/// Replaces CDP Input.* injection for user input with the same transport MoreLogin's
/// zx-sync-sdk uses: PostMessage/SendMessage of WM_MOUSEWHEEL / WM_MOUSEHWHEEL /
/// WM_MOUSEMOVE / WM_LBUTTONDOWN... / WM_KEYDOWN / WM_KEYUP / WM_CHAR straight to the
/// slave browser window. This works for background (non-foreground) windows and does not
/// depend on the DevTools input pipeline.
///
/// MoreLogin behaviours reproduced:
///  - mouse wheel merging: accumulate same-direction deltas; flush on direction reversal
///    or after 20 ms without further input (SCROLL_MERGE_TIMEOUT);
///  - horizontal wheel via WM_MOUSEHWHEEL;
///  - keyboard text through WM_CHAR (Unicode), special keys through WM_KEYDOWN/UP;
///  - Ctrl+C / Ctrl+X are NOT dispatched to slaves (shared OS clipboard protection);
///  - Ctrl+V IS dispatched so every slave pastes the shared OS clipboard (MoreLogin's
///    clipboard model is "shared system clipboard + keyboard forwarding", there is no
///    clipboard data channel in its synchronizer);
///  - modifier combinations use AttachThreadInput + SetKeyboardState so Chromium sees
///    Ctrl/Shift/Alt held while the key message is processed.
/// </summary>
public sealed class Win32InputBackend : IDisposable
{
    public const int WM_MOUSEHWHEEL = 0x020E;
    public const int MK_SHIFT = 0x0004;
    public const int MK_CONTROL = 0x0008;

    private const int VK_BACK = 0x08;
    private const int VK_RETURN = 0x0D;
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;
    private const int VK_LCONTROL = 0xA2;
    private const int VK_LSHIFT = 0xA0;
    private const int VK_LMENU = 0xA4;
    private const int VK_DELETE = 0x2E;
    private const int VK_C = 0x43;
    private const int VK_V = 0x56;
    private const int VK_X = 0x58;
    private const int VK_A = 0x41;

    private readonly SyncConfig _config;
    private readonly Action<string> _log;

    private sealed class WheelBatch
    {
        public int Port;
        public CdpSurfaceKind Kind;
        public IntPtr TargetHwnd;
        public int ScreenX;
        public int ScreenY;
        public int Modifiers;
        public int DeltaX;
        public int DeltaY;
        public long Generation;
    }

    private readonly object _wheelLock = new();
    private readonly Dictionary<(int Port, CdpSurfaceKind Kind), WheelBatch> _wheelPending = new();
    private long _wheelGeneration;

    public Win32InputBackend(SyncConfig config, Action<string> log)
    {
        _config = config;
        _log = log;
    }

    public bool IsFullWin32Mode => string.Equals(_config.InputMode, SyncInputModes.Win32, StringComparison.OrdinalIgnoreCase);
    public bool SuppressCtrlCX => _config.SuppressCtrlCX;

    // ==================== SURFACE RESOLUTION ====================

    /// <summary>
    /// Resolves the physical screen rectangle of a CDP surface on a slave browser and the
    /// Chrome_RenderWidgetHostHWND child that actually receives user input.
    /// </summary>
    public bool TryResolveSurface(InputSurfaceTarget surface, out Win32.RECT screenRect, out IntPtr targetHwnd)
    {
        screenRect = default;
        targetHwnd = IntPtr.Zero;
        if (surface.OwnerHwnd == IntPtr.Zero || !Win32.IsWindow(surface.OwnerHwnd)) return false;

        uint pid = 0;
        Win32.GetWindowThreadProcessId(surface.OwnerHwnd, out pid);
        IntPtr renderHwnd = IntPtr.Zero;

        switch (surface.Kind)
        {
            case CdpSurfaceKind.ExtensionPopup:
                if (!WindowTracker.TryGetPopupViewportScreenRect(surface.OwnerHwnd, surface.CssViewportWidth, surface.CssViewportHeight, out screenRect))
                    return false;
                targetHwnd = FindRenderChild(surface.OwnerHwnd, screenRect);
                break;
            case CdpSurfaceKind.SidePanel:
                if (!WindowTracker.TryGetMainWindowSurfaces(surface.OwnerHwnd, pid, ref renderHwnd, surface.CssViewportHeight, out var spSurfaces) ||
                    !spSurfaces.HasSidePanel)
                    return false;
                screenRect = spSurfaces.SidePanelRect;
                targetHwnd = FindRenderChild(surface.OwnerHwnd, screenRect);
                break;
            default:
                if (!WindowTracker.TryGetWebViewportScreenRect(surface.OwnerHwnd, pid, ref renderHwnd, out screenRect, surface.CssViewportHeight))
                    return false;
                targetHwnd = FindRenderChild(surface.OwnerHwnd, screenRect);
                break;
        }

        if (targetHwnd == IntPtr.Zero) targetHwnd = surface.OwnerHwnd;
        return screenRect.Width > 10 && screenRect.Height > 10;
    }

    /// <summary>Finds the visible Chrome_RenderWidgetHostHWND child whose rect overlaps the surface rect the most.</summary>
    private static IntPtr FindRenderChild(IntPtr topHwnd, Win32.RECT surfaceRect)
    {
        IntPtr best = IntPtr.Zero;
        long bestArea = 0;
        Win32.EnumChildWindows(topHwnd, (child, _) =>
        {
            if (!Win32.IsWindowVisible(child)) return true;
            if (!string.Equals(Win32.GetWindowClass(child), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                return true;
            if (!Win32.GetWindowRect(child, out var rc)) return true;
            int l = Math.Max(rc.Left, surfaceRect.Left);
            int t = Math.Max(rc.Top, surfaceRect.Top);
            int r = Math.Min(rc.Right, surfaceRect.Right);
            int b = Math.Min(rc.Bottom, surfaceRect.Bottom);
            if (r <= l || b <= t) return true;
            long area = (long)(r - l) * (b - t);
            if (area > bestArea) { bestArea = area; best = child; }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    /// <summary>Returns the child window under a screen point if it belongs to the same browser process; otherwise the fallback.</summary>
    private static IntPtr HitTestChild(IntPtr fallback, int screenX, int screenY)
    {
        try
        {
            var pt = new Win32.POINT { X = screenX, Y = screenY };
            IntPtr hit = Win32.WindowFromPoint(pt);
            if (hit == IntPtr.Zero) return fallback;
            Win32.GetWindowThreadProcessId(fallback, out uint fallbackPid);
            Win32.GetWindowThreadProcessId(hit, out uint hitPid);
            if (hitPid == fallbackPid && hitPid != 0) return hit;
        }
        catch { }
        return fallback;
    }

    private static Win32.POINT ToClient(IntPtr hwnd, int screenX, int screenY)
    {
        var pt = new Win32.POINT { X = screenX, Y = screenY };
        Win32.ScreenToClient(hwnd, ref pt);
        return pt;
    }

    // ==================== MOUSE ====================

    /// <summary>
    /// Dispatches a CDP-style mouse action through Win32 window messages.
    /// Returns false when the surface cannot be resolved (caller may fall back to CDP).
    /// type: mousePressed / mouseReleased / mouseMoved / mouseWheel.
    /// </summary>
    public bool DispatchMouse(
        InputSurfaceTarget surface,
        string type,
        double normX,
        double normY,
        string button,
        int buttonsMask,
        int clickCount,
        int modifiers,
        double deltaX,
        double deltaY)
    {
        if (!_config.IsWin32InputFor(surface.Kind)) return false;
        if (!TryResolveSurface(surface, out var rect, out var surfaceHwnd)) return false;

        int screenX = rect.Left + (int)Math.Round(Math.Clamp(normX, 0.0, 1.0) * rect.Width);
        int screenY = rect.Top + (int)Math.Round(Math.Clamp(normY, 0.0, 1.0) * rect.Height);
        IntPtr target = HitTestChild(surfaceHwnd, screenX, screenY);

        if (type == "mouseWheel")
        {
            EnqueueWheel(surface, target, screenX, screenY, modifiers, deltaX, deltaY);
            return true;
        }

        var client = ToClient(target, screenX, screenY);
        IntPtr lParam = MakeLParam(client.X, client.Y);
        int keyState = KeyStateFromModifiers(modifiers);

        switch (type)
        {
            case "mousePressed":
                keyState |= MouseButtonFlag(button);
                if (button == "left") Post(target, Win32.WM_LBUTTONDOWN, keyState, lParam);
                else if (button == "right") Post(target, Win32.WM_RBUTTONDOWN, keyState, lParam);
                else if (button == "middle") Post(target, Win32.WM_MBUTTONDOWN, keyState, lParam);
                break;
            case "mouseReleased":
                Post(target, Win32.WM_MOUSEMOVE, 0, lParam);
                if (button == "left") Post(target, Win32.WM_LBUTTONUP, keyState, lParam);
                else if (button == "right") Post(target, Win32.WM_RBUTTONUP, keyState, lParam);
                else if (button == "middle") Post(target, Win32.WM_MBUTTONUP, keyState, lParam);
                break;
            case "mouseMoved":
                Post(target, Win32.WM_MOUSEMOVE, keyState | MouseButtonsToWParam(buttonsMask), lParam);
                break;
            default:
                return false;
        }
        return true;
    }

    private static int MouseButtonFlag(string button) => button switch
    {
        "left" => Win32.MK_LBUTTON,
        "right" => Win32.MK_RBUTTON,
        "middle" => Win32.MK_MBUTTON,
        _ => 0,
    };

    private static int MouseButtonsToWParam(int buttonsMask)
    {
        // CDP buttons bitmask: 1=left, 2=right, 4=middle. Win32 wParam: MK_LBUTTON=1, MK_RBUTTON=2, MK_MBUTTON=0x10.
        int w = 0;
        if ((buttonsMask & 1) != 0) w |= Win32.MK_LBUTTON;
        if ((buttonsMask & 2) != 0) w |= Win32.MK_RBUTTON;
        if ((buttonsMask & 4) != 0) w |= Win32.MK_MBUTTON;
        return w;
    }

    private static int KeyStateFromModifiers(int modifiers)
    {
        int w = 0;
        if ((modifiers & 2) != 0) w |= MK_CONTROL;
        if ((modifiers & 8) != 0) w |= MK_SHIFT;
        return w;
    }

    // ==================== WHEEL (MERGE + HORIZONTAL) ====================

    private static double WheelPixelsPerNotch()
    {
        // Same Blink conversion MlioNix uses for CDP deltas: scrollLines * (100 / 3) px per 120-unit notch.
        uint scrollLines = 3;
        try { if (!SystemParametersInfo(0x0068 /*SPI_GETWHEELSCROLLLINES*/, 0, out scrollLines, 0)) scrollLines = 3; } catch { scrollLines = 3; }
        if (scrollLines == 0) scrollLines = 3;
        return scrollLines * (100.0 / 3.0);
    }

    [DllImport("user32.dll")]
    private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, out uint pvParam, uint fWinIni);

    private static int PixelsToWheelDelta(double cssPixels, bool horizontal)
    {
        if (Math.Abs(cssPixels) < 0.5) return 0;
        double ppn = WheelPixelsPerNotch();
        // Inverse of Win32.WheelDeltaToCssPixels: keep sub-notch (precision touchpad) deltas
        // instead of rounding them up to a full 120 notch.
        double raw = cssPixels / ppn * 120.0;
        int delta = (int)Math.Round(raw);
        if (delta == 0) delta = cssPixels > 0 ? 1 : -1;
        // Vertical: CDP positive deltaY = scroll down = wheel delta negative (Windows wheel up is positive).
        // Horizontal: CDP positive deltaX = scroll right = WM_MOUSEHWHEEL positive (right).
        return horizontal ? delta : -delta;
    }

    private void EnqueueWheel(InputSurfaceTarget surface, IntPtr target, int screenX, int screenY, int modifiers, double cssDeltaX, double cssDeltaY)
    {
        int dx = PixelsToWheelDelta(cssDeltaX, horizontal: true);
        int dy = PixelsToWheelDelta(cssDeltaY, horizontal: false);
        if (dx == 0 && dy == 0) return;

        bool mergeEnabled = _config.EnableWheelMerge;
        var key = (surface.Port, surface.Kind);
        WheelBatch? toFlush = null;
        WheelBatch? created = null;
        long gen = 0;

        lock (_wheelLock)
        {
            WheelBatch? pending = null;
            _wheelPending.TryGetValue(key, out pending);
            if (pending != null)
            {
                // Direction reversal flushes immediately, same as MoreLogin's
                // "反方向滚动或定时20ms 没有继续滚动，触发合并".
                bool reversed = (pending.DeltaY != 0 && dy != 0 && Math.Sign(pending.DeltaY) != Math.Sign(dy)) ||
                                (pending.DeltaX != 0 && dx != 0 && Math.Sign(pending.DeltaX) != Math.Sign(dx));
                if (!mergeEnabled || reversed)
                {
                    _wheelPending.Remove(key);
                    toFlush = pending;
                    pending = null;
                }
                else
                {
                    pending.DeltaX += dx;
                    pending.DeltaY += dy;
                    pending.ScreenX = screenX;
                    pending.ScreenY = screenY;
                    pending.TargetHwnd = target;
                    pending.Modifiers = modifiers;
                    pending.Generation = ++_wheelGeneration;
                    gen = pending.Generation;
                }
            }

            if (pending == null)
            {
                gen = ++_wheelGeneration;
                created = new WheelBatch
                {
                    Port = surface.Port,
                    Kind = surface.Kind,
                    TargetHwnd = target,
                    ScreenX = screenX,
                    ScreenY = screenY,
                    Modifiers = modifiers,
                    DeltaX = dx,
                    DeltaY = dy,
                    Generation = gen,
                };
                _wheelPending[key] = created;
            }
        }

        if (toFlush != null) FlushWheelBatch(toFlush);

        if (!mergeEnabled)
        {
            // No merging: flush this event immediately (MoreLogin sends non-merged events too).
            if (created != null)
            {
                lock (_wheelLock) { if (_wheelPending.TryGetValue(key, out var cur) && ReferenceEquals(cur, created)) _wheelPending.Remove(key); }
                FlushWheelBatch(created);
            }
            return;
        }
        int timeout = Math.Clamp(_config.WheelMergeTimeoutMs, 1, 500);
        _ = Task.Run(async () =>
        {
            await Task.Delay(timeout).ConfigureAwait(false);
            WheelBatch? due = null;
            lock (_wheelLock)
            {
                if (_wheelPending.TryGetValue(key, out var cur) && cur.Generation == gen)
                {
                    _wheelPending.Remove(key);
                    due = cur;
                }
            }
            if (due != null) FlushWheelBatch(due);
        });
    }

    private void FlushWheelBatch(WheelBatch batch)
    {
        if (batch.TargetHwnd == IntPtr.Zero || !Win32.IsWindow(batch.TargetHwnd)) return;
        // WM_MOUSEWHEEL / WM_MOUSEHWHEEL take SCREEN coordinates in lParam.
        IntPtr lParam = MakeLParam(batch.ScreenX, batch.ScreenY);
        int keyState = KeyStateFromModifiers(batch.Modifiers);

        DispatchWithScrollCombination(batch.TargetHwnd, () =>
        {
            if (batch.DeltaY != 0)
            {
                int wParam = ((batch.DeltaY & 0xFFFF) << 16) | (keyState & 0xFFFF);
                Post(batch.TargetHwnd, Win32.WM_MOUSEWHEEL, wParam, lParam);
            }
            if (batch.DeltaX != 0)
            {
                int wParam = ((batch.DeltaX & 0xFFFF) << 16) | (keyState & 0xFFFF);
                Post(batch.TargetHwnd, WM_MOUSEHWHEEL, wParam, lParam);
            }
        });
    }

    // ==================== KEYBOARD / TEXT ====================

    /// <summary>
    /// Sends text as WM_CHAR messages (Unicode, surrogate pairs included), optionally with
    /// per-character delay. When clearFirst is set, Ctrl+A + Delete is sent first (MoreLogin
    /// inputValue's ctrl_a_press + delete_action).
    /// </summary>
    public async Task<bool> SendTextAsync(InputSurfaceTarget surface, string text, Func<int>? perCharDelaySampler, bool clearFirst)
    {
        if (!_config.IsWin32InputFor(surface.Kind)) return false;
        if (!TryResolveSurface(surface, out _, out var hwnd)) return false;

        if (clearFirst)
        {
            SendModifiedKey(hwnd, VK_A, ctrl: true);
            await Task.Delay(20).ConfigureAwait(false);
            SendKeyTap(hwnd, VK_DELETE);
            await Task.Delay(15).ConfigureAwait(false);
        }

        if (!string.IsNullOrEmpty(text))
        {
            foreach (char ch in text)
            {
                // UTF-16 code units are what WM_CHAR expects: BMP characters as one unit,
                // supplementary characters as a surrogate pair (two consecutive WM_CHAR).
                Post(hwnd, Win32.WM_CHAR, ch, 1);
                if (perCharDelaySampler != null)
                {
                    int d = perCharDelaySampler();
                    if (d > 0) await Task.Delay(d).ConfigureAwait(false);
                }
            }
        }
        return true;
    }

    /// <summary>Sends a single WM_CHAR (used for VK_PACKET Unicode input).</summary>
    public bool SendChar(InputSurfaceTarget surface, string text)
    {
        if (!_config.IsWin32InputFor(surface.Kind)) return false;
        if (!TryResolveSurface(surface, out _, out var hwnd)) return false;
        foreach (char ch in text) Post(hwnd, Win32.WM_CHAR, ch, 1);
        return true;
    }

    /// <summary>MoreLogin keyboard forwarding: special keys as WM_KEYDOWN/WM_KEYUP, chars as WM_CHAR.</summary>
    public bool SendSpecialKey(InputSurfaceTarget surface, int vk, int modifiers, string[]? commands)
    {
        if (!_config.IsWin32InputFor(surface.Kind)) return false;
        if (!TryResolveSurface(surface, out _, out var hwnd)) return false;
        bool ctrl = (modifiers & 2) != 0;
        bool alt = (modifiers & 1) != 0;
        bool shift = (modifiers & 8) != 0;

        // MoreLogin zx-sync-sdk KeyboardController: "ctrl + c 禁止分发", "ctrl + x 禁止分发".
        // Slaves must not overwrite the shared OS clipboard while other slaves paste from it.
        if (_config.SuppressCtrlCX && ctrl && !alt && (vk == VK_C || vk == VK_X)) return true;

        if (commands is { Length: > 0 })
        {
            foreach (string cmd in commands)
            {
                switch (cmd)
                {
                    case "selectAll": SendModifiedKey(hwnd, VK_A, ctrl: true); return true;
                    case "cut":
                        if (_config.SuppressCtrlCX) return true;
                        SendModifiedKey(hwnd, VK_X, ctrl: true); return true;
                    case "undo": SendModifiedKey(hwnd, 0x5A, ctrl: true); return true;
                    case "redo": SendModifiedKey(hwnd, 0x59, ctrl: true); return true;
                    case "deleteWordBackward": SendModifiedKey(hwnd, VK_BACK, ctrl: true); return true;
                }
            }
        }

        if (ctrl || alt) SendModifiedKey(hwnd, vk, ctrl, shift, alt);
        else SendKeyTap(hwnd, vk);
        return true;
    }

    /// <summary>Plain key tap: WM_KEYDOWN + WM_KEYUP with scan code and extended flag.</summary>
    public static void SendKeyTap(IntPtr hwnd, int vk)
    {
        uint scan = Win32.MapVirtualKey((uint)vk, 0);
        bool ext = vk is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E;
        Post(hwnd, Win32.WM_KEYDOWN, vk, unchecked((int)Win32.BuildKeyLParam(scan, keyUp: false, extended: ext).ToInt64()));
        Post(hwnd, Win32.WM_KEYUP, vk, unchecked((int)Win32.BuildKeyLParam(scan, keyUp: true, extended: ext).ToInt64()));
    }

    /// <summary>
    /// Sends a modified key (Ctrl+V paste, Ctrl+A select-all, Ctrl+Z, Ctrl+Backspace ...) with
    /// the target thread's keyboard state temporarily set so Chromium reads the modifiers.
    /// Uses synchronous SendMessageTimeout so the state is still installed while the key is
    /// processed (same technique as Win32.SendWindowModifiedKey, but usable on the render child).
    /// </summary>
    public static bool SendModifiedKey(IntPtr hwnd, int vk, bool ctrl = false, bool shift = false, bool alt = false)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return false;
        uint targetTid = Win32.GetWindowThreadProcessId(hwnd, out _);
        uint curTid = Win32.GetCurrentThreadId();
        bool attached = false;
        var orig = new byte[256];
        var mod = new byte[256];

        lock (Win32.GetHwndInputLock(hwnd))
        {
            try
            {
                Win32.IsGUIThread(true);
                if (targetTid != 0 && targetTid != curTid)
                    attached = Win32.AttachThreadInput(curTid, targetTid, true);
                Win32.GetKeyboardState(orig);
                Array.Copy(orig, mod, 256);
                mod[VK_CONTROL] = ctrl ? (byte)0x80 : (byte)0;
                mod[VK_LCONTROL] = ctrl ? (byte)0x80 : (byte)0;
                mod[VK_SHIFT] = shift ? (byte)0x80 : (byte)0;
                mod[VK_LSHIFT] = shift ? (byte)0x80 : (byte)0;
                mod[VK_MENU] = alt ? (byte)0x80 : (byte)0;
                mod[VK_LMENU] = alt ? (byte)0x80 : (byte)0;
                Win32.SetKeyboardState(mod);

                uint sc = Win32.MapVirtualKey((uint)vk, 0);
                int downMsg = alt && !ctrl ? Win32.WM_SYSKEYDOWN : Win32.WM_KEYDOWN;
                int upMsg = alt && !ctrl ? Win32.WM_SYSKEYUP : Win32.WM_KEYUP;
                long lpDown = Win32.BuildKeyLParam(sc, keyUp: false).ToInt64();
                long lpUp = Win32.BuildKeyLParam(sc, keyUp: true).ToInt64();
                if (alt) { lpDown |= 1L << 29; lpUp |= 1L << 29; }

                Win32.SendMessageTimeout(hwnd, downMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpDown), Win32.SMTO_ABORTIFHUNG, 300, out _);
                Win32.SendMessageTimeout(hwnd, upMsg, (IntPtr)vk, (IntPtr)unchecked((int)lpUp), Win32.SMTO_ABORTIFHUNG, 300, out _);

                Win32.SetKeyboardState(orig);
                return attached || targetTid == curTid;
            }
            catch { return false; }
            finally
            {
                if (attached) Win32.AttachThreadInput(curTid, targetTid, false);
            }
        }
    }

    /// <summary>
    /// MoreLogin clipboard model: Ctrl+V forwarded to every slave; all browsers read the same
    /// shared Windows clipboard. No clipboard data channel exists in the synchronizer.
    /// </summary>
    public bool SendPaste(InputSurfaceTarget surface)
    {
        if (!_config.IsWin32InputFor(surface.Kind)) return false;
        if (!TryResolveSurface(surface, out _, out var hwnd)) return false;
        SendModifiedKey(hwnd, VK_V, ctrl: true);
        return true;
    }

    // ==================== SCROLL COMBINATION (MoreLogin scroll_combination) ====================

    private readonly ConcurrentDictionary<int, IntPtr> _syncedPeers = new();

    /// <summary>Called by GlobalInputSyncService with the current synced slave windows.</summary>
    public void SetSyncedPeers(IEnumerable<(int Port, IntPtr Hwnd)> peers)
    {
        _syncedPeers.Clear();
        foreach (var (port, hwnd) in peers)
            if (port > 0 && hwnd != IntPtr.Zero) _syncedPeers[port] = hwnd;
    }

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TRANSPARENT = 0x00000020L;
    private const long WS_EX_LAYERED = 0x00080000L;

    /// <summary>
    /// MoreLogin's "滚动穿透组合": while a serial scroll is being dispatched, every other
    /// synced top-level window is made click/scroll-through (WS_EX_TRANSPARENT | WS_EX_LAYERED)
    /// so it can never steal the wheel hit-test; the target stays interactive. Restored in finally.
    /// </summary>
    private void DispatchWithScrollCombination(IntPtr targetHwnd, Action dispatch)
    {
        if (!_config.EnableScrollCombination || _config.DelayRule != ClickDelayRule.Serial)
        {
            dispatch();
            return;
        }

        var changed = new List<(IntPtr Hwnd, long OldExStyle)>();
        try
        {
            foreach (var (port, hwnd) in _syncedPeers)
            {
                if (hwnd == IntPtr.Zero || hwnd == targetHwnd || !Win32.IsWindow(hwnd)) continue;
                long ex = Win32.GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                long next = ex | WS_EX_TRANSPARENT | WS_EX_LAYERED;
                if (next != ex)
                {
                    Win32.SetWindowLongPtr(hwnd, GWL_EXSTYLE, (IntPtr)next);
                    changed.Add((hwnd, ex));
                }
            }
            dispatch();
        }
        finally
        {
            foreach (var (hwnd, oldEx) in changed)
            {
                try { if (Win32.IsWindow(hwnd)) Win32.SetWindowLongPtr(hwnd, GWL_EXSTYLE, (IntPtr)oldEx); } catch { }
            }
        }
    }
    // ==================== LOW-LEVEL HELPERS ====================

    private static IntPtr MakeLParam(int low, int high)
    {
        int v = (low & 0xFFFF) | ((high & 0xFFFF) << 16);
        return (IntPtr)v;
    }

    private static void Post(IntPtr hwnd, int msg, int wParam, IntPtr lParam)
    {
        try { Win32.PostMessageW(hwnd, msg, (IntPtr)wParam, lParam); } catch { }
    }

    private static void Post(IntPtr hwnd, int msg, int wParam, long lParam)
        => Post(hwnd, msg, wParam, (IntPtr)unchecked((int)lParam));

    public void Dispose()
    {
        lock (_wheelLock) _wheelPending.Clear();
    }
}
