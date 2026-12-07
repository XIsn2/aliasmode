using System.Collections.Concurrent;
using System.IO;
using System.Text.RegularExpressions;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

public record RunningBrowserWindow(
    string ProfileId,
    uint Pid,
    int DebugPort,
    IntPtr MainHwnd,
    IntPtr RenderHwnd,
    IntPtr PopupHwnd,
    string Title,
    long FirstSeenSequence,
    int MaxFpWidthDip,
    int MaxFpHeightDip);

public readonly record struct MainWindowSurfaces(
    bool HasMainWeb,
    Win32.RECT MainWebRect,
    bool HasSidePanel,
    Win32.RECT SidePanelRect,
    Win32.RECT SidePanelHeaderRect);

/// <summary>
/// Discovers all running MlioNix Chromium windows in &lt;3ms, parses --fingerprint-screen-width/height so tiling
/// never triggers MlioNix Sidecar's forced post-resize clamp, and resolves exact Web Page Viewport screen bounds.
/// </summary>
public class WindowTracker
{
    private record CmdMeta(string? ProfileId, int DebugPort, int FpWidthDip, int FpHeightDip);

    private readonly ConcurrentDictionary<uint, CmdMeta> _pidCache = new();
    private readonly ConcurrentDictionary<uint, IntPtr> _mainHwndByPid = new();
    private readonly ConcurrentDictionary<string, long> _launchOrder = new();
    private long _seqCounter;

    public int CachedPidCount => _pidCache.Count;

