using System.ComponentModel;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text.Json;

namespace MlioNixSync.Models;

public enum ClickDelayRule
{
    Parallel,
    Serial
}

public enum WindowSortOrder
{
    ByLaunchOrder,
    BySerialDesc,
    BySerialAsc,
    Random
}

public enum MasterWindowPosition
{
    AlwaysFirst,
    FollowSortOrder,
    FixedIndex
}

public class ProfileItem : INotifyPropertyChanged
{
    private string _profileId = "";
    private string _name = "";
    private int _serialNumber;
    private string _displayNo = "";
    private string _groupId = "";
    private bool _isRunning;
    private string _statusText = "未启动";
    private bool _isSelected;
    private bool _isSynced = true;
    private bool _isMaster;
    private uint _pid;
    private IntPtr _hwnd;
    private IntPtr _renderHwnd;
    private IntPtr _popupHwnd;
    private int _debugPort;
    private string _windowTitle = "";
    private long _launchSequence;
    private int _maxFpWidthPx;
    private int _maxFpHeightPx;

    public string ProfileId { get => _profileId; set => SetField(ref _profileId, value); }
    public string Name { get => _name; set { if (SetField(ref _name, value)) OnPropertyChanged(nameof(DisplayLabel)); } }
    public int SerialNumber { get => _serialNumber; set { if (SetField(ref _serialNumber, value)) { OnPropertyChanged(nameof(DisplaySerial)); OnPropertyChanged(nameof(ShortNo)); OnPropertyChanged(nameof(DisplayLabel)); } } }
    public string DisplayNo { get => _displayNo; set { if (SetField(ref _displayNo, value)) OnPropertyChanged(nameof(ShortNo)); } }

    public string DisplaySerial => SerialNumber > 0 ? $"P-{SerialNumber}" : $"P-{ProfileId}";
    public string ShortNo => !string.IsNullOrWhiteSpace(DisplayNo)
        ? DisplayNo
        : (SerialNumber > 0 ? SerialNumber.ToString("D2") : ProfileId);
    public string DisplayLabel => string.IsNullOrWhiteSpace(Name) || Name == ProfileId || Name == SerialNumber.ToString()
        ? $"P-{SerialNumber}"
        : $"P-{SerialNumber} ({Name})";

    public string GroupId { get => _groupId; set => SetField(ref _groupId, value); }
    public long LaunchSequence { get => _launchSequence; set => SetField(ref _launchSequence, value); }

    public bool IsRunning
    {
        get => _isRunning;
        set
        {
            if (SetField(ref _isRunning, value))
            {
                StatusText = value ? "运行中" : "未启动";
                OnPropertyChanged(nameof(CanSetMaster));
            }
        }
    }

    public string StatusText { get => _statusText; set => SetField(ref _statusText, value); }

    public bool IsSelected
    {
        get => _isSelected;
        set => SetField(ref _isSelected, value);
    }

    public bool IsSynced
    {
        get => _isSynced;
        set => SetField(ref _isSynced, value);
    }

    public bool IsMaster
    {
        get => _isMaster;
        set
        {
            if (SetField(ref _isMaster, value))
                OnPropertyChanged(nameof(CanSetMaster));
        }
    }

    public bool CanSetMaster => IsRunning && !IsMaster;

    public uint Pid { get => _pid; set => SetField(ref _pid, value); }
    public IntPtr Hwnd { get => _hwnd; set => SetField(ref _hwnd, value); }
    public IntPtr RenderHwnd { get => _renderHwnd; set => SetField(ref _renderHwnd, value); }
    public IntPtr PopupHwnd { get => _popupHwnd; set => SetField(ref _popupHwnd, value); }
    public int DebugPort { get => _debugPort; set => SetField(ref _debugPort, value); }
    public string WindowTitle { get => _windowTitle; set => SetField(ref _windowTitle, value); }
    public int MaxFpWidthPx { get => _maxFpWidthPx; set => SetField(ref _maxFpWidthPx, value); }
    public int MaxFpHeightPx { get => _maxFpHeightPx; set => SetField(ref _maxFpHeightPx, value); }

