using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Shapes;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

public partial class BatchInputDialog : Window
{
    private const int MaxInputColumns = 24;
    private const double MultiColWidth = 168.0;
    private const double LinkColWidth = 48.0;
    private const double RowHeight = 38.0;

    private readonly Func<IReadOnlyList<ProfileItem>> _getOrderedSyncedProfiles;
    private readonly GlobalInputSyncService _syncService;
    private readonly CdpController _cdp;
    private readonly SyncConfig _config;
    private readonly DispatcherTimer _saveDebounceTimer;
    private readonly DispatcherTimer _delayPreviewHideTimer;

    private readonly List<ProfileItem> _profiles = new();
    private readonly List<List<string>> _cellValues = new(); // [row][col]
    private readonly List<BatchLinkSeparator> _links = new(); // length = _colCount - 1
    private readonly Dictionary<(int Row, int Col), System.Windows.Controls.TextBox> _cellBoxes = new();
    private int _colCount = 1;

    private int _activeTab;
    private int _activeMenuCol = -1;
    private int _activeLinkIndex = -1;
    private bool _expanded;
    private bool _isLoadingState;
    private bool _isRebuildingGrid;
    private bool _delayHelpHover;
    private bool _delayPopupHover;

    private static readonly SolidColorBrush HelpIdleBg = BrushFrom("#F1F5F9");
    private static readonly SolidColorBrush HelpIdleBorder = BrushFrom("#CBD5E1");
    private static readonly SolidColorBrush HelpIdleFg = BrushFrom("#64748B");
    private static readonly SolidColorBrush HelpHoverBg = BrushFrom("#EBF1FF");
    private static readonly SolidColorBrush HelpHoverBorder = BrushFrom("#386BFF");

    private static readonly SolidColorBrush BorderSoftBrush = BrushFrom("#EEF1F6");
    private static readonly SolidColorBrush TextPrimaryBrush = BrushFrom("#1F2329");
    private static readonly SolidColorBrush TextSecondaryBrush = BrushFrom("#374151");
    private static readonly SolidColorBrush TextMutedBrush = BrushFrom("#64748B");
    private static readonly SolidColorBrush TabPillBg = BrushFrom("#EEF4FF");
    private static readonly SolidColorBrush TabPillFg = BrushFrom("#2955E5");
    private static readonly SolidColorBrush EnterPillBg = BrushFrom("#FEF3C7");
    private static readonly SolidColorBrush EnterPillFg = BrushFrom("#D97706");
    private static readonly SolidColorBrush ActiveSegmentBg = BrushFrom("#FFFFFF");
    private static readonly SolidColorBrush RowHoverBg = BrushFrom("#F8FAFF");
    private static readonly SolidColorBrush AddColIdleBg = BrushFrom("#F4F6FA");
    private static readonly SolidColorBrush AddColHoverBg = BrushFrom("#EBF1FF");
    private static readonly SolidColorBrush AddColHoverBorder = BrushFrom("#B8CEFF");
    private static readonly SolidColorBrush AddColIdleBorder = BrushFrom("#E5E9F2");