    private static readonly Regex PortRegex = new(@"--remote-debugging-port=(\d+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex UserDataRegex = new(@"--user-data-dir=(?:""([^""]+)""|([^\s""]+))", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex FpWidthRegex = new(@"--fingerprint-screen-width=(\d+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex FpHeightRegex = new(@"--fingerprint-screen-height=(\d+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);
    private static readonly Regex MainBrowserTitleRegex = new(@"(?:\s-\s(?:Chromium|Google Chrome|MlioNix|mlio|MlioNix)\s*$|\s·\s#\d+\s—)", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    public Dictionary<string, RunningBrowserWindow> ScanRunningWindows()
    {
        var byPidVisibleWin1 = new Dictionary<uint, List<(IntPtr Hwnd, Win32.RECT Rect, string Title)>>();
        var byPidAllChromeTop = new Dictionary<uint, List<IntPtr>>();

        Win32.EnumWindows((hWnd, _) =>
        {
            string cls = Win32.GetWindowClass(hWnd);
            bool isWin1 = string.Equals(cls, "Chrome_WidgetWin_1", StringComparison.Ordinal);
            bool isWin0 = !isWin1 && string.Equals(cls, "Chrome_WidgetWin_0", StringComparison.Ordinal);
            if (!isWin1 && !isWin0)
                return true;

            Win32.GetWindowThreadProcessId(hWnd, out uint pid);
            if (pid == 0) return true;

            if (!byPidAllChromeTop.TryGetValue(pid, out var topList))
            {
                topList = new List<IntPtr>();
                byPidAllChromeTop[pid] = topList;
            }
            topList.Add(hWnd);

            if (isWin1 && (Win32.IsWindowVisible(hWnd) || Win32.IsIconic(hWnd)))
            {
                Win32.GetWindowRect(hWnd, out var rect);
                if (!Win32.IsIconic(hWnd) && (rect.Width < 80 || rect.Height < 60))
                    return true;

                string title = Win32.GetWindowTitle(hWnd);
                if (!byPidVisibleWin1.TryGetValue(pid, out var list))
                {
                    list = new List<(IntPtr, Win32.RECT, string)>();
                    byPidVisibleWin1[pid] = list;
                }
                list.Add((hWnd, rect, title));
            }
            return true;
        }, IntPtr.Zero);

        var result = new Dictionary<string, RunningBrowserWindow>(StringComparer.Ordinal);

        foreach (var (pid, windows) in byPidVisibleWin1)
        {
            var meta = _pidCache.GetOrAdd(pid, InspectProcess);
            if (string.IsNullOrEmpty(meta.ProfileId) || meta.DebugPort <= 0)
                continue;

            IntPtr mainHwnd = IdentifyMainWindow(pid, windows, out string mainTitle);

            IntPtr popupHwnd = windows
                .Where(w => w.Hwnd != mainHwnd && Win32.IsWindowVisible(w.Hwnd))
                .Select(w => w.Hwnd)
                .FirstOrDefault();

            IntPtr renderHwnd = byPidAllChromeTop.TryGetValue(pid, out var tops)
                ? FindLargestRenderWidgetAcrossTops(tops)
                : FindLargestRenderWidgetForProcess(pid);

            long seq = _launchOrder.GetOrAdd(meta.ProfileId, _ => Interlocked.Increment(ref _seqCounter));

            result[meta.ProfileId] = new RunningBrowserWindow(
                meta.ProfileId,
                pid,
                meta.DebugPort,
                mainHwnd,
                renderHwnd,
                popupHwnd,
                mainTitle,
                seq,
                meta.FpWidthDip,
                meta.FpHeightDip);
        }

        foreach (var key in _launchOrder.Keys)
        {
            if (!result.ContainsKey(key))
                _launchOrder.TryRemove(key, out _);
        }

        foreach (var cachedPid in _pidCache.Keys)
        {
            if (!byPidAllChromeTop.ContainsKey(cachedPid))
            {
                _pidCache.TryRemove(cachedPid, out _);
                _mainHwndByPid.TryRemove(cachedPid, out _);
            }
        }

        return result;
    }

    /// <summary>
    /// Fast-path PID/DebugPort window binding for Sidecar Roster entries:
    /// Resolves MainHwnd, RenderHwnd, and PopupHwnd directly via targetPid (EnumWindows, with descendant child browser PID
    /// fallback and DebugPort fallback if needed) without scanning all chrome.exe command lines.
    /// </summary>
    public RunningBrowserWindow? ResolveRosterWindow(
        string profileId,
        uint targetPid,
        int debugPort,
        int fpMaxWidthDip = 0,
        int fpMaxHeightDip = 0)
    {
        var byPidVisibleWin1 = new Dictionary<uint, List<(IntPtr Hwnd, Win32.RECT Rect, string Title)>>();
        var byPidAllChromeTop = new Dictionary<uint, List<IntPtr>>();

        Win32.EnumWindows((hWnd, _) =>
        {
            string cls = Win32.GetWindowClass(hWnd);
            bool isWin1 = string.Equals(cls, "Chrome_WidgetWin_1", StringComparison.Ordinal);
            bool isWin0 = !isWin1 && string.Equals(cls, "Chrome_WidgetWin_0", StringComparison.Ordinal);
            if (!isWin1 && !isWin0)
                return true;

            Win32.GetWindowThreadProcessId(hWnd, out uint pid);
            if (pid == 0) return true;

            if (!byPidAllChromeTop.TryGetValue(pid, out var topList))
            {
                topList = new List<IntPtr>();
                byPidAllChromeTop[pid] = topList;
            }
            topList.Add(hWnd);

            if (isWin1 && (Win32.IsWindowVisible(hWnd) || Win32.IsIconic(hWnd)))
            {
                Win32.GetWindowRect(hWnd, out var rect);
                if (!Win32.IsIconic(hWnd) && (rect.Width < 80 || rect.Height < 60))
                    return true;

                string title = Win32.GetWindowTitle(hWnd);
                if (!byPidVisibleWin1.TryGetValue(pid, out var list))
                {
                    list = new List<(IntPtr, Win32.RECT, string)>();
                    byPidVisibleWin1[pid] = list;
                }
                list.Add((hWnd, rect, title));
            }
            return true;
        }, IntPtr.Zero);

        uint resolvedPid = 0;
        List<(IntPtr Hwnd, Win32.RECT Rect, string Title)>? matchedWindows = null;

        // 1. Direct PID match (zero command-line reads!)
        if (targetPid > 0 && byPidVisibleWin1.TryGetValue(targetPid, out var directWins) && directWins.Count > 0)
        {
            resolvedPid = targetPid;
            matchedWindows = directWins;
        }

        // 2. Child / descendant browser process fallback (e.g. wrapper launcher PID -> child chrome.exe PID)
        if (matchedWindows == null && targetPid > 0 && byPidVisibleWin1.Count > 0)
        {
            var descendants = Win32.FindDescendantPids(targetPid);
            foreach (uint descPid in descendants)
            {
                if (byPidVisibleWin1.TryGetValue(descPid, out var childWins) && childWins.Count > 0)
                {
                    resolvedPid = descPid;
                    matchedWindows = childWins;
                    break;
                }
            }
        }

        // 3. Fallback by DebugPort / ProfileId only if PID had no direct or child window
        if (matchedWindows == null && (debugPort > 0 || !string.IsNullOrEmpty(profileId)))
        {
            foreach (var (candPid, candWins) in byPidVisibleWin1)
            {
                var meta = _pidCache.GetOrAdd(candPid, InspectProcess);
                if ((debugPort > 0 && meta.DebugPort == debugPort) ||
                    (!string.IsNullOrEmpty(profileId) && string.Equals(meta.ProfileId, profileId, StringComparison.Ordinal)))
                {
                    resolvedPid = candPid;
                    matchedWindows = candWins;
                    if (fpMaxWidthDip <= 0) fpMaxWidthDip = meta.FpWidthDip;
                    if (fpMaxHeightDip <= 0) fpMaxHeightDip = meta.FpHeightDip;
                    if (debugPort <= 0) debugPort = meta.DebugPort;
                    break;
                }
            }
        }

        if (resolvedPid == 0 || matchedWindows == null || matchedWindows.Count == 0)
            return null;

        int fpW = fpMaxWidthDip;
        int fpH = fpMaxHeightDip;
        if (fpW <= 0 && fpH <= 0 && _pidCache.TryGetValue(resolvedPid, out var existingMeta))
        {
            fpW = existingMeta.FpWidthDip;
            fpH = existingMeta.FpHeightDip;
        }

        _pidCache[resolvedPid] = new CmdMeta(profileId, debugPort, fpW, fpH);

        IntPtr mainHwnd = IdentifyMainWindow(resolvedPid, matchedWindows, out string mainTitle);
        IntPtr popupHwnd = matchedWindows
            .Where(w => w.Hwnd != mainHwnd && Win32.IsWindowVisible(w.Hwnd))
            .Select(w => w.Hwnd)
            .FirstOrDefault();

        IntPtr renderHwnd = byPidAllChromeTop.TryGetValue(resolvedPid, out var tops)
            ? FindLargestRenderWidgetAcrossTops(tops)
            : FindLargestRenderWidgetForProcess(resolvedPid);

        long seq = _launchOrder.GetOrAdd(profileId, _ => Interlocked.Increment(ref _seqCounter));

        return new RunningBrowserWindow(
            profileId,
            resolvedPid,
            debugPort,
            mainHwnd,
            renderHwnd,
            popupHwnd,
            mainTitle,
            seq,
            fpW,
            fpH);
    }

    public async Task<RunningBrowserWindow?> ResolveRosterWindowWithRetryAsync(
        string profileId,
        uint targetPid,
        int debugPort,
        int fpMaxWidthDip = 0,
        int fpMaxHeightDip = 0,
        int maxWaitMs = 1500)
    {
        var immediate = ResolveRosterWindow(profileId, targetPid, debugPort, fpMaxWidthDip, fpMaxHeightDip);
        if (immediate != null || maxWaitMs <= 0)
            return immediate;

        if (targetPid > 0 && !Win32.IsProcessAlive(targetPid))
            return null;

        long deadline = Environment.TickCount64 + maxWaitMs;
        while (Environment.TickCount64 < deadline)
        {
            await Task.Delay(80);
            var resolved = ResolveRosterWindow(profileId, targetPid, debugPort, fpMaxWidthDip, fpMaxHeightDip);
            if (resolved != null)
                return resolved;
            if (targetPid > 0 && !Win32.IsProcessAlive(targetPid))
                break;
        }

        return null;
    }

    private IntPtr IdentifyMainWindow(uint pid, List<(IntPtr Hwnd, Win32.RECT Rect, string Title)> windows, out string mainTitle)
    {
        if (_mainHwndByPid.TryGetValue(pid, out var knownMain) && knownMain != IntPtr.Zero)
        {
            int idx = windows.FindIndex(w => w.Hwnd == knownMain);
            if (idx >= 0)
            {
                var matched = windows[idx];
                // Keep sticky main window unless it became an untitled transient while another real browser-titled window exists
                if (!string.IsNullOrWhiteSpace(matched.Title) || !windows.Any(w => MainBrowserTitleRegex.IsMatch(w.Title ?? "")))
                {
                    mainTitle = matched.Title;
                    return matched.Hwnd;
                }
            }
        }

        var mainCandidate = windows
            .OrderByDescending(w => MainBrowserTitleRegex.IsMatch(w.Title ?? "") ? 2 : (!string.IsNullOrWhiteSpace(w.Title) ? 1 : 0))
            .ThenByDescending(w => (long)Math.Max(1, w.Rect.Width) * Math.Max(1, w.Rect.Height))
            .First();

        _mainHwndByPid[pid] = mainCandidate.Hwnd;
        mainTitle = mainCandidate.Title;
        return mainCandidate.Hwnd;
    }

    /// <summary>
    /// Distinguishes real web-rendered Extension Bubbles (popup.html) and Standalone Notification Popups (notification.html / notify.html)
    /// from Native Aura/Views Context Menus &amp; Native Chrome Views Bubbles (e.g. Omnibox right-click Paste menu, 3-dots menu,
    /// Extensions puzzle bubble, Bookmark bubble "Bookmark added" / "已添加书签", crash-restore bubble "要恢复页面吗？", all of which
    /// have zero Chrome_RenderWidgetHostHWND children).
    /// </summary>
    public static bool IsWebRenderedPopupWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return false;

        if (HasRenderWidgetChild(hwnd))
            return true;

        long exStyle = Win32.GetWindowLongPtr(hwnd, -20).ToInt64();
        const long WS_EX_TOOLWINDOW = 0x00000080L;
        const long WS_EX_NOACTIVATE = 0x08000000L;
        if ((exStyle & (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) != 0)
            return false;

        // Native Chrome Views bubbles (BubbleDialogDelegateView, e.g. "Bookmark added", "扩展程序") are WS_POPUP (0x96000000)
        // without WS_SYSMENU / WS_THICKFRAME. Only a genuine standalone browser popup window (chrome.windows.create type:'popup')
        // still initializing its renderer within the first few milliseconds carries standard resizable frame styles.
        long style = Win32.GetWindowLongPtr(hwnd, -16).ToInt64();
        const long WS_SYSMENU = 0x00080000L;
        const long WS_THICKFRAME = 0x00040000L;
        return !string.IsNullOrWhiteSpace(Win32.GetWindowTitle(hwnd)) &&
               (style & (WS_SYSMENU | WS_THICKFRAME)) == (WS_SYSMENU | WS_THICKFRAME);
    }

    public static bool HasRenderWidgetChild(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return false;
        bool found = false;
        Win32.EnumChildWindows(hwnd, (child, _) =>
        {
            if (!string.Equals(Win32.GetWindowClass(child), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                return true;
            if (Win32.GetWindowRect(child, out var rc) && rc.Width >= 20 && rc.Height >= 20)
            {
                found = true;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    /// <summary>
    /// Live sub-millisecond query for open Extension Bubbles / Notification Popups / Browser Menus owned by targetPid.
    /// EnumWindows enumerates in top-to-bottom Z-order, so index 0 is the topmost visible popup!
    /// </summary>
    public static List<IntPtr> FindSecondaryPopupWindows(uint targetPid, IntPtr mainHwnd, bool requireRenderWidget = false)
    {
        var list = new List<IntPtr>();
        if (targetPid == 0) return list;

        Win32.EnumWindows((h, _) =>
        {
            if (h == mainHwnd || !Win32.IsWindowVisible(h) || Win32.IsIconic(h))
                return true;
            Win32.GetWindowThreadProcessId(h, out uint pid);
            if (pid != targetPid) return true;

            string cls = Win32.GetWindowClass(h);
            if (cls is not ("Chrome_WidgetWin_1" or "Chrome_WidgetWin_2"))
                return true;

            if (Win32.GetWindowRect(h, out var rc) && rc.Width >= 40 && rc.Height >= 40)
            {
                if (!requireRenderWidget || IsWebRenderedPopupWindow(h))
                    list.Add(h);
            }

            return true;
        }, IntPtr.Zero);

        return list;
    }

    public static IntPtr FindTopSecondaryPopupWindow(
        uint targetPid,
        IntPtr mainHwnd,
        bool? preferUntitledBubble = null,
        bool requireRenderWidget = true)
    {
        var popups = FindSecondaryPopupWindows(targetPid, mainHwnd, requireRenderWidget);
        if (popups.Count == 0) return IntPtr.Zero;
        if (preferUntitledBubble == true)
        {
            var untitled = popups.FirstOrDefault(h => string.IsNullOrWhiteSpace(Win32.GetWindowTitle(h)));
            if (untitled != IntPtr.Zero) return untitled;
        }
        else if (preferUntitledBubble == false)
        {
            var titled = popups.FirstOrDefault(h => !string.IsNullOrWhiteSpace(Win32.GetWindowTitle(h)));
            if (titled != IntPtr.Zero) return titled;
        }
        return popups[0];
    }

    /// <summary>
    /// Computes the exact physical screen rectangle of the web content inside an Extension Bubble (popup.html)
    /// or Standalone Extension Notification Window (notification.html / type:'popup').
    /// </summary>
    public static bool TryGetPopupViewportScreenRect(
        IntPtr popupHwnd,
        double cdpCssWidth,
        double cdpCssHeight,
        out Win32.RECT vpScreenRect)
    {
        vpScreenRect = default;
        if (popupHwnd == IntPtr.Zero || !Win32.IsWindow(popupHwnd) || Win32.IsIconic(popupHwnd))
            return false;

        // Priority 1: Direct visible Chrome_RenderWidgetHostHWND child inside the popup window (1-pixel exact!)
        Win32.RECT directRwh = default;
        Win32.EnumChildWindows(popupHwnd, (child, _) =>
        {
            if (!Win32.IsWindowVisible(child)) return true;
            if (!string.Equals(Win32.GetWindowClass(child), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                return true;
            if (Win32.GetWindowRect(child, out var rc) && rc.Width > 20 && rc.Height > 20)
            {
                if ((long)rc.Width * rc.Height > (long)directRwh.Width * directRwh.Height)
                    directRwh = rc;
            }
            return true;
        }, IntPtr.Zero);

        if (directRwh.Width > 20 && directRwh.Height > 20)
        {
            vpScreenRect = directRwh;
            return true;
        }

        if (!Win32.GetClientRect(popupHwnd, out var clientRc) || clientRc.Width <= 20 || clientRc.Height <= 20)
            return false;

        var origin = new Win32.POINT { X = 0, Y = 0 };
        if (!Win32.ClientToScreen(popupHwnd, ref origin))
            return false;

        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(popupHwnd) / 96.0);
        bool isTitledPopupWin = !string.IsNullOrWhiteSpace(Win32.GetWindowTitle(popupHwnd));

        if (cdpCssWidth > 30 && cdpCssHeight > 30)
        {
            double effScale = Math.Clamp(clientRc.Width / cdpCssWidth, 0.5, 4.0);
            int physW = Math.Min(clientRc.Width, (int)Math.Round(cdpCssWidth * effScale));
            int physH = Math.Min(clientRc.Height, (int)Math.Round(cdpCssHeight * effScale));
            int padX = Math.Max(0, (clientRc.Width - physW) / 2);
            int topOffset = isTitledPopupWin
                ? Math.Max(0, clientRc.Height - physH)
                : Math.Max(0, (clientRc.Height - physH) / 2);

            vpScreenRect = new Win32.RECT
            {
                Left = origin.X + padX,
                Top = origin.Y + topOffset,
                Right = origin.X + padX + physW,
                Bottom = origin.Y + topOffset + physH,
            };
            return vpScreenRect.Width > 20 && vpScreenRect.Height > 20;
        }

        int fallbackTop = isTitledPopupWin && clientRc.Height > (int)(120 * dpiScale)
            ? (int)Math.Round(36 * dpiScale)
            : 0;

        vpScreenRect = new Win32.RECT
        {
            Left = origin.X,
            Top = origin.Y + fallbackTop,
            Right = origin.X + clientRc.Width,
            Bottom = origin.Y + clientRc.Height,
        };
        return vpScreenRect.Width > 20 && vpScreenRect.Height > 20;
    }

    public static IntPtr FindLargestRenderWidgetForProcess(uint targetPid)
    {
        if (targetPid == 0) return IntPtr.Zero;
        var tops = new List<IntPtr>();
        Win32.EnumWindows((h, _) =>
        {
            Win32.GetWindowThreadProcessId(h, out uint pid);
            if (pid != targetPid) return true;
            string cls = Win32.GetWindowClass(h);
            if (cls is "Chrome_WidgetWin_1" or "Chrome_WidgetWin_0")
                tops.Add(h);
            return true;
        }, IntPtr.Zero);
        return FindLargestRenderWidgetAcrossTops(tops);
    }

    private static IntPtr FindLargestRenderWidgetAcrossTops(IEnumerable<IntPtr> topHwnds)
    {
        var candidates = new List<(IntPtr Hwnd, Win32.RECT Rect, bool Visible)>();

        foreach (var top in topHwnds)
        {
            Win32.EnumChildWindows(top, (child, _) =>
            {
                string cls = Win32.GetWindowClass(child);
                if (!string.Equals(cls, "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                    return true;

                if (Win32.GetWindowRect(child, out var rc) && rc.Width > 100 && rc.Height > 80)
                {
                    candidates.Add((child, rc, Win32.IsWindowVisible(child)));
                }
                return true;
            }, IntPtr.Zero);
        }

        if (candidates.Count == 0) return IntPtr.Zero;
        var vis = candidates.Where(c => c.Visible).ToList();
        if (vis.Count > 0)
        {
            int minTop = vis.Min(c => c.Rect.Top);
            // Prefer main web page RWH (topmost Y below toolbar) over docked Side Panel RWH (which sits below the Side Panel header bar)
            var topAligned = vis.Where(c => c.Rect.Top <= minTop + 14).ToList();
            var pool = topAligned.Count > 0 ? topAligned : vis;
            return pool.OrderByDescending(c => (long)c.Rect.Width * c.Rect.Height).First().Hwnd;
        }

        return candidates.OrderByDescending(c => (long)c.Rect.Width * c.Rect.Height).First().Hwnd;
    }

    /// <summary>
    /// Resolves BOTH the Main Web Page viewport AND any docked Chromium Side Panel (e.g. OKX Wallet sidepanel.html)
    /// inside mainHwnd with 1-pixel physical accuracy, whether the Side Panel is docked on the Right or on the Left!
    /// </summary>
    public static bool TryGetMainWindowSurfaces(
        IntPtr mainHwnd,
        uint pid,
        ref IntPtr cachedRenderHwnd,
        double mainCdpCssHeight,
        out MainWindowSurfaces surfaces)
    {
        surfaces = default;
        if (mainHwnd == IntPtr.Zero || !Win32.IsWindow(mainHwnd) || Win32.IsIconic(mainHwnd))
            return false;

        if (!Win32.GetClientRect(mainHwnd, out var clientRc) || clientRc.Width <= 80 || clientRc.Height <= 80)
            return false;

        var clientOrigin = new Win32.POINT { X = 0, Y = 0 };
        if (!Win32.ClientToScreen(mainHwnd, ref clientOrigin))
            return false;

        double dpiScale = Math.Max(1.0, Win32.GetDpiForWindow(mainHwnd) / 96.0);

        // Enumerate all visible Chrome_RenderWidgetHostHWND children inside mainHwnd
        var visRwhs = new List<(IntPtr Hwnd, Win32.RECT Rect)>();
        Win32.EnumChildWindows(mainHwnd, (child, _) =>
        {
            if (!Win32.IsWindowVisible(child)) return true;
            if (!string.Equals(Win32.GetWindowClass(child), "Chrome_RenderWidgetHostHWND", StringComparison.Ordinal))
                return true;
            if (Win32.GetAncestor(child, Win32.GA_ROOT) != mainHwnd)
                return true;
            if (Win32.GetWindowRect(child, out var rc) && rc.Width >= 24 && rc.Height >= 55)
            {
                bool duplicate = visRwhs.Any(e =>
                    Math.Abs(e.Rect.Left - rc.Left) <= 2 &&
                    Math.Abs(e.Rect.Top - rc.Top) <= 2 &&
                    Math.Abs(e.Rect.Right - rc.Right) <= 2 &&
                    Math.Abs(e.Rect.Bottom - rc.Bottom) <= 2);
                if (!duplicate)
                    visRwhs.Add((child, rc));
            }
            return true;
        }, IntPtr.Zero);

        if (visRwhs.Count >= 2)
        {
            // Look for side-by-side horizontally separated WebContents (Main Tab + Docked Side Panel!)
            int minTop = visRwhs.Min(r => r.Rect.Top);
            int headerDeltaMin = Math.Max(6, (int)Math.Round(8 * dpiScale));

            // Side Panel WebContents always sits below the native Side Panel header bar ([OKX Wallet] [Pin] [X])
            var belowHeader = visRwhs.Where(r => r.Rect.Top >= minTop + headerDeltaMin).ToList();
            var atMainTop = visRwhs.Where(r => r.Rect.Top < minTop + headerDeltaMin).ToList();

            (IntPtr Hwnd, Win32.RECT Rect) mainPick = default;
            (IntPtr Hwnd, Win32.RECT Rect) spPick = default;

            if (belowHeader.Count >= 1 && atMainTop.Count >= 1)
            {
                mainPick = atMainTop.OrderByDescending(r => (long)r.Rect.Width * r.Rect.Height).First();
                spPick = belowHeader
                    .Where(s => s.Rect.Left >= mainPick.Rect.Right - 6 || s.Rect.Right <= mainPick.Rect.Left + 6)
                    .OrderByDescending(s => (long)s.Rect.Width * s.Rect.Height)
                    .FirstOrDefault();
            }

            if (spPick.Hwnd == IntPtr.Zero)
            {
                // Fallback if two side-by-side visible RWHs share nearly identical Top
                var orderedX = visRwhs.OrderBy(r => r.Rect.Left).ToList();
                for (int i = 0; i < orderedX.Count; i++)
                {
                    for (int j = i + 1; j < orderedX.Count; j++)
                    {
                        if (orderedX[i].Rect.Right <= orderedX[j].Rect.Left + 12)
                        {
                            var leftR = orderedX[i];
                            var rightR = orderedX[j];
                            // Docked Side Panel has a slightly lower Top or slightly higher Bottom inset than Main WebContents
                            bool leftLooksLikeSp = leftR.Rect.Top > rightR.Rect.Top + 2 ||
                                                   (leftR.Rect.Bottom < rightR.Rect.Bottom && rightR.Rect.Width > leftR.Rect.Width + 40);
                            mainPick = leftLooksLikeSp ? rightR : leftR;
                            spPick = leftLooksLikeSp ? leftR : rightR;
                            break;
                        }
                    }
                    if (spPick.Hwnd != IntPtr.Zero) break;
                }
            }

            if (mainPick.Hwnd != IntPtr.Zero && spPick.Hwnd != IntPtr.Zero)
            {
                cachedRenderHwnd = mainPick.Hwnd;
                int headerTop = Math.Min(mainPick.Rect.Top, spPick.Rect.Top - (int)Math.Round(36 * dpiScale));
                var headerRect = new Win32.RECT
                {
                    Left = spPick.Rect.Left - (int)Math.Round(6 * dpiScale),
                    Top = headerTop,
                    Right = spPick.Rect.Right + (int)Math.Round(6 * dpiScale),
                    Bottom = spPick.Rect.Top,
                };
                surfaces = new MainWindowSurfaces(true, mainPick.Rect, true, spPick.Rect, headerRect);
                return true;
            }
        }

        if (visRwhs.Count >= 1)
        {
            var mainOnly = visRwhs.OrderByDescending(r => (long)r.Rect.Width * r.Rect.Height).First();
            cachedRenderHwnd = mainOnly.Hwnd;
            var mainRect = mainOnly.Rect;

            if (mainCdpCssHeight > 50 && mainRect.Top <= clientOrigin.Y + (int)(24 * dpiScale))
            {
                int webPhysH = (int)Math.Round(mainCdpCssHeight * dpiScale);
                if (Math.Abs(mainRect.Height - webPhysH) > 6)
                {
                    int computedTop = mainRect.Bottom - webPhysH;
                    if (computedTop >= clientOrigin.Y + (int)(55 * dpiScale) &&
                        computedTop <= clientOrigin.Y + (int)(220 * dpiScale))
                    {
                        mainRect.Top = computedTop;
                    }
                }
            }

            surfaces = new MainWindowSurfaces(true, mainRect, false, default, default);
            return true;
        }

        // Fallback when active tab has not materialized a visible RenderWidgetHostHWND yet
        int topChromeHeight = (int)Math.Round(87 * dpiScale);
        if (mainCdpCssHeight > 50)
        {
            int webPhysH = (int)Math.Round(mainCdpCssHeight * dpiScale);
            int computedTop = clientRc.Height - webPhysH;
            if (computedTop >= (int)(60 * dpiScale) && computedTop <= (int)(220 * dpiScale))
                topChromeHeight = computedTop;
        }
        if (topChromeHeight >= clientRc.Height - 40)
            topChromeHeight = Math.Min((int)(87 * dpiScale), clientRc.Height / 3);

        var fallbackVp = new Win32.RECT
        {
            Left = clientOrigin.X,
            Top = clientOrigin.Y + topChromeHeight,
            Right = clientOrigin.X + clientRc.Width,
            Bottom = clientOrigin.Y + clientRc.Height,
        };
        if (fallbackVp.Width <= 60 || fallbackVp.Height <= 60)
            return false;

        surfaces = new MainWindowSurfaces(true, fallbackVp, false, default, default);
        return true;
    }

    /// <summary>
    /// Computes the 1-pixel-exact screen rectangle of the Main Web Page Viewport inside mainHwnd
    /// (automatically narrowed when a Side Panel is open!).
    /// </summary>
    public static bool TryGetWebViewportScreenRect(
        IntPtr mainHwnd,
        uint pid,
        ref IntPtr cachedRenderHwnd,
        out Win32.RECT vpScreenRect,
        double cdpCssHeight = 0)
    {
        if (TryGetMainWindowSurfaces(mainHwnd, pid, ref cachedRenderHwnd, cdpCssHeight, out var surfaces) &&
            surfaces.HasMainWeb)
        {
            vpScreenRect = surfaces.MainWebRect;
            return true;
        }
        vpScreenRect = default;
        return false;
    }

    public static bool IsOwnedByMlioNixProcess(string cmd, string userDataDir)
    {
        if (string.IsNullOrWhiteSpace(cmd) || string.IsNullOrWhiteSpace(userDataDir))
            return false;

        string cmdLower = cmd.Replace('/', '\\').ToLowerInvariant();
        string dirLower = userDataDir.Replace('/', '\\').ToLowerInvariant();

        // Hard deny foreign antidetect browsers (MoreLogin, AdsPower, BitBrowser, etc.) and isolated ephemeral sessions.
        foreach (string foreign in new[]
        {
            "morelogin", "adspower", "bitbrowser", "hubstudio", "dolphin", "gologin",
            "multilogin", "incogniton", "vmlogin", "roxybrowser", "ixbrowser", "dicloak",
            "nstbrowser", "\\ephemeral\\sess_"
        })
        {
            if (cmdLower.Contains(foreign, StringComparison.Ordinal)
                || dirLower.Contains(foreign, StringComparison.Ordinal))
            {
                return false;
            }
        }

        // Require explicit MlioNix ownership markers in command-line flags, user-data-dir, or runtime path.
        return cmdLower.Contains("--aliasmode-window-label=", StringComparison.Ordinal)
            || cmdLower.Contains("--mlionix-window-label=", StringComparison.Ordinal)
            || cmdLower.Contains("mlionix-profile-card", StringComparison.Ordinal)
            || dirLower.Contains("\\com.mlionix\\profiles\\", StringComparison.Ordinal)
            || dirLower.Contains("\\com.aliasmode.plus\\profiles\\", StringComparison.Ordinal)
            || dirLower.Contains("\\mlionix\\profiles\\", StringComparison.Ordinal)
            || cmdLower.Contains("\\com.mlionix\\runtimes\\", StringComparison.Ordinal)
            || cmdLower.Contains("\\com.aliasmode.plus\\runtimes\\", StringComparison.Ordinal)
            || cmdLower.Contains("\\cloakbrowser\\", StringComparison.Ordinal);
    }

    private static CmdMeta InspectProcess(uint pid)
    {
        string? cmd = Win32.TryGetProcessCommandLine(pid);
        if (string.IsNullOrWhiteSpace(cmd) || cmd.Contains("--type=", StringComparison.OrdinalIgnoreCase))
            return new CmdMeta(null, 0, 0, 0);

        var portMatch = PortRegex.Match(cmd);
        if (!portMatch.Success || !int.TryParse(portMatch.Groups[1].Value, out int port))
            return new CmdMeta(null, 0, 0, 0);

        int fpW = 0, fpH = 0;
        var mw = FpWidthRegex.Match(cmd);
        if (mw.Success) int.TryParse(mw.Groups[1].Value, out fpW);
        var mh = FpHeightRegex.Match(cmd);
        if (mh.Success) int.TryParse(mh.Groups[1].Value, out fpH);

        var dirMatch = UserDataRegex.Match(cmd);
        if (!dirMatch.Success)
            return new CmdMeta(null, 0, fpW, fpH);

        string userDataDir = (dirMatch.Groups[1].Success ? dirMatch.Groups[1].Value : dirMatch.Groups[2].Value).TrimEnd('\\', '/');
        if (!IsOwnedByMlioNixProcess(cmd, userDataDir))
            return new CmdMeta(null, 0, 0, 0);

        string folderName = Path.GetFileName(userDataDir);
        return new CmdMeta(folderName, port, fpW, fpH);
    }
}
