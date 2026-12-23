using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using MlioNixSync.Models;
using MlioNixSync.Services;
using WpfColor = System.Windows.Media.Color;
using WpfImage = System.Windows.Controls.Image;
using WpfTextBox = System.Windows.Controls.TextBox;

namespace MlioNixSync;

public partial class CustomLayoutDialog : Window
{
    public const int MinAdvancedWidthPx = 500;
    public const int MinAdvancedHeightPx = 200;

    private bool _initializing;

    public bool IsAdvancedMode { get; private set; }
    public bool FollowMasterMove { get; private set; }
    public int Rows { get; private set; } = 2;
    public bool AllowOverflowY { get; private set; }
    public bool AllowOverflowX { get; private set; }

    public int Cols { get; private set; } = 2;
    public int StartX { get; private set; }
    public int StartY { get; private set; }
    public int WinWidth { get; private set; } = 800;
    public int WinHeight { get; private set; } = 600;
    public int GapX { get; private set; }
    public int GapY { get; private set; }

    public string SelectedDisplayMode { get; private set; } = DisplaySelectModes.Single;
    public List<string> SelectedDisplayIds { get; private set; } = new();
    public bool HasScaleFactorMismatch { get; private set; }
    private List<DisplayInfo> _displays = new();

    /// <summary>Backward-compatible alias for horizontal gap.</summary>
    public int GapPx => GapX;

    public CustomLayoutDialog() : this(new SyncConfig())
    {
    }

    public CustomLayoutDialog(SyncConfig config)
    {
        InitializeComponent();
        _initializing = true;

        IsAdvancedMode = config.CustomLayoutAdvanced;
        FollowMasterMove = config.CustomLayoutFollowMasterMove;
        Rows = Math.Max(1, config.CustomLayoutRows);
        AllowOverflowY = config.CustomLayoutAllowOverflowY;
        AllowOverflowX = config.CustomLayoutAllowOverflowX;

        Cols = Math.Max(1, config.CustomLayoutCols);
        StartX = Math.Max(0, config.CustomLayoutStartX);
        StartY = Math.Max(0, config.CustomLayoutStartY);
        WinWidth = Math.Max(MinAdvancedWidthPx, config.CustomLayoutWidth);
        WinHeight = Math.Max(MinAdvancedHeightPx, config.CustomLayoutHeight);
        GapX = Math.Max(0, config.CustomLayoutGapPx);
        GapY = Math.Max(0, config.CustomLayoutGapYPx);

        TxtRows.Text = Rows.ToString();
        ChkAllowOverflowY.IsChecked = AllowOverflowY;
        ChkAllowOverflowX.IsChecked = AllowOverflowX;

        TxtCols.Text = Cols.ToString();
        TxtStartX.Text = StartX.ToString();
        TxtStartY.Text = StartY.ToString();
        TxtWinWidth.Text = WinWidth.ToString();
        TxtWinHeight.Text = WinHeight.ToString();
        TxtGapX.Text = GapX.ToString();
        TxtGapY.Text = GapY.ToString();

        ChkAdvanced.IsChecked = IsAdvancedMode;
        ChkFollowMasterMove.IsChecked = FollowMasterMove;
        ApplyPageVisibility();

        _displays = DisplayService.GetAllDisplays();
        DisplayService.NormalizeAndPersistSelection(config, _displays, saveIfChanged: true);
        SelectedDisplayMode = config.DisplaySelectMode;
        SelectedDisplayIds = config.SelectedDisplayIds.ToList();
        if (_displays.Count > 1)
        {
            DisplaySectionPanel.Visibility = Visibility.Visible;
            DialogDisplaySelector.BindState(_displays, SelectedDisplayMode, SelectedDisplayIds);
            Height = DialogDisplaySelector.IsScaleWarningVisible ? 768 : 696;
            DialogDisplaySelector.BannerVisibilityChanged += (_, _) =>
                Height = DialogDisplaySelector.IsScaleWarningVisible ? 768 : 696;
            DialogDisplaySelector.ModeChanged += (_, m) => SelectedDisplayMode = m;
            DialogDisplaySelector.SelectionChanged += (_, ev) =>
            {
                SelectedDisplayMode = ev.Mode;
                SelectedDisplayIds = DisplayService.ResolveSelectionChange(ev.RawSelectedIds, _displays, out bool mismatch);
                HasScaleFactorMismatch = mismatch;
            };
        }
        else
        {
            DisplaySectionPanel.Visibility = Visibility.Collapsed;
        }

        _initializing = false;
        Loaded += (_, _) =>
        {
            RenderDefaultPreview();
            Services.UiMotion.PlayDialogEntrance(DialogRoot, 180);
        };
        Closed += (_, _) => { if (WindowSizeInfoPopup != null) WindowSizeInfoPopup.IsOpen = false; };
    }

