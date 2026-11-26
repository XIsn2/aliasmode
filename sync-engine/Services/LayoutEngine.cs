using System.Runtime.InteropServices;
using AliasModeSync.Models;
using AliasModeSync.Native;

namespace AliasModeSync.Services;

public static class LayoutEngine
{
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

    public static System.Drawing.Rectangle GetPrimaryWorkingArea()
    {
        var screen = System.Windows.Forms.Screen.PrimaryScreen;
        return screen?.WorkingArea ?? new System.Drawing.Rectangle(0, 0, 1920, 1040);
    }

    public static List<ProfileItem> OrderForLayout(IReadOnlyList<ProfileItem> profiles, SyncConfig config)
    {
        var running = profiles.Where(p => p.IsRunning && p.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Hwnd)).ToList();
        if (running.Count <= 1) return running;

        List<ProfileItem> sorted = config.SortOrder switch
        {
            WindowSortOrder.ByLaunchOrder => running.OrderBy(p => p.LaunchSequence).ThenBy(p => p.SerialNumber).ToList(),
            WindowSortOrder.BySerialDesc => running.OrderByDescending(p => p.SerialNumber > 0 ? p.SerialNumber : int.TryParse(p.ProfileId, out int n) ? n : 0).ToList(),
            WindowSortOrder.Random => running.OrderBy(_ => Random.Shared.Next()).ToList(),
            _ => running.OrderBy(p => p.SerialNumber > 0 ? p.SerialNumber : int.TryParse(p.ProfileId, out int n) ? n : int.MaxValue).ToList(),
        };

        var master = sorted.FirstOrDefault(p => p.IsMaster);
        if (master == null) return sorted;

        if (config.MasterPosition == MasterWindowPosition.AlwaysFirst)
        {
            sorted.Remove(master);
            sorted.Insert(0, master);
        }
        else if (config.MasterPosition == MasterWindowPosition.FixedIndex)
        {
            sorted.Remove(master);
            int idx = Math.Clamp(config.MasterFixedIndex - 1, 0, sorted.Count);
            sorted.Insert(idx, master);
        }

