using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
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
    void ApplyFullScreenTile();
    void ApplyAvoidRegionTile();
    void SelectAvoidRegionAndTile();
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

    // Exact MoreLogin 3-state visual targets (matched to 1.png, 2.png, 3.png):
    // State 1 (ExpandedOpaque):        full 2-row dark pill (#1D2129), Opacity 1.0, CornerRadius 14
    // State 2 (ExpandedTranslucent):   full 2-row dark pill, Opacity 0.58, CornerRadius 14
    // State 3 (CompactTranslucent):    compact single-row stadium pill, Opacity 0.58, CornerRadius 21
    private enum BarVisualState
    {
        ExpandedOpaque,
        ExpandedTranslucent,
        CompactTranslucent,
    }

    private const double TranslucentOpacity = 0.58;
    private const double OpaqueOpacity = 1.0;
    private const double ExpandedCornerRadius = 14.0;
    private const double CompactCornerRadius = 21.0;
    private const double DefaultExpandedWidth = 564.0;
    private const double DefaultExpandedHeight = 96.0;
    private const double CompactHeight = 42.0;

    private static readonly IEasingFunction EaseOut = new CubicEase { EasingMode = EasingMode.EaseOut };

    private readonly ISyncBarHost _owner;
    private readonly DispatcherTimer _hoverGuardTimer;

    private BarVisualState _visualState = BarVisualState.ExpandedTranslucent;
    private double _expandedWidth = DefaultExpandedWidth;
    private double _expandedHeight = DefaultExpandedHeight;
    private double _compactWidth = 330.0;
    private bool _sizesInitialized;
    private bool _isDragging;

    private int _lastSyncedCount = 2;
    private bool _lastPaused;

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

        BarRoot.Opacity = TranslucentOpacity;

        var area = LayoutEngine.GetPrimaryWorkingArea();
        Left = area.Left + Math.Max(40, (area.Width - 600) / 2);
        Top = area.Top + 10;

        // Lightweight safety net: if WS_EX_NOACTIVATE or fast pointer movement ever skips MouseLeave,
        // transition immediately from State 1 (opaque) -> State 2 (translucent) once cursor leaves MainCard.
        _hoverGuardTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(90) };
        _hoverGuardTimer.Tick += (_, _) => ReconcileHoverState();

        Loaded += (_, _) => InitializeBarDimensions();

        IsVisibleChanged += (_, _) =>
        {
            if (IsVisible)
            {
                if (_sizesInitialized)
                    ReconcileHoverState();
                else
                    Dispatcher.BeginInvoke(InitializeBarDimensions, DispatcherPriority.Loaded);
            }
            else
            {
                _hoverGuardTimer.Stop();
            }
        };
        Closed += (_, _) => _hoverGuardTimer.Stop();

        RefreshHotkeyTooltips();
        RefreshLayoutSelection();

        owner.Config.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName is nameof(Models.SyncConfig.EnableClickDelay) or nameof(Models.SyncConfig.DelayRule))
            {
                Dispatcher.BeginInvoke(() => RefreshStatus(_lastSyncedCount, _lastPaused));
            }
            else if (e.PropertyName is nameof(Models.SyncConfig.HotkeyStartPause)
                     or nameof(Models.SyncConfig.HotkeyStopSync)
                     or nameof(Models.SyncConfig.HotkeyToggleBar)
                     or nameof(Models.SyncConfig.HotkeyShowWindows))
            {
                Dispatcher.BeginInvoke(RefreshHotkeyTooltips);
            }
            else if (e.PropertyName is nameof(Models.SyncConfig.AutoTileOnStart))
            {
                Dispatcher.BeginInvoke(RefreshLayoutSelection);
            }
        };
    }

    private bool HasOpenPopup => PopupLayout.IsOpen || PopupTabs.IsOpen;

    private void InitializeBarDimensions()
    {
        MeasureTargetSizes();
        ApplyInstantDimensionsForCurrentState();
        _sizesInitialized = true;
        ReconcileHoverState();
    }

    private void MeasureTargetSizes()
    {
        var inf = new System.Windows.Size(double.PositiveInfinity, double.PositiveInfinity);
        Row1Panel.Measure(inf);
        Row2Panel.Measure(inf);

        double row1W = Row1Panel.DesiredSize.Width;
        double row2W = Row2Panel.DesiredSize.Width;

        // Compact pill hides BtnOpenSettings (~32 DIP) to match MoreLogin 3.png cleanly
        double settingsBtnW = BtnOpenSettings.Visibility == Visibility.Visible
            ? Math.Max(28.0, BtnOpenSettings.DesiredSize.Width)
            : 0.0;
        double compactRow2W = Math.Max(240.0, row2W - settingsBtnW);

        _expandedWidth = Math.Max(DefaultExpandedWidth, Math.Ceiling(Math.Max(row1W, row2W)) + 26.0);
        _expandedHeight = Math.Max(DefaultExpandedHeight, Math.Ceiling(Row1Panel.DesiredSize.Height + Row2Panel.DesiredSize.Height + 24.0));
        _compactWidth = Math.Clamp(Math.Ceiling(compactRow2W) + 34.0, 290.0, _expandedWidth - 20.0);

        OuterHost.MinWidth = _expandedWidth + 24.0;
        OuterHost.MinHeight = _expandedHeight + 24.0;
    }

    private void ApplyInstantDimensionsForCurrentState()
    {
        bool compact = _visualState == BarVisualState.CompactTranslucent;
        double targetW = compact ? _compactWidth : _expandedWidth;
        double targetH = compact ? CompactHeight : _expandedHeight;
        double targetR = compact ? CompactCornerRadius : ExpandedCornerRadius;

        MainCard.BeginAnimation(WidthProperty, null);
        MainCard.BeginAnimation(HeightProperty, null);
        ShadowBorder.BeginAnimation(WidthProperty, null);
        ShadowBorder.BeginAnimation(HeightProperty, null);
        Row1Container.BeginAnimation(MaxHeightProperty, null);
        Row1Container.BeginAnimation(OpacityProperty, null);
        RowDivider.BeginAnimation(OpacityProperty, null);
        BarRoot.BeginAnimation(OpacityProperty, null);

        MainCard.Width = targetW;
        MainCard.Height = targetH;
        ShadowBorder.Width = targetW;
        ShadowBorder.Height = targetH;
        MainCard.CornerRadius = new CornerRadius(targetR);
        ShadowBorder.CornerRadius = new CornerRadius(targetR);
        MainCard.Padding = compact ? new Thickness(14, 5, 14, 5) : new Thickness(10, 7, 10, 7);

        Row1Container.MaxHeight = compact ? 0 : 44;
        Row1Container.Opacity = compact ? 0 : 1;
        Row1Container.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        RowDivider.Opacity = compact ? 0 : 1;
        RowDivider.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        BtnOpenSettings.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;

        BarRoot.Opacity = _visualState == BarVisualState.ExpandedOpaque ? OpaqueOpacity : TranslucentOpacity;
    }

    /// <summary>
    /// Resets the floating bar back to expanded mode (State 1 if hovered, State 2 otherwise) whenever sync starts.
    /// </summary>
    public void ResetToExpandedState()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(ResetToExpandedState);
            return;
        }
        _visualState = IsCursorInsideCard() ? BarVisualState.ExpandedOpaque : BarVisualState.ExpandedTranslucent;
        if (_sizesInitialized)
        {
            MeasureTargetSizes();
            ApplyInstantDimensionsForCurrentState();
        }
        if (_visualState == BarVisualState.ExpandedOpaque && !_hoverGuardTimer.IsEnabled)
            _hoverGuardTimer.Start();
    }

    /// <summary>
    /// Called from GlobalInputSyncService's low-level mouse hook on any global left-click.
    /// If cursor is outside the expanded translucent bar (State 2) and no popup is open, smoothly shrinks into State 3 (3.png)!
    /// </summary>
    public void NotifyGlobalLeftClick(Win32.POINT screenPt)
    {
        Dispatcher.BeginInvoke(() =>
        {
            if (!IsVisible || !_sizesInitialized || _isDragging || HasOpenPopup)
                return;
            if (_visualState == BarVisualState.CompactTranslucent)
                return;
            if (!IsPointInsideCard(screenPt))
            {
                TransitionToState(BarVisualState.CompactTranslucent);
            }
        }, DispatcherPriority.Send);
    }

    private bool IsPointInsideCard(Win32.POINT screenPt)
    {
        if (!IsVisible || MainCard.ActualWidth < 10 || MainCard.ActualHeight < 10)
            return false;
        try
        {
            var tl = MainCard.PointToScreen(new System.Windows.Point(0, 0));
            var br = MainCard.PointToScreen(new System.Windows.Point(MainCard.ActualWidth, MainCard.ActualHeight));
            return screenPt.X >= tl.X && screenPt.X <= br.X &&
                   screenPt.Y >= tl.Y && screenPt.Y <= br.Y;
        }
        catch
        {
            return false;
        }
    }

    private bool IsCursorInsideCard()
    {
        if (!Win32.GetCursorPos(out var pt)) return false;
        return IsPointInsideCard(pt);
    }

    private void TransitionToState(BarVisualState next)
    {
        if (_visualState == next)
        {
            if (next == BarVisualState.ExpandedOpaque && !_hoverGuardTimer.IsEnabled)
                _hoverGuardTimer.Start();
            else if (next != BarVisualState.ExpandedOpaque)
                _hoverGuardTimer.Stop();
            return;
        }

        BarVisualState prev = _visualState;
        _visualState = next;

        if (next == BarVisualState.ExpandedOpaque)
        {
            if (!_hoverGuardTimer.IsEnabled) _hoverGuardTimer.Start();
        }
        else
        {
            _hoverGuardTimer.Stop();
        }

        if (!_sizesInitialized)
        {
            ApplyInstantDimensionsForCurrentState();
            return;
        }

        // Case A: State 1 <-> State 2 (same expanded geometry, crisp immediate opacity transition)
        if (prev != BarVisualState.CompactTranslucent && next != BarVisualState.CompactTranslucent)
        {
            double targetAlpha = next == BarVisualState.ExpandedOpaque ? OpaqueOpacity : TranslucentOpacity;
            var alphaAnim = new DoubleAnimation(targetAlpha, TimeSpan.FromMilliseconds(85))
            {
                EasingFunction = EaseOut,
            };
            BarRoot.BeginAnimation(OpacityProperty, alphaAnim);
            return;
        }

        // Case B: Shrinking State 2 (or 1) -> State 3 (Compact Translucent Capsule Pill, 220ms smooth shrink!)
        if (next == BarVisualState.CompactTranslucent)
        {
            var durSize = TimeSpan.FromMilliseconds(220);
            var durFade = TimeSpan.FromMilliseconds(120);

            double curW = MainCard.ActualWidth > 10 ? MainCard.ActualWidth : _expandedWidth;
            double curH = MainCard.ActualHeight > 10 ? MainCard.ActualHeight : _expandedHeight;

            BtnOpenSettings.Visibility = Visibility.Collapsed;
            MainCard.Padding = new Thickness(14, 5, 14, 5);
            MainCard.CornerRadius = new CornerRadius(CompactCornerRadius);
            ShadowBorder.CornerRadius = new CornerRadius(CompactCornerRadius);

            var row1Fade = new DoubleAnimation(0.0, durFade) { EasingFunction = EaseOut };
            var row1Collapse = new DoubleAnimation(Row1Container.ActualHeight > 0 ? Row1Container.ActualHeight : 40, 0.0, TimeSpan.FromMilliseconds(170))
            {
                EasingFunction = EaseOut,
            };
            row1Collapse.Completed += (_, _) =>
            {
                if (_visualState == BarVisualState.CompactTranslucent)
                {
                    Row1Container.Visibility = Visibility.Collapsed;
                    RowDivider.Visibility = Visibility.Collapsed;
                }
            };
            Row1Container.BeginAnimation(OpacityProperty, row1Fade);
            Row1Container.BeginAnimation(MaxHeightProperty, row1Collapse);
            RowDivider.BeginAnimation(OpacityProperty, new DoubleAnimation(0.0, TimeSpan.FromMilliseconds(95)) { EasingFunction = EaseOut });

            var animW = new DoubleAnimation(curW, _compactWidth, durSize) { EasingFunction = EaseOut };
            var animH = new DoubleAnimation(curH, CompactHeight, durSize) { EasingFunction = EaseOut };
            MainCard.BeginAnimation(WidthProperty, animW);
            MainCard.BeginAnimation(HeightProperty, animH);
            ShadowBorder.BeginAnimation(WidthProperty, animW);
            ShadowBorder.BeginAnimation(HeightProperty, animH);

            BarRoot.BeginAnimation(OpacityProperty, new DoubleAnimation(TranslucentOpacity, TimeSpan.FromMilliseconds(120)) { EasingFunction = EaseOut });
            return;
        }

        // Case C: Expanding State 3 -> State 1 (Smooth 200ms expand + fade to solid opaque 1.0!)
        {
            var durSize = TimeSpan.FromMilliseconds(200);
            double curW = MainCard.ActualWidth > 10 ? MainCard.ActualWidth : _compactWidth;
            double curH = MainCard.ActualHeight > 10 ? MainCard.ActualHeight : CompactHeight;

            Row1Container.Visibility = Visibility.Visible;
            RowDivider.Visibility = Visibility.Visible;
            BtnOpenSettings.Visibility = Visibility.Visible;
            MainCard.Padding = new Thickness(10, 7, 10, 7);
            MainCard.CornerRadius = new CornerRadius(ExpandedCornerRadius);
            ShadowBorder.CornerRadius = new CornerRadius(ExpandedCornerRadius);

            var animW = new DoubleAnimation(curW, _expandedWidth, durSize) { EasingFunction = EaseOut };
            var animH = new DoubleAnimation(curH, _expandedHeight, durSize) { EasingFunction = EaseOut };
            MainCard.BeginAnimation(WidthProperty, animW);
            MainCard.BeginAnimation(HeightProperty, animH);
            ShadowBorder.BeginAnimation(WidthProperty, animW);
            ShadowBorder.BeginAnimation(HeightProperty, animH);

            Row1Container.BeginAnimation(MaxHeightProperty, new DoubleAnimation(0.0, 44.0, durSize) { EasingFunction = EaseOut });
            Row1Container.BeginAnimation(OpacityProperty, new DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = EaseOut });
            RowDivider.BeginAnimation(OpacityProperty, new DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(160)) { EasingFunction = EaseOut });

            double targetAlpha = next == BarVisualState.ExpandedOpaque ? OpaqueOpacity : TranslucentOpacity;
            BarRoot.BeginAnimation(OpacityProperty, new DoubleAnimation(targetAlpha, TimeSpan.FromMilliseconds(140)) { EasingFunction = EaseOut });
        }
    }

    private void ReconcileHoverState()
    {
        if (HasOpenPopup || IsCursorInsideCard())
        {
            TransitionToState(BarVisualState.ExpandedOpaque);
        }
        else if (_visualState == BarVisualState.ExpandedOpaque)
        {
            TransitionToState(BarVisualState.ExpandedTranslucent);
        }
    }

    private void MainCard_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        TransitionToState(BarVisualState.ExpandedOpaque);
    }

    private void MainCard_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (!HasOpenPopup && !_isDragging && _visualState == BarVisualState.ExpandedOpaque)
        {
            TransitionToState(BarVisualState.ExpandedTranslucent);
        }
    }

    private void Popup_Opened(object? sender, EventArgs e)
    {
        if (sender == PopupLayout) RefreshLayoutSelection();
        TransitionToState(BarVisualState.ExpandedOpaque);
    }

    private void Popup_Closed(object? sender, EventArgs e)
    {
        Dispatcher.BeginInvoke(ReconcileHoverState, DispatcherPriority.Background);
    }

    public void RefreshHotkeyTooltips()
    {
        string hkStart = string.IsNullOrWhiteSpace(_owner.Config.HotkeyStartPause) ? "未设置" : _owner.Config.HotkeyStartPause;
        string hkStop = string.IsNullOrWhiteSpace(_owner.Config.HotkeyStopSync) ? "未设置" : _owner.Config.HotkeyStopSync;
        string hkBar = string.IsNullOrWhiteSpace(_owner.Config.HotkeyToggleBar) ? "未设置" : _owner.Config.HotkeyToggleBar;
        string hkShow = string.IsNullOrWhiteSpace(_owner.Config.HotkeyShowWindows) ? "未设置" : _owner.Config.HotkeyShowWindows;

        DragHandle.ToolTip = $"按住拖动控制栏 ｜ 隐藏/显示控制栏 {hkBar}";
        BtnBringFront.ToolTip = $"显示所有同步窗口（置前不被遮挡） {hkShow}";
        BtnPauseResume.ToolTip = $"暂停 / 恢复同步 {hkStart}";
        BtnStopSync.ToolTip = $"停止同步并返回环境选择面板 {hkStop}";
        RefreshAvoidRegionTooltip();
    }

    public void RefreshAvoidRegionTooltip()
    {
        if (_owner.Config.HasAvoidRegion)
        {
            BtnAvoidRegion.ToolTip = $"避开已选区域 ({_owner.Config.AvoidRegionWidth}×{_owner.Config.AvoidRegionHeight} px) 并最大化等比例铺满屏幕";
        }
        else
        {
            BtnAvoidRegion.ToolTip = "点击或点右侧剪刀图标框选需避开的屏幕区域，其余窗口自动避开并最大化等比例铺满";
        }
    }

    private static readonly SolidColorBrush ActiveItemBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EEF4FF"));
    private static readonly SolidColorBrush ActiveItemFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#2955E5"));
    private static readonly SolidColorBrush DefaultItemFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#181C24"));

    public void RefreshLayoutSelection()
    {
        string mode = (_owner.Config.AutoTileOnStart ?? "Uniform").Trim();
        void ApplyStyle(System.Windows.Controls.Button btn, System.Windows.Controls.TextBlock chk, bool selected)
        {
            btn.Background = selected ? ActiveItemBg : System.Windows.Media.Brushes.Transparent;
            btn.Foreground = selected ? ActiveItemFg : DefaultItemFg;
            btn.FontWeight = selected ? FontWeights.SemiBold : FontWeights.Normal;
            chk.Visibility = selected ? Visibility.Visible : Visibility.Collapsed;
        }

        ApplyStyle(BtnLayoutUniform, ChkLayoutUniform, mode.Equals("Uniform", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(mode));
        ApplyStyle(BtnLayoutFullScreen, ChkLayoutFullScreen, mode.Equals("FullScreen", StringComparison.OrdinalIgnoreCase));
        ApplyStyle(BtnLayoutCascade, ChkLayoutCascade, mode.Equals("Cascade", StringComparison.OrdinalIgnoreCase));
        ApplyStyle(BtnLayoutMasterLeft, ChkLayoutMasterLeft, mode.Equals("MasterLeft", StringComparison.OrdinalIgnoreCase));
        ApplyStyle(BtnLayoutCustom, ChkLayoutCustom, mode.Equals("Custom", StringComparison.OrdinalIgnoreCase));
        ApplyStyle(BtnAvoidRegion, ChkLayoutAvoidRegion, mode.Equals("AvoidRegion", StringComparison.OrdinalIgnoreCase));
    }

    public void RefreshStatus(int totalSyncedCount, bool isPaused)
    {
        _lastSyncedCount = totalSyncedCount;
        _lastPaused = isPaused;
        if (totalSyncedCount <= 0)
        {
            TxtSyncStatus.Text = "同步未启动";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#9CA3AF"));
            TxtPauseIcon.Text = "▶";
        }
        else if (isPaused)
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

        if (_sizesInitialized)
        {
            MeasureTargetSizes();
            double targetW = _visualState == BarVisualState.CompactTranslucent ? _compactWidth : _expandedWidth;
            MainCard.BeginAnimation(WidthProperty, null);
            ShadowBorder.BeginAnimation(WidthProperty, null);
            MainCard.Width = targetW;
            ShadowBorder.Width = targetW;
        }
    }

    private void DragHandle_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left && e.ButtonState == MouseButtonState.Pressed)
        {
            _isDragging = true;
            TransitionToState(BarVisualState.ExpandedOpaque);
            try { DragMove(); } catch { }
            finally { _isDragging = false; }
            ReconcileHoverState();
            e.Handled = true;
        }
    }

    private void BarSurface_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton != MouseButton.Left || e.ButtonState != MouseButtonState.Pressed)
            return;
        DependencyObject? dep = e.OriginalSource as DependencyObject;
        while (dep != null)
        {
            if (dep is System.Windows.Controls.Primitives.ButtonBase)
                return;
            dep = VisualTreeHelper.GetParent(dep);
        }
        _isDragging = true;
        TransitionToState(BarVisualState.ExpandedOpaque);
        try { DragMove(); } catch { }
        finally { _isDragging = false; }
        ReconcileHoverState();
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
    private void MenuTileFullScreen_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyFullScreenTile(); }
    private void MenuCascade_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyCascadeStack(); }
    private void MenuMasterLeft_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyMasterLeftTile(); }
    private void MenuCustomLayout_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.OpenCustomLayoutDialog(); }
    private void MenuAvoidRegion_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyAvoidRegionTile(); }
    private void MenuSelectAvoidRegion_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.SelectAvoidRegionAndTile(); }
    private void MenuUnifySize_Click(object sender, RoutedEventArgs e) { PopupLayout.IsOpen = false; _owner.ApplyUnifyWindowSize(); }

    // Tab Menu Actions
    private async void MenuUnifyTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.UnifyTabsToMasterAsync(); }
    private async void MenuCloseOtherTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseOtherTabsAsync(); }
    private async void MenuCloseCurrentTab_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseCurrentTabAsync(); }
    private async void MenuCloseBlankTabs_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.CloseBlankTabsAsync(); }
    private async void MenuBatchOpenUrl_Click(object sender, RoutedEventArgs e) { PopupTabs.IsOpen = false; await _owner.OpenBatchUrlDialogAsync(); }
}