    private void WindowSizeInfoIcon_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (WindowSizeInfoPopup != null) WindowSizeInfoPopup.IsOpen = true;
    }

    private void WindowSizeInfoIcon_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (WindowSizeInfoPopup != null) WindowSizeInfoPopup.IsOpen = false;
    }

    private void GuidePreviewThumb_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        e.Handled = true;
        ShowGuideImageLightbox();
    }

    private void ShowGuideImageLightbox()
    {
        var area = LayoutEngine.GetPrimaryWorkingArea();
        var dpi = VisualTreeHelper.GetDpi(this);
        double dipLeft = area.Left / dpi.DpiScaleX;
        double dipTop = area.Top / dpi.DpiScaleY;
        double dipW = area.Width / dpi.DpiScaleX;
        double dipH = area.Height / dpi.DpiScaleY;

        double cardW = Math.Min(800, Math.Max(520, dipW - 80));
        double cardH = cardW * 0.5625 + 24;

        var scaleTransform = new ScaleTransform(0.84, 0.84);
        var card = new Border
        {
            Width = cardW,
            Height = cardH,
            CornerRadius = new CornerRadius(14),
            Background = System.Windows.Media.Brushes.White,
            Padding = new Thickness(12),
            HorizontalAlignment = System.Windows.HorizontalAlignment.Center,
            VerticalAlignment = System.Windows.VerticalAlignment.Center,
            RenderTransformOrigin = new System.Windows.Point(0.5, 0.5),
            RenderTransform = scaleTransform,
            Opacity = 0,
            Effect = new DropShadowEffect
            {
                BlurRadius = 28,
                ShadowDepth = 6,
                Opacity = 0.35,
                Color = WpfColor.FromRgb(15, 23, 42),
            },
        };

        var innerGrid = new Grid();
        var imgClip = new Border
        {
            CornerRadius = new CornerRadius(9),
            ClipToBounds = true,
            Child = new WpfImage
            {
                Source = new BitmapImage(new Uri("pack://application:,,,/Assets/drag-resize-guide.jpg")),
                Stretch = Stretch.Uniform,
            },
        };
        RenderOptions.SetBitmapScalingMode(imgClip, BitmapScalingMode.HighQuality);
        innerGrid.Children.Add(imgClip);

        var closeBtn = new System.Windows.Controls.Button
        {
            Style = TryFindResource("MlIconBtn") as Style,
            Content = "✕",
            FontSize = 14,
            HorizontalAlignment = System.Windows.HorizontalAlignment.Right,
            VerticalAlignment = System.Windows.VerticalAlignment.Top,
            Margin = new Thickness(0, 6, 6, 0),
        };
        innerGrid.Children.Add(closeBtn);
        card.Child = innerGrid;

        var backdrop = new Grid
        {
            Background = new SolidColorBrush(WpfColor.FromArgb(145, 15, 23, 42)),
            Opacity = 0,
        };
        backdrop.Children.Add(card);

        var overlay = new Window
        {
            Left = dipLeft,
            Top = dipTop,
            Width = dipW,
            Height = dipH,
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = System.Windows.Media.Brushes.Transparent,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            Topmost = true,
            Owner = this,
            Content = backdrop,
        };

        bool closing = false;
        void CloseAnimated()
        {
            if (closing) return;
            closing = true;
            var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
            var fadeBg = new DoubleAnimation(0, TimeSpan.FromMilliseconds(150)) { EasingFunction = ease };
            var fadeCard = new DoubleAnimation(0, TimeSpan.FromMilliseconds(150)) { EasingFunction = ease };
            var shrink = new DoubleAnimation(0.86, TimeSpan.FromMilliseconds(150)) { EasingFunction = ease };
            fadeBg.Completed += (_, _) => overlay.Close();
            backdrop.BeginAnimation(OpacityProperty, fadeBg);
            card.BeginAnimation(OpacityProperty, fadeCard);
            scaleTransform.BeginAnimation(ScaleTransform.ScaleXProperty, shrink);
            scaleTransform.BeginAnimation(ScaleTransform.ScaleYProperty, shrink);
        }

        card.MouseLeftButtonDown += (_, ev) => ev.Handled = true;
        backdrop.MouseLeftButtonDown += (_, _) => CloseAnimated();
        closeBtn.Click += (_, _) => CloseAnimated();
        overlay.KeyDown += (_, ev) =>
        {
            if (ev.Key == Key.Escape)
            {
                ev.Handled = true;
                CloseAnimated();
            }
        };
        overlay.Loaded += (_, _) =>
        {
            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            backdrop.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
            card.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(220)) { EasingFunction = ease });
            scaleTransform.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(220)) { EasingFunction = ease });
            scaleTransform.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(220)) { EasingFunction = ease });
        };

        overlay.ShowDialog();
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void ChkAdvanced_Changed(object sender, RoutedEventArgs e)
    {
        if (_initializing) return;
        if (WindowSizeInfoPopup != null) WindowSizeInfoPopup.IsOpen = false;
        IsAdvancedMode = ChkAdvanced.IsChecked == true;
        ApplyPageVisibility();
        if (!IsAdvancedMode) RenderDefaultPreview();
    }

    private void ApplyPageVisibility()
    {
        PanelDefault.Visibility = IsAdvancedMode ? Visibility.Collapsed : Visibility.Visible;
        PanelAdvanced.Visibility = IsAdvancedMode ? Visibility.Visible : Visibility.Collapsed;
    }

    private void DefaultField_Changed(object sender, TextChangedEventArgs e)
    {
        if (!_initializing) RenderDefaultPreview();
    }

    private void DefaultOption_Changed(object sender, RoutedEventArgs e)
    {
        if (!_initializing) RenderDefaultPreview();
    }

    private void TxtRows_LostFocus(object sender, RoutedEventArgs e)
    {
        int rows = ParseIntOrDefault(TxtRows.Text, 2);
        if (rows < 1) rows = 1;
        TxtRows.Text = rows.ToString();
    }

    private void TxtCols_LostFocus(object sender, RoutedEventArgs e)
    {
        int cols = ParseIntOrDefault(TxtCols.Text, 2);
        if (cols < 1) cols = 1;
        TxtCols.Text = cols.ToString();
    }

    private void TxtStartCoord_LostFocus(object sender, RoutedEventArgs e)
    {
        if (sender is WpfTextBox tb)
            tb.Text = Math.Max(0, ParseIntOrDefault(tb.Text, 0)).ToString();
    }

    private void TxtWinWidth_LostFocus(object sender, RoutedEventArgs e)
    {
        int w = ParseIntOrDefault(TxtWinWidth.Text, MinAdvancedWidthPx);
        if (w < MinAdvancedWidthPx) w = MinAdvancedWidthPx;
        TxtWinWidth.Text = w.ToString();
    }

    private void TxtWinHeight_LostFocus(object sender, RoutedEventArgs e)
    {
        int h = ParseIntOrDefault(TxtWinHeight.Text, MinAdvancedHeightPx);
        if (h < MinAdvancedHeightPx) h = MinAdvancedHeightPx;
        TxtWinHeight.Text = h.ToString();
    }

    private void TxtGap_LostFocus(object sender, RoutedEventArgs e)
    {
        if (sender is WpfTextBox tb)
            tb.Text = Math.Clamp(ParseIntOrDefault(tb.Text, 0), 0, 500).ToString();
    }

    private void RenderDefaultPreview()
    {
        if (PreviewCanvas == null) return;
        PreviewCanvas.Children.Clear();

        double canvasW = PreviewCanvas.ActualWidth > 10 ? PreviewCanvas.ActualWidth : 208;
        double canvasH = PreviewCanvas.ActualHeight > 10 ? PreviewCanvas.ActualHeight : 112;

        int rows = Math.Clamp(ParseIntOrDefault(TxtRows.Text, 2), 1, 5);
        int cols = Math.Clamp(rows + 1, 2, 4);
        bool overX = ChkAllowOverflowX.IsChecked == true;
        bool overY = ChkAllowOverflowY.IsChecked == true;

        // Subtle 14% overlap when constrained so stacked windows look airy rather than heavily piled.
        double cellW = cols <= 1 ? canvasW * 0.65 : canvasW / (1.0 + (cols - 1) * 0.86);
        double cellH = rows <= 1 ? canvasH * 0.72 : canvasH / (1.0 + (rows - 1) * 0.86);
        double stepX = cols <= 1 ? 0 : (overX ? cellW - 2 : (canvasW - cellW) / (cols - 1));
        double stepY = rows <= 1 ? 0 : (overY ? cellH - 2 : (canvasH - cellH) / (rows - 1));

        var slaveFill = new SolidColorBrush(WpfColor.FromArgb(68, 165, 192, 255));
        var slaveStroke = new SolidColorBrush(WpfColor.FromArgb(130, 132, 164, 242));
        var masterFill = new SolidColorBrush(WpfColor.FromArgb(156, 102, 136, 255));
        var masterStroke = new SolidColorBrush(WpfColor.FromRgb(48, 72, 138));

        for (int r = rows - 1; r >= 0; r--)
        {
            for (int c = cols - 1; c >= 0; c--)
            {
                bool isMaster = r == 0 && c == 0;
                var box = new Border
                {
                    Width = cellW,
                    Height = cellH,
                    CornerRadius = new CornerRadius(5),
                    Background = isMaster ? masterFill : slaveFill,
                    BorderBrush = isMaster ? masterStroke : slaveStroke,
                    BorderThickness = new Thickness(isMaster ? 1.2 : 0.9),
                };
                Canvas.SetLeft(box, c * stepX);
                Canvas.SetTop(box, r * stepY);
                PreviewCanvas.Children.Add(box);
            }
        }
    }

    private void BtnCancel_Click(object sender, RoutedEventArgs e)
    {
        Services.UiMotion.PlayDialogExit(DialogRoot, () =>
        {
            try { DialogResult = false; } catch { }
            Close();
        }, 130);
    }

    private void BtnApply_Click(object sender, RoutedEventArgs e)
    {
        IsAdvancedMode = ChkAdvanced.IsChecked == true;
        FollowMasterMove = ChkFollowMasterMove.IsChecked == true;

        Rows = Math.Max(1, ParseIntOrDefault(TxtRows.Text, 2));
        AllowOverflowY = ChkAllowOverflowY.IsChecked == true;
        AllowOverflowX = ChkAllowOverflowX.IsChecked == true;
        TxtRows.Text = Rows.ToString();

        Cols = Math.Max(1, ParseIntOrDefault(TxtCols.Text, 2));
        StartX = Math.Max(0, ParseIntOrDefault(TxtStartX.Text, 0));
        StartY = Math.Max(0, ParseIntOrDefault(TxtStartY.Text, 0));
        WinWidth = Math.Max(MinAdvancedWidthPx, ParseIntOrDefault(TxtWinWidth.Text, MinAdvancedWidthPx));
        WinHeight = Math.Max(MinAdvancedHeightPx, ParseIntOrDefault(TxtWinHeight.Text, MinAdvancedHeightPx));
        GapX = Math.Clamp(ParseIntOrDefault(TxtGapX.Text, 0), 0, 500);
        GapY = Math.Clamp(ParseIntOrDefault(TxtGapY.Text, 0), 0, 500);

        TxtCols.Text = Cols.ToString();
        TxtStartX.Text = StartX.ToString();
        TxtStartY.Text = StartY.ToString();
        TxtWinWidth.Text = WinWidth.ToString();
        TxtWinHeight.Text = WinHeight.ToString();
        TxtGapX.Text = GapX.ToString();
        TxtGapY.Text = GapY.ToString();

        if (_displays.Count > 1)
        {
            SelectedDisplayMode = DialogDisplaySelector.Mode;
            SelectedDisplayIds = DisplayService.ResolveSelectionChange(
                DialogDisplaySelector.SelectedDisplayIds,
                _displays,
                out bool mismatch);
            HasScaleFactorMismatch = mismatch;
        }

        DialogResult = true;
        Close();
    }

    private static int ParseIntOrDefault(string? raw, int fallback)
        => int.TryParse(raw?.Trim(), out int val) ? val : fallback;
}