    public event PropertyChangedEventHandler? PropertyChanged;
    protected void OnPropertyChanged([CallerMemberName] string? name = null)
        => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));

    protected bool SetField<T>(ref T field, T value, [CallerMemberName] string? name = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value;
        OnPropertyChanged(name);
        return true;
    }
}

public class DistinctTextRow : INotifyPropertyChanged
{
    private string _text = "";
    public string ProfileId { get; init; } = "";
    public string EnvName { get; init; } = "";
    public int DebugPort { get; init; }
    public IntPtr Hwnd { get; init; }

    public string Text
    {
        get => _text;
        set
        {
            if (_text == value) return;
            _text = value;
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(Text)));
        }
    }

    public event PropertyChangedEventHandler? PropertyChanged;
}

/// <summary>
/// Full MoreLogin-aligned Synchronizer Settings model.
/// </summary>
/// <summary>Input backend mode names used by SyncConfig.InputMode.</summary>
public static class SyncInputModes
{
    public const string Cdp = "Cdp";
    public const string Hybrid = "Hybrid";
    public const string Win32 = "Win32";
    public static string Normalize(string? value)
    {
        if (string.Equals(value, Win32, StringComparison.OrdinalIgnoreCase)) return Win32;
        if (string.Equals(value, Cdp, StringComparison.OrdinalIgnoreCase)) return Cdp;
        return Hybrid;
    }
}
public class SyncConfig : INotifyPropertyChanged
{
    // 同步开关
    private bool _syncKeyboard = true;
    private bool _syncMouseClick = true;
    private bool _syncMouseWheel = true;
    private bool _syncMouseMove = true; // MoreLogin defaults 轨迹=checked!

    // 悬浮控制栏实时切换：点击延迟总开关（默认关闭 = 0ms 毫秒级实时同步；打开 = 走仿真延迟）
    private bool _enableClickDelay = false;
    private bool _enableLiveInputDelay = false;

    // 仿真操作（单位：秒，支持小数，1:1 对齐 MoreLogin 设置）
    private double _inputDelayMinSec = 0.01;
    private double _inputDelayMaxSec = 0.20;
    private double _clickDelayMinSec = 0.01;
    private double _clickDelayMaxSec = 0.50;
    private ClickDelayRule _delayRule = ClickDelayRule.Serial;

    // 环境排列规则
    private WindowSortOrder _sortOrder = WindowSortOrder.BySerialAsc;
    private MasterWindowPosition _masterPos = MasterWindowPosition.AlwaysFirst;
    private int _masterFixedIndex = 1;
    private string _autoTileOnStart = "Uniform";
    private bool _showFloatingBar = true;

    // 自定义全局快捷键
    public const string DefaultHotkeyStartPause = "Ctrl + Alt + S";
    public const string DefaultHotkeyStopSync = "Ctrl + Alt + E";
    public const string DefaultHotkeyToggleBar = "Ctrl + Alt + H";
    public const string DefaultHotkeyShowWindows = "Ctrl + Alt + V";

    private string _hotkeyStartPause = DefaultHotkeyStartPause;
    private string _hotkeyStopSync = DefaultHotkeyStopSync;
    private string _hotkeyToggleBar = DefaultHotkeyToggleBar;
    private string _hotkeyShowWindows = DefaultHotkeyShowWindows;

    // 避开自定义区域（物理屏幕像素坐标）
    private int _avoidRegionLeft;
    private int _avoidRegionTop;
    private int _avoidRegionWidth;
    private int _avoidRegionHeight;

    // 自定义排列参数持久化
    private bool _customLayoutAdvanced;
    private bool _customLayoutFollowMasterMove;
    private int _customLayoutRows = 2;
    private bool _customLayoutAllowOverflowY;
    private bool _customLayoutAllowOverflowX;
    private int _customLayoutCols = 2;
    private int _customLayoutGapPx;
    private int _customLayoutGapYPx;
    private int _customLayoutStartX;
    private int _customLayoutStartY;
    private int _customLayoutWidth = 800;
    private int _customLayoutHeight = 600;

