using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Globalization;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

public class BatchRowVm : INotifyPropertyChanged
{
    private string _text = "";
    private string _text2 = "";
    private bool _showSecond;

    public required ProfileItem Profile { get; init; }
    public string EnvName => Profile.ShortNo;

    public string Text
    {
        get => _text;
        set { if (_text != value) { _text = value; OnPropertyChanged(nameof(Text)); } }
    }

    public string Text2
    {
        get => _text2;
        set { if (_text2 != value) { _text2 = value; OnPropertyChanged(nameof(Text2)); } }
    }

    public bool ShowSecond
    {
        get => _showSecond;
        set
        {
            if (_showSecond != value)
            {
                _showSecond = value;
                OnPropertyChanged(nameof(ShowSecond));
                OnPropertyChanged(nameof(SecondColVisibility));
                OnPropertyChanged(nameof(SecondColGridWidth));
            }
        }
    }

    public Visibility SecondColVisibility => _showSecond ? Visibility.Visible : Visibility.Collapsed;
    public GridLength SecondColGridWidth => _showSecond ? new GridLength(1, GridUnitType.Star) : new GridLength(0);

    public event PropertyChangedEventHandler? PropertyChanged;
    private void OnPropertyChanged(string name) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
}

public partial class BatchInputDialog : Window
{
    private readonly Func<IReadOnlyList<ProfileItem>> _getOrderedSyncedProfiles;
    private readonly GlobalInputSyncService _syncService;
    private readonly CdpController _cdp;
    private readonly SyncConfig _config;
    private readonly ObservableCollection<BatchRowVm> _rows = new();
    private readonly DispatcherTimer _saveDebounceTimer;
    private readonly DispatcherTimer _delayPreviewHideTimer;

