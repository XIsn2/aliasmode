using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using AliasModeSync.Models;
using AliasModeSync.Native;
using AliasModeSync.Services;

namespace AliasModeSync;

public partial class MainWindow : Window, ISyncBarHost
{
    private const int HOTKEY_START_PAUSE = 9101; // Ctrl + Alt + S (MoreLogin: 开始/暂停同步)
    private const int HOTKEY_HIDE_BAR = 9102;    // Ctrl + Alt + H (MoreLogin: 隐藏/显示控制栏)
    private const int HOTKEY_SHOW_WINS = 9103;   // Ctrl + Alt + V (MoreLogin: 显示窗口)

    private readonly AliasModeClient _api = new();
    private readonly WindowTracker _tracker = new();
    private readonly CdpController _cdp = new();
    private readonly GlobalInputSyncService _syncService;
    private readonly ObservableCollection<ProfileItem> _profiles = new();
    private readonly ICollectionView _profilesView;
    private readonly DispatcherTimer _scanTimer;

    private HwndSource? _hwndSource;
    private FloatingBarWindow? _floatingBar;
    private BatchInputDialog? _batchInputDialog;
    private ProfileItem? _lastShiftAnchor;
    private int _scanBusy;
    private bool _initialFilterEvaluated;
    private HashSet<string>? _pendingSelect;

    public SyncConfig Config { get; } = SyncConfig.LoadOrDefault();

    public MainWindow(string? apiUrl = null, string? selectCsv = null)
    {
        InitializeComponent();
        if (!string.IsNullOrWhiteSpace(apiUrl)
            && Uri.TryCreate(apiUrl.Trim().TrimEnd('/'), UriKind.Absolute, out Uri? uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
        {
            _api.BaseUrl = uri.ToString().TrimEnd('/');
        }
        _pendingSelect = ParseSelect(selectCsv);
        DataContext = Config;

        _profilesView = CollectionViewSource.GetDefaultView(_profiles);
        _profilesView.Filter = FilterProfile;
        ListProfiles.ItemsSource = _profilesView;

        _syncService = new GlobalInputSyncService(
            GetMasterProfile,
            GetOrderedActiveSlaves,
            Config,
            _cdp,
            SetNotice);
        _syncService.StateChanged += OnSyncStateChanged;

        _scanTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1000) };
        _scanTimer.Tick += async (_, _) => await RefreshLiveWindowsAsync();

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        RegisterGlobalHotkeys();
        await ReloadProfilesFromAliasModeAsync();
        _scanTimer.Start();
    }

    private void MainWindow_Closing(object? sender, CancelEventArgs e)
    {
        Config.SaveToDisk();
        _scanTimer.Stop();
        UnregisterGlobalHotkeys();
        _batchInputDialog?.Close();
        _floatingBar?.Close();
        _syncService.Dispose();
        _cdp.Dispose();
    }

    private void RegisterGlobalHotkeys()
    {
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        _hwndSource = HwndSource.FromHwnd(hwnd);
        _hwndSource?.AddHook(WndProc);

        uint mods = Win32.MOD_CONTROL | Win32.MOD_ALT | Win32.MOD_NOREPEAT;
        Win32.RegisterHotKey(hwnd, HOTKEY_START_PAUSE, mods, 0x53); // S
        Win32.RegisterHotKey(hwnd, HOTKEY_HIDE_BAR, mods, 0x48);    // H
        Win32.RegisterHotKey(hwnd, HOTKEY_SHOW_WINS, mods, 0x56);   // V
    }