    public bool SyncKeyboard { get => _syncKeyboard; set => SetField(ref _syncKeyboard, value); }
    public bool SyncMouseClick { get => _syncMouseClick; set => SetField(ref _syncMouseClick, value); }
    public bool SyncMouseWheel { get => _syncMouseWheel; set => SetField(ref _syncMouseWheel, value); }
    public bool SyncMouseMove { get => _syncMouseMove; set => SetField(ref _syncMouseMove, value); }

    public bool EnableClickDelay { get => _enableClickDelay; set => SetField(ref _enableClickDelay, value); }
    public bool EnableLiveInputDelay { get => _enableLiveInputDelay; set => SetField(ref _enableLiveInputDelay, value); }

    public double InputDelayMinSec { get => _inputDelayMinSec; set => SetField(ref _inputDelayMinSec, Math.Clamp(value, 0, 30)); }
    public double InputDelayMaxSec { get => _inputDelayMaxSec; set => SetField(ref _inputDelayMaxSec, Math.Clamp(value, 0, 30)); }
    public double ClickDelayMinSec { get => _clickDelayMinSec; set => SetField(ref _clickDelayMinSec, Math.Clamp(value, 0, 60)); }
    public double ClickDelayMaxSec { get => _clickDelayMaxSec; set => SetField(ref _clickDelayMaxSec, Math.Clamp(value, 0, 60)); }
    public ClickDelayRule DelayRule { get => _delayRule; set => SetField(ref _delayRule, value); }

    public WindowSortOrder SortOrder { get => _sortOrder; set => SetField(ref _sortOrder, value); }
    public MasterWindowPosition MasterPosition { get => _masterPos; set => SetField(ref _masterPos, value); }
    public int MasterFixedIndex { get => _masterFixedIndex; set => SetField(ref _masterFixedIndex, Math.Max(1, value)); }
    public string AutoTileOnStart { get => _autoTileOnStart; set => SetField(ref _autoTileOnStart, value); }
    public bool ShowFloatingBar { get => _showFloatingBar; set => SetField(ref _showFloatingBar, value); }

    public string HotkeyStartPause { get => _hotkeyStartPause; set => SetField(ref _hotkeyStartPause, value ?? ""); }
    public string HotkeyStopSync { get => _hotkeyStopSync; set => SetField(ref _hotkeyStopSync, value ?? ""); }
    public string HotkeyToggleBar { get => _hotkeyToggleBar; set => SetField(ref _hotkeyToggleBar, value ?? ""); }
    public string HotkeyShowWindows { get => _hotkeyShowWindows; set => SetField(ref _hotkeyShowWindows, value ?? ""); }

    public int AvoidRegionLeft { get => _avoidRegionLeft; set => SetField(ref _avoidRegionLeft, value); }
    public int AvoidRegionTop { get => _avoidRegionTop; set => SetField(ref _avoidRegionTop, value); }
    public int AvoidRegionWidth { get => _avoidRegionWidth; set => SetField(ref _avoidRegionWidth, Math.Max(0, value)); }
    public int AvoidRegionHeight { get => _avoidRegionHeight; set => SetField(ref _avoidRegionHeight, Math.Max(0, value)); }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool HasAvoidRegion => _avoidRegionWidth >= 30 && _avoidRegionHeight >= 30;

    public bool CustomLayoutAdvanced { get => _customLayoutAdvanced; set => SetField(ref _customLayoutAdvanced, value); }
    public bool CustomLayoutFollowMasterMove { get => _customLayoutFollowMasterMove; set => SetField(ref _customLayoutFollowMasterMove, value); }
    public int CustomLayoutRows { get => _customLayoutRows; set => SetField(ref _customLayoutRows, value <= 0 ? 2 : value); }
    public bool CustomLayoutAllowOverflowY { get => _customLayoutAllowOverflowY; set => SetField(ref _customLayoutAllowOverflowY, value); }
    public bool CustomLayoutAllowOverflowX { get => _customLayoutAllowOverflowX; set => SetField(ref _customLayoutAllowOverflowX, value); }
    public int CustomLayoutCols { get => _customLayoutCols; set => SetField(ref _customLayoutCols, Math.Max(1, value)); }
    public int CustomLayoutGapPx { get => _customLayoutGapPx; set => SetField(ref _customLayoutGapPx, Math.Max(0, value)); }
    public int CustomLayoutGapYPx { get => _customLayoutGapYPx; set => SetField(ref _customLayoutGapYPx, Math.Max(0, value)); }
    public int CustomLayoutStartX { get => _customLayoutStartX; set => SetField(ref _customLayoutStartX, Math.Max(0, value)); }
    public int CustomLayoutStartY { get => _customLayoutStartY; set => SetField(ref _customLayoutStartY, Math.Max(0, value)); }
    public int CustomLayoutWidth { get => _customLayoutWidth; set => SetField(ref _customLayoutWidth, Math.Max(500, value)); }
    public int CustomLayoutHeight { get => _customLayoutHeight; set => SetField(ref _customLayoutHeight, Math.Max(200, value)); }

