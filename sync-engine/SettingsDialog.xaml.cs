using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using MlioNixSync.Models;
using MlioNixSync.Services;

namespace MlioNixSync;

public partial class SettingsDialog : Window
{
    private readonly SyncConfig _config;
    private readonly Dictionary<string, string> _draftHotkeys = new(StringComparer.Ordinal);
    private string? _recordingSlot;

    private static readonly SolidColorBrush BrushIdleBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#D4D9E2"));
    private static readonly SolidColorBrush BrushIdleBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FFFFFF"));
    private static readonly SolidColorBrush BrushActiveBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
    private static readonly SolidColorBrush BrushActiveBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EFF4FF"));
    private static readonly SolidColorBrush BrushTextBlue = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
    private static readonly SolidColorBrush BrushTextMuted = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#8F959E"));
    private static readonly SolidColorBrush BrushTextWarn = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#DC2626"));

    public SettingsDialog(SyncConfig config)
    {
        InitializeComponent();
        Loaded += (_, _) => Services.UiMotion.PlayDialogEntrance(DialogRoot, 180);
        _config = config;
        LoadFromConfig();
    }

    private void LoadFromConfig()
    {
        SwSyncKeyboard.IsChecked = _config.SyncKeyboard;
        RbInputCdp.IsChecked = _config.InputMode == SyncInputModes.Cdp;
        RbInputHybrid.IsChecked = _config.InputMode == SyncInputModes.Hybrid;
        RbInputWin32.IsChecked = _config.InputMode == SyncInputModes.Win32;
        ChkWheelCalibration.IsChecked = _config.EnableWheelCalibration;
        TxtWheelCalibDelay.Text = _config.WheelCalibrationDelayMs.ToString(CultureInfo.InvariantCulture);
        TxtWheelCalibTol.Text = _config.WheelCalibrationTolerancePx.ToString("0.##", CultureInfo.InvariantCulture);
        ChkMouseClick.IsChecked = _config.SyncMouseClick;
        ChkMouseWheel.IsChecked = _config.SyncMouseWheel;
        ChkMouseMove.IsChecked = _config.SyncMouseMove;

        TxtInputMin.Text = _config.InputDelayMinSec.ToString("0.##", CultureInfo.InvariantCulture);
        TxtInputMax.Text = _config.InputDelayMaxSec.ToString("0.##", CultureInfo.InvariantCulture);
        ChkLiveInputDelay.IsChecked = _config.EnableLiveInputDelay;

        TxtClickMin.Text = _config.ClickDelayMinSec.ToString("0.##", CultureInfo.InvariantCulture);
        TxtClickMax.Text = _config.ClickDelayMaxSec.ToString("0.##", CultureInfo.InvariantCulture);

        RbRuleParallel.IsChecked = _config.DelayRule == ClickDelayRule.Parallel;
        RbRuleSerial.IsChecked = _config.DelayRule == ClickDelayRule.Serial;

        RbSortLaunch.IsChecked = _config.SortOrder == WindowSortOrder.ByLaunchOrder;
        RbSortDesc.IsChecked = _config.SortOrder == WindowSortOrder.BySerialDesc;
        RbSortAsc.IsChecked = _config.SortOrder == WindowSortOrder.BySerialAsc;
        RbSortRandom.IsChecked = _config.SortOrder == WindowSortOrder.Random;

        RbMasterFirst.IsChecked = _config.MasterPosition == MasterWindowPosition.AlwaysFirst;
        RbMasterFollow.IsChecked = _config.MasterPosition == MasterWindowPosition.FollowSortOrder;
        RbMasterFixed.IsChecked = _config.MasterPosition == MasterWindowPosition.FixedIndex;
        TxtMasterFixedIdx.Text = _config.MasterFixedIndex.ToString(CultureInfo.InvariantCulture);

        _draftHotkeys["StartPause"] = _config.HotkeyStartPause;
        _draftHotkeys["StopSync"] = _config.HotkeyStopSync;
        _draftHotkeys["ToggleBar"] = _config.HotkeyToggleBar;
        _draftHotkeys["ShowWindows"] = _config.HotkeyShowWindows;
        RefreshHotkeyBoxes();
    }

    private (Border Box, TextBlock Text) GetHotkeyControls(string slot) => slot switch
    {
        "StartPause" => (BoxHkStartPause, TxtHkStartPause),
        "StopSync" => (BoxHkStopSync, TxtHkStopSync),
        "ToggleBar" => (BoxHkToggleBar, TxtHkToggleBar),
        _ => (BoxHkShowWindows, TxtHkShowWindows),
    };

