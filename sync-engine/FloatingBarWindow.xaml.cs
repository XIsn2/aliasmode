using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using AliasModeSync.Models;
using AliasModeSync.Native;
using AliasModeSync.Services;

namespace AliasModeSync;

public interface ISyncBarHost
{
    SyncConfig Config { get; }
    void OpenBatchInputDialog();
    void BringSyncedWindowsToFront();
    void PauseOrResumeSync();
    void OpenSettingsDialog();
    void StopSyncFromBar();
    void ApplyUniformTile();
    void ApplyCascadeStack();
    void ApplyMasterLeftTile();
    void OpenCustomLayoutDialog();
    void ApplyUnifyWindowSize();
    Task UnifyTabsToMasterAsync();
    Task CloseOtherTabsAsync();
    Task CloseCurrentTabAsync();
    Task CloseBlankTabsAsync();
    Task OpenBatchUrlDialogAsync();
}

public partial class FloatingBarWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_NOACTIVATE = 0x08000000L;

    private readonly ISyncBarHost _owner;

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            long ex = Win32.GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            Win32.SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(ex | WS_EX_NOACTIVATE));
        }
    }

    public FloatingBarWindow(ISyncBarHost owner)
    {
        InitializeComponent();
        _owner = owner;
        DataContext = owner.Config;

        var area = LayoutEngine.GetPrimaryWorkingArea();
        Left = area.Left + Math.Max(40, (area.Width - 520) / 2);
        Top = area.Top + 10;

        owner.Config.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName is nameof(Models.SyncConfig.EnableClickDelay) or nameof(Models.SyncConfig.DelayRule))
            {
                Dispatcher.BeginInvoke(() => RefreshStatus(_lastSyncedCount, _lastPaused));
            }
        };
    }

    private int _lastSyncedCount = 2;
    private bool _lastPaused;

    public void RefreshStatus(int totalSyncedCount, bool isPaused)
    {
        _lastSyncedCount = totalSyncedCount;
        _lastPaused = isPaused;
        if (totalSyncedCount <= 0)
        {
            TxtSyncStatus.Text = "同步未启动";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#9CA3AF"));
            TxtPauseIcon.Text = "▶";
            return;
        }
        if (isPaused)
        {
            TxtSyncStatus.Text = $"已暂停同步 ({totalSyncedCount} 个环境)";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FBBF24"));
            TxtPauseIcon.Text = "▶";
        }
        else
        {
            string delayBadge = _owner.Config.EnableClickDelay
                ? (_owner.Config.DelayRule == Models.ClickDelayRule.Serial ? " · 串行延迟" : " · 并行延迟")
                : "";
            TxtSyncStatus.Text = $"{totalSyncedCount} 个环境正在同步中{delayBadge}";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#22E568"));
            TxtPauseIcon.Text = "⏸";
        }
    }

    private void DragHandle_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void BtnLayoutMenu_Click(object sender, RoutedEventArgs e) => PopupLayout.IsOpen = !PopupLayout.IsOpen;
    private void BtnTabMenu_Click(object sender, RoutedEventArgs e) => PopupTabs.IsOpen = !PopupTabs.IsOpen;

    private void BtnBatchInput_Click(object sender, RoutedEventArgs e) => _owner.OpenBatchInputDialog();
    private void BtnBringFront_Click(object sender, RoutedEventArgs e) => _owner.BringSyncedWindowsToFront();
    private void BtnPauseResume_Click(object sender, RoutedEventArgs e) => _owner.PauseOrResumeSync();
    private void BtnOpenSettings_Click(object sender, RoutedEventArgs e) => _owner.OpenSettingsDialog();
    private void BtnStopSync_Click(object sender, RoutedEventArgs e) => _owner.StopSyncFromBar();

    // Layout Menu Actions
    private void MenuTileUniform_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyUniformTile(); }
    private void MenuCascade_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyCascadeStack(); }
    private void MenuMasterLeft_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyMasterLeftTile(); }
    private void MenuCustomLayout_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.OpenCustomLayoutDialog(); }
    private void MenuUnifySize_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyUnifyWindowSize(); }

    // Tab Menu Actions
    private async void MenuUnifyTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.UnifyTabsToMasterAsync(); }
    private async void MenuCloseOtherTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseOtherTabsAsync(); }
    private async void MenuCloseCurrentTab_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseCurrentTabAsync(); }
    private async void MenuCloseBlankTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseBlankTabsAsync(); }
    private async void MenuBatchOpenUrl_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.OpenBatchUrlDialogAsync(); }
}
