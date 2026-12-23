using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using MlioNixSync.Models;
using MlioNixSync.Services;

namespace MlioNixSync;

public sealed class DisplaySelectionChangedEventArgs : EventArgs
{
    public string Mode { get; }
    public IReadOnlyList<string> RawSelectedIds { get; }

    public DisplaySelectionChangedEventArgs(string mode, IReadOnlyList<string> rawSelectedIds)
    {
        Mode = mode;
        RawSelectedIds = rawSelectedIds;
    }
}

public partial class DisplaySelector : System.Windows.Controls.UserControl
{
    private static readonly SolidColorBrush ActiveRowBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EEF4FF"));
    private static readonly SolidColorBrush ActiveRowFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#2955E5"));
    private static readonly SolidColorBrush DefaultRowFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#1E293B"));
    private static readonly SolidColorBrush MutedFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#64748B"));
    private static readonly SolidColorBrush ActivePillBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FFFFFF"));
    private static readonly SolidColorBrush ActiveBorderBrush = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
    private static readonly SolidColorBrush DefaultBorderBrush = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#DCE3F0"));
    private static readonly SolidColorBrush DividerBrush = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EDF1F7"));
    private static readonly SolidColorBrush CheckboxCheckedBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
    private static readonly SolidColorBrush CheckboxBorderBrush = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#CBD5E1"));

    private static readonly HashSet<string> _dismissedScaleSignatures = new(StringComparer.OrdinalIgnoreCase);
    private string _currentScaleSignature = "";
    private long _lastPopupClosedTick;

    private bool _suppressEvents;
    private string _mode = DisplaySelectModes.Single;
    private List<string> _selectedDisplayIds = new();
    private List<DisplayInfo> _displays = new();

    public string Mode
    {
        get => _mode;
        set
        {
            string normalized = DisplaySelectModes.Normalize(value);
            if (_mode == normalized) return;
            _mode = normalized;
            RenderState();
        }
    }

    public IReadOnlyList<string> SelectedDisplayIds
    {
        get => _selectedDisplayIds;
        set
        {
            _selectedDisplayIds = value?.Where(s => !string.IsNullOrWhiteSpace(s)).ToList() ?? new List<string>();
            RenderState();
        }
    }

    public IReadOnlyList<DisplayInfo> Displays
    {
        get => _displays;
        set
        {
            _displays = value?.ToList() ?? new List<DisplayInfo>();
            RenderState();
        }
    }

    public bool IsAnyDropdownOpen => DisplayOptionsPopup.IsOpen;

    public event EventHandler<string>? ModeChanged;
    public event EventHandler<DisplaySelectionChangedEventArgs>? SelectionChanged;
    public event EventHandler? DropDownStateChanged;
    public event EventHandler? BannerVisibilityChanged;

    public DisplaySelector()
    {
        InitializeComponent();
        RenderState();
    }

    public void BindState(IReadOnlyList<DisplayInfo> displays, string mode, IReadOnlyList<string> selectedIds)
    {
        _suppressEvents = true;
        try
        {
            _displays = displays?.ToList() ?? new List<DisplayInfo>();
            _mode = DisplaySelectModes.Normalize(mode);
            _selectedDisplayIds = selectedIds?.Where(s => !string.IsNullOrWhiteSpace(s)).ToList() ?? new List<string>();
            RenderState();
        }
        finally
        {
            _suppressEvents = false;
        }
    }

    public void CloseDropdowns()
    {
        DisplayOptionsPopup.IsOpen = false;
    }