    private void RefreshHotkeyBoxes()
    {
        foreach (string slot in new[] { "StartPause", "StopSync", "ToggleBar", "ShowWindows" })
        {
            var (box, txt) = GetHotkeyControls(slot);
            bool recording = string.Equals(_recordingSlot, slot, StringComparison.Ordinal);
            if (recording)
            {
                box.BorderBrush = BrushActiveBorder;
                box.BorderThickness = new Thickness(1.5);
                box.Background = BrushActiveBg;
                txt.Text = "请按下新快捷键…";
                txt.Foreground = BrushTextBlue;
            }
            else
            {
                box.BorderBrush = BrushIdleBorder;
                box.BorderThickness = new Thickness(1);
                box.Background = BrushIdleBg;
                string val = _draftHotkeys.TryGetValue(slot, out string? v) ? v : "";
                if (string.IsNullOrWhiteSpace(val))
                {
                    txt.Text = "未设置";
                    txt.Foreground = BrushTextMuted;
                }
                else
                {
                    txt.Text = val;
                    txt.Foreground = BrushTextBlue;
                }
            }
        }
    }

    private void HotkeyBox_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (sender is Border border && border.Tag is string slot)
        {
            _recordingSlot = slot;
            Keyboard.ClearFocus();
            Focus();
            TxtHotkeyHint.Text = "正在录制：请直接按下新的组合键（或 F1-F12）；按 Backspace 清空，Esc 取消。";
            TxtHotkeyHint.Foreground = BrushTextBlue;
            RefreshHotkeyBoxes();
            e.Handled = true;
        }
    }

    private void Window_PreviewMouseDown(object sender, MouseButtonEventArgs e)
    {
        if (_recordingSlot == null) return;
        // If user clicked outside all hotkey boxes, cancel recording gracefully
        DependencyObject? cur = e.OriginalSource as DependencyObject;
        while (cur != null)
        {
            if (cur == BoxHkStartPause || cur == BoxHkStopSync || cur == BoxHkToggleBar || cur == BoxHkShowWindows)
                return;
            cur = VisualTreeHelper.GetParent(cur);
        }
        CancelRecording();
    }

    private void Window_PreviewKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (_recordingSlot == null) return;

        Key key = e.Key == Key.System ? e.SystemKey : e.Key;
        ModifierKeys mods = Keyboard.Modifiers;

        if (key == Key.Escape)
        {
            CancelRecording();
            e.Handled = true;
            return;
        }

        if ((key == Key.Back || key == Key.Delete) && mods == ModifierKeys.None)
        {
            _draftHotkeys[_recordingSlot] = "";
            _recordingSlot = null;
            TxtHotkeyHint.Text = "已清除该快捷键（点击「保存」后生效）。";
            TxtHotkeyHint.Foreground = BrushTextMuted;
            RefreshHotkeyBoxes();
            e.Handled = true;
            return;
        }

        // Ignore pure modifier presses until a primary key is pressed
        if (key is Key.LeftCtrl or Key.RightCtrl or Key.LeftAlt or Key.RightAlt
            or Key.LeftShift or Key.RightShift or Key.LWin or Key.RWin)
        {
            e.Handled = true;
            return;
        }

        if (!HotkeyChord.TryFromWpfKey(key, mods, out HotkeyChord chord))
        {
            TxtHotkeyHint.Text = "普通字母/数字键需搭配 Ctrl、Alt 或 Shift（功能键 F1-F12 可单独使用）。";
            TxtHotkeyHint.Foreground = BrushTextWarn;
            e.Handled = true;
            return;
        }

        string formatted = chord.ToDisplayString();

        // Check duplicate against other slots
        foreach (var kv in _draftHotkeys)
        {
            if (!string.Equals(kv.Key, _recordingSlot, StringComparison.Ordinal)
                && string.Equals(kv.Value, formatted, StringComparison.OrdinalIgnoreCase))
            {
                TxtHotkeyHint.Text = $"快捷键「{formatted}」已被其他功能占用，请更换其他组合键。";
                TxtHotkeyHint.Foreground = BrushTextWarn;
                e.Handled = true;
                return;
            }
        }

        _draftHotkeys[_recordingSlot] = formatted;
        _recordingSlot = null;
        TxtHotkeyHint.Text = $"已录入「{formatted}」，点击右下角「保存」后立即生效。";
        TxtHotkeyHint.Foreground = BrushTextBlue;
        RefreshHotkeyBoxes();
        e.Handled = true;
    }

    private void CancelRecording()
    {
        _recordingSlot = null;
        TxtHotkeyHint.Text = "支持组合键（如 Ctrl+Shift+S、Alt+Q）或功能键（F1-F12）；录制时按 Backspace 清空，Esc 取消。";
        TxtHotkeyHint.Foreground = BrushTextMuted;
        RefreshHotkeyBoxes();
    }

    private void BtnResetHotkeys_Click(object sender, RoutedEventArgs e)
    {
        _recordingSlot = null;
        _draftHotkeys["StartPause"] = SyncConfig.DefaultHotkeyStartPause;
        _draftHotkeys["StopSync"] = SyncConfig.DefaultHotkeyStopSync;
        _draftHotkeys["ToggleBar"] = SyncConfig.DefaultHotkeyToggleBar;
        _draftHotkeys["ShowWindows"] = SyncConfig.DefaultHotkeyShowWindows;
        TxtHotkeyHint.Text = "已恢复默认快捷键，点击「保存」生效。";
        TxtHotkeyHint.Foreground = BrushTextBlue;
        RefreshHotkeyBoxes();
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton != MouseButton.Left || e.ButtonState != MouseButtonState.Pressed)
            return;
        DependencyObject? dep = e.OriginalSource as DependencyObject;
        while (dep != null)
        {
            if (dep is System.Windows.Controls.Primitives.ButtonBase) return;
            dep = VisualTreeHelper.GetParent(dep);
        }
        try { DragMove(); } catch { }
    }

    private void BtnCancel_Click(object sender, RoutedEventArgs e)
    {
        Services.UiMotion.PlayDialogExit(DialogRoot, () =>
        {
            try { DialogResult = false; } catch { }
            Close();
        }, 130);
    }

    private void BtnSave_Click(object sender, RoutedEventArgs e)
    {
        _config.SyncKeyboard = SwSyncKeyboard.IsChecked == true;
        _config.InputMode = RbInputCdp.IsChecked == true ? SyncInputModes.Cdp : (RbInputWin32.IsChecked == true ? SyncInputModes.Win32 : SyncInputModes.Hybrid);
        _config.EnableWheelCalibration = ChkWheelCalibration.IsChecked == true;
        if (int.TryParse(TxtWheelCalibDelay.Text, out int wcDelay)) _config.WheelCalibrationDelayMs = wcDelay;
        if (double.TryParse(TxtWheelCalibTol.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out double wcTol)) _config.WheelCalibrationTolerancePx = wcTol;
        _config.SyncMouseClick = ChkMouseClick.IsChecked == true;
        _config.SyncMouseWheel = ChkMouseWheel.IsChecked == true;
        _config.SyncMouseMove = ChkMouseMove.IsChecked == true;
        _config.EnableLiveInputDelay = ChkLiveInputDelay.IsChecked == true;

        if (double.TryParse(TxtInputMin.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out double iMin))
            _config.InputDelayMinSec = iMin;
        if (double.TryParse(TxtInputMax.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out double iMax))
            _config.InputDelayMaxSec = iMax;

        if (double.TryParse(TxtClickMin.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out double cMin))
            _config.ClickDelayMinSec = cMin;
        if (double.TryParse(TxtClickMax.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out double cMax))
            _config.ClickDelayMaxSec = cMax;

        _config.DelayRule = RbRuleParallel.IsChecked == true ? ClickDelayRule.Parallel : ClickDelayRule.Serial;

        if (RbSortLaunch.IsChecked == true) _config.SortOrder = WindowSortOrder.ByLaunchOrder;
        else if (RbSortDesc.IsChecked == true) _config.SortOrder = WindowSortOrder.BySerialDesc;
        else if (RbSortRandom.IsChecked == true) _config.SortOrder = WindowSortOrder.Random;
        else _config.SortOrder = WindowSortOrder.BySerialAsc;

        if (RbMasterFollow.IsChecked == true) _config.MasterPosition = MasterWindowPosition.FollowSortOrder;
        else if (RbMasterFixed.IsChecked == true) _config.MasterPosition = MasterWindowPosition.FixedIndex;
        else _config.MasterPosition = MasterWindowPosition.AlwaysFirst;

        if (int.TryParse(TxtMasterFixedIdx.Text, out int fixedIdx))
            _config.MasterFixedIndex = Math.Max(1, fixedIdx);

        _config.HotkeyStartPause = _draftHotkeys.GetValueOrDefault("StartPause", "");
        _config.HotkeyStopSync = _draftHotkeys.GetValueOrDefault("StopSync", "");
        _config.HotkeyToggleBar = _draftHotkeys.GetValueOrDefault("ToggleBar", "");
        _config.HotkeyShowWindows = _draftHotkeys.GetValueOrDefault("ShowWindows", "");

        DialogResult = true;
        Close();
    }
}