    // 批量输入记忆（不同文本按行号持久化，切换环境/关闭弹窗/重启同步器后仍记忆直到被覆盖或清空）
    public List<string> BatchDistinctTexts { get; set; } = new();
    public List<string> BatchDistinctTexts2 { get; set; } = new();
    public bool BatchDistinctSecondColEnabled { get; set; }
    public string BatchSameText { get; set; } = "";
    public string BatchRandomMin { get; set; } = "0.00022";
    public string BatchRandomMax { get; set; } = "0.00029";
    public int BatchActiveTab { get; set; }
    public bool BatchOverwrite { get; set; } = true;
    public bool BatchUseInputDelay { get; set; }
    public bool BatchAutoEnterAfter { get; set; }
    public bool BatchCustomDelimiterEnabled { get; set; }
    public string BatchCustomDelimiter { get; set; } = "----";
    // MoreLogin 对齐的「不同文本」多列动态表格与连接符配置（最多 24 列）
    public List<List<string>>? BatchDistinctColumns { get; set; }
    public List<BatchLinkSeparator>? BatchDistinctLinks { get; set; }
    public string BatchSplitSeparator { get; set; } = "tab";   // tab | space | comma | semicolon
    public string BatchSplitType { get; set; } = "Tab";        // Tab | Enter
    public int BatchSplitGroupCount { get; set; } = 1;         // 1 ~ 5

    // 批量打开网址记忆（上次输入网址、模式、打开方式、错峰间隔及常用快捷标签）
    public string BatchUrlLastText { get; set; } = "";
    public bool BatchUrlPerEnvMode { get; set; }
    public bool BatchUrlOpenInNewTab { get; set; } = true;
    public int BatchUrlIntervalMs { get; set; }
    public List<BatchUrlPreset>? BatchUrlPresets { get; set; }

    public bool MatchesAnyGlobalHotkey(bool ctrl, bool alt, bool shift, uint vk)
    {
        return (Services.HotkeyChord.TryParse(_hotkeyStartPause, out var c1) && c1.Matches(ctrl, alt, shift, vk))
            || (Services.HotkeyChord.TryParse(_hotkeyStopSync, out var c2) && c2.Matches(ctrl, alt, shift, vk))
            || (Services.HotkeyChord.TryParse(_hotkeyToggleBar, out var c3) && c3.Matches(ctrl, alt, shift, vk))
            || (Services.HotkeyChord.TryParse(_hotkeyShowWindows, out var c4) && c4.Matches(ctrl, alt, shift, vk));
    }

    // ==================== MoreLogin-aligned Win32 input backend ====================
    // When true, user input (mouse/wheel/keyboard/text/paste) is injected with Win32 window
    // messages (PostMessage/SendMessage: WM_MOUSEWHEEL / WM_MOUSEHWHEEL / WM_CHAR / WM_KEYDOWN...)
    // exactly like MoreLogin's zx-sync-sdk, instead of CDP Input.*. CDP remains only for
    // read-only layout metrics / DOM hit testing / tab management.
    private bool _enableWheelMerge = true;
    private int _wheelMergeTimeoutMs = 20;
    private bool _suppressCtrlCX = true;
    private bool _enableScrollCombination = true;
    private string _inputMode = SyncInputModes.Hybrid;
    private bool _enableWheelCalibration = false;
    private int _wheelCalibrationDelayMs = 180;
    private double _wheelCalibrationTolerancePx = 2.0;
    private string _displaySelectMode = DisplaySelectModes.Single;
    private List<string> _selectedDisplayIds = new();
    private string _mainDisplayId = "";
    private string _lastLayoutMethod = "";

