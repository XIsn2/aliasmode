using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace AliasModeSync;

/// <summary>
/// Screenshot-style full-screen overlay that lets the user drag-select an exclusion rectangle
/// on the primary display. Outputs physical screen pixel coordinates for LayoutEngine.TileAvoidingRegion.
/// </summary>
public partial class RegionSelectorWindow : Window
{
    private readonly System.Drawing.Rectangle _screenPhysBounds;
    private readonly System.Drawing.Rectangle? _existingPhysRect;
    private double _dpiScaleX = 1.0;
    private double _dpiScaleY = 1.0;
    private bool _isDragging;
    private System.Windows.Point _startDip;

    public System.Drawing.Rectangle SelectedPhysicalRect { get; private set; }

    public RegionSelectorWindow(System.Drawing.Rectangle? existingPhysicalRect = null)
    {
        InitializeComponent();
        _existingPhysRect = existingPhysicalRect;
        var primary = System.Windows.Forms.Screen.PrimaryScreen;
        _screenPhysBounds = primary?.Bounds ?? new System.Drawing.Rectangle(0, 0, 1920, 1080);

        Loaded += RegionSelectorWindow_Loaded;
    }

    private void RegionSelectorWindow_Loaded(object sender, RoutedEventArgs e)
    {
        var src = PresentationSource.FromVisual(this);
        if (src?.CompositionTarget != null)
        {
            _dpiScaleX = src.CompositionTarget.TransformToDevice.M11;
            _dpiScaleY = src.CompositionTarget.TransformToDevice.M22;
        }
        if (_dpiScaleX <= 0) _dpiScaleX = 1.0;
        if (_dpiScaleY <= 0) _dpiScaleY = 1.0;

        Left = _screenPhysBounds.Left / _dpiScaleX;
        Top = _screenPhysBounds.Top / _dpiScaleY;
        Width = _screenPhysBounds.Width / _dpiScaleX;
        Height = _screenPhysBounds.Height / _dpiScaleY;

        UpdateVeil(null);

        if (_existingPhysRect is { Width: >= 30, Height: >= 30 } prev)
        {
            double px = (prev.Left - _screenPhysBounds.Left) / _dpiScaleX;
            double py = (prev.Top - _screenPhysBounds.Top) / _dpiScaleY;
            double pw = prev.Width / _dpiScaleX;
            double ph = prev.Height / _dpiScaleY;
            Canvas.SetLeft(PrevRegionBox, px);
            Canvas.SetTop(PrevRegionBox, py);
            PrevRegionBox.Width = pw;
            PrevRegionBox.Height = ph;
            PrevRegionBox.Visibility = Visibility.Visible;
        }

        Activate();
        Focus();
    }

    private void UpdateVeil(Rect? holeDip)
    {
        var full = new RectangleGeometry(new Rect(0, 0, Math.Max(1, ActualWidth), Math.Max(1, ActualHeight)));
        if (holeDip is { Width: >= 1, Height: >= 1 } hole)
        {
            DimVeil.Data = new CombinedGeometry(GeometryCombineMode.Exclude, full, new RectangleGeometry(hole));
        }
        else
        {
            DimVeil.Data = full;
        }
    }

    private void Window_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            DialogResult = false;
            Close();
        }
    }

    private void Window_MouseRightButtonUp(object sender, MouseButtonEventArgs e)
    {
        DialogResult = false;
        Close();
    }

    private void Window_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        _startDip = e.GetPosition(RootGrid);
        _isDragging = true;
        PrevRegionBox.Visibility = Visibility.Collapsed;
        CaptureMouse();
        UpdateSelectionVisual(_startDip, _startDip);
    }

    private void Window_MouseMove(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (!_isDragging) return;
        UpdateSelectionVisual(_startDip, e.GetPosition(RootGrid));
    }

    private void Window_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (!_isDragging) return;
        _isDragging = false;
        ReleaseMouseCapture();

        var endDip = e.GetPosition(RootGrid);
        double x = Math.Min(_startDip.X, endDip.X);
        double y = Math.Min(_startDip.Y, endDip.Y);
        double w = Math.Abs(endDip.X - _startDip.X);
        double h = Math.Abs(endDip.Y - _startDip.Y);

        int physLeft = _screenPhysBounds.Left + (int)Math.Round(x * _dpiScaleX);
        int physTop = _screenPhysBounds.Top + (int)Math.Round(y * _dpiScaleY);
        int physW = (int)Math.Round(w * _dpiScaleX);
        int physH = (int)Math.Round(h * _dpiScaleY);

        if (physW < 30 || physH < 30)
        {
            // Too small (accidental click): reset selection so user can drag again
            SelectionBorder.Visibility = Visibility.Collapsed;
            SizeBadge.Visibility = Visibility.Collapsed;
            UpdateVeil(null);
            return;
        }

        SelectedPhysicalRect = new System.Drawing.Rectangle(physLeft, physTop, physW, physH);
        DialogResult = true;
        Close();
    }

    private void UpdateSelectionVisual(System.Windows.Point a, System.Windows.Point b)
    {
        double x = Math.Max(0, Math.Min(a.X, b.X));
        double y = Math.Max(0, Math.Min(a.Y, b.Y));
        double right = Math.Min(ActualWidth, Math.Max(a.X, b.X));
        double bottom = Math.Min(ActualHeight, Math.Max(a.Y, b.Y));
        double w = Math.Max(0, right - x);
        double h = Math.Max(0, bottom - y);

        var rect = new Rect(x, y, w, h);
        UpdateVeil(rect);

        Canvas.SetLeft(SelectionBorder, x);
        Canvas.SetTop(SelectionBorder, y);
        SelectionBorder.Width = w;
        SelectionBorder.Height = h;
        SelectionBorder.Visibility = w >= 2 && h >= 2 ? Visibility.Visible : Visibility.Collapsed;

        int physW = (int)Math.Round(w * _dpiScaleX);
        int physH = (int)Math.Round(h * _dpiScaleY);
        TxtSizeBadge.Text = $"避让区域: {physW} × {physH} px";

        double badgeX = Math.Min(Math.Max(8, x), Math.Max(8, ActualWidth - 170));
        double badgeY = y >= 36 ? y - 32 : Math.Min(ActualHeight - 36, y + h + 8);
        Canvas.SetLeft(SizeBadge, badgeX);
        Canvas.SetTop(SizeBadge, badgeY);
        SizeBadge.Visibility = w >= 4 && h >= 4 ? Visibility.Visible : Visibility.Collapsed;
    }
}