    private static SolidColorBrush BrushFrom(string hex)
        => new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(hex));

    public BatchInputDialog(
        Func<IReadOnlyList<ProfileItem>> getOrderedSyncedProfiles,
        GlobalInputSyncService syncService,
        CdpController cdp,
        SyncConfig? config = null)
    {
        InitializeComponent();
        IsVisibleChanged += (_, _) =>
        {
            if (IsVisible) UiMotion.PlayDialogEntrance(DialogRoot, 180);
        };
        _getOrderedSyncedProfiles = getOrderedSyncedProfiles;
        _syncService = syncService;
        _cdp = cdp;
        _config = config ?? SyncConfig.LoadOrDefault();

        // 500ms debounced persistence (aligned with MoreLogin)
        _saveDebounceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        _saveDebounceTimer.Tick += (_, _) => PersistBatchStateNow();

        _delayPreviewHideTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(110) };
        _delayPreviewHideTimer.Tick += (_, _) =>
        {
            _delayPreviewHideTimer.Stop();
            if (!_delayHelpHover && !_delayPopupHover)
                CloseDelayPreview();
        };

        LoadPersistedBatchState();
        AttachPersistenceListeners();
        ReloadTargetRows();
    }

    private void LoadPersistedBatchState()
    {
        _isLoadingState = true;
        try
        {
            TxtSameText.Text = _config.BatchSameText ?? "";
            TxtRandomMin.Text = _config.BatchRandomMin ?? "0.00022";
            TxtRandomMax.Text = _config.BatchRandomMax ?? "0.00029";
            ChkOverwrite.IsChecked = _config.BatchOverwrite;
            ChkUseInputDelay.IsChecked = _config.BatchUseInputDelay;
            ChkAutoEnterAfter.IsChecked = _config.BatchAutoEnterAfter;
            ChkCustomDelimiter.IsChecked = _config.BatchCustomDelimiterEnabled;

            SelectComboByTag(CmbSplitSeparator, string.IsNullOrWhiteSpace(_config.BatchSplitSeparator) ? "tab" : _config.BatchSplitSeparator);
            SelectComboByTag(CmbSplitType, string.IsNullOrWhiteSpace(_config.BatchSplitType) ? "Tab" : _config.BatchSplitType);
            SelectComboByTag(CmbSplitGroupCount, Math.Clamp(_config.BatchSplitGroupCount, 1, 5).ToString(CultureInfo.InvariantCulture));
            PanelAutoSplitConfig.Visibility = ChkCustomDelimiter.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;

            // Load dynamic columns & links (migrating legacy 1-2 col storage if first run)
            _links.Clear();
            if (_config.BatchDistinctColumns is { Count: > 0 })
            {
                _colCount = Math.Clamp(_config.BatchDistinctColumns.Max(r => r?.Count ?? 1), 1, MaxInputColumns);
            }
            else
            {
                _colCount = _config.BatchDistinctSecondColEnabled ? 2 : 1;
            }

            if (_config.BatchDistinctLinks is { Count: > 0 })
            {
                foreach (var lk in _config.BatchDistinctLinks)
                {
                    _links.Add(new BatchLinkSeparator
                    {
                        Value = string.Equals(lk?.Value, BatchLinkSeparator.Enter, StringComparison.Ordinal)
                            ? BatchLinkSeparator.Enter
                            : BatchLinkSeparator.Tab,
                        EnterDelay = NormalizeEnterDelay(lk?.EnterDelay ?? 5.0),
                    });
                }
            }
            EnsureLinksMatchColCount();

            SwitchTab(Math.Clamp(_config.BatchActiveTab, 0, 2));
        }
        finally
        {
            _isLoadingState = false;
        }
    }

    private static void SelectComboByTag(System.Windows.Controls.ComboBox cmb, string tag)
    {
        foreach (var item in cmb.Items)
        {
            if (item is ComboBoxItem cbi && string.Equals(cbi.Tag?.ToString(), tag, StringComparison.OrdinalIgnoreCase))
            {
                cmb.SelectedItem = cbi;
                return;
            }
        }
        if (cmb.Items.Count > 0) cmb.SelectedIndex = 0;
    }

    private static string GetComboTag(System.Windows.Controls.ComboBox cmb, string fallback)
        => (cmb.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? fallback;

    private static double NormalizeEnterDelay(double raw)
    {
        if (double.IsNaN(raw) || double.IsInfinity(raw) || raw < 1.0) return 5.0;
        return Math.Round(Math.Clamp(raw, 1.0, 300.0), 2);
    }

    private void EnsureLinksMatchColCount()
    {
        int needed = Math.Max(0, _colCount - 1);
        while (_links.Count < needed)
            _links.Add(new BatchLinkSeparator { Value = BatchLinkSeparator.Tab, EnterDelay = 5.0 });
        while (_links.Count > needed)
            _links.RemoveAt(_links.Count - 1);
    }

    private void AttachPersistenceListeners()
    {
        TxtSameText.TextChanged += (_, _) => SchedulePersist();
        TxtRandomMin.TextChanged += (_, _) => SchedulePersist();
        TxtRandomMax.TextChanged += (_, _) => SchedulePersist();
        ChkOverwrite.Checked += (_, _) => SchedulePersist();
        ChkOverwrite.Unchecked += (_, _) => SchedulePersist();
        ChkUseInputDelay.Checked += (_, _) => SchedulePersist();
        ChkUseInputDelay.Unchecked += (_, _) => SchedulePersist();
        ChkAutoEnterAfter.Checked += (_, _) => SchedulePersist();
        ChkAutoEnterAfter.Unchecked += (_, _) => SchedulePersist();
        Deactivated += (_, _) => CloseDelayPreview();
        Closing += (_, _) =>
        {
            CloseDelayPreview();
            PersistBatchStateNow();
        };
    }

    // ==================== DELAY PREVIEW TOOLTIP ====================

    private void UpdateDelayPreviewContent()
    {
        double minSec = Math.Min(_config.InputDelayMinSec, _config.InputDelayMaxSec);
        double maxSec = Math.Max(_config.InputDelayMinSec, _config.InputDelayMaxSec);
        TxtInputDelayPreviewRange.Text = $"当前延迟区间：{minSec:0.##}s ~ {maxSec:0.##}s / 字符";
    }

    private void SetDelayHelpBadgeActive(bool active)
    {
        BtnInputDelayHelp.Background = active ? HelpHoverBg : HelpIdleBg;
        BtnInputDelayHelp.BorderBrush = active ? HelpHoverBorder : HelpIdleBorder;
        var fg = active ? HelpHoverBorder : HelpIdleFg;
        IconInputDelayHelpPath.Stroke = fg;
        IconInputDelayHelpDot.Fill = fg;
    }

    private void OpenDelayPreview()
    {
        _delayPreviewHideTimer.Stop();
        UpdateDelayPreviewContent();
        SetDelayHelpBadgeActive(true);
        PopupInputDelayPreview.IsOpen = true;
    }

    private void ScheduleCloseDelayPreview()
    {
        _delayPreviewHideTimer.Stop();
        _delayPreviewHideTimer.Start();
    }

    private void CloseDelayPreview()
    {
        _delayPreviewHideTimer.Stop();
        _delayHelpHover = false;
        _delayPopupHover = false;
        PopupInputDelayPreview.IsOpen = false;
        PopupAddColTip.IsOpen = false;
        PopupLinkHoverTip.IsOpen = false;
        SetDelayHelpBadgeActive(false);
    }

    private void BtnInputDelayHelp_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        _delayHelpHover = true;
        OpenDelayPreview();
    }

    private void BtnInputDelayHelp_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        _delayHelpHover = false;
        ScheduleCloseDelayPreview();
    }

    private void PopupInputDelayPreview_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        _delayPopupHover = true;
        _delayPreviewHideTimer.Stop();
    }

    private void PopupInputDelayPreview_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        _delayPopupHover = false;
        ScheduleCloseDelayPreview();
    }

    // ==================== PERSISTENCE ====================

    private void SchedulePersist()
    {
        if (_isLoadingState) return;
        _saveDebounceTimer.Stop();
        _saveDebounceTimer.Start();
    }

    private void SyncControlsToConfig()
    {
        if (_isLoadingState) return;

        // Preserve any extra saved rows beyond current _profiles.Count
        var savedMatrix = _config.BatchDistinctColumns ?? new List<List<string>>();
        for (int r = 0; r < _cellValues.Count; r++)
        {
            var rowCopy = new List<string>(_colCount);
            for (int c = 0; c < _colCount; c++)
                rowCopy.Add(c < _cellValues[r].Count ? (_cellValues[r][c] ?? "") : "");

            if (r < savedMatrix.Count) savedMatrix[r] = rowCopy;
            else savedMatrix.Add(rowCopy);
        }
        // Ensure every remaining saved row matches current _colCount
        for (int r = _cellValues.Count; r < savedMatrix.Count; r++)
        {
            savedMatrix[r] ??= new List<string>();
            while (savedMatrix[r].Count < _colCount) savedMatrix[r].Add("");
            while (savedMatrix[r].Count > _colCount) savedMatrix[r].RemoveAt(savedMatrix[r].Count - 1);
        }
        _config.BatchDistinctColumns = savedMatrix;

        // Mirror col 0 & 1 into legacy fields for compatibility
        _config.BatchDistinctTexts = savedMatrix.Select(row => row.Count > 0 ? row[0] : "").ToList();
        _config.BatchDistinctTexts2 = savedMatrix.Select(row => row.Count > 1 ? row[1] : "").ToList();
        _config.BatchDistinctSecondColEnabled = _colCount > 1;

        EnsureLinksMatchColCount();
        _config.BatchDistinctLinks = _links.Select(l => new BatchLinkSeparator { Value = l.Value, EnterDelay = l.EnterDelay }).ToList();

        _config.BatchSameText = TxtSameText.Text ?? "";
        _config.BatchRandomMin = TxtRandomMin.Text ?? "";
        _config.BatchRandomMax = TxtRandomMax.Text ?? "";
        _config.BatchActiveTab = _activeTab;
        _config.BatchOverwrite = ChkOverwrite.IsChecked == true;
        _config.BatchUseInputDelay = ChkUseInputDelay.IsChecked == true;
        _config.BatchAutoEnterAfter = ChkAutoEnterAfter.IsChecked == true;
        _config.BatchCustomDelimiterEnabled = ChkCustomDelimiter.IsChecked == true;
        _config.BatchSplitSeparator = GetComboTag(CmbSplitSeparator, "tab");
        _config.BatchSplitType = GetComboTag(CmbSplitType, "Tab");
        _config.BatchSplitGroupCount = int.TryParse(GetComboTag(CmbSplitGroupCount, "1"), out int gc) ? Math.Clamp(gc, 1, 5) : 1;
    }

    public void PersistBatchStateNow()
    {
        _saveDebounceTimer.Stop();
        if (_isLoadingState) return;
        SyncControlsToConfig();
        _config.SaveToDisk();
    }

    // ==================== DYNAMIC MULTI-COLUMN GRID RENDERING ====================

    public void ReloadTargetRows()
    {
        if (!_isLoadingState && _cellValues.Count > 0)
            SyncControlsToConfig();

        bool prevLoading = _isLoadingState;
        _isLoadingState = true;
        try
        {
            _profiles.Clear();
            _cellValues.Clear();

            var targets = _getOrderedSyncedProfiles();
            var savedMatrix = _config.BatchDistinctColumns;
            var legacy1 = _config.BatchDistinctTexts ?? new List<string>();
            var legacy2 = _config.BatchDistinctTexts2 ?? new List<string>();

            for (int r = 0; r < targets.Count; r++)
            {
                _profiles.Add(targets[r]);
                var row = new List<string>(_colCount);
                for (int c = 0; c < _colCount; c++)
                {
                    string val = "";
                    if (savedMatrix != null && r < savedMatrix.Count && savedMatrix[r] != null && c < savedMatrix[r].Count)
                        val = savedMatrix[r][c] ?? "";
                    else if (savedMatrix == null)
                    {
                        if (c == 0 && r < legacy1.Count) val = legacy1[r] ?? "";
                        else if (c == 1 && r < legacy2.Count) val = legacy2[r] ?? "";
                    }
                    row.Add(val);
                }
                _cellValues.Add(row);
            }

            EnsureLinksMatchColCount();
            RebuildDistinctTable();
        }
        finally
        {
            _isLoadingState = prevLoading;
        }
    }

    private double ComputeColumnWidth()
    {
        if (_colCount == 1)
        {
            double avail = SvGridBody.ViewportWidth > 120 ? SvGridBody.ViewportWidth - 2 : 380;
            return Math.Max(220, avail);
        }
        return MultiColWidth;
    }

    private void RebuildDistinctTable()
    {
        _isRebuildingGrid = true;
        try
        {
            _cellBoxes.Clear();
            ColHeadersPanel.Children.Clear();
            FixedEnvRowsPanel.Children.Clear();
            GridRowsPanel.Children.Clear();

            TxtColCountBadge.Text = $"{_colCount} 列";
            BadgeColCount.Visibility = _activeTab == 0 ? Visibility.Visible : Visibility.Collapsed;
            BtnAddColumn.Opacity = _colCount >= MaxInputColumns ? 0.45 : 1.0;
            TxtAddColTip.Text = _colCount >= MaxInputColumns
                ? $"已达最大列数上限（{MaxInputColumns} 列）"
                : "增加连续输入项可在网页中一次输入多个文本框，如助记词或注册表单";

            double colW = ComputeColumnWidth();

            // 1. Build Header Columns + Inter-Column Connectors
            for (int c = 0; c < _colCount; c++)
            {
                int colIdx = c;
                string title = c == 0 ? "文本" : $"文本{c}";

                var hdrBorder = new Border
                {
                    Width = colW,
                    Height = 38,
                    BorderBrush = BorderSoftBrush,
                    BorderThickness = new Thickness(c == 0 ? 0 : 1, 0, 0, 0),
                    Background = System.Windows.Media.Brushes.Transparent,
                    Padding = new Thickness(10, 0, 6, 0),
                };
                var hdrGrid = new Grid();
                hdrGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                hdrGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var titleTxt = new TextBlock
                {
                    Text = title,
                    FontSize = 12.5,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = TextPrimaryBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                };
                Grid.SetColumn(titleTxt, 0);

                var menuBtn = new System.Windows.Controls.Button
                {
                    Style = (Style)FindResource("MlIconBtn"),
                    Width = 24,
                    Height = 24,
                    Content = "⋯",
                    FontSize = 13,
                    ToolTip = "列操作（清空 / 删除 / 填充随机文本）",
                    VerticalAlignment = VerticalAlignment.Center,
                };
                menuBtn.Click += (s, _) =>
                {
                    _activeMenuCol = colIdx;
                    BtnMenuColDelete.Visibility = _colCount > 1 ? Visibility.Visible : Visibility.Collapsed;
                    PopupColMenu.PlacementTarget = s as UIElement;
                    PopupColMenu.IsOpen = true;
                };
                Grid.SetColumn(menuBtn, 1);

                hdrGrid.Children.Add(titleTxt);
                hdrGrid.Children.Add(menuBtn);
                hdrBorder.Child = hdrGrid;
                ColHeadersPanel.Children.Add(hdrBorder);

                // Inter-column connector pill between col c and col c+1
                if (c < _colCount - 1)
                {
                    int linkIdx = c;
                    var link = _links[linkIdx];
                    bool isEnter = string.Equals(link.Value, BatchLinkSeparator.Enter, StringComparison.Ordinal);

                    var linkSlot = new Border
                    {
                        Width = LinkColWidth,
                        Height = 38,
                        BorderBrush = BorderSoftBrush,
                        BorderThickness = new Thickness(1, 0, 0, 0),
                        Background = System.Windows.Media.Brushes.Transparent,
                    };

                    var iconBgIdle = isEnter ? BrushFrom("#D97706") : BrushFrom("#4B5563");
                    var iconBgHover = isEnter ? BrushFrom("#B45309") : BrushFrom("#386BFF");
                    var pill = new Border
                    {
                        Background = iconBgIdle,
                        CornerRadius = new CornerRadius(5),
                        Padding = isEnter ? new Thickness(5, 3, 5, 3) : new Thickness(4, 3, 4, 3),
                        MinWidth = 22,
                        Height = 22,
                        HorizontalAlignment = System.Windows.HorizontalAlignment.Center,
                        VerticalAlignment = VerticalAlignment.Center,
                        Cursor = System.Windows.Input.Cursors.Hand,
                    };

                    var pillContent = new StackPanel
                    {
                        Orientation = System.Windows.Controls.Orientation.Horizontal,
                        HorizontalAlignment = System.Windows.HorizontalAlignment.Center,
                        VerticalAlignment = VerticalAlignment.Center,
                    };
                    pillContent.Children.Add(CreateKeyArrowIcon(isEnter, size: 13, strokeColor: System.Windows.Media.Brushes.White));
                    if (isEnter)
                    {
                        pillContent.Children.Add(new TextBlock
                        {
                            Text = $"{link.EnterDelay:0.#}s",
                            FontSize = 10,
                            FontWeight = FontWeights.SemiBold,
                            Foreground = System.Windows.Media.Brushes.White,
                            VerticalAlignment = VerticalAlignment.Center,
                            Margin = new Thickness(3, 0, 0, 0),
                        });
                    }
                    pill.Child = pillContent;

                    pill.MouseEnter += (_, _) =>
                    {
                        pill.Background = iconBgHover;
                        if (!PopupLinkConfig.IsOpen)
                            ShowLinkHoverTooltip(pill, isEnter, link.EnterDelay);
                    };
                    pill.MouseLeave += (_, _) =>
                    {
                        pill.Background = iconBgIdle;
                        PopupLinkHoverTip.IsOpen = false;
                    };
                    pill.MouseLeftButtonUp += (_, _) =>
                    {
                        PopupLinkHoverTip.IsOpen = false;
                        OpenLinkConfigPopup(linkIdx, pill);
                    };

                    linkSlot.Child = pill;
                    ColHeadersPanel.Children.Add(linkSlot);
                }
            }

            // 2. Empty state check
            bool hasRows = _profiles.Count > 0;
            TxtEmptyDistinct.Visibility = hasRows ? Visibility.Collapsed : Visibility.Visible;
            if (!hasRows) return;

            // 3. Build Fixed Left Env Rows + Scrollable Right Cells
            for (int r = 0; r < _profiles.Count; r++)
            {
                int rowIdx = r;
                var profile = _profiles[r];

                // Left pinned env cell with hover clear-row icon
                var envBorder = new Border
                {
                    Height = RowHeight,
                    Background = System.Windows.Media.Brushes.White,
                    BorderBrush = BorderSoftBrush,
                    BorderThickness = new Thickness(0, 0, 0, 1),
                    Padding = new Thickness(10, 0, 6, 0),
                };
                var envGrid = new Grid();
                envGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                envGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var envTxt = new TextBlock
                {
                    Text = profile.ShortNo,
                    FontSize = 12.5,
                    Foreground = TextSecondaryBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                    ToolTip = profile.ShortNo,
                };
                Grid.SetColumn(envTxt, 0);

                var clearRowBtn = new System.Windows.Controls.Button
                {
                    Style = (Style)FindResource("MlIconBtn"),
                    Width = 20,
                    Height = 20,
                    Content = "×",
                    FontSize = 12,
                    ToolTip = "清空该行所有列",
                    Visibility = Visibility.Collapsed,
                    VerticalAlignment = VerticalAlignment.Center,
                };
                clearRowBtn.Click += (_, _) => ClearSingleRow(rowIdx);
                Grid.SetColumn(clearRowBtn, 1);

                envBorder.MouseEnter += (_, _) =>
                {
                    envBorder.Background = RowHoverBg;
                    clearRowBtn.Visibility = Visibility.Visible;
                };
                envBorder.MouseLeave += (_, _) =>
                {
                    envBorder.Background = System.Windows.Media.Brushes.White;
                    clearRowBtn.Visibility = Visibility.Collapsed;
                };

                envGrid.Children.Add(envTxt);
                envGrid.Children.Add(clearRowBtn);
                envBorder.Child = envGrid;
                FixedEnvRowsPanel.Children.Add(envBorder);

                // Right scrollable row panel
                var rowPanel = new StackPanel
                {
                    Orientation = System.Windows.Controls.Orientation.Horizontal,
                    Height = RowHeight,
                };

                for (int c = 0; c < _colCount; c++)
                {
                    int colIdx = c;
                    string cellText = c < _cellValues[r].Count ? _cellValues[r][c] : "";

                    var cellBorder = new Border
                    {
                        Width = colW,
                        Height = RowHeight,
                        Background = System.Windows.Media.Brushes.White,
                        BorderBrush = BorderSoftBrush,
                        BorderThickness = new Thickness(c == 0 ? 0 : 1, 0, 0, 1),
                    };

                    var tb = new System.Windows.Controls.TextBox
                    {
                        Text = cellText,
                        BorderThickness = new Thickness(0),
                        Background = System.Windows.Media.Brushes.Transparent,
                        Padding = new Thickness(10, 8, 10, 8),
                        FontSize = 12.5,
                        Foreground = TextPrimaryBrush,
                        VerticalContentAlignment = VerticalAlignment.Center,
                        CaretBrush = HelpHoverBorder,
                    };

                    tb.TextChanged += (_, _) =>
                    {
                        if (_isRebuildingGrid || _isLoadingState) return;
                        if (rowIdx < _cellValues.Count && colIdx < _cellValues[rowIdx].Count)
                        {
                            _cellValues[rowIdx][colIdx] = tb.Text ?? "";
                            SchedulePersist();
                        }
                    };
                    tb.GotFocus += (_, _) =>
                    {
                        cellBorder.Background = RowHoverBg;
                    };
                    tb.LostFocus += (_, _) =>
                    {
                        cellBorder.Background = System.Windows.Media.Brushes.White;
                        SchedulePersist();
                    };
                    tb.PreviewKeyDown += (_, ke) => HandleCellKeyDown(rowIdx, colIdx, ke);
                    System.Windows.DataObject.AddPastingHandler(tb, (_, pe) => HandleCellPasting(rowIdx, colIdx, pe));

                    _cellBoxes[(rowIdx, colIdx)] = tb;
                    cellBorder.Child = tb;
                    rowPanel.Children.Add(cellBorder);

                    // Visual connector divider slot matching header width
                    if (c < _colCount - 1)
                    {
                        bool isEnter = string.Equals(_links[c].Value, BatchLinkSeparator.Enter, StringComparison.Ordinal);
                        var sepSlot = new Border
                        {
                            Width = LinkColWidth,
                            Height = RowHeight,
                            Background = BrushFrom("#FAFBFC"),
                            BorderBrush = BorderSoftBrush,
                            BorderThickness = new Thickness(1, 0, 0, 1),
                        };
                        var arrow = CreateKeyArrowIcon(isEnter, size: 12, strokeColor: isEnter ? EnterPillFg : BrushFrom("#CBD5E1"));
                        arrow.HorizontalAlignment = System.Windows.HorizontalAlignment.Center;
                        arrow.VerticalAlignment = VerticalAlignment.Center;
                        sepSlot.Child = arrow;
                        rowPanel.Children.Add(sepSlot);
                    }
                }

                GridRowsPanel.Children.Add(rowPanel);
            }
        }
        finally
        {
            _isRebuildingGrid = false;
        }
    }

    private void SvGridBody_ScrollChanged(object sender, ScrollChangedEventArgs e)
    {
        if (Math.Abs(SvFixedEnv.VerticalOffset - e.VerticalOffset) > 0.5)
            SvFixedEnv.ScrollToVerticalOffset(e.VerticalOffset);
        if (Math.Abs(SvColHeaders.HorizontalOffset - e.HorizontalOffset) > 0.5)
            SvColHeaders.ScrollToHorizontalOffset(e.HorizontalOffset);
    }

    private void SvFixedEnv_PreviewMouseWheel(object sender, MouseWheelEventArgs e)
    {
        SvGridBody.ScrollToVerticalOffset(SvGridBody.VerticalOffset - e.Delta * 0.4);
        e.Handled = true;
    }

    private void SvGridBody_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        if (_colCount == 1 && !_isRebuildingGrid && Math.Abs(e.NewSize.Width - e.PreviousSize.Width) > 2)
        {
            RebuildDistinctTable();
        }
    }

    // ==================== CELL KEYBOARD NAVIGATION ====================

    private void HandleCellKeyDown(int row, int col, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            FocusCell(row + 1, col);
        }
        else if (e.Key == Key.Tab)
        {
            e.Handled = true;
            bool shift = (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift;
            FocusCell(row, shift ? col - 1 : col + 1);
        }
    }

    private void FocusCell(int row, int col)
    {
        if (_cellBoxes.TryGetValue((row, col), out var target))
        {
            target.Focus();
            target.SelectAll();
            target.BringIntoView();
        }
    }

    // ==================== COLUMN / ROW / LINK OPERATIONS ====================

    private void ClearSingleRow(int rowIdx)
    {
        if (rowIdx < 0 || rowIdx >= _cellValues.Count) return;
        for (int c = 0; c < _cellValues[rowIdx].Count; c++)
            _cellValues[rowIdx][c] = "";
        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint($"已清空 {_profiles[rowIdx].ShortNo} 所在行");
    }

    private void BtnAddColumn_Click(object sender, MouseButtonEventArgs e)
    {
        if (_colCount >= MaxInputColumns)
        {
            ShowHint($"最多支持 {MaxInputColumns} 个连续输入列");
            return;
        }

        _colCount++;
        foreach (var row in _cellValues)
            row.Add("");
        EnsureLinksMatchColCount();

        if (_colCount == 2 && Width < 660)
            Width = 680;

        RebuildDistinctTable();
        PersistBatchStateNow();
        Dispatcher.BeginInvoke(() => SvGridBody.ScrollToRightEnd(), DispatcherPriority.Loaded);
        ShowHint($"已新增输入列「文本{_colCount - 1}」（共 {_colCount} 列）");
    }

    private void BtnAddColumn_MouseEnter(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (_colCount < MaxInputColumns)
        {
            BtnAddColumn.Background = AddColHoverBg;
            BtnAddColumn.BorderBrush = AddColHoverBorder;
        }
        PopupAddColTip.IsOpen = true;
        UiMotion.PlayPopupEntrance(PopupAddColTipRoot, 140);
    }

    private void BtnAddColumn_MouseLeave(object sender, System.Windows.Input.MouseEventArgs e)
    {
        BtnAddColumn.Background = AddColIdleBg;
        BtnAddColumn.BorderBrush = AddColIdleBorder;
        PopupAddColTip.IsOpen = false;
    }

    private static Viewbox CreateKeyArrowIcon(bool isEnter, double size, System.Windows.Media.Brush strokeColor)
    {
        var path = new System.Windows.Shapes.Path
        {
            Stroke = strokeColor,
            StrokeThickness = 2.2,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
            StrokeLineJoin = PenLineJoin.Round,
            Fill = System.Windows.Media.Brushes.Transparent,
            // Tab: 横向右箭头 + 竖挡线 (→|); Enter: 标准键盘回车键折线箭头 (↵)
            Data = Geometry.Parse(isEnter
                ? "M19,6.5 V13.5 H5.5 M10,9 L5.5,13.5 L10,18"
                : "M3,12 H15 M11,8 L15,12 L11,16 M19,6.5 V17.5"),
        };
        var canvas = new Canvas { Width = 24, Height = 24 };
        canvas.Children.Add(path);
        return new Viewbox
        {
            Width = size,
            Height = size,
            Child = canvas,
            VerticalAlignment = VerticalAlignment.Center,
        };
    }

    private static InlineUIContainer CreateInlineKeyBadge(bool isEnter)
    {
        var badge = new Border
        {
            Background = isEnter ? BrushFrom("#D97706") : BrushFrom("#525866"),
            CornerRadius = new CornerRadius(4),
            Width = 18,
            Height = 18,
            Margin = new Thickness(3, 0, 3, -3),
            VerticalAlignment = VerticalAlignment.Center,
            Child = CreateKeyArrowIcon(isEnter, size: 12, strokeColor: System.Windows.Media.Brushes.White),
        };
        return new InlineUIContainer(badge) { BaselineAlignment = BaselineAlignment.Center };
    }

    private void ShowLinkHoverTooltip(UIElement anchor, bool isEnter, double enterDelay)
    {
        TxtLinkHoverTip.Inlines.Clear();
        TxtLinkHoverTip.Inlines.Add(new Run("文本间默认“换行键 "));
        TxtLinkHoverTip.Inlines.Add(CreateInlineKeyBadge(isEnter: false));
        TxtLinkHoverTip.Inlines.Add(new Run(" 或 "));
        TxtLinkHoverTip.Inlines.Add(CreateInlineKeyBadge(isEnter: true));
        TxtLinkHoverTip.Inlines.Add(new Run("”连接，点击可修改"));
        if (isEnter)
        {
            TxtLinkHoverTip.Inlines.Add(new Run($"（当前：Enter，等待 {enterDelay:0.##}s）")
            {
                Foreground = BrushFrom("#FCD34D"),
            });
        }

        PopupLinkHoverTip.PlacementTarget = anchor;
        PopupLinkHoverTip.IsOpen = true;
        UiMotion.PlayPopupEntrance(PopupLinkHoverTipRoot, 140);
    }

    private void PopupColMenu_Opened(object? sender, EventArgs e)
        => UiMotion.PlayPopupEntrance(PopupColMenuRoot, 150);

    private void MenuColClear_Click(object sender, RoutedEventArgs e)
    {
        PopupColMenu.IsOpen = false;
        if (_activeMenuCol < 0 || _activeMenuCol >= _colCount) return;
        foreach (var row in _cellValues)
        {
            if (_activeMenuCol < row.Count) row[_activeMenuCol] = "";
        }
        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint($"已清空「{(_activeMenuCol == 0 ? "文本" : $"文本{_activeMenuCol}")}」列");
    }

    private void MenuColDelete_Click(object sender, RoutedEventArgs e)
    {
        PopupColMenu.IsOpen = false;
        if (_colCount <= 1 || _activeMenuCol < 0 || _activeMenuCol >= _colCount) return;

        int colIdx = _activeMenuCol;
        bool isLast = colIdx == _colCount - 1;

        foreach (var row in _cellValues)
        {
            if (colIdx < row.Count) row.RemoveAt(colIdx);
        }

        // MoreLogin rule: deleting last column removes the link before it (n === last ? n - 1 : n)
        int linkToRemove = isLast ? colIdx - 1 : colIdx;
        if (linkToRemove >= 0 && linkToRemove < _links.Count)
            _links.RemoveAt(linkToRemove);

        _colCount--;
        EnsureLinksMatchColCount();
        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint($"已删除列，当前剩余 {_colCount} 列");
    }

    private void MenuColRandomFill_Click(object sender, RoutedEventArgs e)
    {
        PopupColMenu.IsOpen = false;
        if (_activeMenuCol < 0 || _activeMenuCol >= _colCount) return;
        string colTitle = _activeMenuCol == 0 ? "文本" : $"文本{_activeMenuCol}";
        TxtRandomFillTitle.Text = $"填充随机文本 · {colTitle}";
        PopupRandomFill.IsOpen = true;
    }

    private void PopupRandomFill_Opened(object? sender, EventArgs e)
        => UiMotion.PlayPopupEntrance(PopupRandomFillRoot, 165);

    private void BtnRandomFillCancel_Click(object sender, RoutedEventArgs e)
        => PopupRandomFill.IsOpen = false;

    private void BtnRandomFillApply_Click(object sender, RoutedEventArgs e)
    {
        if (_activeMenuCol < 0 || _activeMenuCol >= _colCount)
        {
            PopupRandomFill.IsOpen = false;
            return;
        }

        if (!int.TryParse(TxtRandFillLen.Text?.Trim(), out int len)) len = 8;
        len = Math.Clamp(len, 1, 64);

        var pool = new StringBuilder();
        if (ChkRandLower.IsChecked == true) pool.Append("abcdefghijklmnopqrstuvwxyz");
        if (ChkRandUpper.IsChecked == true) pool.Append("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
        if (ChkRandDigit.IsChecked == true) pool.Append("0123456789");
        if (ChkRandSymbol.IsChecked == true) pool.Append("!@#$%^&*_-");
        if (pool.Length == 0) pool.Append("abcdefghijklmnopqrstuvwxyz0123456789");

        string chars = pool.ToString();
        string prefix = TxtRandFillPrefix.Text ?? "";

        foreach (var row in _cellValues)
        {
            var sb = new StringBuilder(prefix.Length + len);
            sb.Append(prefix);
            for (int i = 0; i < len; i++)
                sb.Append(chars[RandomNumberGenerator.GetInt32(chars.Length)]);
            if (_activeMenuCol < row.Count)
                row[_activeMenuCol] = sb.ToString();
        }

        PopupRandomFill.IsOpen = false;
        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint("填充成功");
    }

    // ==================== INTER-COLUMN LINK POPOVER ====================

    private void OpenLinkConfigPopup(int linkIdx, UIElement anchor)
    {
        if (linkIdx < 0 || linkIdx >= _links.Count) return;
        _activeLinkIndex = linkIdx;
        RefreshLinkPopupUi();
        PopupLinkConfig.PlacementTarget = anchor;
        PopupLinkConfig.IsOpen = true;
    }

    private void PopupLinkConfig_Opened(object? sender, EventArgs e)
        => UiMotion.PlayPopupEntrance(PopupLinkConfigRoot, 155);

    private void RefreshLinkPopupUi()
    {
        if (_activeLinkIndex < 0 || _activeLinkIndex >= _links.Count) return;
        var link = _links[_activeLinkIndex];
        bool isEnter = string.Equals(link.Value, BatchLinkSeparator.Enter, StringComparison.Ordinal);

        StyleLinkTabBtn(BtnLinkTab, !isEnter);
        StyleLinkTabBtn(BtnLinkEnter, isEnter);
        PanelEnterDelay.Visibility = isEnter ? Visibility.Visible : Visibility.Collapsed;
        TxtEnterDelaySec.Text = link.EnterDelay.ToString("0.##", CultureInfo.InvariantCulture);
    }

    private static void StyleLinkTabBtn(System.Windows.Controls.Button btn, bool active)
    {
        btn.Background = active ? ActiveSegmentBg : System.Windows.Media.Brushes.Transparent;
        btn.Foreground = active ? TabPillFg : TextMutedBrush;
        btn.FontWeight = active ? FontWeights.SemiBold : FontWeights.Medium;
        btn.Effect = active
            ? new DropShadowEffect { BlurRadius = 4, ShadowDepth = 1, Opacity = 0.08, Color = System.Windows.Media.Color.FromRgb(15, 23, 42) }
            : null;
    }

    private void BtnLinkTab_Click(object sender, RoutedEventArgs e)
    {
        if (_activeLinkIndex < 0 || _activeLinkIndex >= _links.Count) return;
        _links[_activeLinkIndex].Value = BatchLinkSeparator.Tab;
        RefreshLinkPopupUi();
        RebuildDistinctTable();
        SchedulePersist();
    }

    private void BtnLinkEnter_Click(object sender, RoutedEventArgs e)
    {
        if (_activeLinkIndex < 0 || _activeLinkIndex >= _links.Count) return;
        _links[_activeLinkIndex].Value = BatchLinkSeparator.Enter;
        _links[_activeLinkIndex].EnterDelay = NormalizeEnterDelay(_links[_activeLinkIndex].EnterDelay);
        RefreshLinkPopupUi();
        RebuildDistinctTable();
        SchedulePersist();
    }

    private void TxtEnterDelaySec_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (_activeLinkIndex < 0 || _activeLinkIndex >= _links.Count) return;
        if (double.TryParse(TxtEnterDelaySec.Text?.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out double sec) && sec >= 1.0)
        {
            _links[_activeLinkIndex].EnterDelay = Math.Round(Math.Clamp(sec, 1.0, 300.0), 2);
            SchedulePersist();
        }
    }

    private void TxtEnterDelaySec_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_activeLinkIndex < 0 || _activeLinkIndex >= _links.Count) return;
        string raw = TxtEnterDelaySec.Text?.Trim() ?? "";
        double parsed = double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out double v)
            ? NormalizeEnterDelay(v)
            : 5.0;
        _links[_activeLinkIndex].EnterDelay = parsed;
        TxtEnterDelaySec.Text = parsed.ToString("0.##", CultureInfo.InvariantCulture);
        RebuildDistinctTable();
        SchedulePersist();
    }

    // ==================== SMART 2D PASTE (MORELOGIN SECTION 4.5) ====================

    private void BtnPasteClipboard_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            if (System.Windows.Clipboard.ContainsText())
                DistributePastedGrid(System.Windows.Clipboard.GetText(), startRow: 0, startCol: 0);
        }
        catch { }
    }

    private void HandleCellPasting(int rowIdx, int colIdx, DataObjectPastingEventArgs e)
    {
        if (!e.DataObject.GetDataPresent(System.Windows.DataFormats.UnicodeText)) return;
        string raw = e.DataObject.GetData(System.Windows.DataFormats.UnicodeText) as string ?? "";
        if (string.IsNullOrEmpty(raw)) return;

        bool autoSplit = ChkCustomDelimiter.IsChecked == true;
        string sepKey = autoSplit ? GetComboTag(CmbSplitSeparator, "tab") : "tab";
        bool hasMultiLine = raw.Contains('\n');
        bool hasDelim = sepKey switch
        {
            "space" => Regex.IsMatch(raw, @"[ \t]+"),
            "comma" => raw.Contains(','),
            "semicolon" => raw.Contains(';'),
            _ => raw.Contains('\t'),
        };

        if (hasMultiLine || hasDelim)
        {
            DistributePastedGrid(raw, rowIdx, colIdx);
            e.CancelCommand();
        }
    }

    private void DistributePastedGrid(string raw, int startRow, int startCol)
    {
        if (_profiles.Count == 0) return;

        bool autoSplit = ChkCustomDelimiter.IsChecked == true;
        string sepKey = autoSplit ? GetComboTag(CmbSplitSeparator, "tab") : "tab";
        string splitType = GetComboTag(CmbSplitType, "Tab");
        int groupCount = autoSplit && int.TryParse(GetComboTag(CmbSplitGroupCount, "1"), out int gc)
            ? Math.Clamp(gc, 1, 5)
            : 1;

        // Normalize CRLF -> LF and pop trailing empty line caused by final newline
        var rawLines = raw.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n').ToList();
        if (rawLines.Count > 1 && string.IsNullOrEmpty(rawLines[^1]))
            rawLines.RemoveAt(rawLines.Count - 1);

        var grid = new List<List<string>>(rawLines.Count);
        int maxColsInPaste = 1;

        foreach (string line in rawLines)
        {
            List<string> cells = ParseDelimitedLine(line, sepKey);
            if (autoSplit && groupCount > 1 && cells.Count > groupCount)
            {
                // MoreLogin rule: insert empty spacer column between every groupCount cells
                var grouped = new List<string>(cells.Count + cells.Count / groupCount);
                for (int i = 0; i < cells.Count; i++)
                {
                    if (i > 0 && i % groupCount == 0) grouped.Add("");
                    grouped.Add(cells[i]);
                }
                cells = grouped;
            }

            int allowedCols = Math.Max(1, MaxInputColumns - startCol);
            if (cells.Count > allowedCols)
                cells = cells.Take(allowedCols).ToList();

            if (cells.Count > maxColsInPaste) maxColsInPaste = cells.Count;
            grid.Add(cells);
        }

        // Dynamically expand columns if pasted columns exceed current count
        int requiredColCount = Math.Min(MaxInputColumns, startCol + maxColsInPaste);
        int prevColCount = _colCount;
        if (requiredColCount > _colCount)
        {
            int added = requiredColCount - _colCount;
            _colCount = requiredColCount;
            foreach (var row in _cellValues)
            {
                for (int k = 0; k < added; k++) row.Add("");
            }
            EnsureLinksMatchColCount();
            if (_colCount >= 2 && Width < 660) Width = 680;
        }

        // If autoSplit enabled, set connectors for spanned/new columns per splitType
        if (autoSplit && maxColsInPaste > 1)
        {
            string linkVal = string.Equals(splitType, "Enter", StringComparison.OrdinalIgnoreCase)
                ? BatchLinkSeparator.Enter
                : BatchLinkSeparator.Tab;
            int endLink = Math.Min(_links.Count, startCol + maxColsInPaste - 1);
            for (int l = Math.Max(0, startCol); l < endLink; l++)
            {
                _links[l].Value = linkVal;
                if (linkVal == BatchLinkSeparator.Enter)
                    _links[l].EnterDelay = NormalizeEnterDelay(_links[l].EnterDelay);
            }
        }

        int filledRows = 0;
        for (int i = 0; i < grid.Count && (startRow + i) < _cellValues.Count; i++)
        {
            var src = grid[i];
            var dst = _cellValues[startRow + i];
            for (int c = 0; c < src.Count && (startCol + c) < _colCount; c++)
                dst[startCol + c] = src[c];
            filledRows++;
        }

        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint($"已自动填充 {filledRows} 行 × {maxColsInPaste} 列");
    }

    private static List<string> ParseDelimitedLine(string line, string sepKey)
    {
        if (sepKey == "space")
        {
            return Regex.Split(line.Trim(), @"\s+").Where(s => s.Length > 0).ToList() is { Count: > 0 } parts
                ? parts
                : new List<string> { "" };
        }

        char delim = sepKey switch
        {
            "comma" => ',',
            "semicolon" => ';',
            _ => '\t',
        };

        var result = new List<string>();
        var cur = new StringBuilder();
        bool inQuotes = false;
        for (int i = 0; i < line.Length; i++)
        {
            char ch = line[i];
            if (inQuotes)
            {
                if (ch == '"')
                {
                    if (i + 1 < line.Length && line[i + 1] == '"') { cur.Append('"'); i++; }
                    else inQuotes = false;
                }
                else cur.Append(ch);
            }
            else
            {
                if (ch == '"' && cur.Length == 0) inQuotes = true;
                else if (ch == delim)
                {
                    result.Add(cur.ToString());
                    cur.Clear();
                }
                else cur.Append(ch);
            }
        }
        result.Add(cur.ToString());
        return result;
    }

    // ==================== WINDOW & TAB CONTROLS ====================

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed)
            try { DragMove(); } catch { }
    }

    private void BtnClose_Click(object sender, RoutedEventArgs e)
    {
        CloseDelayPreview();
        PersistBatchStateNow();
        UiMotion.PlayDialogExit(DialogRoot, () => Hide(), 130);
    }

    private void SwitchTab(int idx)
    {
        _activeTab = idx;
        var blue = BrushFrom("#386BFF");
        var transparent = System.Windows.Media.Brushes.Transparent;
        var dark = TextPrimaryBrush;
        var gray = BrushFrom("#646A73");

        TabInd0.BorderBrush = idx == 0 ? blue : transparent;
        TabInd1.BorderBrush = idx == 1 ? blue : transparent;
        TabInd2.BorderBrush = idx == 2 ? blue : transparent;

        TabTxt0.Foreground = idx == 0 ? dark : gray;
        TabTxt1.Foreground = idx == 1 ? dark : gray;
        TabTxt2.Foreground = idx == 2 ? dark : gray;
        TabTxt0.FontWeight = idx == 0 ? FontWeights.SemiBold : FontWeights.Normal;
        TabTxt1.FontWeight = idx == 1 ? FontWeights.SemiBold : FontWeights.Normal;
        TabTxt2.FontWeight = idx == 2 ? FontWeights.SemiBold : FontWeights.Normal;

        PanelDistinct.Visibility = idx == 0 ? Visibility.Visible : Visibility.Collapsed;
        PanelSame.Visibility = idx == 1 ? Visibility.Visible : Visibility.Collapsed;
        PanelRandom.Visibility = idx == 2 ? Visibility.Visible : Visibility.Collapsed;
        RowDelimiterOpt.Visibility = idx == 0 ? Visibility.Visible : Visibility.Collapsed;
        DistinctHeaderActions.Visibility = idx == 0 ? Visibility.Visible : Visibility.Collapsed;
        BadgeColCount.Visibility = idx == 0 ? Visibility.Visible : Visibility.Collapsed;
        SchedulePersist();
    }

    private void Tab0_Click(object sender, MouseButtonEventArgs e) => SwitchTab(0);
    private void Tab1_Click(object sender, MouseButtonEventArgs e) => SwitchTab(1);
    private void Tab2_Click(object sender, MouseButtonEventArgs e) => SwitchTab(2);

    private void ChkCustomDelimiter_Changed(object sender, RoutedEventArgs e)
    {
        bool show = ChkCustomDelimiter.IsChecked == true;
        PanelAutoSplitConfig.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        if (show) UiMotion.PlayToastEntrance(PanelAutoSplitConfig, 150);
        SchedulePersist();
    }

    private void AutoSplitOption_Changed(object sender, SelectionChangedEventArgs e)
    {
        SchedulePersist();
    }

    private void BtnExpandWidth_Click(object sender, RoutedEventArgs e)
    {
        _expanded = !_expanded;
        Width = _expanded ? 860 : 580;
        Height = _expanded ? 670 : 620;
    }

    private void BtnClearAllRows_Click(object sender, RoutedEventArgs e)
    {
        foreach (var row in _cellValues)
        {
            for (int c = 0; c < row.Count; c++) row[c] = "";
        }
        if (_config.BatchDistinctColumns != null)
        {
            foreach (var row in _config.BatchDistinctColumns)
            {
                for (int c = 0; c < row.Count; c++) row[c] = "";
            }
        }
        RebuildDistinctTable();
        PersistBatchStateNow();
        ShowHint("已清空全部单元格文本");
    }

    // ==================== EXECUTION (MORELOGIN ENTER-GROUPED SERIAL DISPATCH) ====================

    private sealed record ColumnGroup(List<int> ColIndices, double DelayBeforeSec, bool AddTrailingEnter);

    private List<ColumnGroup> BuildEnterSplitGroups()
    {
        var groups = new List<ColumnGroup>();
        var current = new List<int>();
        double pendingDelaySec = 0;

        for (int c = 0; c < _colCount; c++)
        {
            current.Add(c);
            bool isLastCol = c == _colCount - 1;
            bool isEnterAfter = !isLastCol && c < _links.Count &&
                                string.Equals(_links[c].Value, BatchLinkSeparator.Enter, StringComparison.Ordinal);

            if (isEnterAfter || isLastCol)
            {
                groups.Add(new ColumnGroup(
                    ColIndices: new List<int>(current),
                    DelayBeforeSec: pendingDelaySec,
                    AddTrailingEnter: isEnterAfter));
                current.Clear();
                pendingDelaySec = isEnterAfter ? NormalizeEnterDelay(_links[c].EnterDelay) : 0;
            }
        }
        return groups;
    }

    private async void BtnExecuteInput_Click(object sender, RoutedEventArgs e)
    {
        PersistBatchStateNow();
        ReloadTargetRows();
        var targets = _getOrderedSyncedProfiles();
        if (targets.Count == 0)
        {
            ShowHint("⚠️ 当前没有正在同步的环境");
            return;
        }

        // MoreLogin rule: auto-resume if sync is paused
        if (_syncService.IsPaused)
            _syncService.PauseResumeSync();

        bool clearFirst = ChkOverwrite.IsChecked == true;
        bool useDelay = ChkUseInputDelay.IsChecked == true;
        bool autoEnter = ChkAutoEnterAfter.IsChecked == true;
        BtnExecuteInput.IsEnabled = false;

        try
        {
            if (_activeTab == 0)
            {
                // 不同文本：按 Enter 连接符切分阶段，串行执行「组内 Tab 连续输入 → 组末 Enter → 等待 N 秒 → 下一组」
                var groups = BuildEnterSplitGroups();
                for (int g = 0; g < groups.Count; g++)
                {
                    var grp = groups[g];
                    if (g > 0 && grp.DelayBeforeSec > 0)
                    {
                        ShowHint($"等待 {grp.DelayBeforeSec:0.##}s 后继续输入第 {g + 1}/{groups.Count} 组…");
                        await Task.Delay(TimeSpan.FromSeconds(grp.DelayBeforeSec));
                    }

                    // 仅第 1 组触发焦点准备（main_win_not_click = g != 0）
                    if (g == 0)
                        await _syncService.PrepareBatchTargetsAsync(targets);

                    int groupIndex = g;
                    await Task.WhenAll(_profiles.Select(async (profile, rowIdx) =>
                    {
                        if (rowIdx >= _cellValues.Count) return;
                        var rowVals = _cellValues[rowIdx];

                        for (int k = 0; k < grp.ColIndices.Count; k++)
                        {
                            int colIdx = grp.ColIndices[k];
                            string val = colIdx < rowVals.Count ? (rowVals[colIdx] ?? "") : "";

                            if (k > 0)
                            {
                                await Task.Delay(45);
                                await _syncService.SendBatchSpecialKeyToProfileAsync(profile, 0x09, "Tab", "Tab");
                                await Task.Delay(45);
                            }

                            if (!string.IsNullOrEmpty(val) || (clearFirst && k == 0 && groupIndex == 0))
                            {
                                await _syncService.SendBatchTextToProfileAsync(profile, val, clearFirst, useDelay);
                            }
                        }

                        if (grp.AddTrailingEnter)
                        {
                            await Task.Delay(45);
                            await _syncService.SendBatchSpecialKeyToProfileAsync(profile, 0x0D, "Enter", "Enter");
                        }
                    }));
                }

                string groupDesc = groups.Count > 1 ? $"（分 {groups.Count} 组 Enter 串行执行）" : "";
                ShowHint($"✓ 已向 {_profiles.Count} 个环境分别填入 {_colCount} 列不同文本{groupDesc}");
            }
            else if (_activeTab == 1)
            {
                await _syncService.PrepareBatchTargetsAsync(targets);
                string text = TxtSameText.Text;
                await Task.WhenAll(targets.Select(p => _syncService.SendBatchTextToProfileAsync(p, text, clearFirst, useDelay)));
                ShowHint($"✓ 已向 {targets.Count} 个环境同步填入相同文本");
            }
            else
            {
                await _syncService.PrepareBatchTargetsAsync(targets);
                if (!TryParseDecimalWithScale(TxtRandomMin.Text, out decimal minVal, out int scale1) ||
                    !TryParseDecimalWithScale(TxtRandomMax.Text, out decimal maxVal, out int scale2))
                {
                    ShowHint("⚠️ 请输入有效的数字区间（最多支持小数点后 10 位）");
                    return;
                }
                if (maxVal < minVal) (minVal, maxVal) = (maxVal, minVal);
                int decimals = Math.Clamp(Math.Max(scale1, scale2), 0, 10);

                await Task.WhenAll(targets.Select(p =>
                {
                    string randStr = SampleRandomDecimalString(minVal, maxVal, decimals);
                    return _syncService.SendBatchTextToProfileAsync(p, randStr, clearFirst, useDelay);
                }));
                ShowHint($"✓ 已向 {targets.Count} 个环境填入 [{minVal} ~ {maxVal}] 随机数字");
            }

            if (autoEnter)
            {
                await Task.Delay(40);
                await Task.WhenAll(targets.Select(p => _syncService.SendBatchSpecialKeyToProfileAsync(p, 0x0D, "Enter", "Enter")));
            }

            var master = targets.FirstOrDefault(p => p.IsMaster);
            if (master != null && master.Hwnd != IntPtr.Zero)
            {
                IntPtr pop = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
                Win32.SetForegroundWindow(pop != IntPtr.Zero ? pop : master.Hwnd);
            }
        }
        finally
        {
            BtnExecuteInput.IsEnabled = true;
        }
    }

    private static bool TryParseDecimalWithScale(string raw, out decimal value, out int decimals)
    {
        decimals = 0;
        string s = raw.Trim();
        if (!decimal.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out value))
            return false;
        int dot = s.IndexOf('.');
        if (dot >= 0)
            decimals = Math.Clamp(s.Length - dot - 1, 0, 10);
        return true;
    }

    private static string SampleRandomDecimalString(decimal min, decimal max, int decimals)
    {
        if (max <= min) return min.ToString($"F{decimals}", CultureInfo.InvariantCulture);
        decimal factor = 1m;
        for (int i = 0; i < decimals; i++) factor *= 10m;

        decimal minStepsDec = Math.Ceiling(min * factor);
        decimal maxStepsDec = Math.Floor(max * factor);
        if (maxStepsDec >= minStepsDec && maxStepsDec - minStepsDec <= long.MaxValue - 2)
        {
            long lo = (long)minStepsDec;
            long hi = (long)maxStepsDec;
            long pick = Random.Shared.NextInt64(lo, hi + 1);
            decimal res = pick / factor;
            return res.ToString($"F{decimals}", CultureInfo.InvariantCulture);
        }

        double u = Random.Shared.NextDouble();
        decimal val = min + (decimal)u * (max - min);
        return Math.Round(val, decimals).ToString($"F{decimals}", CultureInfo.InvariantCulture);
    }

    private void ShowHint(string msg)
    {
        TxtStatusHint.Text = msg;
        TxtStatusHint.Visibility = Visibility.Visible;
        UiMotion.PlayToastEntrance(TxtStatusHint, 150);
    }
}