    private void RenderState()
    {
        bool prev = _suppressEvents;
        _suppressEvents = true;
        try
        {
            bool isMultiple = _mode == DisplaySelectModes.Multiple;

            // 1. Segmented Pill Styling
            ApplySegmentStyle(BtnModeSingle, !isMultiple);
            ApplySegmentStyle(BtnModeMultiple, isMultiple);

            // 2. Trigger Display Content
            if (!isMultiple)
            {
                TxtSingleValue.Visibility = Visibility.Visible;
                TxtMultiPlaceholder.Visibility = Visibility.Collapsed;
                FirstTagChip.Visibility = Visibility.Collapsed;
                ExtraCountBadge.Visibility = Visibility.Collapsed;

                if (_selectedDisplayIds.Count > 1 ||
                    _selectedDisplayIds.Any(id => string.Equals(id, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal)))
                {
                    TxtSingleValue.Text = "全部显示器";
                    TriggerBorder.ToolTip = $"全部显示器（共 {_displays.Count} 块）";
                }
                else if (_selectedDisplayIds.Count == 1)
                {
                    var match = _displays.FirstOrDefault(d => string.Equals(d.Id, _selectedDisplayIds[0], StringComparison.OrdinalIgnoreCase));
                    string text = match?.DisplayLabel ?? _selectedDisplayIds[0];
                    TxtSingleValue.Text = text;
                    TriggerBorder.ToolTip = text;
                }
                else
                {
                    TxtSingleValue.Text = "选择显示器";
                    TriggerBorder.ToolTip = null;
                }
            }
            else
            {
                TxtSingleValue.Visibility = Visibility.Collapsed;
                RenderMultiSummary();
            }

            // 3. Dropdown Option List
            RenderPopupOptions();

            // 4. Inline Scale-Mismatch Banner (non-blocking, session-deduplicated)
            RenderScaleWarningBanner();
        }
        finally
        {
            _suppressEvents = prev;
        }
    }

    private static void ApplySegmentStyle(System.Windows.Controls.Button btn, bool active)
    {
        btn.Background = active ? ActivePillBg : System.Windows.Media.Brushes.Transparent;
        btn.Foreground = active ? ActiveRowFg : MutedFg;
        btn.FontWeight = active ? FontWeights.SemiBold : FontWeights.Medium;
        btn.Effect = active
            ? new DropShadowEffect { BlurRadius = 4, ShadowDepth = 1, Opacity = 0.08, Color = System.Windows.Media.Color.FromRgb(15, 23, 42) }
            : null;
    }

    private void RenderMultiSummary()
    {
        var resolvedSelected = new List<DisplayInfo>();
        foreach (var id in _selectedDisplayIds)
        {
            var match = _displays.FirstOrDefault(d => string.Equals(d.Id, id, StringComparison.OrdinalIgnoreCase));
            if (match != null) resolvedSelected.Add(match);
        }

        if (resolvedSelected.Count == 0)
        {
            TxtMultiPlaceholder.Visibility = Visibility.Visible;
            FirstTagChip.Visibility = Visibility.Collapsed;
            ExtraCountBadge.Visibility = Visibility.Collapsed;
            TriggerBorder.ToolTip = null;
            return;
        }

        TxtMultiPlaceholder.Visibility = Visibility.Collapsed;
        FirstTagChip.Visibility = Visibility.Visible;
        TxtFirstTag.Text = resolvedSelected[0].DisplayLabel;
        string tip = string.Join(Environment.NewLine, resolvedSelected.Select(d => d.DisplayLabel));
        FirstTagChip.ToolTip = tip;
        TriggerBorder.ToolTip = tip;

        // Never allow clearing down to 0
        BtnRemoveFirstTag.Visibility = resolvedSelected.Count > 1 ? Visibility.Visible : Visibility.Collapsed;

        if (resolvedSelected.Count > 1)
        {
            ExtraCountBadge.Visibility = Visibility.Visible;
            TxtExtraCount.Text = $"+{resolvedSelected.Count - 1}";
        }
        else
        {
            ExtraCountBadge.Visibility = Visibility.Collapsed;
        }
    }

