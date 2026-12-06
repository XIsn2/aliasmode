using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

/// <summary>
/// Watches the Master browser window in Custom Layout modes:
/// - Default page: triggers resize-follow when Master's size changes on mouse release.
/// - Default/Advanced pages (when "跟随主控移动" is ON): triggers move-follow at the exact
///   moment the user finishes dragging Master and releases the mouse (EVENT_SYSTEM_MOVESIZEEND).
/// </summary>
public sealed class MasterResizeFollowWatcher : IDisposable
{
    private readonly Dispatcher _dispatcher;
    private readonly Func<ProfileItem?> _getMaster;
    private readonly Action<int, int, int, int> _onMasterResized;
    private readonly Action<int, int, int, int> _onMasterMoved;
    private readonly Win32.WinEventDelegate _winEventProc;
    private readonly DispatcherTimer _fallbackTimer;

    private IntPtr _hook;
    private bool _active;
    private bool _watchResize;
    private bool _watchMove;
    private bool _inMoveSize;
    private bool _hasMoveStart;
    private bool _hasLastPos;
    private int _moveStartX;
    private int _moveStartY;
    private int _moveStartW;
    private int _moveStartH;
    private int _lastX;
    private int _lastY;
    private int _lastW;
    private int _lastH;
    private long _suppressUntilTick;

    public MasterResizeFollowWatcher(
        Dispatcher dispatcher,
        Func<ProfileItem?> getMaster,
        Action<int, int, int, int> onMasterResized,
        Action<int, int, int, int> onMasterMoved)
    {
        _dispatcher = dispatcher;
        _getMaster = getMaster;
        _onMasterResized = onMasterResized;
        _onMasterMoved = onMasterMoved;
        // Hold strong delegate reference on field so GC never collects the native callback.
        _winEventProc = OnWinEvent;
        _fallbackTimer = new DispatcherTimer(DispatcherPriority.Background, dispatcher)
        {
            Interval = TimeSpan.FromMilliseconds(220),
        };
        _fallbackTimer.Tick += OnFallbackTick;
    }

    public bool IsActive => _active;

    public void Start(int initialX, int initialY, int initialW, int initialH, bool watchResize, bool watchMove)
    {
        if (!watchResize && !watchMove)
        {
            Stop();
            return;
        }

        _watchResize = watchResize;
        _watchMove = watchMove;
        _active = true;
        _inMoveSize = false;
        _hasMoveStart = false;
        _lastX = initialX;
        _lastY = initialY;
        _lastW = initialW;
        _lastH = initialH;
        _hasLastPos = true;
        _suppressUntilTick = Environment.TickCount64 + 450;

        if (_hook == IntPtr.Zero)
        {
            _hook = Win32.SetWinEventHook(
                Win32.EVENT_SYSTEM_MOVESIZESTART,
                Win32.EVENT_SYSTEM_MOVESIZEEND,
                IntPtr.Zero,
                _winEventProc,
                0,
                0,
                Win32.WINEVENT_OUTOFCONTEXT | Win32.WINEVENT_SKIPOWNPROCESS);
        }

        if (!_fallbackTimer.IsEnabled)
            _fallbackTimer.Start();
    }

    public void NotifyProgrammaticLayout(int appliedX, int appliedY, int appliedW, int appliedH)
    {
        _lastX = appliedX;
        _lastY = appliedY;
        _lastW = appliedW;
        _lastH = appliedH;
        _hasLastPos = true;
        _suppressUntilTick = Environment.TickCount64 + 500;
    }

    public void Stop()
    {
        _active = false;
        _watchResize = false;
        _watchMove = false;
        _inMoveSize = false;
        _hasMoveStart = false;
        _hasLastPos = false;
        _fallbackTimer.Stop();
        if (_hook != IntPtr.Zero)
        {
            try { Win32.UnhookWinEvent(_hook); } catch { }
            _hook = IntPtr.Zero;
        }
    }