    private static readonly SolidColorBrush HelpIdleBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#F1F5F9"));
    private static readonly SolidColorBrush HelpIdleBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#CBD5E1"));
    private static readonly SolidColorBrush HelpIdleFg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#64748B"));
    private static readonly SolidColorBrush HelpHoverBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EBF1FF"));
    private static readonly SolidColorBrush HelpHoverBorder = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));

    private int _activeTab;
    private bool _seqSecondColEnabled;
    private bool _expanded;
    private bool _isLoadingState;
    private bool _delayHelpHover;
    private bool _delayPopupHover;

    public BatchInputDialog(
        Func<IReadOnlyList<ProfileItem>> getOrderedSyncedProfiles,
        GlobalInputSyncService syncService,
        CdpController cdp,
        SyncConfig? config = null)
    {
        InitializeComponent();
        IsVisibleChanged += (_, _) =>
        {
            if (IsVisible) Services.UiMotion.PlayDialogEntrance(DialogRoot, 180);
        };
        _getOrderedSyncedProfiles = getOrderedSyncedProfiles;
        _syncService = syncService;
        _cdp = cdp;
        _config = config ?? SyncConfig.LoadOrDefault();
        _saveDebounceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        _saveDebounceTimer.Tick += (_, _) => PersistBatchStateNow();
        _delayPreviewHideTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(110) };
        _delayPreviewHideTimer.Tick += (_, _) =>
        {
            _delayPreviewHideTimer.Stop();
            if (!_delayHelpHover && !_delayPopupHover)
                CloseDelayPreview();
        };
        ListDistinctRows.ItemsSource = _rows;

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
            _seqSecondColEnabled = _config.BatchDistinctSecondColEnabled;
            ApplySequentialColUi();
            ChkOverwrite.IsChecked = _config.BatchOverwrite;
            ChkUseInputDelay.IsChecked = _config.BatchUseInputDelay;
            ChkAutoEnterAfter.IsChecked = _config.BatchAutoEnterAfter;
            ChkCustomDelimiter.IsChecked = _config.BatchCustomDelimiterEnabled;
            TxtDelimiter.Text = _config.BatchCustomDelimiter ?? "----";
            TxtDelimiter.Visibility = ChkCustomDelimiter.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
            SwitchTab(Math.Clamp(_config.BatchActiveTab, 0, 2));
        }
        finally
        {
            _isLoadingState = false;
        }
    }

    private void AttachPersistenceListeners()
    {
        TxtSameText.TextChanged += (_, _) => SchedulePersist();
        TxtRandomMin.TextChanged += (_, _) => SchedulePersist();
        TxtRandomMax.TextChanged += (_, _) => SchedulePersist();
        TxtDelimiter.TextChanged += (_, _) => SchedulePersist();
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

    private void ApplySequentialColUi()
    {
        ColHdrSeq2.Width = _seqSecondColEnabled ? new GridLength(1, GridUnitType.Star) : new GridLength(0);
        TxtCol1Title.Text = _seqSecondColEnabled ? "文本 1" : "文本";
        TxtSeqPlus.Text = _seqSecondColEnabled ? "✓" : "＋";
        if (_seqSecondColEnabled && Width < 600) Width = 620;
    }

    private void SchedulePersist()
    {
        if (_isLoadingState) return;
        _saveDebounceTimer.Stop();
        _saveDebounceTimer.Start();
    }

    private static void EnsureListCapacity(List<string> list, int minCount)
    {
        while (list.Count < minCount) list.Add("");
    }

    private void SyncControlsToConfig()
    {
        if (_isLoadingState) return;
        _config.BatchDistinctTexts ??= new();
        _config.BatchDistinctTexts2 ??= new();
        for (int i = 0; i < _rows.Count; i++)
        {
            EnsureListCapacity(_config.BatchDistinctTexts, i + 1);
            EnsureListCapacity(_config.BatchDistinctTexts2, i + 1);
            _config.BatchDistinctTexts[i] = _rows[i].Text ?? "";
            _config.BatchDistinctTexts2[i] = _rows[i].Text2 ?? "";
        }
        _config.BatchDistinctSecondColEnabled = _seqSecondColEnabled;
        _config.BatchSameText = TxtSameText.Text ?? "";
        _config.BatchRandomMin = TxtRandomMin.Text ?? "";
        _config.BatchRandomMax = TxtRandomMax.Text ?? "";
        _config.BatchActiveTab = _activeTab;
        _config.BatchOverwrite = ChkOverwrite.IsChecked == true;
        _config.BatchUseInputDelay = ChkUseInputDelay.IsChecked == true;
        _config.BatchAutoEnterAfter = ChkAutoEnterAfter.IsChecked == true;
        _config.BatchCustomDelimiterEnabled = ChkCustomDelimiter.IsChecked == true;
        _config.BatchCustomDelimiter = TxtDelimiter.Text ?? "----";
    }

    public void PersistBatchStateNow()
    {
        _saveDebounceTimer.Stop();
        if (_isLoadingState) return;
        SyncControlsToConfig();
        _config.SaveToDisk();
    }

    public void ReloadTargetRows()
    {
        if (!_isLoadingState && _rows.Count > 0)
            SyncControlsToConfig();

        bool prevLoading = _isLoadingState;
        _isLoadingState = true;
        try
        {
            _config.BatchDistinctTexts ??= new();
            _config.BatchDistinctTexts2 ??= new();
            _rows.Clear();
            var targets = _getOrderedSyncedProfiles();
            for (int idx = 0; idx < targets.Count; idx++)
            {
                int capturedIdx = idx;
                string saved1 = idx < _config.BatchDistinctTexts.Count ? (_config.BatchDistinctTexts[idx] ?? "") : "";
                string saved2 = idx < _config.BatchDistinctTexts2.Count ? (_config.BatchDistinctTexts2[idx] ?? "") : "";
                var vm = new BatchRowVm
                {
                    Profile = targets[idx],
                    Text = saved1,
                    Text2 = saved2,
                    ShowSecond = _seqSecondColEnabled,
                };
                vm.PropertyChanged += (_, args) =>
                {
                    if (_isLoadingState) return;
                    if (args.PropertyName == nameof(BatchRowVm.Text))
                    {
                        _config.BatchDistinctTexts ??= new();
                        EnsureListCapacity(_config.BatchDistinctTexts, capturedIdx + 1);
                        _config.BatchDistinctTexts[capturedIdx] = vm.Text ?? "";
                        SchedulePersist();
                    }
                    else if (args.PropertyName == nameof(BatchRowVm.Text2))
                    {
                        _config.BatchDistinctTexts2 ??= new();
                        EnsureListCapacity(_config.BatchDistinctTexts2, capturedIdx + 1);
                        _config.BatchDistinctTexts2[capturedIdx] = vm.Text2 ?? "";
                        SchedulePersist();
                    }
                };
                _rows.Add(vm);
            }
        }
        finally
        {
            _isLoadingState = prevLoading;
        }
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void BtnClose_Click(object sender, RoutedEventArgs e)
    {
        CloseDelayPreview();
        PersistBatchStateNow();
        Services.UiMotion.PlayDialogExit(DialogRoot, () => Hide(), 130);
    }

    private void SwitchTab(int idx)
    {
        _activeTab = idx;
        var blue = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
        var transparent = System.Windows.Media.Brushes.Transparent;
        var dark = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#1F2329"));
        var gray = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#646A73"));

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
        SchedulePersist();
    }

    private void Tab0_Click(object sender, MouseButtonEventArgs e) => SwitchTab(0);
    private void Tab1_Click(object sender, MouseButtonEventArgs e) => SwitchTab(1);
    private void Tab2_Click(object sender, MouseButtonEventArgs e) => SwitchTab(2);

    private void ChkCustomDelimiter_Changed(object sender, RoutedEventArgs e)
    {
        TxtDelimiter.Visibility = ChkCustomDelimiter.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
        SchedulePersist();
    }

    private void BtnExpandWidth_Click(object sender, RoutedEventArgs e)
    {
        _expanded = !_expanded;
        Width = _expanded ? 680 : 500;
    }

    private void BtnToggleSequentialCol_Click(object sender, MouseButtonEventArgs e)
    {
        _seqSecondColEnabled = !_seqSecondColEnabled;
        ApplySequentialColUi();
        foreach (var r in _rows) r.ShowSecond = _seqSecondColEnabled;
        SchedulePersist();
    }

    private void BtnClearAllRows_Click(object sender, RoutedEventArgs e)
    {
        _config.BatchDistinctTexts.Clear();
        _config.BatchDistinctTexts2.Clear();
        foreach (var r in _rows)
        {
            r.Text = "";
            r.Text2 = "";
        }
        PersistBatchStateNow();
        ShowHint("已清空表格文本");
    }

    private void BtnPasteClipboard_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            if (System.Windows.Clipboard.ContainsText())
                DistributePastedText(System.Windows.Clipboard.GetText(), startIndex: 0);
        }
        catch { }
    }

    private void RowTextBox_Pasting(object sender, DataObjectPastingEventArgs e)
    {
        if (!e.DataObject.GetDataPresent(System.Windows.DataFormats.UnicodeText)) return;
        string raw = e.DataObject.GetData(System.Windows.DataFormats.UnicodeText) as string ?? "";
        bool hasMultiLine = raw.Contains('\n');
        bool hasCustomDelim = ChkCustomDelimiter.IsChecked == true && !string.IsNullOrEmpty(TxtDelimiter.Text) && raw.Contains(TxtDelimiter.Text);

        if (hasMultiLine || hasCustomDelim)
        {
            int startIdx = 0;
            if (sender is FrameworkElement fe && fe.DataContext is BatchRowVm vm)
                startIdx = Math.Max(0, _rows.IndexOf(vm));

            DistributePastedText(raw, startIdx);
            e.CancelCommand();
        }
    }

    private void DistributePastedText(string raw, int startIndex)
    {
        string customDelim = ChkCustomDelimiter.IsChecked == true ? TxtDelimiter.Text : "";
        List<string> lines;

        if (!raw.Contains('\n') && !string.IsNullOrEmpty(customDelim) && !_seqSecondColEnabled)
        {
            lines = raw.Split(customDelim, StringSplitOptions.None).ToList();
        }
        else
        {
            lines = raw.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries).ToList();
        }

        for (int i = 0; i < lines.Count && (startIndex + i) < _rows.Count; i++)
        {
            string line = lines[i];
            var row = _rows[startIndex + i];

            string? colSep = !string.IsNullOrEmpty(customDelim) && line.Contains(customDelim) ? customDelim
                           : line.Contains('\t') ? "\t" : null;

            if (colSep != null)
            {
                var parts = line.Split(colSep, 2, StringSplitOptions.None);
                row.Text = parts[0].Trim();
                if (parts.Length > 1)
                {
                    if (!_seqSecondColEnabled)
                    {
                        _seqSecondColEnabled = true;
                        ApplySequentialColUi();
                        foreach (var r in _rows) r.ShowSecond = true;
                    }
                    row.Text2 = parts[1].Trim();
                }
            }
            else
            {
                row.Text = line;
            }
        }
        PersistBatchStateNow();
        ShowHint($"已自动填充 {Math.Min(lines.Count, _rows.Count - startIndex)} 行");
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

        bool clearFirst = ChkOverwrite.IsChecked == true;
        bool useDelay = ChkUseInputDelay.IsChecked == true;
        bool autoEnter = ChkAutoEnterAfter.IsChecked == true;
        BtnExecuteInput.IsEnabled = false;

        try
        {
            await _syncService.PrepareBatchTargetsAsync(targets);

            if (_activeTab == 0)
            {
                // 不同文本（支持 1 列或 2 列连续 Tab 输入！）
                await Task.WhenAll(_rows.Select(async row =>
                {
                    if (!string.IsNullOrEmpty(row.Text) || clearFirst)
                        await _syncService.SendBatchTextToProfileAsync(row.Profile, row.Text, clearFirst, useDelay);

                    if (_seqSecondColEnabled && (!string.IsNullOrEmpty(row.Text2) || clearFirst))
                    {
                        await Task.Delay(45);
                        await _syncService.SendBatchSpecialKeyToProfileAsync(row.Profile, 0x09, "Tab", "Tab");
                        await Task.Delay(45);
                        await _syncService.SendBatchTextToProfileAsync(row.Profile, row.Text2, clearFirst, useDelay);
                    }
                }));
                ShowHint($"✓ 已向 {_rows.Count} 个环境分别填入不同文本");
            }
            else if (_activeTab == 1)
            {
                // 相同文本
                string text = TxtSameText.Text;
                await Task.WhenAll(targets.Select(p => _syncService.SendBatchTextToProfileAsync(p, text, clearFirst, useDelay)));
                ShowHint($"✓ 已向 {targets.Count} 个环境同步填入相同文本");
            }
            else
            {
                // 随机数字（最多支持小数点后 10 位，1:1 复刻 MoreLogin Screenshot 6）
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

            // Return foreground focus to Master's active Extension Popup (if open) or Master browser window so bubble doesn't auto-dismiss!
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
    }
}
