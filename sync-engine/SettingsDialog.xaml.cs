using System.Globalization;
using System.Windows;
using System.Windows.Input;
using AliasModeSync.Models;

namespace AliasModeSync;

public partial class SettingsDialog : Window
{
    private readonly SyncConfig _config;

    public SettingsDialog(SyncConfig config)
    {
        InitializeComponent();
        _config = config;
        LoadFromConfig();
    }

    private void LoadFromConfig()
    {
        SwSyncKeyboard.IsChecked = _config.SyncKeyboard;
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
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void BtnCancel_Click(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
        Close();
    }

    private void BtnSave_Click(object sender, RoutedEventArgs e)
    {
        _config.SyncKeyboard = SwSyncKeyboard.IsChecked == true;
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

        DialogResult = true;
        Close();
    }
}