    private void OnWinEvent(
        IntPtr hWinEventHook,
        uint eventType,
        IntPtr hwnd,
        int idObject,
        int idChild,
        uint dwEventThread,
        uint dwmsEventTime)
    {
        if (!_active || idObject != 0 || hwnd == IntPtr.Zero) return;
        var master = _getMaster();
        if (master == null || master.Hwnd == IntPtr.Zero || hwnd != master.Hwnd) return;

        if (eventType == Win32.EVENT_SYSTEM_MOVESIZESTART)
        {
            _inMoveSize = true;
            if (LayoutEngine.TryGetVisibleFrameRect(hwnd, out var rc))
            {
                _moveStartX = rc.Left;
                _moveStartY = rc.Top;
                _moveStartW = rc.Width;
                _moveStartH = rc.Height;
            }
            else
            {
                _moveStartX = _lastX;
                _moveStartY = _lastY;
                _moveStartW = _lastW;
                _moveStartH = _lastH;
            }
            _hasMoveStart = true;
            return;
        }

        if (eventType == Win32.EVENT_SYSTEM_MOVESIZEEND)
        {
            _inMoveSize = false;
            bool hadMoveStart = _hasMoveStart;
            _hasMoveStart = false;

            if (Environment.TickCount64 < _suppressUntilTick) return;
            if (Win32.IsIconic(hwnd) || !LayoutEngine.TryGetVisibleFrameRect(hwnd, out var rc)) return;
            if (rc.Width < 260 || rc.Height < 200) return;

            int refX = hadMoveStart ? _moveStartX : _lastX;
            int refY = hadMoveStart ? _moveStartY : _lastY;
            int refW = hadMoveStart && _moveStartW > 0 ? _moveStartW : _lastW;
            int refH = hadMoveStart && _moveStartH > 0 ? _moveStartH : _lastH;

            bool sizeChanged = Math.Abs(rc.Width - refW) >= 2 || Math.Abs(rc.Height - refH) >= 2;
            bool posChanged = (_hasLastPos || hadMoveStart)
                && (Math.Abs(rc.Left - refX) >= 2 || Math.Abs(rc.Top - refY) >= 2);

            if (_watchResize && sizeChanged)
            {
                TriggerResync(rc.Left, rc.Top, rc.Width, rc.Height, isMove: false);
                return;
            }

            if (_watchMove && posChanged)
            {
                TriggerResync(rc.Left, rc.Top, rc.Width, rc.Height, isMove: true);
                return;
            }

            _lastX = rc.Left;
            _lastY = rc.Top;
            _lastW = rc.Width;
            _lastH = rc.Height;
            _hasLastPos = true;
        }
    }

    private void OnFallbackTick(object? sender, EventArgs e)
    {
        if (!_active || _inMoveSize || Environment.TickCount64 < _suppressUntilTick) return;
        if ((Win32.GetAsyncKeyState(Win32.VK_LBUTTON) & 0x8000) != 0) return;

        var master = _getMaster();
        if (master == null || master.Hwnd == IntPtr.Zero || !Win32.IsWindow(master.Hwnd)) return;
        if (Win32.IsIconic(master.Hwnd) || Win32.IsZoomed(master.Hwnd)) return;
        if (!LayoutEngine.TryGetVisibleFrameRect(master.Hwnd, out var rc)) return;
        if (rc.Width < 260 || rc.Height < 200) return;

        bool sizeChanged = Math.Abs(rc.Width - _lastW) >= 2 || Math.Abs(rc.Height - _lastH) >= 2;
        bool posChanged = _hasLastPos && (Math.Abs(rc.Left - _lastX) >= 2 || Math.Abs(rc.Top - _lastY) >= 2);

        if (_watchResize && sizeChanged)
        {
            TriggerResync(rc.Left, rc.Top, rc.Width, rc.Height, isMove: false);
            return;
        }

        if (_watchMove && posChanged)
        {
            TriggerResync(rc.Left, rc.Top, rc.Width, rc.Height, isMove: true);
        }
    }

    private void TriggerResync(int newX, int newY, int newW, int newH, bool isMove)
    {
        _lastX = newX;
        _lastY = newY;
        _lastW = newW;
        _lastH = newH;
        _hasLastPos = true;
        _suppressUntilTick = Environment.TickCount64 + 500;
        _dispatcher.BeginInvoke(() =>
        {
            if (!_active) return;
            if (isMove)
                _onMasterMoved(newX, newY, newW, newH);
            else
                _onMasterResized(newX, newY, newW, newH);
        });
    }

    public void Dispose() => Stop();
}