    private void RenderPopupOptions()
    {
        OptionsPanel.Children.Clear();
        bool isMultiple = _mode == DisplaySelectModes.Multiple;

        if (!isMultiple)
        {
            bool isAllSelected = _selectedDisplayIds.Count > 1 ||
                _selectedDisplayIds.Any(id => string.Equals(id, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal));

            OptionsPanel.Children.Add(BuildSingleRow("全部显示器", DisplayService.AllDisplaysSentinel, isAllSelected, $"全部 {_displays.Count} 块"));

            if (_displays.Count > 0)
            {
                OptionsPanel.Children.Add(new Border
                {
                    Height = 1,
                    Background = DividerBrush,
                    Margin = new Thickness(6, 4, 6, 4),
                });
            }

            foreach (var disp in _displays)
            {
                bool isSelected = !isAllSelected && _selectedDisplayIds.Count == 1 &&
                    string.Equals(_selectedDisplayIds[0], disp.Id, StringComparison.OrdinalIgnoreCase);
                string badge = disp.IsPrimary ? "主屏" : "";
                OptionsPanel.Children.Add(BuildSingleRow(disp.DisplayLabel, disp.Id, isSelected, badge));
            }
        }
        else
        {
            var selectedSet = new HashSet<string>(_selectedDisplayIds, StringComparer.OrdinalIgnoreCase);
            foreach (var disp in _displays)
            {
                bool isSelected = selectedSet.Contains(disp.Id);
                bool isLockedLast = isSelected && _selectedDisplayIds.Count <= 1;
                OptionsPanel.Children.Add(BuildMultiRow(disp, isSelected, isLockedLast));
            }
        }
    }

    private System.Windows.Controls.Button BuildSingleRow(string label, string tagValue, bool isSelected, string subBadge)
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var lbl = new TextBlock
        {
            Text = label,
            FontSize = 12.5,
            Foreground = isSelected ? ActiveRowFg : DefaultRowFg,
            FontWeight = isSelected ? FontWeights.SemiBold : FontWeights.Normal,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
        };
        Grid.SetColumn(lbl, 0);
        grid.Children.Add(lbl);