    /// <summary>Input backend mode: "Cdp" (original MlioNix CDP-only), "Hybrid" (A + small B:
    /// main page/ordinary input via Win32 window messages; extension popup/side panel/Omnibox keep CDP),
    /// "Win32" (full MoreLogin-aligned Win32 window-message backend).</summary>
    public string InputMode { get => _inputMode; set => SetField(ref _inputMode, SyncInputModes.Normalize(value)); }

    /// <summary>Use MoreLogin-style Win32 window-message input injection (default on). Kept for
    /// backward compatibility with the previous build's settings.json; derived from InputMode.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool UseWin32Input
    {
        get => !string.Equals(_inputMode, SyncInputModes.Cdp, StringComparison.OrdinalIgnoreCase);
        set { if (!value) InputMode = SyncInputModes.Cdp; else if (string.Equals(_inputMode, SyncInputModes.Cdp, StringComparison.OrdinalIgnoreCase)) InputMode = SyncInputModes.Win32; }
    }
    /// <summary>True for the Hybrid mode (main page Win32, extension surfaces CDP).</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsHybridInput => string.Equals(_inputMode, SyncInputModes.Hybrid, StringComparison.OrdinalIgnoreCase);
    /// <summary>True for the full Win32 mode (all surfaces Win32).</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public bool IsFullWin32Input => string.Equals(_inputMode, SyncInputModes.Win32, StringComparison.OrdinalIgnoreCase);
    /// <summary>Enable post-wheel scroll-position calibration (180ms delay by default).</summary>
    public bool EnableWheelCalibration { get => _enableWheelCalibration; set => SetField(ref _enableWheelCalibration, value); }
    /// <summary>Delay before reading the master scroll snapshot and aligning slaves (ms).</summary>
    public int WheelCalibrationDelayMs { get => _wheelCalibrationDelayMs; set => SetField(ref _wheelCalibrationDelayMs, Math.Clamp(value, 30, 2000)); }
    /// <summary>Only align when the scroll position differs by more than this many CSS pixels.</summary>
    public double WheelCalibrationTolerancePx { get => _wheelCalibrationTolerancePx; set => SetField(ref _wheelCalibrationTolerancePx, Math.Clamp(value, 0.0, 200.0)); }
    /// <summary>Merge same-direction wheel events within the timeout (MoreLogin SCROLL_MERGE_TIMEOUT).</summary>
    public bool EnableWheelMerge { get => _enableWheelMerge; set => SetField(ref _enableWheelMerge, value); }
    /// <summary>Milliseconds without further wheel input before the merged event is flushed (MoreLogin: 20 ms).</summary>
    public int WheelMergeTimeoutMs { get => _wheelMergeTimeoutMs; set => SetField(ref _wheelMergeTimeoutMs, Math.Clamp(value, 1, 500)); }
    /// <summary>Do not forward Ctrl+C / Ctrl+X to slaves (MoreLogin: "ctrl + c 禁止分发").</summary>
    public bool SuppressCtrlCX { get => _suppressCtrlCX; set => SetField(ref _suppressCtrlCX, value); }
    /// <summary>MoreLogin scroll_combination: temporary transparent windows for serial scrolling.</summary>
    public bool EnableScrollCombination { get => _enableScrollCombination; set => SetField(ref _enableScrollCombination, value); }
    /// <summary>Display selection mode: "single" or "multiple".</summary>
    public string DisplaySelectMode { get => _displaySelectMode; set => SetField(ref _displaySelectMode, DisplaySelectModes.Normalize(value)); }
    /// <summary>Persisted list of selected display IDs (Win32 device names like \\.\DISPLAY1).</summary>
    public List<string> SelectedDisplayIds
    {
        get => _selectedDisplayIds;
        set => SetField(ref _selectedDisplayIds, value?.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct(StringComparer.OrdinalIgnoreCase).ToList() ?? new List<string>());
    }
    /// <summary>Optional preferred main display ID when tiling across multiple displays.</summary>
    public string MainDisplayId { get => _mainDisplayId; set => SetField(ref _mainDisplayId, value?.Trim() ?? ""); }
    /// <summary>Most recently executed layout method (Uniform/FullScreen/Cascade/MasterLeft/Custom/AvoidRegion).</summary>
    public string LastLayoutMethod { get => _lastLayoutMethod; set => SetField(ref _lastLayoutMethod, value?.Trim() ?? ""); }

