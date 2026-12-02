using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using AliasModeSync.Models;
using AliasModeSync.Native;

namespace AliasModeSync;

/// <summary>
/// Subtle, 100% click-through floating "主控" pill anchored cleanly near the Master browser
/// window's top-right title area (left of minimize/close buttons) so the user always knows
/// which window is Master even in custom positions.
/// </summary>
public partial class MasterBadgeWindow : Window
{
    private const int GWL_STYLE = -16;
    private const int GWL_EXSTYLE = -20;
    private const long WS_THICKFRAME = 0x00040000L;
    private const long WS_EX_TRANSPARENT = 0x00000020L;
    private const long WS_EX_TOOLWINDOW = 0x00000080L;
    private const long WS_EX_NOACTIVATE = 0x08000000L;
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private const double BadgeWidthDip = 54.0;

    private readonly Func<ProfileItem?> _getMaster;
    private readonly DispatcherTimer _trackTimer;
    private bool _active;

    public MasterBadgeWindow(Func<ProfileItem?> getMaster)
    {
        InitializeComponent();
        _getMaster = getMaster;
        _trackTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(90) };
        _trackTimer.Tick += (_, _) => UpdatePosition();
        Closed += (_, _) => _trackTimer.Stop();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            long style = Win32.GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
            Win32.SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(style & ~WS_THICKFRAME));
            long ex = Win32.GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            Win32.SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr((ex & ~Win32.WS_EX_TOPMOST) | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW));
        }
    }

    public void StartTracking()
    {
        _active = true;
        UpdatePosition();
        if (!_trackTimer.IsEnabled) _trackTimer.Start();
    }

    public void StopTracking()
    {
        _active = false;
        _trackTimer.Stop();
        if (IsVisible) Hide();
    }

    public void UpdatePosition()
    {
        if (!_active)
        {
            if (IsVisible) Hide();
            return;
        }

        var master = _getMaster();
        if (master == null || !master.IsRunning || master.Hwnd == IntPtr.Zero
            || !Win32.IsWindow(master.Hwnd) || !Win32.IsWindowVisible(master.Hwnd) || Win32.IsIconic(master.Hwnd))
        {
            if (IsVisible) Hide();
            return;
        }

        Win32.RECT frame;
        if (Win32.DwmGetWindowAttribute(master.Hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out frame, Marshal.SizeOf<Win32.RECT>()) != 0
            || frame.Width <= 0)
        {
            if (!Win32.GetWindowRect(master.Hwnd, out frame) || frame.Width <= 0)
            {
                if (IsVisible) Hide();
                return;
            }
        }

        double winDpiScale = Math.Max(1.0, Win32.GetDpiForWindow(master.Hwnd) / 96.0);
        double myScaleX = winDpiScale;
        double myScaleY = winDpiScale;
        var src = PresentationSource.FromVisual(this);
        if (src?.CompositionTarget != null)
        {
            if (src.CompositionTarget.TransformToDevice.M11 > 0) myScaleX = src.CompositionTarget.TransformToDevice.M11;
            if (src.CompositionTarget.TransformToDevice.M22 > 0) myScaleY = src.CompositionTarget.TransformToDevice.M22;
        }

        double badgeW = ActualWidth > 8 ? ActualWidth : BadgeWidthDip;
        // Anchor neatly on the top-right title strip, shifted to the left half of the prior wide badge zone and slightly higher
        double rightEdgeDip = frame.Right / myScaleX;
        double leftEdgeDip = frame.Left / myScaleX;
        double topEdgeDip = frame.Top / myScaleY;

        double targetLeft = Math.Max(leftEdgeDip + 8, rightEdgeDip - 146 - (badgeW * 2));
        double targetTop = topEdgeDip + 4;

        if (Math.Abs(Left - targetLeft) > 0.5) Left = targetLeft;
        if (Math.Abs(Top - targetTop) > 0.5) Top = targetTop;

        if (!IsVisible) Show();
        IntPtr badgeHwnd = new WindowInteropHelper(this).Handle;
        if (badgeHwnd != IntPtr.Zero)
            SyncZOrderAboveMaster(badgeHwnd, master.Hwnd);
    }

    private static void SyncZOrderAboveMaster(IntPtr badgeHwnd, IntPtr masterHwnd)
    {
        if ((Win32.GetWindowLongPtr(badgeHwnd, GWL_EXSTYLE).ToInt64() & Win32.WS_EX_TOPMOST) != 0)
        {
            Win32.SetWindowPos(badgeHwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
        }

        // Walk upward from Master (GW_HWNDPREV) to find the first visible non-topmost covering window.
        IntPtr insertAfter = Win32.HWND_TOP;
        IntPtr cur = Win32.GetWindow(masterHwnd, Win32.GW_HWNDPREV);
        int guard = 0;
        while (cur != IntPtr.Zero && guard++ < 512)
        {
            if (cur != badgeHwnd && Win32.IsWindowVisible(cur)
                && (Win32.GetWindowLongPtr(cur, GWL_EXSTYLE).ToInt64() & Win32.WS_EX_TOPMOST) == 0)
            {
                insertAfter = cur;
                break;
            }
            cur = Win32.GetWindow(cur, Win32.GW_HWNDPREV);
        }

        if (insertAfter != Win32.HWND_TOP)
        {
            if (Win32.GetWindow(badgeHwnd, Win32.GW_HWNDPREV) != insertAfter)
            {
                Win32.SetWindowPos(badgeHwnd, insertAfter, 0, 0, 0, 0,
                    Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
            }
        }
        else if (Win32.GetWindow(masterHwnd, Win32.GW_HWNDPREV) != badgeHwnd)
        {
            Win32.SetWindowPos(badgeHwnd, Win32.HWND_TOP, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
        }
    }
}