    private void UnregisterGlobalHotkeys()
    {
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            Win32.UnregisterHotKey(hwnd, HOTKEY_START_PAUSE);
            Win32.UnregisterHotKey(hwnd, HOTKEY_HIDE_BAR);
            Win32.UnregisterHotKey(hwnd, HOTKEY_SHOW_WINS);
        }
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == Win32.WM_HOTKEY)
        {
            int id = wParam.ToInt32();
            if (id == HOTKEY_START_PAUSE)
            {
                if (_syncService.IsSyncing) PauseOrResumeSync();
                else StartSyncAndEnterFloatingMode();
                handled = true;
            }
            else if (id == HOTKEY_HIDE_BAR)
            {
                if (_syncService.IsSyncing && _floatingBar != null)
                {
                    if (_floatingBar.IsVisible) _floatingBar.Hide();
                    else _floatingBar.Show();
                }
                handled = true;
            }
            else if (id == HOTKEY_SHOW_WINS)
            {
                BringSyncedWindowsToFront();
                handled = true;
            }
        }
        return IntPtr.Zero;
    }

    private bool FilterProfile(object obj)
    {
        if (obj is not ProfileItem p) return false;
        if (RbFilterRunning?.IsChecked == true && !p.IsRunning) return false;
        return true;
    }

    private void FilterTab_Changed(object sender, RoutedEventArgs e)
    {
        if (_profilesView == null) return;
        _profilesView.Refresh();
        UpdateCountsAndEmptyState();
    }

    public async Task ReloadProfilesFromAliasModeAsync()
    {
        bool online = await _api.CheckHealthAsync();
        if (!online)
        {
            BadgeApiStatus.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FEF3C7"));
            TxtApiStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#D97706"));
            TxtApiStatus.Text = "● 未连接 mlio";
            SetNotice($"请先启动本地 mlio 客户端 ({_api.BaseUrl})");
            await RefreshLiveWindowsAsync();
            return;
        }

        BadgeApiStatus.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#ECFDF5"));
        TxtApiStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#059669"));
        TxtApiStatus.Text = "● 在线";

        try
        {
            var fetched = await _api.FetchAllProfilesAsync();
            var prevMap = _profiles.ToDictionary(p => p.ProfileId, StringComparer.Ordinal);
            _profiles.Clear();
            foreach (var item in fetched)
            {
                if (prevMap.TryGetValue(item.ProfileId, out var prev))
                {
                    item.IsSelected = prev.IsSelected;
                    item.IsSynced = prev.IsSynced;
                    item.IsMaster = prev.IsMaster;
                    item.IsRunning = prev.IsRunning;
                    item.Pid = prev.Pid;
                    item.Hwnd = prev.Hwnd;
                    item.RenderHwnd = prev.RenderHwnd;
                    item.PopupHwnd = prev.PopupHwnd;
                    item.DebugPort = prev.DebugPort;
                    item.LaunchSequence = prev.LaunchSequence;
                }
                _profiles.Add(item);
            }
            await RefreshLiveWindowsAsync();
            ApplyPendingSelection();
        }
        catch (Exception ex)
        {
            SetNotice($"读取环境失败: {ex.Message}");
        }
    }

    private static HashSet<string>? ParseSelect(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv)) return null;
        var ids = csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(id => id.Length > 0)
            .ToHashSet(StringComparer.Ordinal);
        return ids.Count == 0 ? null : ids;
    }

    private void ApplyPendingSelection()
    {
        if (_pendingSelect == null || _profiles.Count == 0) return;
        var ids = _pendingSelect;
        _pendingSelect = null;
        foreach (var profile in _profiles)
        {
            bool hit = ids.Contains(profile.ProfileId);
            profile.IsSelected = hit;
            profile.IsSynced = hit;
            profile.IsMaster = false;
        }
        var first = _profiles.FirstOrDefault(profile => ids.Contains(profile.ProfileId));
        if (first != null)
        {
            first.IsMaster = true;
            first.IsSelected = true;
            first.IsSynced = true;
        }
        _profilesView.Refresh();
        UpdateCountsAndEmptyState();
    }

    public void ActivateFromExternal(string? selectCsv)
    {
        Dispatcher.Invoke(() =>
        {
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            Show();
            Activate();
            Topmost = true;
            Topmost = false;
            if (!string.IsNullOrWhiteSpace(selectCsv))
            {
                _pendingSelect = ParseSelect(selectCsv);
                ApplyPendingSelection();
            }
        });
    }

    private async Task RefreshLiveWindowsAsync()
    {
        if (Interlocked.Exchange(ref _scanBusy, 1) == 1) return;
        try
        {
            var runningMap = await Task.Run(() => _tracker.ScanRunningWindows());
            _cdp.PruneClosedPorts(runningMap.Values.Select(w => w.DebugPort));
            int runningCount = 0;

            var knownIds = new HashSet<string>(_profiles.Select(x => x.ProfileId), StringComparer.Ordinal);
            foreach (var kv in runningMap)
            {
                if (!knownIds.Contains(kv.Key))
                {
                    int sn = int.TryParse(kv.Key, out int parsed) ? parsed : 0;
                    _profiles.Add(new ProfileItem
                    {
                        ProfileId = kv.Key,
                        Name = kv.Key,
                        SerialNumber = sn,
                        IsSelected = true,
                        IsSynced = true,
                    });
                }
            }

            foreach (var p in _profiles)
            {
                if (runningMap.TryGetValue(p.ProfileId, out var win))
                {
                    bool newlyOpened = !p.IsRunning;
                    p.IsRunning = true;
                    p.Pid = win.Pid;
                    p.DebugPort = win.DebugPort;
                    p.Hwnd = win.MainHwnd;
                    p.RenderHwnd = win.RenderHwnd;
                    p.PopupHwnd = win.PopupHwnd;
                    p.WindowTitle = win.Title;
                    p.LaunchSequence = win.FirstSeenSequence;
                    p.MaxFpWidthPx = win.MaxFpWidthDip;
                    p.MaxFpHeightPx = win.MaxFpHeightDip;
                    if (newlyOpened)
                    {
                        p.IsSelected = true;
                        p.IsSynced = true;
                    }
                    runningCount++;
                }
                else if (p.IsRunning)
                {
                    p.IsRunning = false;
                    p.IsMaster = false;
                    p.Pid = 0;
                    p.Hwnd = IntPtr.Zero;
                    p.RenderHwnd = IntPtr.Zero;
                    p.PopupHwnd = IntPtr.Zero;
                    p.DebugPort = 0;
                    p.WindowTitle = "";
                }
            }

            if (runningCount > 0 && !_profiles.Any(p => p.IsRunning && p.IsMaster))
            {
                var first = LayoutEngine.OrderForLayout(_profiles.Where(p => p.IsRunning).ToList(), Config).FirstOrDefault()
                            ?? _profiles.First(p => p.IsRunning);
                first.IsMaster = true;
                first.IsSelected = true;
                first.IsSynced = true;
                if (_syncService.IsSyncing)
                    _syncService.AttachMasterImeIfPossible();
            }

            // On initial startup, if environments are already running, auto-select the "运行中" view like MoreLogin!
            if (!_initialFilterEvaluated && _profiles.Count > 0)
            {
                _initialFilterEvaluated = true;
                if (runningCount > 0)
                    RbFilterRunning.IsChecked = true;
            }

            if (RbFilterRunning.IsChecked == true)
                _profilesView.Refresh();

            UpdateCountsAndEmptyState();

            // If user closed all browser windows (e.g. clicked ❌ on Master which closed all Slaves!), cleanly exit sync mode back to selector!
            if (_syncService.IsSyncing && runningCount == 0)
            {
                StopSyncAndReturnToSelector();
                SetNotice("所有浏览器窗口已同步关闭，已自动退出同步状态");
            }
        }
        finally
        {
            Interlocked.Exchange(ref _scanBusy, 0);
        }
    }

    private void UpdateCountsAndEmptyState()
    {
        int runningCount = _profiles.Count(p => p.IsRunning);
        int selectedCount = _profiles.Count(p => p.IsSelected);
        int syncedCount = GetOrderedSyncedProfiles().Count;

        RbFilterRunning.Content = $"运行中 ({runningCount})";
        RbFilterAll.Content = $"全部 ({_profiles.Count})";
        TxtSelectedCount.Text = $"已选 {selectedCount} 个";

        bool emptyRunningView = RbFilterRunning.IsChecked == true && runningCount == 0;
        TxtEmptyHint.Visibility = emptyRunningView ? Visibility.Visible : Visibility.Collapsed;

        _floatingBar?.RefreshStatus(syncedCount, _syncService.IsPaused);
    }

    // ==================== CORE PROFILE QUERIES ====================

    public ProfileItem? GetMasterProfile()
        => _profiles.FirstOrDefault(p => p.IsRunning && p.IsMaster);

    public IReadOnlyList<ProfileItem> GetOrderedSyncedProfiles()
    {
        var raw = _profiles.Where(p => p.IsRunning && (p.IsMaster || (p.IsSelected && p.IsSynced))).ToList();
        return LayoutEngine.OrderForLayout(raw, Config);
    }

    public IReadOnlyList<ProfileItem> GetOrderedActiveSlaves()
        => GetOrderedSyncedProfiles().Where(p => !p.IsMaster).ToList();

    // ==================== START / PAUSE / STOP FLOW (MORELOGIN UX) ====================

    private void BtnStartSync_Click(object sender, RoutedEventArgs e) => StartSyncAndEnterFloatingMode();

    public void StartSyncAndEnterFloatingMode()
    {
        var synced = GetOrderedSyncedProfiles();
        var master = GetMasterProfile();
        if (master == null || synced.Count == 0)
        {
            System.Windows.MessageBox.Show("尚未检测到运行中的浏览器环境！\n请先启动至少 2 个环境后再点击「开始同步」。",
                "mlio 同步器", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        // Refresh RenderHwnd right before starting
        foreach (var p in synced)
        {
            p.RenderHwnd = WindowTracker.FindLargestRenderWidgetForProcess(p.Pid);
        }

        if (_floatingBar == null)
        {
            _floatingBar = new FloatingBarWindow(this);
            _floatingBar.Closed += (_, _) => _floatingBar = null;
        }
        _floatingBar.Show();

        IntPtr barHwnd = new WindowInteropHelper(_floatingBar).Handle;
        if (ChkAutoTileOnStart.IsChecked == true && synced.Count >= 2)
        {
            LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd);
        }
        else
        {
            LayoutEngine.BringAllToFront(synced, barHwnd);
        }

        // Start sync & warm up CDP connections AFTER tiling so post-tile viewport dimensions are 100% exact from frame 1!
        if (!_syncService.StartSync())
            return;

        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        _floatingBar.RefreshStatus(synced.Count, _syncService.IsPaused);

        Hide();
    }

    public void PauseOrResumeSync()
    {
        if (!_syncService.IsSyncing) return;
        _syncService.PauseResumeSync();
    }

    public void StopSyncFromBar() => StopSyncAndReturnToSelector();

    public void StopSyncAndReturnToSelector()
    {
        _syncService.StopSync();
        _batchInputDialog?.Hide();
        _floatingBar?.Hide();
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
    }

    private void OnSyncStateChanged()
    {
        Dispatcher.BeginInvoke(() =>
        {
            _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
        });
    }

    // ==================== FLOATING BAR ACTIONS ====================

    private IntPtr FloatingBarHwnd => _floatingBar != null ? new WindowInteropHelper(_floatingBar).Handle : IntPtr.Zero;

    private IEnumerable<(int Port, IntPtr Hwnd)> SyncedPortHwnds => GetOrderedSyncedProfiles().Select(p => (p.DebugPort, p.Hwnd));

    public void ApplyUniformTile() { LayoutEngine.TileUniform(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd); _cdp.InvalidateAllMetrics(SyncedPortHwnds); }
    public void ApplyCascadeStack() { LayoutEngine.CascadeStack(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd); _cdp.InvalidateAllMetrics(SyncedPortHwnds); }
    public void ApplyMasterLeftTile() { LayoutEngine.TileMasterLeftSlavesRight(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd); _cdp.InvalidateAllMetrics(SyncedPortHwnds); }
    public void ApplyUnifyWindowSize() { LayoutEngine.UnifySizeToMaster(GetOrderedSyncedProfiles(), floatingBarHwnd: FloatingBarHwnd); _cdp.InvalidateAllMetrics(SyncedPortHwnds); }
    public void BringSyncedWindowsToFront() => LayoutEngine.BringAllToFront(GetOrderedSyncedProfiles(), FloatingBarHwnd);

    public void OpenCustomLayoutDialog()
    {
        var dlg = new CustomLayoutDialog();
        if (dlg.ShowDialog() == true)
        {
            LayoutEngine.TileUniform(GetOrderedSyncedProfiles(), Config, dlg.Rows, dlg.Cols, dlg.GapPx, dlg.StartX, dlg.StartY, FloatingBarHwnd);
            _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        }
    }

    public void OpenSettingsDialog()
    {
        var dlg = new SettingsDialog(Config);
        if (dlg.ShowDialog() == true)
        {
            Config.SaveToDisk();
            _profilesView.Refresh();
            UpdateCountsAndEmptyState();
        }
    }

    public void OpenBatchInputDialog()
    {
        if (_batchInputDialog == null)
        {
            _batchInputDialog = new BatchInputDialog(GetOrderedSyncedProfiles, _syncService, _cdp);
            _batchInputDialog.Closed += (_, _) => _batchInputDialog = null;
        }
        _batchInputDialog.ReloadTargetRows();
        _batchInputDialog.Show();
        _batchInputDialog.Activate();
    }

    public async Task UnifyTabsToMasterAsync()
    {
        var master = GetMasterProfile();
        if (master == null) return;
        var slaves = GetOrderedActiveSlaves();
        await _cdp.UnifyTabsToMasterAsync(master.DebugPort, master.Hwnd, slaves.Select(s => (s.DebugPort, s.Hwnd)));
    }

    public async Task CloseOtherTabsAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseOtherTabsAsync(t.DebugPort, t.Hwnd)));
    }

    public async Task CloseCurrentTabAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseCurrentTabAsync(t.DebugPort, t.Hwnd)));
    }

    public async Task CloseBlankTabsAsync()
    {
        var targets = GetOrderedSyncedProfiles();
        await Task.WhenAll(targets.Select(t => _cdp.CloseBlankTabsAsync(t.DebugPort)));
    }

    public async Task OpenBatchUrlDialogAsync()
    {
        var dlg = new BatchUrlDialog();
        if (dlg.ShowDialog() != true) return;
        var targets = GetOrderedSyncedProfiles();
        if (targets.Count == 0) return;

        if (dlg.PerEnvironmentMode)
        {
            int n = Math.Min(targets.Count, dlg.Urls.Count);
            var tasks = new List<Task>(n);
            for (int i = 0; i < n; i++)
                tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, dlg.Urls[i], dlg.OpenInNewTab));
            await Task.WhenAll(tasks);
        }
        else
        {
            foreach (string url in dlg.Urls)
            {
                await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, url, dlg.OpenInNewTab)));
            }
        }
    }

    // ==================== SELECTOR WINDOW CONTROLS ====================

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private async void BtnRefresh_Click(object sender, RoutedEventArgs e) => await ReloadProfilesFromAliasModeAsync();
    private void BtnSettings_Click(object sender, RoutedEventArgs e) => OpenSettingsDialog();
    private void BtnMinimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void BtnClose_Click(object sender, RoutedEventArgs e) => Close();

    private void ChkSelectAllVisible_Click(object sender, RoutedEventArgs e)
    {
        bool want = ChkSelectAllVisible.IsChecked == true;
        foreach (var item in _profilesView.Cast<ProfileItem>())
            item.IsSelected = want;
        UpdateCountsAndEmptyState();
    }

    private void RowCheckBox_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (sender is not System.Windows.Controls.CheckBox cb || cb.DataContext is not ProfileItem clicked)
            return;

        bool shiftHeld = (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift;
        if (shiftHeld && _lastShiftAnchor != null && _lastShiftAnchor != clicked)
        {
            var visible = _profilesView.Cast<ProfileItem>().ToList();
            int i1 = visible.IndexOf(_lastShiftAnchor);
            int i2 = visible.IndexOf(clicked);
            if (i1 >= 0 && i2 >= 0)
            {
                bool targetState = !clicked.IsSelected;
                for (int i = Math.Min(i1, i2); i <= Math.Max(i1, i2); i++)
                    visible[i].IsSelected = targetState;
                _lastShiftAnchor = clicked;
                UpdateCountsAndEmptyState();
                e.Handled = true;
                return;
            }
        }

        _lastShiftAnchor = clicked;
        Dispatcher.BeginInvoke(UpdateCountsAndEmptyState, DispatcherPriority.Background);
    }

    private void TxtRangeSelect_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            ApplyRangeSelection();
            e.Handled = true;
        }
    }

    private void BtnRangeSelect_Click(object sender, RoutedEventArgs e) => ApplyRangeSelection();

    private void ApplyRangeSelection()
    {
        string raw = TxtRangeSelect.Text.Trim();
        if (string.IsNullOrEmpty(raw)) return;

        var wanted = new HashSet<int>();
        foreach (var token in raw.Split(new[] { ',', '，', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var bounds = token.Split('-', '~');
            if (bounds.Length == 2 && int.TryParse(bounds[0], out int a) && int.TryParse(bounds[1], out int b))
            {
                for (int k = Math.Min(a, b); k <= Math.Max(a, b); k++) wanted.Add(k);
            }
            else if (int.TryParse(token, out int single))
            {
                wanted.Add(single);
            }
        }

        int count = 0;
        foreach (var p in _profiles)
        {
            int num = p.SerialNumber > 0 ? p.SerialNumber : (int.TryParse(p.ProfileId, out int idNum) ? idNum : -1);
            if (wanted.Contains(num))
            {
                p.IsSelected = true;
                count++;
            }
        }
        RbFilterAll.IsChecked = true;
        UpdateCountsAndEmptyState();
        SetNotice($"已勾选区间 [{raw}] 共 {count} 个环境");
    }

    private async void BtnBatchStart_Click(object sender, RoutedEventArgs e)
    {
        var targets = _profiles.Where(p => p.IsSelected && !p.IsRunning).ToList();
        if (targets.Count == 0)
        {
            SetNotice("请先在「全部」列表中勾选未启动的环境");
            return;
        }

        BtnBatchStart.IsEnabled = false;
        SetNotice($"正在批量启动 {targets.Count} 个环境...");
        using var sem = new SemaphoreSlim(4, 4);
        int ok = 0;

        await Task.WhenAll(targets.Select(async p =>
        {
            await sem.WaitAsync();
            try
            {
                Dispatcher.Invoke(() => p.StatusText = "启动中...");
                var res = await _api.StartProfileAsync(p.ProfileId);
                if (res.Ok) Interlocked.Increment(ref ok);
            }
            finally
            {
                sem.Release();
            }
        }));

        await RefreshLiveWindowsAsync();
        RbFilterRunning.IsChecked = true;
        BtnBatchStart.IsEnabled = true;
        SetNotice($"批量启动完成 ({ok}/{targets.Count})");
    }

    private async void BtnBatchStop_Click(object sender, RoutedEventArgs e)
    {
        var targets = _profiles.Where(p => p.IsSelected && p.IsRunning).ToList();
        if (targets.Count == 0) return;

        BtnBatchStop.IsEnabled = false;
        SetNotice($"正在批量关闭 {targets.Count} 个环境...");
        using var sem = new SemaphoreSlim(4, 4);

        await Task.WhenAll(targets.Select(async p =>
        {
            await sem.WaitAsync();
            try
            {
                Dispatcher.Invoke(() => p.StatusText = "关闭中...");
                await _api.StopProfileAsync(p.ProfileId);
            }
            finally
            {
                sem.Release();
            }
        }));

        await RefreshLiveWindowsAsync();
        BtnBatchStop.IsEnabled = true;
        SetNotice("批量关闭完成");
    }

    private void BtnSetMaster_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not FrameworkElement fe || fe.DataContext is not ProfileItem item || !item.IsRunning)
            return;
        foreach (var p in _profiles) p.IsMaster = false;
        item.IsMaster = true;
        item.IsSelected = true;
        item.IsSynced = true;
        if (item.Hwnd != IntPtr.Zero)
        {
            if (Win32.IsIconic(item.Hwnd)) Win32.ShowWindow(item.Hwnd, Win32.SW_RESTORE);
            Win32.SetForegroundWindow(item.Hwnd);
        }
        UpdateCountsAndEmptyState();
    }

    private async void BtnStartStopSingle_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not FrameworkElement fe || fe.DataContext is not ProfileItem item)
            return;
        if (item.IsRunning)
        {
            item.StatusText = "关闭中...";
            await _api.StopProfileAsync(item.ProfileId);
        }
        else
        {
            item.StatusText = "启动中...";
            item.IsSelected = true;
            await _api.StartProfileAsync(item.ProfileId);
        }
        await RefreshLiveWindowsAsync();
    }

    private void SetNotice(string msg)
    {
        Dispatcher.BeginInvoke(() => TxtFooterNotice.Text = msg);
    }
}
