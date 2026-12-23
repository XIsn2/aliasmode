using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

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
    void OnDisplayModeChanged(string mode);
    void OnDisplaySelectionChanged(string mode, IReadOnlyList<string> rawSelectedIds);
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

    // 4-state floating pill visual machine:
    // - ExpandedOpaque:      一级简化框（不透明，Opacity 1.0，两行完整控制栏）
    // - ExpandedTranslucent: 一级简化框（半透明，Opacity 0.58，移出后保持一级待范围外点击收起）
    // - CompactOpaque:       二级简化框（不透明，Opacity 1.0，悬停后半段按钮区不展开）
    // - CompactTranslucent:  二级简化框（半透明，Opacity 0.58，范围外点击收起后的静默胶囊）
    private enum BarVisualState
    {
        ExpandedOpaque,
        ExpandedTranslucent,
        CompactOpaque,
        CompactTranslucent,
    }

    private static bool IsCompactState(BarVisualState state)
        => state is BarVisualState.CompactOpaque or BarVisualState.CompactTranslucent;

    private static bool IsOpaqueState(BarVisualState state)
        => state is BarVisualState.ExpandedOpaque or BarVisualState.CompactOpaque;

    private const double TranslucentOpacity = 0.58;
    private const double OpaqueOpacity = 1.0;
    private const double ExpandedCornerRadius = 14.0;
    private const double CompactCornerRadius = 21.0;
    private const double DefaultExpandedWidth = 460.0;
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
    private long _lastLayoutPopupClosedTick;
    private long _lastTabPopupClosedTick;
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
        Left = area.Left + Math.Max(40, (area.Width - 520) / 2);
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
                Services.UiMotion.PlayDialogEntrance(BarRoot, 185);
            }
            else
            {
                _hoverGuardTimer.Stop();
            }
        };
        Closed += (_, _) => _hoverGuardTimer.Stop();

        RefreshHotkeyTooltips();
        RefreshLayoutSelection();

        LayoutDisplaySelector.ModeChanged += (_, mode) => _owner.OnDisplayModeChanged(mode);
        LayoutDisplaySelector.SelectionChanged += (_, ev) =>
        {
            PopupLayout.StaysOpen = false;
            PopupLayout.IsOpen = false;
            _owner.OnDisplaySelectionChanged(ev.Mode, ev.RawSelectedIds);
        };
        LayoutDisplaySelector.DropDownStateChanged += (_, _) =>
        {
            if (!PopupLayout.IsOpen) return;
            if (LayoutDisplaySelector.IsAnyDropdownOpen)
            {
                PopupLayout.StaysOpen = true;
            }
            else
            {
                PopupLayout.StaysOpen = false;
                if (!IsCursorInsidePopup(PopupLayout))
                {
                    PopupLayout.IsOpen = false;
                }
            }
        };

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
            else if (e.PropertyName is nameof(Models.SyncConfig.AutoTileOnStart) or nameof(Models.SyncConfig.SelectedDisplayIds) or nameof(Models.SyncConfig.DisplaySelectMode))
            {
                Dispatcher.BeginInvoke(RefreshLayoutSelection);
            }
        };
    }

    private bool HasOpenPopup => PopupLayout.IsOpen || PopupTabs.IsOpen;

    private static bool IsCursorInsidePopup(System.Windows.Controls.Primitives.Popup popup)
    {
        try
        {
            if (!Win32.GetCursorPos(out var pt)) return false;
            if (popup.Child != null && PresentationSource.FromVisual(popup.Child) is HwndSource src && src.Handle != IntPtr.Zero)
            {
                if (Win32.GetWindowRect(src.Handle, out var rc))
                {
                    return pt.X >= rc.Left && pt.X <= rc.Right && pt.Y >= rc.Top && pt.Y <= rc.Bottom;
                }
            }
        }
        catch { }
        return false;
    }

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

        _expandedWidth = Math.Max(DefaultExpandedWidth, Math.Ceiling(Math.Max(row1W, row2W)) + 28.0);
        _expandedHeight = Math.Max(DefaultExpandedHeight, Math.Ceiling(Row1Panel.DesiredSize.Height + Row2Panel.DesiredSize.Height + 24.0));
        _compactWidth = Math.Clamp(Math.Ceiling(compactRow2W) + 34.0, 290.0, _expandedWidth - 20.0);

        OuterHost.MinWidth = _expandedWidth + 24.0;
        OuterHost.MinHeight = _expandedHeight + 24.0;
    }

    private void ApplyInstantDimensionsForCurrentState()
    {
        bool compact = IsCompactState(_visualState);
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

        BarRoot.Opacity = IsOpaqueState(_visualState) ? OpaqueOpacity : TranslucentOpacity;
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

    private bool IsPointInCompactFrontHalf(Win32.POINT screenPt)
    {
        if (!IsVisible || MainCard.ActualWidth < 10) return false;
        try
        {
            double splitX;
            if (Row2FirstDivider.IsVisible && Row2FirstDivider.ActualHeight > 0)
            {
                splitX = Row2FirstDivider.PointToScreen(new System.Windows.Point(0, 0)).X;
            }
            else
            {
                var tl = MainCard.PointToScreen(new System.Windows.Point(0, 0));
                var br = MainCard.PointToScreen(new System.Windows.Point(MainCard.ActualWidth, MainCard.ActualHeight));
                splitX = (tl.X + br.X) * 0.5;
            }
            return screenPt.X < splitX;
        }
        catch
        {
            return false;
        }
    }

    private bool IsCursorInCompactFrontHalf()
    {
        if (!Win32.GetCursorPos(out var pt)) return false;
        return IsPointInsideCard(pt) && IsPointInCompactFrontHalf(pt);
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
            if (IsOpaqueState(next) && !_hoverGuardTimer.IsEnabled)
                _hoverGuardTimer.Start();
            else if (!IsOpaqueState(next))
                _hoverGuardTimer.Stop();
            return;
        }

        BarVisualState prev = _visualState;
        _visualState = next;

        if (IsOpaqueState(next))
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

        bool prevCompact = IsCompactState(prev);
        bool nextCompact = IsCompactState(next);

        // Case A: Same geometry (ExpandedOpaque <-> ExpandedTranslucent, or CompactOpaque <-> CompactTranslucent)
        if (prevCompact == nextCompact)
        {
            double targetAlpha = IsOpaqueState(next) ? OpaqueOpacity : TranslucentOpacity;
            var alphaAnim = new DoubleAnimation(targetAlpha, TimeSpan.FromMilliseconds(85))
            {
                EasingFunction = EaseOut,
            };
            BarRoot.BeginAnimation(OpacityProperty, alphaAnim);
            return;
        }

        // Case B: Shrinking Expanded -> Compact (220ms smooth shrink into single-row stadium pill)
        if (nextCompact)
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
                if (IsCompactState(_visualState))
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

            double targetAlpha = IsOpaqueState(next) ? OpaqueOpacity : TranslucentOpacity;
            BarRoot.BeginAnimation(OpacityProperty, new DoubleAnimation(targetAlpha, TimeSpan.FromMilliseconds(120)) { EasingFunction = EaseOut });
            return;
        }

        // Case C: Expanding Compact -> Expanded (Smooth 200ms expand + fade to solid opaque 1.0)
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

            double targetAlpha = IsOpaqueState(next) ? OpaqueOpacity : TranslucentOpacity;
            BarRoot.BeginAnimation(OpacityProperty, new DoubleAnimation(targetAlpha, TimeSpan.FromMilliseconds(140)) { EasingFunction = EaseOut });
        }
    }

    private void ReconcileHoverState()
    {
        if (HasOpenPopup)
        {
            TransitionToState(BarVisualState.ExpandedOpaque);
            return;
        }
        if (IsCursorInsideCard())
        {
            if (IsCompactState(_visualState))
            {
                TransitionToState(IsCursorInCompactFrontHalf()
                    ? BarVisualState.ExpandedOpaque
                    : BarVisualState.CompactOpaque);
            }
            else
            {
                TransitionToState(BarVisualState.ExpandedOpaque);
            }
        }
        else if (_visualState == BarVisualState.ExpandedOpaque)
        {
            TransitionToState(BarVisualState.ExpandedTranslucent);
        }
        else if (_visualState == BarVisualState.CompactOpaque)
        {
            TransitionToState(BarVisualState.CompactTranslucent);
        }
    }

    private void MainCard_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (IsCompactState(_visualState))
        {
            TransitionToState(IsCursorInCompactFrontHalf()
                ? BarVisualState.ExpandedOpaque
                : BarVisualState.CompactOpaque);
        }
        else
        {
            TransitionToState(BarVisualState.ExpandedOpaque);
        }
    }

    private void MainCard_MouseMove(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (_isDragging || HasOpenPopup) return;
        if (IsCompactState(_visualState))
        {
            TransitionToState(IsCursorInCompactFrontHalf()
                ? BarVisualState.ExpandedOpaque
                : BarVisualState.CompactOpaque);
        }
    }

    private void MainCard_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (HasOpenPopup || _isDragging) return;
        if (_visualState == BarVisualState.ExpandedOpaque)
        {
            TransitionToState(BarVisualState.ExpandedTranslucent);
        }
        else if (_visualState == BarVisualState.CompactOpaque)
        {
            TransitionToState(BarVisualState.CompactTranslucent);
        }
    }

    private void Popup_Opened(object? sender, EventArgs e)
    {
        if (sender == PopupLayout)
        {
            RefreshDisplaySelector();
            RefreshLayoutSelection();
            Services.UiMotion.PlayPopupEntrance(PopupLayoutRoot, 165);
            Services.UiMotion.AnimateRotation(LayoutChevronRotate, 180, 170);
        }
        else if (sender == PopupTabs)
        {
            Services.UiMotion.PlayPopupEntrance(PopupTabsRoot, 165);
            Services.UiMotion.AnimateRotation(TabChevronRotate, 180, 170);
        }
        TransitionToState(BarVisualState.ExpandedOpaque);
    }

    private void Popup_Closed(object? sender, EventArgs e)
    {
        if (sender == PopupLayout)
        {
            _lastLayoutPopupClosedTick = Environment.TickCount64;
            PopupLayout.StaysOpen = false;
            LayoutDisplaySelector.CloseDropdowns();
            Services.UiMotion.AnimateRotation(LayoutChevronRotate, 0, 165);
        }
        else if (sender == PopupTabs)
        {
            _lastTabPopupClosedTick = Environment.TickCount64;
            Services.UiMotion.AnimateRotation(TabChevronRotate, 0, 165);
        }
        Dispatcher.BeginInvoke(ReconcileHoverState, DispatcherPriority.Background);
    }

    public void RefreshDisplaySelector()
    {
        var displays = DisplayService.GetAllDisplays();
        DisplayService.NormalizeAndPersistSelection(_owner.Config, displays, saveIfChanged: true);
        DisplaySectionPanel.Visibility = displays.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        LayoutDisplaySelector.BindState(displays, _owner.Config.DisplaySelectMode, _owner.Config.SelectedDisplayIds);
        BtnLayoutCascade.Visibility = _owner.Config.SelectedDisplayIds.Count > 1 ? Visibility.Collapsed : Visibility.Visible;
    }

    private static string CompactHotkeyText(string? raw)
        => string.IsNullOrWhiteSpace(raw) ? "未设置" : raw.Replace(" ", "");

    public void RefreshHotkeyTooltips()
    {
        string hkStart = CompactHotkeyText(_owner.Config.HotkeyStartPause);
        string hkStop = CompactHotkeyText(_owner.Config.HotkeyStopSync);
        string hkBar = CompactHotkeyText(_owner.Config.HotkeyToggleBar);
        string hkShow = CompactHotkeyText(_owner.Config.HotkeyShowWindows);

        DragHandle.ToolTip = $"按住拖动控制栏 ｜ 隐藏/显示控制栏 {hkBar}";
        TipBringFront.Content = $"显示窗口 {hkShow}";
        TipPauseResume.Content = _lastPaused ? $"恢复同步 {hkStart}" : $"暂停同步 {hkStart}";
        TipStopSync.Content = $"停止同步 {hkStop}";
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
        BtnLayoutCascade.Visibility = _owner.Config.SelectedDisplayIds.Count > 1 ? Visibility.Collapsed : Visibility.Visible;
    }

    public void RefreshStatus(int totalSyncedCount, bool isPaused)
    {
        _lastSyncedCount = totalSyncedCount;
        _lastPaused = isPaused;
        if (totalSyncedCount <= 0)
        {
            TxtSyncStatus.Text = "同步未启动";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#9CA3AF"));
            IconPauseBars.Visibility = Visibility.Collapsed;
            IconPlayTriangle.Visibility = Visibility.Visible;
        }
        else if (isPaused)
        {
            TxtSyncStatus.Text = $"已暂停同步 ({totalSyncedCount} 个环境)";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FBBF24"));
            IconPauseBars.Visibility = Visibility.Collapsed;
            IconPlayTriangle.Visibility = Visibility.Visible;
        }
        else
        {
            string delayBadge = _owner.Config.EnableClickDelay
                ? (_owner.Config.DelayRule == Models.ClickDelayRule.Serial ? " · 串行延迟" : " · 并行延迟")
                : "";
            TxtSyncStatus.Text = $"{totalSyncedCount} 个环境正在同步中{delayBadge}";
            TxtSyncStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#35E85A"));
            IconPauseBars.Visibility = Visibility.Visible;
            IconPlayTriangle.Visibility = Visibility.Collapsed;
        }
        RefreshHotkeyTooltips();

        if (_sizesInitialized)
        {
            MeasureTargetSizes();
            double targetW = IsCompactState(_visualState) ? _compactWidth : _expandedWidth;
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
        TransitionToState(IsCompactState(_visualState) ? BarVisualState.CompactOpaque : BarVisualState.ExpandedOpaque);
        try { DragMove(); } catch { }
        finally { _isDragging = false; }
        ReconcileHoverState();
    }

    private void BtnLayoutMenu_Click(object sender, RoutedEventArgs e)
    {
        if (!PopupLayout.IsOpen && Environment.TickCount64 - _lastLayoutPopupClosedTick < 250)
            return;
        PopupLayout.IsOpen = !PopupLayout.IsOpen;
    }

    private void BtnTabMenu_Click(object sender, RoutedEventArgs e)
    {
        if (!PopupTabs.IsOpen && Environment.TickCount64 - _lastTabPopupClosedTick < 250)
            return;
        PopupTabs.IsOpen = !PopupTabs.IsOpen;
    }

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
