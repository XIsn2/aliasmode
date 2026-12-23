using System.Drawing;
using System.Runtime.InteropServices;
using MlioNixSync.Models;
using MlioNixSync.Native;

namespace MlioNixSync.Services;

public static class DisplayService
{
    public const string AllDisplaysSentinel = DisplaySelectModes.AllDisplaysSentinel;
    public const string ScaleMismatchTitle = "提示";
    public const string ScaleMismatchMessage = "屏幕缩放比例不一致，部分操作无法同步，建议统一全部屏幕的缩放比例";

    /// <summary>
    /// Enumerates all active physical displays via Win32 EnumDisplayMonitors + GetMonitorInfo + GetDpiForMonitor
    /// + QueryDisplayConfig (for reliable internal panel detection).
    /// Always returns displays ordered with external monitors first, internal monitors second.
    /// </summary>
    public static List<DisplayInfo> GetAllDisplays()
    {
        var internalMap = QueryInternalMonitorMap();
        var list = new List<DisplayInfo>();
        int fallbackIndex = 0;

        try
        {
            Win32.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMonitor, IntPtr _, ref Win32.RECT _, IntPtr _) =>
            {
                var mi = new Win32.MONITORINFOEX { cbSize = Marshal.SizeOf<Win32.MONITORINFOEX>() };
                if (!Win32.GetMonitorInfo(hMonitor, ref mi))
                    return true;

                string deviceName = string.IsNullOrWhiteSpace(mi.szDevice)
                    ? @"\\.\DISPLAY" + (++fallbackIndex)
                    : mi.szDevice.Trim();

                double scaleFactor = 1.0;
                try
                {
                    if (Win32.GetDpiForMonitor(hMonitor, Win32.MDT_EFFECTIVE_DPI, out uint dpiX, out _) == 0 && dpiX >= 48)
                    {
                        scaleFactor = Math.Round(dpiX / 96.0, 2);
                    }
                }
                catch { }
                if (scaleFactor <= 0.01) scaleFactor = 1.0;

                int monitorPhysW = Math.Max(1, mi.rcMonitor.Width);
                int monitorPhysH = Math.Max(1, mi.rcMonitor.Height);
                int logicalW = Math.Max(1, (int)Math.Round(monitorPhysW / scaleFactor));
                int logicalH = Math.Max(1, (int)Math.Round(monitorPhysH / scaleFactor));

                int workX = mi.rcWork.Left;
                int workY = mi.rcWork.Top;
                int workW = Math.Max(1, mi.rcWork.Width);
                int workH = Math.Max(1, mi.rcWork.Height);
                bool isPrimary = (mi.dwFlags & Win32.MONITORINFOF_PRIMARY) != 0;

                bool isInternal = internalMap.TryGetValue(deviceName, out bool mappedInternal)
                    ? mappedInternal
                    : HeuristicIsInternal(deviceName);

                list.Add(new DisplayInfo(
                    Id: deviceName,
                    DeviceName: deviceName,
                    X: workX,
                    Y: workY,
                    Width: logicalW,
                    Height: logicalH,
                    RealWidth: workW,
                    RealHeight: workH,
                    ScaleFactor: scaleFactor,
                    IsInternal: isInternal,
                    IsPrimary: isPrimary,
                    DepthPerComponent: 0));
                return true;
            }, IntPtr.Zero);
        }
        catch { }

        if (list.Count == 0)
        {
            int idx = 0;
            foreach (var scr in System.Windows.Forms.Screen.AllScreens)
            {
                string dev = string.IsNullOrWhiteSpace(scr.DeviceName)
                    ? @"\\.\DISPLAY" + (++idx)
                    : scr.DeviceName.Trim();
                list.Add(new DisplayInfo(
                    Id: dev,
                    DeviceName: dev,
                    X: scr.WorkingArea.Left,
                    Y: scr.WorkingArea.Top,
                    Width: Math.Max(1, scr.Bounds.Width),
                    Height: Math.Max(1, scr.Bounds.Height),
                    RealWidth: Math.Max(1, scr.WorkingArea.Width),
                    RealHeight: Math.Max(1, scr.WorkingArea.Height),
                    ScaleFactor: 1.0,
                    IsInternal: false,
                    IsPrimary: scr.Primary,
                    DepthPerComponent: 0));
            }
        }

        return SortDisplaysExternalFirst(list);
    }

    public static List<DisplayInfo> SortDisplaysExternalFirst(IEnumerable<DisplayInfo> displays)
    {
        return displays
            .OrderBy(d => d.IsInternal ? 1 : 0)
            .ThenByDescending(d => d.IsPrimary)
            .ThenBy(d => d.Id, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public static DisplayInfo? GetDefaultDisplay(IReadOnlyList<DisplayInfo> displays)
    {
        if (displays.Count == 0) return null;
        return displays.FirstOrDefault(d => !d.IsInternal) ?? displays[0];
    }

    public static string? GetCursorDisplayId(IReadOnlyList<DisplayInfo>? displays = null)
    {
        var all = displays ?? GetAllDisplays();
        if (all.Count == 0) return null;

        try
        {
            if (Win32.GetCursorPos(out var pt))
            {
                IntPtr hMon = Win32.MonitorFromPoint(pt, Win32.MONITOR_DEFAULTTONEAREST);
                if (hMon != IntPtr.Zero)
                {
                    var mi = new Win32.MONITORINFOEX { cbSize = Marshal.SizeOf<Win32.MONITORINFOEX>() };
                    if (Win32.GetMonitorInfo(hMon, ref mi) && !string.IsNullOrWhiteSpace(mi.szDevice))
                    {
                        var found = all.FirstOrDefault(d => string.Equals(d.Id, mi.szDevice.Trim(), StringComparison.OrdinalIgnoreCase));
                        if (found != null) return found.Id;
                    }
                }
            }
        }
        catch { }

        return GetDefaultDisplay(all)?.Id ?? all[0].Id;
    }

    public static DisplayInfo? GetDisplayById(string? id, IReadOnlyList<DisplayInfo>? displays = null)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        var all = displays ?? GetAllDisplays();
        return all.FirstOrDefault(d => string.Equals(d.Id, id.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    public static Rectangle GetDisplayRect(DisplayInfo display) => display.WorkingArea;

    /// <summary>
    /// Validates persisted DisplaySelectMode and SelectedDisplayIds against current active displays.
    /// If empty or containing any disconnected display ID, resets to [defaultExternalDisplay.Id] and persists.
    /// </summary>
    public static bool NormalizeAndPersistSelection(SyncConfig config, IReadOnlyList<DisplayInfo> displays, bool saveIfChanged = true)
    {
        bool changed = false;
        string normalizedMode = DisplaySelectModes.Normalize(config.DisplaySelectMode);
        if (!string.Equals(config.DisplaySelectMode, normalizedMode, StringComparison.Ordinal))
        {
            config.DisplaySelectMode = normalizedMode;
            changed = true;
        }

        if (displays.Count == 0)
            return changed;

        var validIds = new HashSet<string>(displays.Select(d => d.Id), StringComparer.OrdinalIgnoreCase);
        var current = config.SelectedDisplayIds ?? new List<string>();

        // Expand sentinel if it somehow got persisted
        if (current.Any(id => string.Equals(id, AllDisplaysSentinel, StringComparison.Ordinal)))
        {
            config.SelectedDisplayIds = displays.Select(d => d.Id).ToList();
            changed = true;
        }
        else if (current.Count == 0 || current.Any(id => string.IsNullOrWhiteSpace(id) || !validIds.Contains(id)))
        {
            var def = GetDefaultDisplay(displays);
            config.SelectedDisplayIds = def != null ? new List<string> { def.Id } : new List<string>();
            changed = true;
        }
        else
        {
            // Canonicalize casing and deduplicate
            var canonical = new List<string>(current.Count);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var id in current)
            {
                var match = displays.FirstOrDefault(d => string.Equals(d.Id, id, StringComparison.OrdinalIgnoreCase));
                if (match != null && seen.Add(match.Id))
                    canonical.Add(match.Id);
            }
            if (canonical.Count != current.Count || !canonical.SequenceEqual(current, StringComparer.Ordinal))
            {
                config.SelectedDisplayIds = canonical;
                changed = true;
            }
        }

        if (changed && saveIfChanged)
        {
            config.SaveToDisk();
        }
        return changed;
    }

    /// <summary>
    /// Handles mode switch rules aligned with MoreLogin:
    /// - To Single: if multiple selected, collapse to [selected[0] ?? displays[0].Id].
    /// - To Multiple: if sentinel "-2" present, expand to all display IDs.
    /// </summary>
    public static List<string> ConvertSelectionForMode(string newMode, IReadOnlyList<string> currentIds, IReadOnlyList<DisplayInfo> displays)
    {
        string mode = DisplaySelectModes.Normalize(newMode);
        if (displays.Count == 0) return new List<string>();

        if (mode == DisplaySelectModes.Single)
        {
            if (currentIds.Count > 1)
            {
                string first = currentIds.FirstOrDefault(id => !string.IsNullOrWhiteSpace(id) && id != AllDisplaysSentinel)
                    ?? displays[0].Id;
                return new List<string> { first };
            }
            if (currentIds.Count == 0)
                return new List<string> { (GetDefaultDisplay(displays) ?? displays[0]).Id };
            return currentIds.ToList();
        }
        else
        {
            if (currentIds.Count == 0)
                return new List<string> { (GetDefaultDisplay(displays) ?? displays[0]).Id };
            if (currentIds.Any(id => string.Equals(id, AllDisplaysSentinel, StringComparison.Ordinal)))
                return displays.Select(d => d.Id).ToList();
            return currentIds.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }
    }

    /// <summary>
    /// Normalizes a raw selection change from UI (including expanding "-2" to all displays)
    /// and checks whether selected displays have mismatched ScaleFactor values.
    /// </summary>
    public static List<string> ResolveSelectionChange(
        IReadOnlyList<string> rawIds,
        IReadOnlyList<DisplayInfo> allDisplays,
        out bool hasScaleFactorMismatch)
    {
        hasScaleFactorMismatch = false;
        if (allDisplays.Count == 0) return new List<string>();

        List<DisplayInfo> chosen;
        if (rawIds.Any(id => string.Equals(id, AllDisplaysSentinel, StringComparison.Ordinal)))
        {
            chosen = allDisplays.ToList();
        }
        else
        {
            var idSet = new HashSet<string>(rawIds.Where(s => !string.IsNullOrWhiteSpace(s)), StringComparer.OrdinalIgnoreCase);
            chosen = new List<DisplayInfo>();
            // Preserve rawIds order where possible, falling back to allDisplays lookup
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var raw in rawIds)
            {
                var match = allDisplays.FirstOrDefault(d => string.Equals(d.Id, raw, StringComparison.OrdinalIgnoreCase));
                if (match != null && seen.Add(match.Id))
                    chosen.Add(match);
            }
            if (chosen.Count == 0)
            {
                var def = GetDefaultDisplay(allDisplays) ?? allDisplays[0];
                chosen.Add(def);
            }
        }

        if (chosen.Count > 1)
        {
            double firstScale = chosen[0].ScaleFactor;
            hasScaleFactorMismatch = chosen.Any(d => Math.Abs(d.ScaleFactor - firstScale) > 0.001);
        }

        return chosen.Select(d => d.Id).ToList();
    }

    /// <summary>
    /// Resolves selected display IDs into ordered DisplayInfo objects for layout execution.
    /// If any selected ID is missing from active displays, falls back to the cursor's current display
    /// (matching MoreLogin's -1 -> getCursorDisplayId fallback).
    /// </summary>
    public static List<DisplayInfo> ResolveTargetDisplays(
        IReadOnlyList<string>? selectedIds,
        IReadOnlyList<DisplayInfo>? allDisplays = null,
        string? mainDisplayId = null,
        string? cursorDisplayIdOverride = null)
    {
        var all = allDisplays ?? GetAllDisplays();
        if (all.Count == 0) return new List<DisplayInfo>();

        string cursorId = cursorDisplayIdOverride ?? GetCursorDisplayId(all) ?? all[0].Id;

        if (selectedIds == null || selectedIds.Count == 0)
        {
            var fallback = all.FirstOrDefault(d => string.Equals(d.Id, cursorId, StringComparison.OrdinalIgnoreCase))
                ?? GetDefaultDisplay(all)
                ?? all[0];
            return new List<DisplayInfo> { fallback };
        }

        if (selectedIds.Any(id => string.Equals(id, AllDisplaysSentinel, StringComparison.Ordinal)))
        {
            return OrderDisplaysForLayout(all, mainDisplayId, cursorId);
        }

        var resolved = new List<DisplayInfo>(selectedIds.Count);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool anyMissing = false;
        foreach (var id in selectedIds)
        {
            var match = all.FirstOrDefault(d => string.Equals(d.Id, id, StringComparison.OrdinalIgnoreCase));
            if (match == null)
            {
                anyMissing = true;
                break;
            }
            if (seen.Add(match.Id))
                resolved.Add(match);
        }

        if (anyMissing || resolved.Count == 0)
        {
            var cursorDisp = all.FirstOrDefault(d => string.Equals(d.Id, cursorId, StringComparison.OrdinalIgnoreCase))
                ?? GetDefaultDisplay(all)
                ?? all[0];
            return new List<DisplayInfo> { cursorDisp };
        }

        return OrderDisplaysForLayout(resolved, mainDisplayId, cursorId);
    }

    /// <summary>
    /// Orders selected displays as [MainDisplay, ...RemainingDisplays].
    /// Priority for MainDisplay: explicit mainDisplayId -> cursorDisplayId -> primary display -> selected[0].
    /// </summary>
    public static List<DisplayInfo> OrderDisplaysForLayout(
        IReadOnlyList<DisplayInfo> selected,
        string? mainDisplayId,
        string? cursorDisplayId)
    {
        if (selected.Count <= 1) return selected.ToList();

        DisplayInfo? main = null;
        if (!string.IsNullOrWhiteSpace(mainDisplayId))
            main = selected.FirstOrDefault(d => string.Equals(d.Id, mainDisplayId.Trim(), StringComparison.OrdinalIgnoreCase));
        if (main == null && !string.IsNullOrWhiteSpace(cursorDisplayId))
            main = selected.FirstOrDefault(d => string.Equals(d.Id, cursorDisplayId.Trim(), StringComparison.OrdinalIgnoreCase));
        main ??= selected.FirstOrDefault(d => d.IsPrimary) ?? selected[0];

        var ordered = new List<DisplayInfo>(selected.Count) { main };
        foreach (var d in selected)
        {
            if (!string.Equals(d.Id, main.Id, StringComparison.OrdinalIgnoreCase))
                ordered.Add(d);
        }
        return ordered;
    }

    private static Dictionary<string, bool> QueryInternalMonitorMap()
    {
        var map = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        try
        {
            int status = Win32.GetDisplayConfigBufferSizes(Win32.QDC_ONLY_ACTIVE_PATHS, out uint pathCount, out uint modeCount);
            if (status != 0 || pathCount == 0) return map;

            var paths = new Win32.DISPLAYCONFIG_PATH_INFO[pathCount];
            var modes = new Win32.DISPLAYCONFIG_MODE_INFO[modeCount];
            status = Win32.QueryDisplayConfig(Win32.QDC_ONLY_ACTIVE_PATHS, ref pathCount, paths, ref modeCount, modes, IntPtr.Zero);
            if (status != 0) return map;

            for (int i = 0; i < pathCount; i++)
            {
                var p = paths[i];
                var srcName = new Win32.DISPLAYCONFIG_SOURCE_DEVICE_NAME
                {
                    header = new Win32.DISPLAYCONFIG_DEVICE_INFO_HEADER
                    {
                        type = Win32.DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                        size = Marshal.SizeOf<Win32.DISPLAYCONFIG_SOURCE_DEVICE_NAME>(),
                        adapterId = p.sourceInfo.adapterId,
                        id = p.sourceInfo.id,
                    },
                };
                if (Win32.DisplayConfigGetDeviceInfo(ref srcName) == 0 && !string.IsNullOrWhiteSpace(srcName.viewGdiDeviceName))
                {
                    uint tech = p.targetInfo.outputTechnology;
                    bool isInternal = tech == Win32.DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL
                        || tech == Win32.DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED
                        || tech == Win32.DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED
                        || tech == Win32.DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS;
                    string key = srcName.viewGdiDeviceName.Trim();
                    if (!map.ContainsKey(key) || isInternal)
                        map[key] = isInternal;
                }
            }
        }
        catch { }
        return map;
    }

    private static bool HeuristicIsInternal(string deviceName)
    {
        try
        {
            var dd = new Win32.DISPLAY_DEVICE { cb = Marshal.SizeOf<Win32.DISPLAY_DEVICE>() };
            if (Win32.EnumDisplayDevices(deviceName, 0, ref dd, 0))
            {
                string s = $"{dd.DeviceString} {dd.DeviceID}";
                if (s.Contains("Internal", StringComparison.OrdinalIgnoreCase)
                    || s.Contains("eDP", StringComparison.OrdinalIgnoreCase)
                    || s.Contains("Laptop", StringComparison.OrdinalIgnoreCase)
                    || s.Contains("Built-in", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }
        catch { }
        return false;
    }
}