    /// <summary>True when the Win32 backend should handle this surface. In Hybrid mode only the
    /// main web page (and full-tab extension views) use Win32; extension popup and side panel keep CDP.</summary>
    public bool IsWin32InputFor(Services.CdpSurfaceKind kind)
    {
        if (string.Equals(_inputMode, SyncInputModes.Win32, StringComparison.OrdinalIgnoreCase)) return true;
        if (string.Equals(_inputMode, SyncInputModes.Hybrid, StringComparison.OrdinalIgnoreCase))
            return kind == Services.CdpSurfaceKind.MainTab;
        return false;
    }
    public int SampleClickDelayMs()
    {
        if (!EnableClickDelay) return 0;
        int minMs = (int)Math.Round(Math.Min(ClickDelayMinSec, ClickDelayMaxSec) * 1000.0);
        int maxMs = (int)Math.Round(Math.Max(ClickDelayMinSec, ClickDelayMaxSec) * 1000.0);
        if (maxMs <= 0) return 0;
        return Random.Shared.Next(minMs, maxMs + 1);
    }

    public int SampleInputDelayMs()
    {
        int minMs = (int)Math.Round(Math.Min(InputDelayMinSec, InputDelayMaxSec) * 1000.0);
        int maxMs = (int)Math.Round(Math.Max(InputDelayMinSec, InputDelayMaxSec) * 1000.0);
        if (maxMs <= 0) return 10;
        return Random.Shared.Next(minMs, maxMs + 1);
    }

    private static string ConfigFilePath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MlioNixSync", "settings.json");

    public static SyncConfig LoadOrDefault()
    {
        try
        {
            if (File.Exists(ConfigFilePath))
            {
                string json = File.ReadAllText(ConfigFilePath);
                var loaded = JsonSerializer.Deserialize<SyncConfig>(json);
                if (loaded != null)
                {
                    loaded.BatchDistinctTexts ??= new();
                    loaded.BatchDistinctTexts2 ??= new();
                    loaded.BatchSameText ??= "";
                    loaded.BatchRandomMin ??= "0.00022";
                    loaded.BatchRandomMax ??= "0.00029";
                    loaded.BatchCustomDelimiter ??= "----";
                    loaded.DisplaySelectMode = DisplaySelectModes.Normalize(loaded.DisplaySelectMode);
                    loaded.SelectedDisplayIds ??= new();
                    loaded.MainDisplayId ??= "";
                    loaded.LastLayoutMethod ??= "";
                    try
                    {
                        using var doc = JsonDocument.Parse(json);
                        if (doc.RootElement.TryGetProperty("SelectedDisplayIds", out var sdi) && sdi.ValueKind == JsonValueKind.String)
                        {
                            var parsedIds = JsonSerializer.Deserialize<List<string>>(sdi.GetString() ?? "[]");
                            if (parsedIds != null) loaded.SelectedDisplayIds = parsedIds;
                        }
                    }
                    catch { }
                    return loaded;
                }
            }
        }
        catch { }
        return new SyncConfig();
    }

    public void SaveToDisk()
    {
        try
        {
            string? dir = Path.GetDirectoryName(ConfigFilePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string json = JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true });
            File.WriteAllText(ConfigFilePath, json);
        }
        catch { }
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    private bool SetField<T>(ref T field, T value, [CallerMemberName] string? name = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        return true;
    }
}

public sealed class BatchUrlPreset
{
    public string Name { get; set; } = "";
    public string Url { get; set; } = "";
}

public sealed class BatchLinkSeparator
{
    public const string Tab = "%_ML_TAB_%";
    public const string Enter = "%_ML_ENTER_%";

    public string Value { get; set; } = Tab;
    public double EnterDelay { get; set; } = 5.0;
}