        return sorted;
    }

    /// <summary>
    /// Computes the shared maximum physical window size allowed across synced AliasMode profiles
    /// so AliasMode Sidecar NEVER forcibly shrinks one window differently 1 second after tiling!
    /// </summary>
    private static (int MaxPhysW, int MaxPhysH) GetSafeProfileCapPx(IReadOnlyList<ProfileItem> items)
    {
        int capW = int.MaxValue;
        int capH = int.MaxValue;
        foreach (var p in items)
        {
            double dpiScale = p.Hwnd != IntPtr.Zero ? Math.Max(1.0, Win32.GetDpiForWindow(p.Hwnd) / 96.0) : 1.25;
            if (p.MaxFpWidthPx > 200)
                capW = Math.Min(capW, (int)Math.Floor(p.MaxFpWidthPx * dpiScale));
            if (p.MaxFpHeightPx > 200)
            {
                // AliasMode subtracts ~48 DIPs for taskbar from --fingerprint-screen-height (e.g. 864 -> 816 DIPs)
                int availDipH = Math.Max(300, p.MaxFpHeightPx - 48);
                capH = Math.Min(capH, (int)Math.Floor(availDipH * dpiScale));
            }
        }
        return (capW, capH);
    }

    public static void TileUniform(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        int customRows = 0,
        int customCols = 0,
        int gapPx = 0,
        int startXOverride = -1,
        int startYOverride = -1,
        IntPtr floatingBarHwnd = default,
        int gapYPx = -1)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = GetPrimaryWorkingArea();
        int sx = startXOverride >= 0 ? startXOverride : area.Left;
        int sy = startYOverride >= 0 ? startYOverride : area.Top;
        int totalW = Math.Max(400, area.Right - sx);
        int totalH = Math.Max(300, area.Bottom - sy);

        int cols, rows;
        if (customRows > 0 && customCols > 0) { rows = customRows; cols = customCols; }
        else if (customCols > 0) { cols = customCols; rows = (int)Math.Ceiling(ordered.Count / (double)cols); }
        else if (customRows > 0) { rows = customRows; cols = (int)Math.Ceiling(ordered.Count / (double)rows); }
        else (rows, cols) = ComputeBestGrid(ordered.Count, totalW, totalH);

        PlaceInGrid(ordered, sx, sy, totalW, totalH, rows, cols, gapPx, gapYPx >= 0 ? gapYPx : gapPx);
        BringAllToFront(ordered, floatingBarHwnd);
    }

    public static void TileMasterLeftSlavesRight(IReadOnlyList<ProfileItem> profiles, SyncConfig config, double masterRatio = 0.40, int gapPx = 0, IntPtr floatingBarHwnd = default)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = GetPrimaryWorkingArea();
        var master = ordered.FirstOrDefault(p => p.IsMaster) ?? ordered[0];
        var slaves = ordered.Where(p => p != master).ToList();
        var (capW, capH) = GetSafeProfileCapPx(ordered);

        if (slaves.Count == 0)
        {
            MoveWindowSeamless(master.Hwnd, area.Left, area.Top, Math.Min(area.Width, capW), Math.Min(area.Height, capH));
            BringAllToFront(ordered, floatingBarHwnd);
            return;
        }

        int masterW = Math.Min(capW, Math.Max(420, (int)Math.Round(area.Width * Math.Clamp(masterRatio, 0.25, 0.65))));
        int masterH = Math.Min(area.Height, capH);
        int rightX = area.Left + masterW + gapPx;
        int rightW = Math.Max(360, area.Width - masterW - gapPx);

        MoveWindowSeamless(master.Hwnd, area.Left, area.Top, masterW, masterH);

        var (rows, cols) = ComputeBestGrid(slaves.Count, rightW, area.Height);
        PlaceInGrid(slaves, rightX, area.Top, rightW, area.Height, rows, cols, gapPx);
        BringAllToFront(ordered, floatingBarHwnd);
    }

    public static void CascadeStack(IReadOnlyList<ProfileItem> profiles, SyncConfig config, IntPtr floatingBarHwnd = default)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = GetPrimaryWorkingArea();
        var (capW, capH) = GetSafeProfileCapPx(ordered);
        int winW = Math.Min(capW, Math.Max(640, (int)(area.Width * 0.56)));
        int winH = Math.Min(capH, Math.Max(480, (int)(area.Height * 0.68)));
        int stepX = 36, stepY = 32;
        int maxSlots = Math.Max(1, Math.Min((area.Width - winW) / stepX + 1, (area.Height - winH) / stepY + 1));

        var master = ordered.FirstOrDefault(p => p.IsMaster) ?? ordered[0];
        var backToFront = ordered.Where(p => p != master).Append(master).ToList();

        for (int i = 0; i < backToFront.Count; i++)
        {
            int slot = i % maxSlots;
            MoveWindowSeamless(backToFront[i].Hwnd, area.Left + slot * stepX, area.Top + slot * stepY, winW, winH);
        }
        BringAllToFront(ordered, floatingBarHwnd);
    }

    /// <summary>
    /// Force-raises ALL synced browser windows in front of every other desktop window (even when called from a
    /// non-activating WS_EX_NOACTIVATE floating toolbar!) using TOPMOST->NOTOPMOST promotion + AttachThreadInput!
    /// </summary>
    public static void BringAllToFront(IReadOnlyList<ProfileItem> profiles, IntPtr floatingBarHwnd = default)
    {
        var running = profiles.Where(p => p.IsRunning && p.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Hwnd)).ToList();
        if (running.Count == 0) return;

        var master = running.FirstOrDefault(p => p.IsMaster) ?? running[0];
        var slavesThenMaster = running.Where(p => p != master).Append(master).ToList();

        foreach (var p in slavesThenMaster)
        {
            if (Win32.IsIconic(p.Hwnd))
                Win32.ShowWindow(p.Hwnd, Win32.SW_RESTORE);

            // Step 1: Promote to HWND_TOPMOST so Windows lifts it above ALL covering apps (Explorer, WeChat, AliasMode UI, IDE)
            Win32.SetWindowPos(p.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            // Step 2: Drop permanent topmost flag while preserving its new top-of-screen Z-order!
            Win32.SetWindowPos(p.Hwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);

            // Also lift any open secondary extension popup windows (e.g. MetaMask / OKX notification or action bubble) above their owner!
            foreach (var pop in WindowTracker.FindSecondaryPopupWindows(p.Pid, p.Hwnd))
            {
                Win32.SetWindowPos(pop, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                    Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
                Win32.SetWindowPos(pop, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                    Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            }
        }

        // Step 3: Give Master (or Master's active extension popup if open) genuine OS Foreground & Keyboard Focus via AttachThreadInput
        IntPtr focusTarget = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
        ForceForegroundWindow(focusTarget != IntPtr.Zero ? focusTarget : master.Hwnd);

        // Step 4: Ensure our Floating Control Bar stays topmost above the raised browsers
        if (floatingBarHwnd != IntPtr.Zero && Win32.IsWindow(floatingBarHwnd))
        {
            Win32.SetWindowPos(floatingBarHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
        }
    }

    public static void ForceForegroundWindow(IntPtr targetHwnd)
    {
        if (targetHwnd == IntPtr.Zero || !Win32.IsWindow(targetHwnd)) return;
        if (Win32.IsIconic(targetHwnd)) Win32.ShowWindow(targetHwnd, Win32.SW_RESTORE);

        IntPtr fg = Win32.GetForegroundWindow();
        if (fg == targetHwnd) return;

        uint curThread = Win32.GetCurrentThreadId();
        uint fgThread = fg != IntPtr.Zero ? Win32.GetWindowThreadProcessId(fg, out _) : 0;
        bool attached = false;
        try
        {
            if (fgThread != 0 && fgThread != curThread)
                attached = Win32.AttachThreadInput(curThread, fgThread, true);

            Win32.BringWindowToTop(targetHwnd);
            Win32.SetForegroundWindow(targetHwnd);
        }
        finally
        {
            if (attached)
                Win32.AttachThreadInput(curThread, fgThread, false);
        }
    }

    public static void UnifySizeToMaster(IReadOnlyList<ProfileItem> profiles, IntPtr floatingBarHwnd = default)
    {
        var master = profiles.FirstOrDefault(p => p.IsMaster && p.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Hwnd));
        if (master == null) return;
        if (Win32.IsIconic(master.Hwnd)) Win32.ShowWindow(master.Hwnd, Win32.SW_RESTORE);
        Win32.GetWindowRect(master.Hwnd, out var mRect);
        if (mRect.Width < 200 || mRect.Height < 200) return;

        foreach (var s in profiles.Where(p => !p.IsMaster && p.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Hwnd)))
        {
            if (Win32.IsIconic(s.Hwnd)) Win32.ShowWindow(s.Hwnd, Win32.SW_RESTORE);
            Win32.GetWindowRect(s.Hwnd, out var sRect);
            Win32.SetWindowPos(s.Hwnd, Win32.HWND_TOP, sRect.Left, sRect.Top, mRect.Width, mRect.Height, Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
        }
        BringAllToFront(profiles, floatingBarHwnd);
    }

    private static (int Rows, int Cols) ComputeBestGrid(int count, int areaW, int areaH)
    {
        if (count <= 1) return (1, 1);
        if (count == 2) return areaW >= areaH ? (1, 2) : (2, 1);
        if (count == 3) return areaW >= areaH * 1.6 ? (1, 3) : (2, 2);
        if (count <= 4) return (2, 2);
        if (count <= 6) return (2, 3);
        if (count <= 9) return (3, 3);
        if (count <= 12) return (3, 4);
        int cols = Math.Max(2, (int)Math.Ceiling(Math.Sqrt(count * (areaW / (double)Math.Max(1, areaH)))));
        int rows = (int)Math.Ceiling(count / (double)cols);
        return (rows, cols);
    }

    private static void PlaceInGrid(IReadOnlyList<ProfileItem> items, int startX, int startY, int totalW, int totalH, int rows, int cols, int gapPx, int gapYPx = -1)
    {
        rows = Math.Max(1, rows);
        cols = Math.Max(1, cols);
        int gx = Math.Max(0, gapPx);
        int gy = gapYPx >= 0 ? gapYPx : gx;

        var (capW, capH) = GetSafeProfileCapPx(items);
        // Every window in TileUniform gets IDENTICAL cellW x cellH capped safely below AliasMode's fingerprint clamp!
        int rawCellW = Math.Max(260, (totalW - gx * (cols - 1)) / cols);
        int rawCellH = Math.Max(220, (totalH - gy * (rows - 1)) / rows);
        int cellW = Math.Min(rawCellW, capW);
        int cellH = Math.Min(rawCellH, capH);

        for (int i = 0; i < items.Count; i++)
        {
            int r = (i / cols) % rows;
            int c = i % cols;
            int x = startX + c * (cellW + gx);
            int y = startY + r * (cellH + gy);
            MoveWindowSeamless(items[i].Hwnd, x, y, cellW, cellH);
        }
    }

    private static void MoveWindowSeamless(IntPtr hwnd, int targetX, int targetY, int targetW, int targetH)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return;
        if (Win32.IsIconic(hwnd) || Win32.IsZoomed(hwnd))
            Win32.ShowWindow(hwnd, Win32.SW_RESTORE);

        int padLeft = 0, padTop = 0, padRight = 0, padBottom = 0;
        if (Win32.GetWindowRect(hwnd, out var winRect) &&
            Win32.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out var frameRect, Marshal.SizeOf<Win32.RECT>()) == 0 &&
            frameRect.Width > 0)
        {
            padLeft = frameRect.Left - winRect.Left;
            padTop = frameRect.Top - winRect.Top;
            padRight = winRect.Right - frameRect.Right;
            padBottom = winRect.Bottom - frameRect.Bottom;
        }

        uint flags = Win32.SWP_NOACTIVATE | Win32.SWP_NOZORDER | Win32.SWP_SHOWWINDOW;
        Win32.SetWindowPos(hwnd, IntPtr.Zero, targetX - padLeft, targetY - padTop, targetW + padLeft + padRight, targetH + padTop + padBottom, flags);
    }
}
