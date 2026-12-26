using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

public static class LayoutEngine
{
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private const int NominalStaggerMs = 65;
    private const int MaxTotalStaggerMs = 1200;
    private static int _layoutGeneration;

    internal static int ComputeStaggerDelayMs(int windowCount)
    {
        if (windowCount <= 1) return 0;
        int intervals = windowCount - 1;
        if (NominalStaggerMs * intervals <= MaxTotalStaggerMs) return NominalStaggerMs;
        int compressed = MaxTotalStaggerMs / intervals;
        return compressed >= 12 ? compressed : 0;
    }

    public static bool TryGetVisibleFrameRect(IntPtr hwnd, out System.Drawing.Rectangle rect)
    {
        rect = default;
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return false;

        if (Win32.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out var frame, Marshal.SizeOf<Win32.RECT>()) == 0
            && frame.Width > 0 && frame.Height > 0)
        {
            rect = new System.Drawing.Rectangle(frame.Left, frame.Top, frame.Width, frame.Height);
            return true;
        }

        if (Win32.GetWindowRect(hwnd, out frame) && frame.Width > 0 && frame.Height > 0)
        {
            rect = new System.Drawing.Rectangle(frame.Left, frame.Top, frame.Width, frame.Height);
            return true;
        }

        return false;
    }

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
    /// Mirror of MlioNix's window-fit.ts sizeAtScale(): largest DIP window size whose outer
    /// device-pixel rounding back to DIPs stays within `limitDip`.
    /// </summary>
    private static int SizeAtScale(int limitDip, double scale)
    {
        int fitted = limitDip;
        while (fitted > 1 && Math.Ceiling(Math.Ceiling(fitted * scale - 1e-6) / scale - 1e-6) > limitDip)
            fitted--;
        return fitted;
    }

    private static (int PadLeft, int PadTop, int PadRight, int PadBottom) GetDwmFramePadding(IntPtr hwnd, double dpiScale)
    {
        if (hwnd != IntPtr.Zero && Win32.IsWindow(hwnd) && !Win32.IsIconic(hwnd) && !Win32.IsZoomed(hwnd) &&
            Win32.GetWindowRect(hwnd, out var winRect) &&
            Win32.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out var frameRect, Marshal.SizeOf<Win32.RECT>()) == 0 &&
            frameRect.Width > 0 && frameRect.Height > 0)
        {
            return (
                Math.Max(0, frameRect.Left - winRect.Left),
                Math.Max(0, frameRect.Top - winRect.Top),
                Math.Max(0, winRect.Right - frameRect.Right),
                Math.Max(0, winRect.Bottom - frameRect.Bottom)
            );
        }
        // Fallback for minimized/maximized windows before restore: standard Windows 10/11 DWM invisible resize border
        int side = (int)Math.Ceiling(7.0 * dpiScale);
        return (side, 0, side, side);
    }

    /// <summary>
    /// Computes the shared maximum VISIBLE window size allowed across synced MlioNix profiles.
    /// Explicitly subtracts the invisible Windows DWM resize border (which MoveWindowSeamless adds
    /// around the visible frame) plus a fractional-DPI rounding margin so the outer Win32 / CDP
    /// Browser.getWindowBounds size NEVER exceeds the profile's available screen — preventing
    /// watchWindowFit from shrinking windows ~8 seconds after tiling and opening gaps between them!
    /// </summary>
    private static (int MaxPhysW, int MaxPhysH) GetSafeProfileCapPx(IReadOnlyList<ProfileItem> items)
    {
        int capW = int.MaxValue;
        int capH = int.MaxValue;
        foreach (var p in items)
        {
            double dpiScale = p.Hwnd != IntPtr.Zero ? Math.Max(1.0, Win32.GetDpiForWindow(p.Hwnd) / 96.0) : 1.25;
            var (padL, padT, padR, padB) = GetDwmFramePadding(p.Hwnd, dpiScale);
            int padW = padL + padR;
            int padH = padT + padB;
            // Small safety margin for fractional scaling (125%/150%/175%) outer-rect DIP rounding
            int safetyPx = (int)Math.Ceiling(3.0 * dpiScale);

            if (p.MaxFpWidthPx > 200)
            {
                int safeDipW = SizeAtScale(p.MaxFpWidthPx, dpiScale);
                int maxOuterPhysW = (int)Math.Floor(safeDipW * dpiScale);
                capW = Math.Min(capW, Math.Max(260, maxOuterPhysW - padW - safetyPx));
            }
            if (p.MaxFpHeightPx > 200)
            {
                // Windows taskbar subtracts ~48 DIPs from --fingerprint-screen-height (e.g. 864 -> 816 DIPs)
                int availDipH = Math.Max(300, p.MaxFpHeightPx - 48);
                int safeDipH = SizeAtScale(availDipH, dpiScale);
                int maxOuterPhysH = (int)Math.Floor(safeDipH * dpiScale);
                capH = Math.Min(capH, Math.Max(220, maxOuterPhysH - padH - safetyPx));
            }
        }
        return (capW, capH);
    }

    // MoreLogin「平铺」常量（模块 82577: pQ / p / f）
    // PlaceSingleWindow 已做 DWM 阴影边框精准补偿，外边距与间距设为 0 实现无缝紧贴平铺
    public const int MoreLoginTileMarginX = 0;
    public const int MoreLoginTileMarginY = 0;
    public const int MoreLoginTileGapX = 0;
    public const int MoreLoginTileGapY = 0;
    public const int MoreLoginTileMinWidth = 500;
    public const int MoreLoginTileMinHeight = 200; // Windows (macOS is 375)
    public const int MoreLoginTileGrid2x2Threshold = 4;
    public const int MoreLoginTileTwoRowBalanceThreshold = 2;

    public readonly record struct MoreLoginTilePlan(int WinWidth, int WinHeight, int GapX, int GapY, int ColNum);

    /// <summary>
    /// MoreLogin 单屏「平铺」算法 p(windows, display, availW, availH, MIN_W, MIN_H)（模块 82577）。
    /// 1) 4 窗且空间足够 → 固定 2×2
    /// 2) 单行按最小窗宽可排下 → 一行平分宽度、占满可用高度
    /// 3) 一般情况 → 按最小窗宽求最大列数；若正好 2 行且 2*cols - N >= 2 则两行均衡 cols = ceil(N/2)；
    ///    纵向余量均摊进 gapY 实现末行贴底。
    /// </summary>
    public static MoreLoginTilePlan ComputeMoreLoginSingleTilePlan(int windowCount, int displayDipW, int displayDipH)
    {
        int a = Math.Max(1, windowCount);
        int availW = Math.Max(MoreLoginTileMinWidth, displayDipW - 2 * MoreLoginTileMarginX);
        int availH = Math.Max(MoreLoginTileMinHeight, displayDipH - 2 * MoreLoginTileMarginY);
        const int A = MoreLoginTileGapX;
        const int s = MoreLoginTileGapY;

        // ① 4 窗且空间足够 → 固定 2×2
        if (availW > 2 * MoreLoginTileMinWidth + A &&
            availH > 2 * MoreLoginTileMinHeight + s &&
            a == MoreLoginTileGrid2x2Threshold)
        {
            int winW = Math.Max(MoreLoginTileMinWidth, (int)Math.Floor((availW - A) / 2.0));
            int winH = Math.Max(MoreLoginTileMinHeight, (int)Math.Floor((availH - s) / 2.0));
            return new MoreLoginTilePlan(winW, winH, A, s, ColNum: 2);
        }

        // ② 单行能放下（按最小窗宽排一行也不超宽）→ 一行铺满
        if ((MoreLoginTileMinWidth + A) * a - A < availW)
        {
            int winW = Math.Max(MoreLoginTileMinWidth, (int)Math.Floor((availW - A * (a - 1)) / (double)a));
            int winH = Math.Max(MoreLoginTileMinHeight, availH);
            return new MoreLoginTilePlan(winW, winH, A, s, ColNum: a);
        }

        // ③ 一般情况
        int cols = Math.Max(1, (int)Math.Floor((availW + A) / (double)(MoreLoginTileMinWidth + A)));
        int rows = Math.Max(1, (int)Math.Ceiling(a / (double)cols));
        // 两行均衡：正好 2 行且余量 >= 2 → 列数改为 ceil(a/2)
        if (rows == 2 && 2 * cols - a >= MoreLoginTileTwoRowBalanceThreshold)
        {
            cols = Math.Max(1, (int)Math.Ceiling(a / 2.0));
        }

        int w = Math.Max(MoreLoginTileMinWidth, (int)Math.Floor((availW - A * (cols - 1)) / (double)cols));
        int h = Math.Max(MoreLoginTileMinHeight, (int)Math.Floor((availH - s * (rows - 1)) / (double)rows));
        int gapY = rows > 1
            ? Math.Max(-(h - 20), (int)Math.Floor((availH - h * rows) / (double)(rows - 1)))
            : s;

        return new MoreLoginTilePlan(w, h, A, gapY, ColNum: cols);
    }

    /// <summary>
    /// 按 MoreLogin 单屏平铺逻辑生成指定显示器上的物理像素窗口矩形列表。
    /// </summary>
    public static List<System.Drawing.Rectangle> ComputeMoreLoginSingleDisplayTileRects(DisplayInfo display, int windowCount)
    {
        var result = new List<System.Drawing.Rectangle>(Math.Max(0, windowCount));
        if (windowCount <= 0) return result;

        double scale = display.ScaleFactor > 0.01 ? display.ScaleFactor : 1.0;
        int workDipW = Math.Max(MoreLoginTileMinWidth, (int)Math.Floor(display.RealWidth / scale));
        int workDipH = Math.Max(MoreLoginTileMinHeight, (int)Math.Floor(display.RealHeight / scale));
        var plan = ComputeMoreLoginSingleTilePlan(windowCount, workDipW, workDipH);

        int unitW = Math.Max(plan.WinWidth, MoreLoginTileMinWidth);
        int unitH = Math.Max(plan.WinHeight, MoreLoginTileMinHeight);
        int colNum = Math.Max(1, plan.ColNum);

        for (int i = 0; i < windowCount; i++)
        {
            int row = i / colNum;
            int col = i % colNum;
            int xDip = MoreLoginTileMarginX + col * (unitW + plan.GapX);
            int yDip = MoreLoginTileMarginY + row * (unitH + plan.GapY);

            int physX = display.X + (int)Math.Round(xDip * scale);
            int physY = display.Y + (int)Math.Round(yDip * scale);
            int physW = Math.Max(50, (int)Math.Round(unitW * scale));
            int physH = Math.Max(50, (int)Math.Round(unitH * scale));
            result.Add(new System.Drawing.Rectangle(physX, physY, physW, physH));
        }

        return result;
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
        int gapYPx = -1,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        bool isStandardSmartTile = customRows <= 0 && customCols <= 0 && startXOverride < 0 && startYOverride < 0 && gapPx <= 0 && gapYPx < 0;
        if (isStandardSmartTile)
        {
            IReadOnlyList<DisplayInfo> displays = (targetDisplays != null && targetDisplays.Count > 0)
                ? targetDisplays
                : DisplayService.ResolveTargetDisplays(config.SelectedDisplayIds, mainDisplayId: config.MainDisplayId);

            List<System.Drawing.Rectangle> rects;
            if (displays.Count > 1)
            {
                rects = ComputeMultiDisplayUniformRects(displays, ordered.Count);
            }
            else if (displays.Count == 1)
            {
                rects = ComputeMoreLoginSingleDisplayTileRects(displays[0], ordered.Count);
            }
            else
            {
                var wa = System.Windows.Forms.Screen.PrimaryScreen?.WorkingArea ?? new System.Drawing.Rectangle(0, 0, 1920, 1040);
                var fallbackDisp = new DisplayInfo("PRIMARY", "PRIMARY", wa.Left, wa.Top, wa.Width, wa.Height, wa.Width, wa.Height, 1.0, false, true);
                rects = ComputeMoreLoginSingleDisplayTileRects(fallbackDisp, ordered.Count);
            }

            var smartPlacements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
            for (int i = 0; i < ordered.Count && i < rects.Count; i++)
                smartPlacements.Add((ordered[i], rects[i]));
            ApplyPlacementsMoreLoginStyle(smartPlacements, floatingBarHwnd);
            return;
        }

        if (targetDisplays != null && targetDisplays.Count > 1)
        {
            var (capW, capH) = GetSafeProfileCapPx(ordered);
            var rects = ComputeMultiDisplayUniformRects(
                targetDisplays,
                ordered.Count,
                capW,
                capH,
                customRows,
                customCols,
                gapPx,
                gapYPx >= 0 ? gapYPx : gapPx);
            var multiPlacements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
            for (int i = 0; i < ordered.Count && i < rects.Count; i++)
                multiPlacements.Add((ordered[i], rects[i]));
            ApplyPlacementsMoreLoginStyle(multiPlacements, floatingBarHwnd);
            return;
        }

        var area = ResolveSingleArea(targetDisplays);
        int sx = startXOverride >= 0 ? area.Left + startXOverride : area.Left;
        int sy = startYOverride >= 0 ? area.Top + startYOverride : area.Top;
        int totalW = Math.Max(400, area.Right - sx);
        int totalH = Math.Max(300, area.Bottom - sy);

        int cols, rows;
        if (customRows > 0 && customCols > 0) { rows = customRows; cols = customCols; }
        else if (customCols > 0) { cols = customCols; rows = (int)Math.Ceiling(ordered.Count / (double)cols); }
        else if (customRows > 0) { rows = customRows; cols = (int)Math.Ceiling(ordered.Count / (double)rows); }
        else (rows, cols) = ComputeBestGrid(ordered.Count, totalW, totalH);

        var placements = BuildGridPlacements(ordered, sx, sy, totalW, totalH, rows, cols, gapPx, gapYPx >= 0 ? gapYPx : gapPx);
        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd);
    }

    /// <summary>
    /// 默认自定义排列：按指定「窗口行数」将所有窗口等分排成多行，窗口尺寸与主控窗口保持一致。
    /// 当屏幕空间不够且未勾选超出选项时，保持每个窗口尺寸并在屏幕工作区内均匀重叠排列；
    /// 勾选允许超出横向/纵向屏幕时，则保持紧贴不重叠并允许超出屏幕边界。
    /// </summary>
    internal static List<System.Drawing.Rectangle> ComputeMasterDrivenRects(
        System.Drawing.Rectangle area,
        int count,
        int rowCount,
        int masterW,
        int masterH,
        bool allowOverflowX,
        bool allowOverflowY,
        int? originX = null,
        int? originY = null,
        int masterIndex = 0)
    {
        var rects = new List<System.Drawing.Rectangle>(Math.Max(0, count));
        if (count <= 0) return rects;

        int rows = Math.Clamp(rowCount, 1, count);
        int cols = (int)Math.Ceiling(count / (double)rows);
        int w = Math.Max(260, masterW);
        int h = Math.Max(200, masterH);

        int stepX;
        if (cols <= 1)
            stepX = 0;
        else if (allowOverflowX || cols * w <= area.Width)
            stepX = w;
        else
            stepX = Math.Max(0, (int)Math.Floor((area.Width - w) / (double)(cols - 1)));

        int stepY;
        if (rows <= 1)
            stepY = 0;
        else if (allowOverflowY || rows * h <= area.Height)
            stepY = h;
        else
            stepY = Math.Max(0, (int)Math.Floor((area.Height - h) / (double)(rows - 1)));

        int clampedMaster = Math.Clamp(masterIndex, 0, count - 1);
        int mr = clampedMaster / cols;
        int mc = clampedMaster % cols;
        int ox = originX.HasValue ? originX.Value - mc * stepX : area.Left;
        int oy = originY.HasValue ? originY.Value - mr * stepY : area.Top;

        for (int i = 0; i < count; i++)
        {
            int r = i / cols;
            int c = i % cols;
            rects.Add(new System.Drawing.Rectangle(ox + c * stepX, oy + r * stepY, w, h));
        }

        return rects;
    }

    public static (int AppliedX, int AppliedY, int AppliedW, int AppliedH) TileMasterDriven(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        int rowCount,
        bool allowOverflowX,
        bool allowOverflowY,
        int? overrideMasterW = null,
        int? overrideMasterH = null,
        IntPtr floatingBarHwnd = default,
        bool instant = false,
        int? originX = null,
        int? originY = null,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return (0, 0, 0, 0);

        if (targetDisplays != null && targetDisplays.Count > 1)
        {
            int mIdx = ordered.FindIndex(p => p.IsMaster);
            if (mIdx < 0) mIdx = 0;
            var mItem = ordered[mIdx];
            int mw, mh;
            if (overrideMasterW.HasValue && overrideMasterH.HasValue)
            {
                mw = Math.Max(260, overrideMasterW.Value);
                mh = Math.Max(200, overrideMasterH.Value);
            }
            else if (!Win32.IsIconic(mItem.Hwnd) && !Win32.IsZoomed(mItem.Hwnd)
                && TryGetVisibleFrameRect(mItem.Hwnd, out var mr)
                && mr.Width >= 260 && mr.Height >= 200)
            {
                mw = mr.Width;
                mh = mr.Height;
            }
            else
            {
                var firstArea = targetDisplays[0].WorkingArea;
                int perScreen = Math.Max(1, (int)Math.Ceiling(ordered.Count / (double)targetDisplays.Count));
                int rCount = Math.Clamp(rowCount, 1, perScreen);
                int cCount = (int)Math.Ceiling(perScreen / (double)rCount);
                mw = Math.Max(480, firstArea.Width / Math.Max(1, cCount));
                mh = Math.Max(320, firstArea.Height / Math.Max(1, rCount));
            }

            var multiRects = ComputeMultiDisplayMasterDrivenRects(
                targetDisplays, ordered.Count, rowCount, mw, mh, allowOverflowX, allowOverflowY);
            var multiPlacements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
            for (int i = 0; i < ordered.Count && i < multiRects.Count; i++)
                multiPlacements.Add((ordered[i], multiRects[i]));
            ApplyPlacementsMoreLoginStyle(multiPlacements, floatingBarHwnd, stagger: !instant);
            var masterR = multiRects[Math.Clamp(mIdx, 0, multiRects.Count - 1)];
            return (masterR.Left, masterR.Top, masterR.Width, masterR.Height);
        }

        var area = ResolveSingleArea(targetDisplays);
        int masterIdx = ordered.FindIndex(p => p.IsMaster);
        if (masterIdx < 0) masterIdx = 0;
        var master = ordered[masterIdx];
        int w, h;

        if (overrideMasterW.HasValue && overrideMasterH.HasValue)
        {
            w = Math.Max(260, overrideMasterW.Value);
            h = Math.Max(200, overrideMasterH.Value);
        }
        else if (!Win32.IsIconic(master.Hwnd) && !Win32.IsZoomed(master.Hwnd)
            && TryGetVisibleFrameRect(master.Hwnd, out var mRect)
            && mRect.Width >= 260 && mRect.Height >= 200)
        {
            w = mRect.Width;
            h = mRect.Height;
        }
        else
        {
            int rows = Math.Clamp(rowCount, 1, ordered.Count);
            int cols = (int)Math.Ceiling(ordered.Count / (double)rows);
            w = Math.Max(480, area.Width / Math.Max(1, cols));
            h = Math.Max(320, area.Height / Math.Max(1, rows));
        }

        var rects = ComputeMasterDrivenRects(area, ordered.Count, rowCount, w, h, allowOverflowX, allowOverflowY, originX, originY, masterIdx);
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
        for (int i = 0; i < ordered.Count && i < rects.Count; i++)
            placements.Add((ordered[i], rects[i]));

        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd, stagger: !instant);
        var masterRect = rects[Math.Clamp(masterIdx, 0, rects.Count - 1)];
        return (masterRect.Left, masterRect.Top, masterRect.Width, masterRect.Height);
    }

    /// <summary>
    /// 高级自定义排列：严格按用户填写的精确「宽 × 高」和「横向/纵向间距」
    /// 从起始位置 (X, Y) 开始按每行 N 个窗口排布，允许超出屏幕工作区。
    /// </summary>
    internal static List<System.Drawing.Rectangle> ComputeAdvancedCustomRects(
        System.Drawing.Rectangle area,
        int count,
        int colsPerRow,
        int startX,
        int startY,
        int winWidth,
        int winHeight,
        int gapX,
        int gapY,
        int? absoluteOriginX = null,
        int? absoluteOriginY = null,
        int masterIndex = 0)
    {
        var rects = new List<System.Drawing.Rectangle>(Math.Max(0, count));
        if (count <= 0) return rects;

        int cols = Math.Max(1, colsPerRow);
        int w = Math.Max(500, winWidth);
        int h = Math.Max(200, winHeight);
        int gx = Math.Max(0, gapX);
        int gy = Math.Max(0, gapY);

        int clampedMaster = Math.Clamp(masterIndex, 0, count - 1);
        int mr = clampedMaster / cols;
        int mc = clampedMaster % cols;
        int sx = absoluteOriginX.HasValue ? absoluteOriginX.Value - mc * (w + gx) : area.Left + Math.Max(0, startX);
        int sy = absoluteOriginY.HasValue ? absoluteOriginY.Value - mr * (h + gy) : area.Top + Math.Max(0, startY);

        for (int i = 0; i < count; i++)
        {
            int r = i / cols;
            int c = i % cols;
            rects.Add(new System.Drawing.Rectangle(sx + c * (w + gx), sy + r * (h + gy), w, h));
        }

        return rects;
    }

    public static (int AppliedX, int AppliedY, int AppliedW, int AppliedH) TileCustomAdvanced(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        int colsPerRow,
        int startX,
        int startY,
        int winWidth,
        int winHeight,
        int gapX,
        int gapY,
        IntPtr floatingBarHwnd = default,
        int? absoluteOriginX = null,
        int? absoluteOriginY = null,
        bool instant = false,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return (0, 0, 0, 0);

        if (targetDisplays != null && targetDisplays.Count > 1)
        {
            int mIdx = ordered.FindIndex(p => p.IsMaster);
            if (mIdx < 0) mIdx = 0;
            var multiRects = ComputeMultiDisplayCustomAdvancedRects(
                targetDisplays, ordered.Count, colsPerRow, startX, startY, winWidth, winHeight, gapX, gapY);
            var multiPlacements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
            for (int i = 0; i < ordered.Count && i < multiRects.Count; i++)
                multiPlacements.Add((ordered[i], multiRects[i]));
            ApplyPlacementsMoreLoginStyle(multiPlacements, floatingBarHwnd, stagger: !instant);
            var masterR = multiRects[Math.Clamp(mIdx, 0, multiRects.Count - 1)];
            return (masterR.Left, masterR.Top, masterR.Width, masterR.Height);
        }

        var area = ResolveSingleArea(targetDisplays);
        int masterIdx = ordered.FindIndex(p => p.IsMaster);
        if (masterIdx < 0) masterIdx = 0;
        var rects = ComputeAdvancedCustomRects(
            area, ordered.Count, colsPerRow, startX, startY, winWidth, winHeight, gapX, gapY,
            absoluteOriginX, absoluteOriginY, masterIdx);
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count);
        for (int i = 0; i < ordered.Count && i < rects.Count; i++)
            placements.Add((ordered[i], rects[i]));

        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd, stagger: !instant);
        var masterRect = rects[Math.Clamp(masterIdx, 0, rects.Count - 1)];
        return (masterRect.Left, masterRect.Top, masterRect.Width, masterRect.Height);
    }

    /// <summary>
    /// 平铺-满屏: Maximally and evenly fills the ENTIRE screen working area from top to bottom
    /// and left to right (NO fingerprint half-height cap), with zero empty grid cells and 0px gaps.
    /// </summary>
    public static void TileFullScreen(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        IntPtr floatingBarHwnd = default,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        List<System.Drawing.Rectangle> rects;
        if (targetDisplays != null && targetDisplays.Count > 1)
        {
            rects = ComputeMultiDisplayFullScreenRects(targetDisplays, ordered.Count);
        }
        else
        {
            var area = ResolveSingleArea(targetDisplays);
            rects = ComputeFullScreenRects(area, ordered.Count);
        }
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(Math.Min(ordered.Count, rects.Count));
        for (int i = 0; i < ordered.Count && i < rects.Count; i++)
            placements.Add((ordered[i], rects[i]));

        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd);
    }

    internal static List<System.Drawing.Rectangle> ComputeFullScreenRects(System.Drawing.Rectangle area, int count)
        => ComputeBalancedRectsInArea(area, count, capW: int.MaxValue, capH: int.MaxValue);

    /// <summary>
    /// 避开自定义区域: Guarantees EVERY SINGLE WINDOW has the EXACT SAME width AND height
    /// (100% identical area AND 100% identical W:H aspect ratio!), stays 100% outside avoidRectPx,
    /// and maximizes each window's size to cover as much of the remaining screen as geometrically possible!
    /// </summary>
    public static void TileAvoidingRegion(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        System.Drawing.Rectangle avoidRectPx,
        IntPtr floatingBarHwnd = default,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = ResolveSingleArea(targetDisplays);
        var rects = ComputeUniformAvoidRegionRects(area, avoidRectPx, ordered.Count);
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(Math.Min(ordered.Count, rects.Count));
        for (int i = 0; i < ordered.Count && i < rects.Count; i++)
            placements.Add((ordered[i], rects[i]));

        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd);
    }

    internal static List<System.Drawing.Rectangle> ComputeUniformAvoidRegionRects(
        System.Drawing.Rectangle area,
        System.Drawing.Rectangle avoidRectPx,
        int count)
    {
        if (count <= 0) return new List<System.Drawing.Rectangle>();
        var clippedAvoid = System.Drawing.Rectangle.Intersect(area, avoidRectPx);
        if (clippedAvoid.Width < 20 || clippedAvoid.Height < 20)
            return ComputeFullScreenRects(area, count);
        if (clippedAvoid.Width >= area.Width - 200 && clippedAvoid.Height >= area.Height - 160)
            return ComputeFullScreenRects(area, count);

        // Decomposition 1: Horizontal-first (full-width Top & Bottom + side Left & Right)
        var horizRegions = BuildViableRegions(
            new System.Drawing.Rectangle(area.Left, area.Top, area.Width, clippedAvoid.Top - area.Top),
            new System.Drawing.Rectangle(area.Left, clippedAvoid.Bottom, area.Width, area.Bottom - clippedAvoid.Bottom),
            new System.Drawing.Rectangle(area.Left, clippedAvoid.Top, clippedAvoid.Left - area.Left, clippedAvoid.Height),
            new System.Drawing.Rectangle(clippedAvoid.Right, clippedAvoid.Top, area.Right - clippedAvoid.Right, clippedAvoid.Height));

        // Decomposition 2: Vertical-first (full-height Left & Right + middle Top & Bottom)
        var vertRegions = BuildViableRegions(
            new System.Drawing.Rectangle(area.Left, area.Top, clippedAvoid.Left - area.Left, area.Height),
            new System.Drawing.Rectangle(clippedAvoid.Right, area.Top, area.Right - clippedAvoid.Right, area.Height),
            new System.Drawing.Rectangle(clippedAvoid.Left, area.Top, clippedAvoid.Width, clippedAvoid.Top - area.Top),
            new System.Drawing.Rectangle(clippedAvoid.Left, clippedAvoid.Bottom, clippedAvoid.Width, area.Bottom - clippedAvoid.Bottom));

        double bestScore = double.NegativeInfinity;
        List<System.Drawing.Rectangle>? bestRects = null;

        // Family 1 & 2: Exact Pareto search for uniform (w, h) across guillotine sub-regions
        foreach (var regions in new[] { horizRegions, vertRegions })
        {
            if (regions.Count == 0) continue;
            var candidate = FindBestUniformPackInRegions(regions, count, out double score);
            if (candidate != null && score > bestScore)
            {
                bestScore = score;
                bestRects = candidate;
            }
        }

        // Family 3: Global uniform grid (rows x cols) across `area`, skipping cells overlapping `clippedAvoid`
        var gridCandidate = FindBestUniformGlobalGridAvoiding(area, clippedAvoid, count, out double gridScore);
        if (gridCandidate != null && gridScore > bestScore)
        {
            bestScore = gridScore;
            bestRects = gridCandidate;
        }

        return bestRects ?? ComputeFullScreenRects(area, count);
    }

    private static List<System.Drawing.Rectangle> BuildViableRegions(params System.Drawing.Rectangle[] candidates)
    {
        var list = new List<System.Drawing.Rectangle>(candidates.Length);
        foreach (var r in candidates)
        {
            if (r.Width >= 200 && r.Height >= 160)
                list.Add(r);
        }
        list.Sort((a, b) =>
        {
            int cmpY = a.Top.CompareTo(b.Top);
            return Math.Abs(a.Top - b.Top) <= 80 ? a.Left.CompareTo(b.Left) : cmpY;
        });
        return list;
    }

    private static int CountUniformCapacity(List<System.Drawing.Rectangle> regions, int w, int h)
    {
        if (w < 180 || h < 150) return 0;
        int total = 0;
        foreach (var r in regions)
        {
            int cols = r.Width / w;
            int rows = r.Height / h;
            if (cols > 0 && rows > 0)
                total += cols * rows;
        }
        return total;
    }

    private static int MaxUniformHeightForWidth(List<System.Drawing.Rectangle> regions, int w, int needed)
    {
        int maxH = 0;
        foreach (var r in regions)
            if (r.Width >= w && r.Height > maxH) maxH = r.Height;
        if (maxH < 150) return 0;
        if (CountUniformCapacity(regions, w, 150) < needed) return 0;

        int lo = 150, hi = maxH, ans = 0;
        while (lo <= hi)
        {
            int mid = lo + ((hi - lo) >> 1);
            if (CountUniformCapacity(regions, w, mid) >= needed)
            {
                ans = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
        return ans;
    }

    private static int MaxUniformWidthForHeight(List<System.Drawing.Rectangle> regions, int h, int needed)
    {
        int maxW = 0;
        foreach (var r in regions)
            if (r.Height >= h && r.Width > maxW) maxW = r.Width;
        if (maxW < 180) return 0;
        if (CountUniformCapacity(regions, 180, h) < needed) return 0;

        int lo = 180, hi = maxW, ans = 0;
        while (lo <= hi)
        {
            int mid = lo + ((hi - lo) >> 1);
            if (CountUniformCapacity(regions, mid, h) >= needed)
            {
                ans = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
        return ans;
    }

    private static double ScoreUniformWindow(int w, int h)
    {
        double area = (double)w * h;
        double aspect = w / (double)Math.Max(1, h);
        double penalty = 1.0;
        if (aspect > 2.4) penalty *= Math.Max(0.45, 2.4 / aspect);
        else if (aspect < 0.50) penalty *= Math.Max(0.45, aspect / 0.50);
        if (w < 420) penalty *= Math.Max(0.35, w / 420.0);
        if (h < 280) penalty *= Math.Max(0.45, h / 280.0);
        return area * penalty;
    }

    private static List<System.Drawing.Rectangle>? FindBestUniformPackInRegions(
        List<System.Drawing.Rectangle> regions,
        int needed,
        out double bestScore)
    {
        double localBestScore = double.NegativeInfinity;
        int bestW = 0, bestH = 0;

        var candidateWidths = new HashSet<int>();
        var candidateHeights = new HashSet<int>();
        foreach (var r in regions)
        {
            for (int c = 1; c <= needed; c++)
            {
                int w = r.Width / c;
                if (w >= 180) candidateWidths.Add(w);
                else break;
            }
            for (int row = 1; row <= needed; row++)
            {
                int h = r.Height / row;
                if (h >= 150) candidateHeights.Add(h);
                else break;
            }
        }

        void Consider(int w, int h)
        {
            if (w < 180 || h < 150) return;
            double sc = ScoreUniformWindow(w, h);
            if (sc > localBestScore)
            {
                localBestScore = sc;
                bestW = w;
                bestH = h;
            }
        }

        foreach (int w in candidateWidths)
        {
            int h = MaxUniformHeightForWidth(regions, w, needed);
            if (h >= 150)
            {
                // Tighten width upward to exact maximum possible at height h
                int wTight = MaxUniformWidthForHeight(regions, h, needed);
                Consider(Math.Max(w, wTight), h);
            }
        }

        foreach (int h in candidateHeights)
        {
            int w = MaxUniformWidthForHeight(regions, h, needed);
            if (w >= 180)
            {
                int hTight = MaxUniformHeightForWidth(regions, w, needed);
                Consider(w, Math.Max(h, hTight));
            }
        }

        bestScore = localBestScore;
        if (bestW <= 0 || bestH <= 0)
            return null;

        // Place exactly `needed` IDENTICAL bestW x bestH windows inside the sub-regions (flush 0px gaps!)
        var placed = new List<System.Drawing.Rectangle>(needed);
        foreach (var r in regions)
        {
            int cols = r.Width / bestW;
            int rows = r.Height / bestH;
            if (cols <= 0 || rows <= 0) continue;

            for (int row = 0; row < rows && placed.Count < needed; row++)
            {
                for (int col = 0; col < cols && placed.Count < needed; col++)
                {
                    placed.Add(new System.Drawing.Rectangle(
                        r.Left + col * bestW,
                        r.Top + row * bestH,
                        bestW,
                        bestH));
                }
            }
            if (placed.Count >= needed) break;
        }

        return placed.Count == needed ? placed : null;
    }

    private static List<System.Drawing.Rectangle>? FindBestUniformGlobalGridAvoiding(
        System.Drawing.Rectangle area,
        System.Drawing.Rectangle avoid,
        int needed,
        out double bestScore)
    {
        bestScore = double.NegativeInfinity;
        List<System.Drawing.Rectangle>? best = null;

        int maxRows = Math.Min(needed + 2, Math.Max(1, area.Height / 180));
        int maxCols = Math.Min(needed + 2, Math.Max(1, area.Width / 220));

        for (int rows = 1; rows <= maxRows; rows++)
        {
            int cellH = area.Height / rows;
            if (cellH < 160) break;
            for (int cols = 1; cols <= maxCols; cols++)
            {
                if (rows * cols < needed) continue;
                int cellW = area.Width / cols;
                if (cellW < 200) break;

                var freeCells = new List<System.Drawing.Rectangle>(rows * cols);
                for (int r = 0; r < rows; r++)
                {
                    for (int c = 0; c < cols; c++)
                    {
                        var cell = new System.Drawing.Rectangle(
                            area.Left + c * cellW,
                            area.Top + r * cellH,
                            cellW,
                            cellH);
                        if (!cell.IntersectsWith(avoid))
                        {
                            freeCells.Add(cell);
                            if (freeCells.Count == needed) break;
                        }
                    }
                    if (freeCells.Count == needed) break;
                }

                if (freeCells.Count == needed)
                {
                    double sc = ScoreUniformWindow(cellW, cellH);
                    if (sc > bestScore)
                    {
                        bestScore = sc;
                        best = freeCells;
                    }
                }
            }
        }

        return best;
    }

    private static double ScoreLayoutRects(List<System.Drawing.Rectangle> rects)
    {
        double minArea = double.MaxValue;
        double maxArea = 0;
        double sumArea = 0;
        double worstAspectPenalty = 1.0;

        foreach (var r in rects)
        {
            double w = Math.Max(1, r.Width);
            double h = Math.Max(1, r.Height);
            double area = w * h;
            if (area < minArea) minArea = area;
            if (area > maxArea) maxArea = area;
            sumArea += area;

            double aspect = w / h;
            double penalty = 1.0;
            if (aspect > 2.6) penalty *= Math.Max(0.45, 2.6 / aspect);
            else if (aspect < 0.45) penalty *= Math.Max(0.45, aspect / 0.45);
            if (w < 420) penalty *= Math.Max(0.35, w / 420.0);
            if (h < 300) penalty *= Math.Max(0.45, h / 300.0);
            if (penalty < worstAspectPenalty) worstAspectPenalty = penalty;
        }

        double uniformity = maxArea > 0 ? (minArea / maxArea) : 0;
        double avgArea = sumArea / Math.Max(1, rects.Count);
        return (minArea * (0.62 + 0.38 * uniformity) + 0.12 * avgArea) * worstAspectPenalty;
    }

    /// <summary>
    /// Packs `count` windows into `box` across balanced rows with zero empty grid cells
    /// and zero gaps between adjacent windows, selecting the row count that maximizes
    /// window size, uniformity, and healthy aspect ratio.
    /// </summary>
    private static List<System.Drawing.Rectangle> ComputeBalancedRectsInArea(
        System.Drawing.Rectangle box,
        int count,
        int capW,
        int capH)
    {
        if (count <= 0) return new List<System.Drawing.Rectangle>();
        if (count == 1)
        {
            return new List<System.Drawing.Rectangle>
            {
                new(box.Left, box.Top, Math.Min(box.Width, capW), Math.Min(box.Height, capH))
            };
        }

        int maxRows = Math.Min(count, Math.Max(1, box.Height / 200));
        double bestScore = double.NegativeInfinity;
        List<System.Drawing.Rectangle>? best = null;

        for (int rows = 1; rows <= maxRows; rows++)
        {
            int baseCols = count / rows;
            int extraRows = count % rows; // first `extraRows` rows get (baseCols + 1) windows

            int usableH = (long)capH * rows < box.Height ? capH * rows : box.Height;
            int baseRowH = usableH / rows;
            int remH = usableH % rows;

            var candidate = new List<System.Drawing.Rectangle>(count);
            int curY = box.Top;
            for (int r = 0; r < rows; r++)
            {
                int rowCols = baseCols + (r < extraRows ? 1 : 0);
                int rowH = Math.Min(capH, baseRowH + (r < remH ? 1 : 0));

                int usableW = (long)capW * rowCols < box.Width ? capW * rowCols : box.Width;
                int baseColW = usableW / rowCols;
                int remW = usableW % rowCols;

                int curX = box.Left;
                for (int c = 0; c < rowCols; c++)
                {
                    int colW = Math.Min(capW, baseColW + (c < remW ? 1 : 0));
                    candidate.Add(new System.Drawing.Rectangle(curX, curY, Math.Max(220, colW), Math.Max(180, rowH)));
                    curX += colW;
                }
                curY += rowH;
            }

            double score = ScoreLayoutRects(candidate);
            if (score > bestScore)
            {
                bestScore = score;
                best = candidate;
            }
        }

        return best ?? new List<System.Drawing.Rectangle>
        {
            new(box.Left, box.Top, Math.Min(box.Width, capW), Math.Min(box.Height, capH))
        };
    }

    public static void TileMasterLeftSlavesRight(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        double masterRatio = 0.40,
        int gapPx = 0,
        IntPtr floatingBarHwnd = default,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = ResolveSingleArea(targetDisplays);
        var master = ordered.FirstOrDefault(p => p.IsMaster) ?? ordered[0];
        var slaves = ordered.Where(p => p != master).ToList();
        var (capW, capH) = GetSafeProfileCapPx(ordered);

        if (slaves.Count == 0)
        {
            ApplyPlacementsMoreLoginStyle(
                new[] { (master, new System.Drawing.Rectangle(area.Left, area.Top, Math.Min(area.Width, capW), Math.Min(area.Height, capH))) },
                floatingBarHwnd);
            return;
        }

        int masterW = Math.Min(capW, Math.Max(420, (int)Math.Round(area.Width * Math.Clamp(masterRatio, 0.25, 0.65))));
        int masterH = Math.Min(area.Height, capH);
        int rightX = area.Left + masterW + gapPx;
        int rightW = Math.Max(360, area.Width - masterW - gapPx);

        var (rows, cols) = ComputeBestGrid(slaves.Count, rightW, area.Height);
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(ordered.Count)
        {
            (master, new System.Drawing.Rectangle(area.Left, area.Top, masterW, masterH)),
        };
        placements.AddRange(BuildGridPlacements(slaves, rightX, area.Top, rightW, area.Height, rows, cols, gapPx));
        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd);
    }

    public static void CascadeStack(
        IReadOnlyList<ProfileItem> profiles,
        SyncConfig config,
        IntPtr floatingBarHwnd = default,
        IReadOnlyList<DisplayInfo>? targetDisplays = null)
    {
        if (targetDisplays != null && targetDisplays.Count > 1)
            throw new InvalidOperationException("Stack layout is not supported with multiple displays");

        var ordered = OrderForLayout(profiles, config);
        if (ordered.Count == 0) return;

        var area = ResolveSingleArea(targetDisplays);
        var (capW, capH) = GetSafeProfileCapPx(ordered);
        int winW = Math.Min(capW, Math.Max(640, (int)(area.Width * 0.56)));
        int winH = Math.Min(capH, Math.Max(480, (int)(area.Height * 0.68)));
        int stepX = 36, stepY = 32;
        int maxSlots = Math.Max(1, Math.Min((area.Width - winW) / stepX + 1, (area.Height - winH) / stepY + 1));

        var master = ordered.FirstOrDefault(p => p.IsMaster) ?? ordered[0];
        var backToFront = ordered.Where(p => p != master).Append(master).ToList();

        // Feed non-masters in front-to-back reverse so ApplyPlacementsMoreLoginStyle places
        // back-most slot 0 first and Master's front-most slot last, preserving cascade Z-order.
        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(backToFront.Count);
        var masterRect = new System.Drawing.Rectangle(
            area.Left + ((backToFront.Count - 1) % maxSlots) * stepX,
            area.Top + ((backToFront.Count - 1) % maxSlots) * stepY,
            winW,
            winH);
        placements.Add((master, masterRect));
        for (int i = backToFront.Count - 2; i >= 0; i--)
        {
            int slot = i % maxSlots;
            placements.Add((backToFront[i], new System.Drawing.Rectangle(area.Left + slot * stepX, area.Top + slot * stepY, winW, winH)));
        }
        ApplyPlacementsMoreLoginStyle(placements, floatingBarHwnd);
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

            // Step 1: Promote to HWND_TOPMOST so Windows lifts it above ALL covering apps (Explorer, WeChat, MlioNix UI, IDE)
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

    /// <summary>
    /// Computes the clamped physical-pixel rectangle for a standalone extension popup window:
    /// anchored to the upper-right of <paramref name="mainVisibleRect"/>, clamped inside
    /// <paramref name="workArea"/> so bottom-row popups never overflow below the screen and
    /// narrow leftmost windows never push popups past the left edge.
    /// </summary>
    internal static System.Drawing.Rectangle ComputeClampedTopRightPopupRect(
        System.Drawing.Rectangle mainVisibleRect,
        int popupWidth,
        int popupHeight,
        System.Drawing.Rectangle workArea,
        int marginPx)
    {
        int w = Math.Min(Math.Max(220, popupWidth), Math.Max(220, workArea.Width));
        int h = Math.Min(Math.Max(220, popupHeight), Math.Max(220, workArea.Height));
        int rawLeft = mainVisibleRect.Right - w - marginPx;
        int left = Math.Clamp(rawLeft, workArea.Left, Math.Max(workArea.Left, workArea.Right - w));
        int rawTop = mainVisibleRect.Top + marginPx;
        int top = Math.Clamp(rawTop, workArea.Top, Math.Max(workArea.Top, workArea.Bottom - h));
        return new System.Drawing.Rectangle(left, top, w, h);
    }

    /// <summary>
    /// Reads the DIP width and height of a standalone titled popup window so Slaves on
    /// different DPI monitors (or after cross-monitor WM_DPICHANGED) can match Master's exact size.
    /// </summary>
    internal static (int DipW, int DipH) TryGetStandalonePopupDipSize(IntPtr popupHwnd)
    {
        if (popupHwnd == IntPtr.Zero || !Win32.IsWindow(popupHwnd)) return (0, 0);
        if (string.IsNullOrWhiteSpace(Win32.GetWindowTitle(popupHwnd))) return (0, 0);
        if (!Win32.GetWindowRect(popupHwnd, out var rc) || rc.Width < 180 || rc.Height < 180) return (0, 0);
        double dpi = Math.Max(1.0, Win32.GetDpiForWindow(popupHwnd) / 96.0);
        return ((int)Math.Round(rc.Width / dpi), (int)Math.Round(rc.Height / dpi));
    }

    /// <summary>
    /// Clamps a standalone titled extension popup window inside its owner monitor's working area
    /// (aligned to the upper-right of <paramref name="mainHwnd"/>), optionally normalizing its size
    /// to <paramref name="referencePopupDipW"/> x <paramref name="referencePopupDipH"/> (Master's DIP size)
    /// to resist cross-monitor WM_DPICHANGED shrinking, and lifts its Z-order above overlapping sibling
    /// browser windows without stealing foreground focus.
    /// </summary>
    public static void ClampAndRaiseExtensionPopup(
        IntPtr mainHwnd,
        IntPtr popupHwnd,
        bool repositionStandalone = true,
        int referencePopupDipW = 0,
        int referencePopupDipH = 0)
    {
        if (popupHwnd == IntPtr.Zero || !Win32.IsWindow(popupHwnd)) return;
        if (Win32.IsIconic(popupHwnd))
            Win32.ShowWindow(popupHwnd, Win32.SW_SHOWNOACTIVATE);

        bool isStandaloneTitled = repositionStandalone &&
            mainHwnd != IntPtr.Zero &&
            Win32.IsWindow(mainHwnd) &&
            !string.IsNullOrWhiteSpace(Win32.GetWindowTitle(popupHwnd));

        if (isStandaloneTitled &&
            TryGetVisibleFrameRect(mainHwnd, out var mainRect) &&
            Win32.GetWindowRect(popupHwnd, out var popRect) &&
            popRect.Width >= 100 && popRect.Height >= 100)
        {
            var workArea = System.Windows.Forms.Screen.FromRectangle(mainRect).WorkingArea;
            double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(mainHwnd) / 96.0);
            int margin = (int)Math.Round(8 * dpiScale);
            int desiredW = referencePopupDipW >= 220 ? (int)Math.Round(referencePopupDipW * dpiScale) : popRect.Width;
            int desiredH = referencePopupDipH >= 220 ? (int)Math.Round(referencePopupDipH * dpiScale) : popRect.Height;
            var target = ComputeClampedTopRightPopupRect(mainRect, desiredW, desiredH, workArea, margin);

            bool outOfWorkArea =
                popRect.Left < workArea.Left ||
                popRect.Top < workArea.Top ||
                popRect.Right > workArea.Right ||
                popRect.Bottom > workArea.Bottom;
            bool drifted =
                Math.Abs(popRect.Left - target.Left) > 6 ||
                Math.Abs(popRect.Top - target.Top) > 6 ||
                Math.Abs(popRect.Width - target.Width) > 6 ||
                Math.Abs(popRect.Height - target.Height) > 6;

            if (outOfWorkArea || drifted)
            {
                Win32.SetWindowPos(popupHwnd, Win32.HWND_TOPMOST, target.Left, target.Top, target.Width, target.Height,
                    Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
                Win32.SetWindowPos(popupHwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                    Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
                return;
            }
        }

        // Lift Z-order above overlapping sibling browser windows without stealing foreground focus
        Win32.SetWindowPos(popupHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
        Win32.SetWindowPos(popupHwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
    }

    /// <summary>
    /// Clamps and lifts all currently open web-rendered extension popups across Slaves (in reverse
    /// layout order so leftmost popups stay visible above right neighbors) and finally Master.
    /// Uses Master's standalone popup DIP size as reference so cross-DPI Slaves stay uniform.
    /// </summary>
    public static void RaiseAllOpenExtensionPopups(ProfileItem? master, IReadOnlyList<ProfileItem> slaves)
    {
        int refDipW = 0, refDipH = 0;
        List<IntPtr>? masterPopups = null;
        if (master != null && master.IsRunning && master.Hwnd != IntPtr.Zero && Win32.IsWindow(master.Hwnd))
        {
            masterPopups = WindowTracker.FindSecondaryPopupWindows(master.Pid, master.Hwnd, requireRenderWidget: true);
            foreach (var mp in masterPopups)
            {
                var (w, h) = TryGetStandalonePopupDipSize(mp);
                if (w >= 220 && h >= 220)
                {
                    refDipW = w;
                    refDipH = h;
                    break;
                }
            }
        }

        for (int i = slaves.Count - 1; i >= 0; i--)
        {
            var s = slaves[i];
            if (!s.IsRunning || s.Hwnd == IntPtr.Zero || !Win32.IsWindow(s.Hwnd)) continue;
            foreach (var pop in WindowTracker.FindSecondaryPopupWindows(s.Pid, s.Hwnd, requireRenderWidget: true))
                ClampAndRaiseExtensionPopup(s.Hwnd, pop, repositionStandalone: true, referencePopupDipW: refDipW, referencePopupDipH: refDipH);
        }

        if (master != null && masterPopups != null)
        {
            foreach (var pop in masterPopups)
                ClampAndRaiseExtensionPopup(master.Hwnd, pop);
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

        double masterDpi = Math.Max(96.0, Win32.GetDpiForWindow(master.Hwnd));
        foreach (var s in profiles.Where(p => !p.IsMaster && p.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Hwnd)))
        {
            if (Win32.IsIconic(s.Hwnd)) Win32.ShowWindow(s.Hwnd, Win32.SW_RESTORE);
            Win32.GetWindowRect(s.Hwnd, out var sRect);
            double slaveDpi = Math.Max(96.0, Win32.GetDpiForWindow(s.Hwnd));
            double ratio = slaveDpi / masterDpi;
            int targetW = Math.Max(200, (int)Math.Round(mRect.Width * ratio));
            int targetH = Math.Max(200, (int)Math.Round(mRect.Height * ratio));
            Win32.SetWindowPos(s.Hwnd, Win32.HWND_TOP, sRect.Left, sRect.Top, targetW, targetH, Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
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
        if (count <= 8) return areaW >= areaH ? (2, 4) : (4, 2);
        if (count <= 9) return (3, 3);
        if (count <= 12) return (3, 4);
        int cols = Math.Max(2, (int)Math.Ceiling(Math.Sqrt(count * (areaW / (double)Math.Max(1, areaH)))));
        int rows = (int)Math.Ceiling(count / (double)cols);
        return (rows, cols);
    }

    private static List<(ProfileItem Item, System.Drawing.Rectangle Rect)> BuildGridPlacements(
        IReadOnlyList<ProfileItem> items,
        int startX,
        int startY,
        int totalW,
        int totalH,
        int rows,
        int cols,
        int gapPx,
        int gapYPx = -1)
    {
        rows = Math.Max(1, rows);
        cols = Math.Max(1, cols);
        int gx = Math.Max(0, gapPx);
        int gy = gapYPx >= 0 ? gapYPx : gx;

        var (capW, capH) = GetSafeProfileCapPx(items);
        int availW = Math.Max(cols * 260, totalW - gx * (cols - 1));
        int availH = Math.Max(rows * 220, totalH - gy * (rows - 1));
        int rawCellW = Math.Max(260, availW / cols);
        int rawCellH = Math.Max(220, availH / rows);
        int cellW = Math.Min(rawCellW, capW);
        int cellH = Math.Min(rawCellH, capH);

        // Distribute pixel remainder across leading cols/rows when unconstrained by fingerprint caps
        int remW = rawCellW <= capW ? Math.Max(0, availW - cellW * cols) : 0;
        int remH = rawCellH <= capH ? Math.Max(0, availH - cellH * rows) : 0;

        var colX = new int[cols];
        var colW = new int[cols];
        int curX = startX;
        for (int c = 0; c < cols; c++)
        {
            int w = cellW + (c < remW && cellW < capW ? 1 : 0);
            colX[c] = curX;
            colW[c] = w;
            curX += w + gx;
        }

        var rowY = new int[rows];
        var rowH = new int[rows];
        int curY = startY;
        for (int r = 0; r < rows; r++)
        {
            int h = cellH + (r < remH && cellH < capH ? 1 : 0);
            rowY[r] = curY;
            rowH[r] = h;
            curY += h + gy;
        }

        var placements = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(items.Count);
        for (int i = 0; i < items.Count; i++)
        {
            int r = (i / cols) % rows;
            int c = i % cols;
            placements.Add((items[i], new System.Drawing.Rectangle(colX[c], rowY[r], colW[c], rowH[r])));
        }
        return placements;
    }

    private static void ApplyPlacementsMoreLoginStyle(
        IReadOnlyList<(ProfileItem Item, System.Drawing.Rectangle Rect)> placements,
        IntPtr floatingBarHwnd,
        bool stagger = true)
    {
        var valid = placements.Where(p => p.Item.Hwnd != IntPtr.Zero && Win32.IsWindow(p.Item.Hwnd)).ToList();
        if (valid.Count == 0) return;

        int gen = Interlocked.Increment(ref _layoutGeneration);
        var master = valid.FirstOrDefault(x => x.Item.IsMaster).Item ?? valid[0].Item;
        (ProfileItem Item, System.Drawing.Rectangle Rect)? masterPlacement = null;
        var nonMasters = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(valid.Count);
        foreach (var entry in valid)
        {
            if (masterPlacement == null && ReferenceEquals(entry.Item, master))
                masterPlacement = entry;
            else
                nonMasters.Add(entry);
        }

        // Reverse order (bottom-right -> top-left) with Master last so Master lands on top with focus
        var execOrder = new List<(ProfileItem Item, System.Drawing.Rectangle Rect)>(valid.Count);
        for (int i = nonMasters.Count - 1; i >= 0; i--)
            execOrder.Add(nonMasters[i]);
        if (masterPlacement is { } mp)
            execOrder.Add(mp);

        int staggerMs = stagger ? ComputeStaggerDelayMs(execOrder.Count) : 0;
        var sw = Stopwatch.StartNew();

        for (int i = 0; i < execOrder.Count; i++)
        {
            if (Volatile.Read(ref _layoutGeneration) != gen) return;
            var (item, rect) = execOrder[i];
            PlaceSingleWindow(item, rect, isMaster: ReferenceEquals(item, master));

            if (staggerMs > 0 && i < execOrder.Count - 1)
            {
                int remainingBudget = MaxTotalStaggerMs - (int)sw.ElapsedMilliseconds;
                if (remainingBudget > 0)
                    Thread.Sleep(Math.Min(staggerMs, remainingBudget));
            }
        }

        if (Volatile.Read(ref _layoutGeneration) != gen) return;

        // Post-layout settle & verification pass:
        // On the first tile pass (especially when windows were minimized, maximized, snapped,
        // newly launched, or moved across monitors with different DPI scales), Chromium/DWM can
        // asynchronously adjust the window rect (via SW_RESTORE, SetWindowPlacement workspace
        // scaling, WM_DPICHANGED, or stale pre-restore DWM frame padding), leaving one or more
        // windows slightly smaller than their target cell. Re-checking actual visible frame bounds
        // after a brief settle and correcting ONLY drifted windows eliminates first-pass gaps
        // without causing flicker on already-accurate windows.
        if (stagger)
        {
            VerifyAndCorrectPlacements(execOrder, gen);
            if (Volatile.Read(ref _layoutGeneration) != gen) return;
        }

        IntPtr focusTarget = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
        ForceForegroundWindow(focusTarget != IntPtr.Zero ? focusTarget : master.Hwnd);

        if (floatingBarHwnd != IntPtr.Zero && Win32.IsWindow(floatingBarHwnd))
        {
            Win32.SetWindowPos(floatingBarHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
        }
    }

    private static bool IsVisibleFrameWithinTolerance(System.Drawing.Rectangle actual, System.Drawing.Rectangle target, int tolerancePx = 2)
    {
        return Math.Abs(actual.Left - target.Left) <= tolerancePx
            && Math.Abs(actual.Top - target.Top) <= tolerancePx
            && Math.Abs(actual.Width - target.Width) <= tolerancePx
            && Math.Abs(actual.Height - target.Height) <= tolerancePx;
    }

    private static void VerifyAndCorrectPlacements(
        IReadOnlyList<(ProfileItem Item, System.Drawing.Rectangle Rect)> execOrder,
        int gen)
    {
        // Up to 2 quick settle-and-correct passes (120ms, then 100ms only if pass 1 corrected anything).
        // Pass 1 catches minimized/maximized restore & cross-DPI WM_DPICHANGED drift.
        // Pass 2 catches any window whose fresh DWM extended frame bounds only settled after pass 1.
        int[] delaysMs = { 120, 100 };
        for (int pass = 0; pass < delaysMs.Length; pass++)
        {
            Thread.Sleep(delaysMs[pass]);
            if (Volatile.Read(ref _layoutGeneration) != gen) return;

            bool anyCorrected = false;
            for (int i = 0; i < execOrder.Count; i++)
            {
                if (Volatile.Read(ref _layoutGeneration) != gen) return;
                var (item, targetRect) = execOrder[i];
                IntPtr hwnd = item.Hwnd;
                if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) continue;

                bool wasRestored = false;
                if (Win32.IsIconic(hwnd) || Win32.IsZoomed(hwnd))
                {
                    Win32.ShowWindow(hwnd, Win32.SW_RESTORE);
                    wasRestored = true;
                }

                if (!wasRestored && TryGetVisibleFrameRect(hwnd, out var actual)
                    && IsVisibleFrameWithinTolerance(actual, targetRect, tolerancePx: 2))
                {
                    continue;
                }

                ApplyExactWindowRect(hwnd, targetRect);
                anyCorrected = true;
            }

            if (!anyCorrected) break;
        }
    }

    private static void ApplyExactWindowRect(IntPtr hwnd, System.Drawing.Rectangle targetRect)
    {
        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(hwnd) / 96.0);
        var (padLeft, padTop, padRight, padBottom) = GetDwmFramePadding(hwnd, dpiScale);
        int outerX = targetRect.Left - padLeft;
        int outerY = targetRect.Top - padTop;
        int outerW = targetRect.Width + padLeft + padRight;
        int outerH = targetRect.Height + padTop + padBottom;

        Win32.SetWindowPos(hwnd, IntPtr.Zero, outerX, outerY, outerW, outerH,
            Win32.SWP_NOACTIVATE | Win32.SWP_NOZORDER | Win32.SWP_SHOWWINDOW);
    }

    private static void PlaceSingleWindow(ProfileItem item, System.Drawing.Rectangle targetRect, bool isMaster)
    {
        IntPtr hwnd = item.Hwnd;
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return;

        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(hwnd) / 96.0);

        if (Win32.IsIconic(hwnd))
        {
            var (padLeft, padTop, padRight, padBottom) = GetDwmFramePadding(hwnd, dpiScale);
            int outerX = targetRect.Left - padLeft;
            int outerY = targetRect.Top - padTop;
            int outerW = targetRect.Width + padLeft + padRight;
            int outerH = targetRect.Height + padTop + padBottom;

            var screen = System.Windows.Forms.Screen.FromRectangle(targetRect);
            int wsOffsetX = screen.WorkingArea.Left - screen.Bounds.Left;
            int wsOffsetY = screen.WorkingArea.Top - screen.Bounds.Top;

            var wp = new Win32.WINDOWPLACEMENT { length = Marshal.SizeOf<Win32.WINDOWPLACEMENT>() };
            if (Win32.GetWindowPlacement(hwnd, ref wp))
            {
                wp.flags &= ~Win32.WPF_RESTORETOMAXIMIZED;
                wp.rcNormalPosition = new Win32.RECT
                {
                    Left = outerX - wsOffsetX,
                    Top = outerY - wsOffsetY,
                    Right = outerX - wsOffsetX + outerW,
                    Bottom = outerY - wsOffsetY + outerH,
                };
                wp.showCmd = isMaster ? Win32.SW_RESTORE : Win32.SW_SHOWNOACTIVATE;
                Win32.SetWindowPlacement(hwnd, ref wp);
            }
            else
            {
                Win32.ShowWindow(hwnd, Win32.SW_RESTORE);
            }

            // Re-read DPI & DWM padding after restore and apply exact physical bounds
            // so SetWindowPlacement workspace-coordinate or DPI-scaling quirks never leave a smaller window.
            dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(hwnd) / 96.0);
            (padLeft, padTop, padRight, padBottom) = GetDwmFramePadding(hwnd, dpiScale);
            outerX = targetRect.Left - padLeft;
            outerY = targetRect.Top - padTop;
            outerW = targetRect.Width + padLeft + padRight;
            outerH = targetRect.Height + padTop + padBottom;

            Win32.SetWindowPos(hwnd, Win32.HWND_TOPMOST, outerX, outerY, outerW, outerH,
                Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            Win32.SetWindowPos(hwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
        }
        else
        {
            if (Win32.IsZoomed(hwnd))
            {
                Win32.ShowWindow(hwnd, Win32.SW_RESTORE);
                dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(hwnd) / 96.0);
            }

            var (padLeft, padTop, padRight, padBottom) = GetDwmFramePadding(hwnd, dpiScale);
            int outerX = targetRect.Left - padLeft;
            int outerY = targetRect.Top - padTop;
            int outerW = targetRect.Width + padLeft + padRight;
            int outerH = targetRect.Height + padTop + padBottom;

            Win32.SetWindowPos(hwnd, Win32.HWND_TOPMOST, outerX, outerY, outerW, outerH,
                Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            Win32.SetWindowPos(hwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
        }

        foreach (var pop in WindowTracker.FindSecondaryPopupWindows(item.Pid, hwnd))
        {
            Win32.SetWindowPos(pop, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            Win32.SetWindowPos(pop, Win32.HWND_NOTOPMOST, 0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
        }
    }

    // ==================== MULTI-DISPLAY LAYOUT ENGINE ====================

    private static System.Drawing.Rectangle ResolveSingleArea(IReadOnlyList<DisplayInfo>? targetDisplays)
    {
        if (targetDisplays != null && targetDisplays.Count > 0)
            return targetDisplays[0].WorkingArea;
        return GetPrimaryWorkingArea();
    }

    /// <summary>
    /// Slices `totalWindows` contiguously across `displayCount` screens:
    /// base = floor(N / K), rem = N % K, earlier displays receive +1 window.
    /// </summary>
    public static List<int> ComputeDisplaySlices(int totalWindows, int displayCount)
    {
        var counts = new List<int>();
        if (totalWindows <= 0 || displayCount <= 0) return counts;
        int k = Math.Min(totalWindows, displayCount);
        int baseCount = totalWindows / k;
        int rem = totalWindows % k;
        for (int i = 0; i < displayCount; i++)
        {
            if (i < k) counts.Add(baseCount + (i < rem ? 1 : 0));
            else counts.Add(0);
        }
        return counts;
    }

    /// <summary>
    /// Pure multi-display uniform tile calculation:
    /// 1. Contiguously slices windows evenly across orderedDisplays (main display first).
    /// 2. Computes each display's natural grid cell dimensions.
    /// 3. Unifies cell width & height to the minimum across active displays (matching MoreLogin's uniform unit size).
    /// 4. Places windows inside each display's physical working area (supporting negative coordinates for left/top monitors).
    /// </summary>
    public static List<System.Drawing.Rectangle> ComputeMultiDisplayUniformRects(
        IReadOnlyList<DisplayInfo> orderedDisplays,
        int windowCount,
        int capW = int.MaxValue,
        int capH = int.MaxValue,
        int customRows = 0,
        int customCols = 0,
        int gapPx = 0,
        int gapYPx = -1)
    {
        var result = new List<System.Drawing.Rectangle>(Math.Max(0, windowCount));
        if (windowCount <= 0 || orderedDisplays.Count == 0) return result;

        var slices = ComputeDisplaySlices(windowCount, orderedDisplays.Count);

        // Standard「平铺-智能」→ MoreLogin 多屏平铺算法 f(windows, displays, config)（模块 82577）
        if (customRows <= 0 && customCols <= 0 && gapPx <= 0 && gapYPx < 0)
        {
            var activeScreens = new List<(DisplayInfo Display, int Count, int WorkDipW, int WorkDipH, double Scale)>();
            int unitW = int.MaxValue;
            int unitH = int.MaxValue;
            int unitGapX = int.MaxValue;
            int unitGapY = int.MaxValue;

            for (int dIdx = 0; dIdx < orderedDisplays.Count; dIdx++)
            {
                int count = slices[dIdx];
                if (count <= 0) continue;
                var disp = orderedDisplays[dIdx];
                double scale = disp.ScaleFactor > 0.01 ? disp.ScaleFactor : 1.0;
                int workDipW = Math.Max(MoreLoginTileMinWidth, (int)Math.Floor(disp.RealWidth / scale));
                int workDipH = Math.Max(MoreLoginTileMinHeight, (int)Math.Floor(disp.RealHeight / scale));

                // MoreLogin f(): 每块有窗口的屏单独用「该屏 + 全部窗口」算一次单屏 pQ，取所有屏最小的 width/height/gapX/gapY
                var plan = ComputeMoreLoginSingleTilePlan(windowCount, workDipW, workDipH);
                unitW = Math.Min(unitW, Math.Max(plan.WinWidth, MoreLoginTileMinWidth));
                unitH = Math.Min(unitH, Math.Max(plan.WinHeight, MoreLoginTileMinHeight));
                unitGapX = Math.Min(unitGapX, plan.GapX);
                unitGapY = Math.Min(unitGapY, plan.GapY);

                activeScreens.Add((disp, count, workDipW, workDipH, scale));
            }

            if (activeScreens.Count == 0) return result;

            foreach (var (disp, count, workDipW, _, scale) in activeScreens)
            {
                int cols = Math.Max(1, (int)Math.Floor((workDipW - 2 * MoreLoginTileMarginX + unitGapX) / (double)(unitW + unitGapX)));
                for (int j = 0; j < count; j++)
                {
                    int row = j / cols;
                    int col = j % cols;
                    int xDip = MoreLoginTileMarginX + col * (unitW + unitGapX);
                    int yDip = MoreLoginTileMarginY + row * (unitH + unitGapY);

                    int physX = disp.X + (int)Math.Round(xDip * scale);
                    int physY = disp.Y + (int)Math.Round(yDip * scale);
                    int physW = Math.Max(50, (int)Math.Round(unitW * scale));
                    int physH = Math.Max(50, (int)Math.Round(unitH * scale));
                    result.Add(new System.Drawing.Rectangle(physX, physY, physW, physH));
                }
            }

            return result;
        }

        int gx = Math.Max(0, gapPx);
        int gy = gapYPx >= 0 ? gapYPx : gx;

        var perScreenPlans = new List<(DisplayInfo Display, int Count, int Rows, int Cols, double Scale)>();
        double uniformDipW = double.MaxValue;
        double uniformDipH = double.MaxValue;

        for (int dIdx = 0; dIdx < orderedDisplays.Count; dIdx++)
        {
            int count = slices[dIdx];
            if (count <= 0) continue;
            var disp = orderedDisplays[dIdx];
            var area = disp.WorkingArea;
            double scale = disp.ScaleFactor > 0.01 ? disp.ScaleFactor : 1.0;

            int rows, cols;
            if (customRows > 0 && customCols > 0) { rows = customRows; cols = customCols; }
            else if (customCols > 0) { cols = customCols; rows = (int)Math.Ceiling(count / (double)cols); }
            else if (customRows > 0) { rows = customRows; cols = (int)Math.Ceiling(count / (double)rows); }
            else (rows, cols) = ComputeBestGrid(count, area.Width, area.Height);

            rows = Math.Max(1, rows);
            cols = Math.Max(1, cols);
            int availW = Math.Max(cols * 260, area.Width - gx * (cols - 1));
            int availH = Math.Max(rows * 220, area.Height - gy * (rows - 1));
            int cellPhysW = Math.Min(capW, Math.Max(260, availW / cols));
            int cellPhysH = Math.Min(capH, Math.Max(220, availH / rows));

            // Unify cell size in logical DIPs so mixed-DPI monitors share identical CSS viewport dimensions
            uniformDipW = Math.Min(uniformDipW, cellPhysW / scale);
            uniformDipH = Math.Min(uniformDipH, cellPhysH / scale);
            perScreenPlans.Add((disp, count, rows, cols, scale));
        }

        if (perScreenPlans.Count == 0) return result;

        foreach (var (disp, count, rows, cols, scale) in perScreenPlans)
        {
            var area = disp.WorkingArea;
            int w = Math.Min(area.Width, Math.Max(220, (int)Math.Round(uniformDipW * scale)));
            int h = Math.Min(area.Height, Math.Max(180, (int)Math.Round(uniformDipH * scale)));
            for (int i = 0; i < count; i++)
            {
                int r = (i / cols) % rows;
                int c = i % cols;
                int x = area.Left + c * (w + gx);
                int y = area.Top + r * (h + gy);
                result.Add(new System.Drawing.Rectangle(x, y, w, h));
            }
        }

        return result;
    }

    public static List<System.Drawing.Rectangle> ComputeMultiDisplayFullScreenRects(
        IReadOnlyList<DisplayInfo> orderedDisplays,
        int windowCount)
    {
        var result = new List<System.Drawing.Rectangle>(Math.Max(0, windowCount));
        if (windowCount <= 0 || orderedDisplays.Count == 0) return result;

        var slices = ComputeDisplaySlices(windowCount, orderedDisplays.Count);
        for (int dIdx = 0; dIdx < orderedDisplays.Count; dIdx++)
        {
            int count = slices[dIdx];
            if (count <= 0) continue;
            var rects = ComputeFullScreenRects(orderedDisplays[dIdx].WorkingArea, count);
            result.AddRange(rects);
        }
        return result;
    }

    public static List<System.Drawing.Rectangle> ComputeMultiDisplayMasterDrivenRects(
        IReadOnlyList<DisplayInfo> orderedDisplays,
        int windowCount,
        int rowCount,
        int masterW,
        int masterH,
        bool allowOverflowX,
        bool allowOverflowY)
    {
        var result = new List<System.Drawing.Rectangle>(Math.Max(0, windowCount));
        if (windowCount <= 0 || orderedDisplays.Count == 0) return result;

        var slices = ComputeDisplaySlices(windowCount, orderedDisplays.Count);
        double baseScale = orderedDisplays[0].ScaleFactor > 0.01 ? orderedDisplays[0].ScaleFactor : 1.0;
        for (int dIdx = 0; dIdx < orderedDisplays.Count; dIdx++)
        {
            int count = slices[dIdx];
            if (count <= 0) continue;
            var disp = orderedDisplays[dIdx];
            double scaleRatio = (disp.ScaleFactor > 0.01 ? disp.ScaleFactor : 1.0) / baseScale;
            int scaledW = Math.Max(260, (int)Math.Round(masterW * scaleRatio));
            int scaledH = Math.Max(200, (int)Math.Round(masterH * scaleRatio));
            var rects = ComputeMasterDrivenRects(
                disp.WorkingArea,
                count,
                rowCount,
                scaledW,
                scaledH,
                allowOverflowX,
                allowOverflowY);
            result.AddRange(rects);
        }
        return result;
    }

    public static List<System.Drawing.Rectangle> ComputeMultiDisplayCustomAdvancedRects(
        IReadOnlyList<DisplayInfo> orderedDisplays,
        int windowCount,
        int colsPerRow,
        int startX,
        int startY,
        int winWidth,
        int winHeight,
        int gapX,
        int gapY)
    {
        var result = new List<System.Drawing.Rectangle>(Math.Max(0, windowCount));
        if (windowCount <= 0 || orderedDisplays.Count == 0) return result;

        var slices = ComputeDisplaySlices(windowCount, orderedDisplays.Count);
        double baseScale = orderedDisplays[0].ScaleFactor > 0.01 ? orderedDisplays[0].ScaleFactor : 1.0;
        for (int dIdx = 0; dIdx < orderedDisplays.Count; dIdx++)
        {
            int count = slices[dIdx];
            if (count <= 0) continue;
            var disp = orderedDisplays[dIdx];
            double scaleRatio = (disp.ScaleFactor > 0.01 ? disp.ScaleFactor : 1.0) / baseScale;
            var rects = ComputeAdvancedCustomRects(
                disp.WorkingArea,
                count,
                colsPerRow,
                (int)Math.Round(startX * scaleRatio),
                (int)Math.Round(startY * scaleRatio),
                Math.Max(500, (int)Math.Round(winWidth * scaleRatio)),
                Math.Max(200, (int)Math.Round(winHeight * scaleRatio)),
                Math.Max(0, (int)Math.Round(gapX * scaleRatio)),
                Math.Max(0, (int)Math.Round(gapY * scaleRatio)));
            result.AddRange(rects);
        }
        return result;
    }
}
