using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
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
    private static readonly SolidColorBrush DefaultRowFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#181C24"));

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

    public bool IsAnyDropdownOpen
        => CmbMode.IsDropDownOpen || CmbSingleDisplay.IsDropDownOpen || MultiDisplayPopup.IsOpen;

    public event EventHandler<string>? ModeChanged;
    public event EventHandler<DisplaySelectionChangedEventArgs>? SelectionChanged;
    public event EventHandler? DropDownStateChanged;

    public DisplaySelector()
    {
        InitializeComponent();
        RenderState();
    }

    /// <summary>
    /// Updates displays, mode, and selected IDs atomically without emitting spurious change events.
    /// </summary>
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
        CmbMode.IsDropDownOpen = false;
        CmbSingleDisplay.IsDropDownOpen = false;
        MultiDisplayPopup.IsOpen = false;
    }

    private void RenderState()
    {
        bool prev = _suppressEvents;
        _suppressEvents = true;
        try
        {
            // 1. Mode ComboBox
            CmbMode.SelectedIndex = _mode == DisplaySelectModes.Multiple ? 1 : 0;

            bool isMultiple = _mode == DisplaySelectModes.Multiple;
            CmbSingleDisplay.Visibility = isMultiple ? Visibility.Collapsed : Visibility.Visible;
            MultiDisplayRoot.Visibility = isMultiple ? Visibility.Visible : Visibility.Collapsed;

            // 2. Single mode dropdown: "全部显示器" (-2) + each display
            CmbSingleDisplay.Items.Clear();
            CmbSingleDisplay.Items.Add(new ComboBoxItem
            {
                Content = "全部显示器",
                Tag = DisplayService.AllDisplaysSentinel,
                ToolTip = "全部显示器",
            });
            foreach (var d in _displays)
            {
                CmbSingleDisplay.Items.Add(new ComboBoxItem
                {
                    Content = d.DisplayLabel,
                    Tag = d.Id,
                    ToolTip = d.DisplayLabel,
                });
            }

            if (!isMultiple)
            {
                string singleValue = _selectedDisplayIds.Count > 1
                    ? DisplayService.AllDisplaysSentinel
                    : (_selectedDisplayIds.Count == 1 ? _selectedDisplayIds[0] : "");

                int matchIndex = -1;
                for (int i = 0; i < CmbSingleDisplay.Items.Count; i++)
                {
                    if (CmbSingleDisplay.Items[i] is ComboBoxItem ci &&
                        string.Equals(ci.Tag as string, singleValue, StringComparison.OrdinalIgnoreCase))
                    {
                        matchIndex = i;
                        break;
                    }
                }
                CmbSingleDisplay.SelectedIndex = matchIndex;
            }

            // 3. Multiple mode tag summary + popup list (NO "全部显示器")
            RenderMultiSummary();
            RenderMultiPopupOptions();
        }
        finally
        {
            _suppressEvents = prev;
        }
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
            return;
        }

        TxtMultiPlaceholder.Visibility = Visibility.Collapsed;
        FirstTagChip.Visibility = Visibility.Visible;
        TxtFirstTag.Text = resolvedSelected[0].DisplayLabel;
        FirstTagChip.ToolTip = string.Join(Environment.NewLine, resolvedSelected.Select(d => d.DisplayLabel));

        // Do not allow removing down to 0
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

    private void RenderMultiPopupOptions()
    {
        MultiOptionsPanel.Children.Clear();
        var selectedSet = new HashSet<string>(_selectedDisplayIds, StringComparer.OrdinalIgnoreCase);

        foreach (var disp in _displays)
        {
            bool isSelected = selectedSet.Contains(disp.Id);
            bool isLockedLast = isSelected && _selectedDisplayIds.Count <= 1;

            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var lbl = new TextBlock
            {
                Text = disp.DisplayLabel,
                FontSize = 12,
                Foreground = isSelected ? ActiveRowFg : DefaultRowFg,
                FontWeight = isSelected ? FontWeights.SemiBold : FontWeights.Normal,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
            };
            Grid.SetColumn(lbl, 0);
            grid.Children.Add(lbl);

            var chk = new TextBlock
            {
                Text = "✓",
                FontSize = 12,
                FontWeight = FontWeights.Bold,
                Foreground = ActiveRowFg,
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Visibility = isSelected ? Visibility.Visible : Visibility.Collapsed,
            };
            Grid.SetColumn(chk, 1);
            grid.Children.Add(chk);

            var btn = new System.Windows.Controls.Button
            {
                Style = (Style)FindResource("DsMultiRowBtn"),
                Background = isSelected ? ActiveRowBg : System.Windows.Media.Brushes.Transparent,
                Content = grid,
                Tag = disp.Id,
                ToolTip = isLockedLast ? "至少保留一个显示器" : disp.DisplayLabel,
                Opacity = isLockedLast ? 0.85 : 1.0,
            };
            btn.Click += MultiOptionRow_Click;
            MultiOptionsPanel.Children.Add(btn);
        }
    }

    private void CmbMode_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressEvents) return;
        if (CmbMode.SelectedItem is not ComboBoxItem ci || ci.Tag is not string rawMode)
            return;

        string newMode = DisplaySelectModes.Normalize(rawMode);
        if (newMode == _mode) return;

        MultiDisplayPopup.IsOpen = false;
        _mode = newMode;
        ModeChanged?.Invoke(this, _mode);

        // Apply MoreLogin mode-switch conversion rules:
        // - Multiple -> Single: if >1 selected, collapse to [first] and trigger re-layout
        // - Single -> Multiple: if sentinel -2, expand to all display IDs and trigger SelectionChanged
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

    private void CmbSingleDisplay_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_suppressEvents) return;
        if (CmbSingleDisplay.SelectedItem is not ComboBoxItem ci || ci.Tag is not string selectedTag)
            return;

        // Always report as array (including sentinel "-2" so parent expands + checks scaleFactor)
        var rawList = new List<string> { selectedTag };
        if (string.Equals(selectedTag, DisplayService.AllDisplaysSentinel, StringComparison.Ordinal))
        {
            _selectedDisplayIds = _displays.Select(d => d.Id).ToList();
        }
        else
        {
            _selectedDisplayIds = new List<string> { selectedTag };
        }
        RenderMultiSummary();
        RenderMultiPopupOptions();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, rawList));
    }

    private void MultiDisplayTrigger_MouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (!IsEnabled) return;
        MultiDisplayPopup.IsOpen = !MultiDisplayPopup.IsOpen;
        e.Handled = true;
    }

    private void BtnRemoveFirstTag_Click(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (_selectedDisplayIds.Count <= 1) return;
        _selectedDisplayIds.RemoveAt(0);
        MultiDisplayPopup.IsOpen = false;
        RenderState();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, _selectedDisplayIds.ToList()));
    }

    private void MultiOptionRow_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not string id) return;
        int existingIdx = _selectedDisplayIds.FindIndex(x => string.Equals(x, id, StringComparison.OrdinalIgnoreCase));
        if (existingIdx >= 0)
        {
            // Never allow clearing down to 0
            if (_selectedDisplayIds.Count <= 1)
            {
                MultiDisplayPopup.IsOpen = false;
                return;
            }
            _selectedDisplayIds.RemoveAt(existingIdx);
        }
        else
        {
            _selectedDisplayIds.Add(id);
        }

        MultiDisplayPopup.IsOpen = false;
        RenderState();
        SelectionChanged?.Invoke(this, new DisplaySelectionChangedEventArgs(_mode, _selectedDisplayIds.ToList()));
    }

    private void ChildDropDown_Opened(object? sender, EventArgs e) => DropDownStateChanged?.Invoke(this, EventArgs.Empty);
    private void ChildDropDown_Closed(object? sender, EventArgs e) => DropDownStateChanged?.Invoke(this, EventArgs.Empty);
}