        if (!string.IsNullOrEmpty(subBadge))
        {
            var badge = new Border
            {
                Background = isSelected ? new SolidColorBrush(System.Windows.Media.Color.FromRgb(219, 234, 254)) : new SolidColorBrush(System.Windows.Media.Color.FromRgb(241, 245, 249)),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(5, 1, 5, 1),
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = subBadge,
                    FontSize = 10.5,
                    Foreground = isSelected ? ActiveRowFg : MutedFg,
                },
            };
            Grid.SetColumn(badge, 1);
            grid.Children.Add(badge);
        }

        var chk = new TextBlock
        {
            Text = "✓",
            FontSize = 12.5,
            FontWeight = FontWeights.Bold,
            Foreground = ActiveRowFg,
            Margin = new Thickness(8, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = isSelected ? Visibility.Visible : Visibility.Collapsed,
        };
        Grid.SetColumn(chk, 2);
        grid.Children.Add(chk);

        var btn = new System.Windows.Controls.Button
        {
            Style = (Style)FindResource("DsOptionRowBtn"),
            Background = isSelected ? ActiveRowBg : System.Windows.Media.Brushes.Transparent,
            Content = grid,
            Tag = tagValue,
            ToolTip = label,
        };
        btn.Click += SingleOptionRow_Click;
        return btn;
    }

    private System.Windows.Controls.Button BuildMultiRow(DisplayInfo disp, bool isSelected, bool isLockedLast)
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        // Custom crisp rounded checkbox indicator
        var box = new Border
        {
            Width = 15,
            Height = 15,
            CornerRadius = new CornerRadius(4),
            Background = isSelected ? CheckboxCheckedBg : System.Windows.Media.Brushes.White,
            BorderBrush = isSelected ? CheckboxCheckedBg : CheckboxBorderBrush,
            BorderThickness = new Thickness(1.2),
            Margin = new Thickness(0, 0, 9, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Opacity = isLockedLast ? 0.65 : 1.0,
            Child = isSelected
                ? new TextBlock
                {
                    Text = "✓",
                    FontSize = 10,
                    FontWeight = FontWeights.Bold,
                    Foreground = System.Windows.Media.Brushes.White,
                    HorizontalAlignment = System.Windows.HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center,
                }
                : null,
        };
        Grid.SetColumn(box, 0);
        grid.Children.Add(box);

        var lbl = new TextBlock
        {
            Text = disp.DisplayLabel,
            FontSize = 12.5,
            Foreground = isSelected ? ActiveRowFg : DefaultRowFg,
            FontWeight = isSelected ? FontWeights.SemiBold : FontWeights.Normal,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
        };
        Grid.SetColumn(lbl, 1);
        grid.Children.Add(lbl);

        if (disp.IsPrimary)
        {
            var badge = new Border
            {
                Background = isSelected ? new SolidColorBrush(System.Windows.Media.Color.FromRgb(219, 234, 254)) : new SolidColorBrush(System.Windows.Media.Color.FromRgb(241, 245, 249)),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(5, 1, 5, 1),
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = "主屏",
                    FontSize = 10.5,
                    Foreground = isSelected ? ActiveRowFg : MutedFg,
                },
            };
            Grid.SetColumn(badge, 2);
            grid.Children.Add(badge);
        }

        var btn = new System.Windows.Controls.Button
        {
            Style = (Style)FindResource("DsOptionRowBtn"),
            Background = isSelected ? ActiveRowBg : System.Windows.Media.Brushes.Transparent,
            Content = grid,
            Tag = disp.Id,
            ToolTip = isLockedLast ? "至少保留一个显示器" : disp.DisplayLabel,
        };
        btn.Click += MultiOptionRow_Click;
        return btn;
    }

    private void SwitchMode(string targetMode)
    {
        if (_suppressEvents) return;
        string newMode = DisplaySelectModes.Normalize(targetMode);
        if (newMode == _mode) return;

        DisplayOptionsPopup.IsOpen = false;
        _mode = newMode;
        ModeChanged?.Invoke(this, _mode);

        bool shouldEmitSelection = false;
        if (_mode == DisplaySelectModes.Single)
        {
            if (_selectedDisplayIds.Count > 1)
            {
                _selectedDisplayIds = DisplayService.ConvertSelectionForMode(_mode, _selectedDisplayIds, _displays);
                shouldEmitSelection = true;
            }
        }
        else
        {
            if (_selectedDisplayIds.Any(id => string.Equals(id, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal)))
            {
                _selectedDisplayIds = DisplayService.ConvertSelectionForMode(_mode, _selectedDisplayIds, _displays);
                shouldEmitSelection = true;
            }
        }

        RenderState();
        if (shouldEmitSelection)
        {
            SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, _selectedDisplayIds.ToList()));
        }
    }

    private void BtnModeSingle_Click(object sender, RoutedEventArgs e) => SwitchMode(DisplaySelectModes.Single);
    private void BtnModeMultiple_Click(object sender, RoutedEventArgs e) => SwitchMode(DisplaySelectModes.Multiple);

    private void TriggerBorder_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (!IsEnabled) return;
        if (!DisplayOptionsPopup.IsOpen && Environment.TickCount64 - _lastPopupClosedTick < 180)
        {
            e.Handled = true;
            return;
        }
        PopupContentBorder.MinWidth = Math.Max(260, TriggerBorder.ActualWidth);
        DisplayOptionsPopup.IsOpen = !DisplayOptionsPopup.IsOpen;
        e.Handled = true;
    }

    private void SingleOptionRow_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not string selectedTag) return;
        DisplayOptionsPopup.IsOpen = false;

        var rawList = new List<string> { selectedTag };
        if (string.Equals(selectedTag, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal))
        {
            _selectedDisplayIds = _displays.Select(d => d.Id).ToList();
        }
        else
        {
            _selectedDisplayIds = new List<string> { selectedTag };
        }
        RenderState();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, rawList));
    }

    private void BtnRemoveFirstTag_Click(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (_selectedDisplayIds.Count <= 1) return;
        _selectedDisplayIds.RemoveAt(0);
        DisplayOptionsPopup.IsOpen = false;
        RenderState();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, _selectedDisplayIds.ToList()));
    }

    private void MultiOptionRow_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not string id) return;
        int existingIdx = _selectedDisplayIds.FindIndex(x => string.Equals(x, id, StringComparison.OrdinalIgnoreCase));
        if (existingIdx >= 0)
        {
            if (_selectedDisplayIds.Count <= 1)
            {
                DisplayOptionsPopup.IsOpen = false;
                return;
            }
            _selectedDisplayIds.RemoveAt(existingIdx);
        }
        else
        {
            _selectedDisplayIds.Add(id);
        }

        DisplayOptionsPopup.IsOpen = false;
        RenderState();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, _selectedDisplayIds.ToList()));
    }

    private void DisplayOptionsPopup_Opened(object? sender, EventArgs e)
    {
        TriggerBorder.BorderBrush = ActiveBorderBrush;
        UiMotion.PlayPopupEntrance(DisplayPopupRoot, 155);
        UiMotion.AnimateRotation(ChevronRotate, 180, 160);
        DropDownStateChanged?.Invoke(this, EventArgs.Empty);
    }

    private void RenderScaleWarningBanner()
    {
        var selectedDisplays = new List<DisplayInfo>();
        if (_selectedDisplayIds.Any(id => string.Equals(id, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal)))
        {
            selectedDisplays.AddRange(_displays);
        }
        else
        {
            foreach (var id in _selectedDisplayIds)
            {
                var m = _displays.FirstOrDefault(d => string.Equals(d.Id, id, StringComparison.OrdinalIgnoreCase));
                if (m != null) selectedDisplays.Add(m);
            }
        }

        bool hasMismatch = selectedDisplays.Count > 1 &&
            selectedDisplays.Any(d => Math.Abs(d.ScaleFactor - selectedDisplays[0].ScaleFactor) > 0.001);

        if (!hasMismatch)
        {
            _currentScaleSignature = "";
            if (ScaleWarningBanner.Visibility != Visibility.Collapsed)
            {
                ScaleWarningBanner.Visibility = Visibility.Collapsed;
                BannerVisibilityChanged?.Invoke(this, EventArgs.Empty);
            }
            return;
        }

        _currentScaleSignature = string.Join("|", selectedDisplays
            .OrderBy(d => d.Id, StringComparer.OrdinalIgnoreCase)
            .Select(d => $"{d.Id}:{(int)Math.Round(d.ScaleFactor * 100)}"));

        bool dismissed = _dismissedScaleSignatures.Contains(_currentScaleSignature);
        var parts = selectedDisplays.Select(d => $"{(d.IsInternal ? "内建" : "外接")} {(int)Math.Round(d.ScaleFactor * 100)}%");
        TxtScaleWarning.Text = $"缩放比例不同（{string.Join(" · ", parts)}），已按逻辑视口自动适配";

        var nextVis = dismissed ? Visibility.Collapsed : Visibility.Visible;
        if (ScaleWarningBanner.Visibility != nextVis)
        {
            ScaleWarningBanner.Visibility = nextVis;
            BannerVisibilityChanged?.Invoke(this, EventArgs.Empty);
        }
    }

    public bool IsScaleWarningVisible => ScaleWarningBanner.Visibility == Visibility.Visible;

    private void BtnDismissScaleWarning_Click(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (!string.IsNullOrEmpty(_currentScaleSignature))
            _dismissedScaleSignatures.Add(_currentScaleSignature);
        ScaleWarningBanner.Visibility = Visibility.Collapsed;
        BannerVisibilityChanged?.Invoke(this, EventArgs.Empty);
    }

    private void BtnOpenDisplaySettings_Click(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        try
        {
            Process.Start(new ProcessStartInfo("ms-settings:display") { UseShellExecute = true });
        }
        catch { }
    }

    private void DisplayOptionsPopup_Closed(object? sender, EventArgs e)
    {
        _lastPopupClosedTick = Environment.TickCount64;
        TriggerBorder.ClearValue(Border.BorderBrushProperty);
        UiMotion.AnimateRotation(ChevronRotate, 0, 160);
        DropDownStateChanged?.Invoke(this, EventArgs.Empty);
    }
}
