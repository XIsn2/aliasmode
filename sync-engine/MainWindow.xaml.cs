using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using MlioNixSync.Models;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

public partial class MainWindow : Window, ISyncBarHost
{
    private readonly MlioNixClient _api = new();
    private readonly WindowTracker _tracker = new();
    private readonly CdpController _cdp = new();
    private readonly GlobalInputSyncService _syncService;
    private readonly ObservableCollection<ProfileItem> _profiles = new();
    private readonly ICollectionView _profilesView;
    private readonly DispatcherTimer _scanTimer;
    private readonly MasterResizeFollowWatcher _masterResizeWatcher;

    private GlobalHotkeyManager? _hotkeyManager;
    private FloatingBarWindow? _floatingBar;
    private MasterBadgeWindow? _masterBadge;
    private BatchInputDialog? _batchInputDialog;
    private ProfileItem? _lastShiftAnchor;
    private int _scanBusy;
    private bool _initialFilterEvaluated;
    private bool _isPinnedTop;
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
        _syncService.GlobalLeftClickObserved += pt => _floatingBar?.NotifyGlobalLeftClick(pt);

        _scanTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1000) };
        _scanTimer.Tick += async (_, _) => await RefreshLiveWindowsAsync();

        _masterResizeWatcher = new MasterResizeFollowWatcher(
            Dispatcher,
            GetMasterProfile,
            OnMasterWindowResized,
            OnMasterWindowMoved);

        Loaded += MainWindow_Loaded;
        Closing += MainWindow_Closing;
    }

    private void OnMasterWindowResized(int newX, int newY, int newW, int newH)
    {
        if (!_syncService.IsSyncing)
        {
            _masterResizeWatcher.Stop();
            return;
        }
        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;

        var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
            synced,
            Config,
            Config.CustomLayoutRows,
            Config.CustomLayoutAllowOverflowX,
            Config.CustomLayoutAllowOverflowY,
            overrideMasterW: newW,
            overrideMasterH: newH,
            floatingBarHwnd: FloatingBarHwnd,
            instant: true,
            originX: Config.CustomLayoutFollowMasterMove ? newX : null,
            originY: Config.CustomLayoutFollowMasterMove ? newY : null);
        _masterResizeWatcher.NotifyProgrammaticLayout(ax, ay, aw, ah);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    private void OnMasterWindowMoved(int newX, int newY, int newW, int newH)
    {
        if (!_syncService.IsSyncing)
        {
            _masterResizeWatcher.Stop();
            return;
        }
        if (!Config.CustomLayoutFollowMasterMove) return;

        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;

        int ax, ay, aw, ah;
        if (!Config.CustomLayoutAdvanced)
        {
            (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                synced,
                Config,
                Config.CustomLayoutRows,
                allowOverflowX: true,
                allowOverflowY: true,
                overrideMasterW: newW,
                overrideMasterH: newH,
                floatingBarHwnd: FloatingBarHwnd,
                instant: true,
                originX: newX,
                originY: newY);
        }
        else
        {
            (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                synced,
                Config,
                Config.CustomLayoutCols,
                Config.CustomLayoutStartX,
                Config.CustomLayoutStartY,
                Config.CustomLayoutWidth,
                Config.CustomLayoutHeight,
                Config.CustomLayoutGapPx,
                Config.CustomLayoutGapYPx,
                floatingBarHwnd: FloatingBarHwnd,
                absoluteOriginX: newX,
                absoluteOriginY: newY,
                instant: true);
        }

        _masterResizeWatcher.NotifyProgrammaticLayout(ax, ay, aw, ah);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        RegisterGlobalHotkeys();
        UpdateHotkeyHints();
        await ReloadProfilesFromMlioNixAsync();
        _scanTimer.Start();
    }

    private void MainWindow_Closing(object? sender, CancelEventArgs e)
    {
        Config.SaveToDisk();
        _ = _api.SetWindowFitPausedAsync(false);
        _scanTimer.Stop();
        _masterResizeWatcher.Dispose();
        UnregisterGlobalHotkeys();
        _masterBadge?.Close();
        _batchInputDialog?.Close();
        _floatingBar?.Close();
        _syncService.Dispose();
        _cdp.Dispose();
    }

    private void RegisterGlobalHotkeys()
    {
        _hotkeyManager ??= new GlobalHotkeyManager(Dispatcher, OnGlobalHotkeyTriggered);
        _hotkeyManager.UpdateBindings(
            Config.HotkeyStartPause,
            Config.HotkeyStopSync,
            Config.HotkeyToggleBar,
            Config.HotkeyShowWindows);
    }

    private void UnregisterGlobalHotkeys()
    {
        _hotkeyManager?.Dispose();
        _hotkeyManager = null;
    }

    private void OnGlobalHotkeyTriggered(SyncHotkeyAction action)
    {
        switch (action)
        {
            case SyncHotkeyAction.StartPause:
                if (_syncService.IsSyncing)
                {
                    PauseOrResumeSync();
                }
                else
                {
                    StartSyncAndEnterFloatingMode();
                }
                break;

            case SyncHotkeyAction.StopSync:
                if (_syncService.IsSyncing)
                {
                    StopSyncAndReturnToSelector();
                    SetNotice("已通过快捷键停止同步");
                }
                break;

            case SyncHotkeyAction.ToggleBar:
                if (_syncService.IsSyncing && _floatingBar != null)
                {
                    if (_floatingBar.IsVisible) _floatingBar.Hide();
                    else _floatingBar.Show();
                }
                break;

            case SyncHotkeyAction.ShowWindows:
                BringSyncedWindowsToFront();
                break;
        }
    }

    private void UpdateHotkeyHints()
    {
        string sp = string.IsNullOrWhiteSpace(Config.HotkeyStartPause) ? "未设置" : Config.HotkeyStartPause.Replace(" ", "");
        string st = string.IsNullOrWhiteSpace(Config.HotkeyStopSync) ? "未设置" : Config.HotkeyStopSync.Replace(" ", "");
        TxtFooterNotice.Text = $"{sp} 启停 ｜ {st} 停止";
        _floatingBar?.RefreshHotkeyTooltips();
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

    public async Task ReloadProfilesFromMlioNixAsync()
    {
        bool online = await _api.CheckHealthAsync();
        if (!online)
        {
            BadgeApiStatus.Background = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#FEF3C7"));
            TxtApiStatus.Foreground = new SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#D97706"));
            TxtApiStatus.Text = "● 未连接 MlioNix";
            SetNotice($"请先启动本地 MlioNix 客户端 ({_api.BaseUrl})");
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
            Topmost = _isPinnedTop;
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
            _syncService.PruneSlaveChannels(runningMap.Keys);
            OmniboxAutomationHelper.PruneDeadWindows(runningMap.Values.Select(w => w.MainHwnd).Where(h => h != IntPtr.Zero));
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
                "MlioNix 同步器", MessageBoxButton.OK, MessageBoxImage.Information);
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
        _floatingBar.ResetToExpandedState();
        _floatingBar.RefreshLayoutSelection();

        IntPtr barHwnd = new WindowInteropHelper(_floatingBar).Handle;
        if (ChkAutoTileOnStart.IsChecked == true && synced.Count >= 2)
        {
            ApplyPersistedLayoutMode(synced, barHwnd);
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

        if (_masterBadge == null)
        {
            _masterBadge = new MasterBadgeWindow(GetMasterProfile);
            _masterBadge.Closed += (_, _) => _masterBadge = null;
        }
        _masterBadge.StartTracking();

        Hide();
    }

    private void ApplyPersistedLayoutMode(IReadOnlyList<ProfileItem> synced, IntPtr barHwnd)
    {
        string mode = (Config.AutoTileOnStart ?? "Uniform").Trim();
        switch (mode.ToLowerInvariant())
        {
            case "fullscreen":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(true);
                LayoutEngine.TileFullScreen(synced, Config, floatingBarHwnd: barHwnd);
                break;

            case "cascade":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.CascadeStack(synced, Config, floatingBarHwnd: barHwnd);
                break;

            case "masterleft":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.TileMasterLeftSlavesRight(synced, Config, floatingBarHwnd: barHwnd);
                break;

            case "custom":
                _ = _api.SetWindowFitPausedAsync(true);
                if (!Config.CustomLayoutAdvanced)
                {
                    var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                        synced,
                        Config,
                        Config.CustomLayoutRows,
                        Config.CustomLayoutAllowOverflowX,
                        Config.CustomLayoutAllowOverflowY,
                        floatingBarHwnd: barHwnd,
                        instant: true);
                    if (aw > 0 && ah > 0)
                        _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: true, watchMove: Config.CustomLayoutFollowMasterMove);
                    else
                        _masterResizeWatcher.Stop();
                }
                else
                {
                    var (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                        synced,
                        Config,
                        Config.CustomLayoutCols,
                        Config.CustomLayoutStartX,
                        Config.CustomLayoutStartY,
                        Config.CustomLayoutWidth,
                        Config.CustomLayoutHeight,
                        Config.CustomLayoutGapPx,
                        Config.CustomLayoutGapYPx,
                        barHwnd);
                    if (Config.CustomLayoutFollowMasterMove && aw > 0 && ah > 0)
                        _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                    else
                        _masterResizeWatcher.Stop();
                }
                break;

            case "avoidregion":
                _masterResizeWatcher.Stop();
                if (Config.HasAvoidRegion)
                {
                    _ = _api.SetWindowFitPausedAsync(true);
                    var avoid = new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight);
                    LayoutEngine.TileAvoidingRegion(synced, Config, avoid, floatingBarHwnd: barHwnd);
                }
                else
                {
                    _ = _api.SetWindowFitPausedAsync(false);
                    LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd);
                }
                break;

            default:
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd);
                break;
        }
    }

    public void PauseOrResumeSync()
    {
        if (!_syncService.IsSyncing) return;
        _syncService.PauseResumeSync();
    }

    public void StopSyncFromBar() => StopSyncAndReturnToSelector();

    public void StopSyncAndReturnToSelector()
    {
        _masterResizeWatcher.Stop();
        _syncService.StopSync();
        _ = _api.SetWindowFitPausedAsync(false);
        _masterBadge?.StopTracking();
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

    private void SaveSelectedLayoutMode(string mode)
    {
        Config.AutoTileOnStart = mode;
        Config.SaveToDisk();
        _floatingBar?.RefreshLayoutSelection();
    }

    public void ApplyUniformTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("Uniform");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.TileUniform(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void ApplyFullScreenTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("FullScreen");
        _ = _api.SetWindowFitPausedAsync(true);
        LayoutEngine.TileFullScreen(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void ApplyAvoidRegionTile()
    {
        _masterResizeWatcher.Stop();
        if (!Config.HasAvoidRegion)
        {
            SelectAvoidRegionAndTile();
            return;
        }
        SaveSelectedLayoutMode("AvoidRegion");
        _ = _api.SetWindowFitPausedAsync(true);
        var avoid = new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight);
        LayoutEngine.TileAvoidingRegion(GetOrderedSyncedProfiles(), Config, avoid, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void SelectAvoidRegionAndTile()
    {
        bool barWasVisible = _floatingBar?.IsVisible == true;
        if (barWasVisible) _floatingBar?.Hide();
        _masterBadge?.StopTracking();
        if (_hotkeyManager != null) _hotkeyManager.IsSuspended = true;

        bool picked = false;
        System.Drawing.Rectangle chosen = default;
        try
        {
            System.Drawing.Rectangle? existing = Config.HasAvoidRegion
                ? new System.Drawing.Rectangle(Config.AvoidRegionLeft, Config.AvoidRegionTop, Config.AvoidRegionWidth, Config.AvoidRegionHeight)
                : null;
            var selector = new RegionSelectorWindow(existing);
            if (selector.ShowDialog() == true)
            {
                chosen = selector.SelectedPhysicalRect;
                picked = true;
            }
        }
        finally
        {
            if (_hotkeyManager != null) _hotkeyManager.IsSuspended = false;
            if (barWasVisible) _floatingBar?.Show();
            if (_syncService.IsSyncing) _masterBadge?.StartTracking();
        }

        if (picked)
        {
            _masterResizeWatcher.Stop();
            Config.AvoidRegionLeft = chosen.Left;
            Config.AvoidRegionTop = chosen.Top;
            Config.AvoidRegionWidth = chosen.Width;
            Config.AvoidRegionHeight = chosen.Height;
            SaveSelectedLayoutMode("AvoidRegion");
            _floatingBar?.RefreshAvoidRegionTooltip();
            _ = _api.SetWindowFitPausedAsync(true);
            LayoutEngine.TileAvoidingRegion(GetOrderedSyncedProfiles(), Config, chosen, floatingBarHwnd: FloatingBarHwnd);
            _cdp.InvalidateAllMetrics(SyncedPortHwnds);
            _masterBadge?.UpdatePosition();
        }
    }

    public void ApplyCascadeStack()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("Cascade");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.CascadeStack(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void ApplyMasterLeftTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("MasterLeft");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.TileMasterLeftSlavesRight(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void ApplyUnifyWindowSize()
    {
        LayoutEngine.UnifySizeToMaster(GetOrderedSyncedProfiles(), floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
        _masterBadge?.UpdatePosition();
    }

    public void BringSyncedWindowsToFront()
    {
        LayoutEngine.BringAllToFront(GetOrderedSyncedProfiles(), FloatingBarHwnd);
        _masterBadge?.UpdatePosition();
    }

    public void OpenCustomLayoutDialog()
    {
        var dlg = new CustomLayoutDialog(Config);
        if (dlg.ShowDialog() == true)
        {
            Config.CustomLayoutAdvanced = dlg.IsAdvancedMode;
            Config.CustomLayoutFollowMasterMove = dlg.FollowMasterMove;
            Config.CustomLayoutRows = dlg.Rows;
            Config.CustomLayoutAllowOverflowY = dlg.AllowOverflowY;
            Config.CustomLayoutAllowOverflowX = dlg.AllowOverflowX;
            Config.CustomLayoutCols = dlg.Cols;
            Config.CustomLayoutStartX = dlg.StartX;
            Config.CustomLayoutStartY = dlg.StartY;
            Config.CustomLayoutWidth = dlg.WinWidth;
            Config.CustomLayoutHeight = dlg.WinHeight;
            Config.CustomLayoutGapPx = dlg.GapX;
            Config.CustomLayoutGapYPx = dlg.GapY;
            SaveSelectedLayoutMode("Custom");
            _ = _api.SetWindowFitPausedAsync(true);

            var synced = GetOrderedSyncedProfiles();
            if (!dlg.IsAdvancedMode)
            {
                var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                    synced,
                    Config,
                    dlg.Rows,
                    dlg.AllowOverflowX,
                    dlg.AllowOverflowY,
                    floatingBarHwnd: FloatingBarHwnd,
                    instant: true);
                if (aw > 0 && ah > 0)
                    _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: true, watchMove: Config.CustomLayoutFollowMasterMove);
                else
                    _masterResizeWatcher.Stop();
            }
            else
            {
                var (ax, ay, aw, ah) = LayoutEngine.TileCustomAdvanced(
                    synced,
                    Config,
                    dlg.Cols,
                    dlg.StartX,
                    dlg.StartY,
                    dlg.WinWidth,
                    dlg.WinHeight,
                    dlg.GapX,
                    dlg.GapY,
                    FloatingBarHwnd);
                if (Config.CustomLayoutFollowMasterMove && aw > 0 && ah > 0)
                    _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                else
                    _masterResizeWatcher.Stop();
            }

            _cdp.InvalidateAllMetrics(SyncedPortHwnds);
            _masterBadge?.UpdatePosition();
        }
    }

    public void OpenSettingsDialog()
    {
        if (_hotkeyManager != null) _hotkeyManager.IsSuspended = true;
        try
        {
            var dlg = new SettingsDialog(Config);
            if (dlg.ShowDialog() == true)
            {
                Config.SaveToDisk();
                RegisterGlobalHotkeys();
                UpdateHotkeyHints();
                _profilesView.Refresh();
                UpdateCountsAndEmptyState();
            }
        }
        finally
        {
            if (_hotkeyManager != null) _hotkeyManager.IsSuspended = false;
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
                tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, dlg.Urls[i], dlg.OpenInNewTab, targets[i].Hwnd));
            await Task.WhenAll(tasks);
        }
        else
        {
            foreach (string url in dlg.Urls)
            {
                await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, url, dlg.OpenInNewTab, t.Hwnd)));
            }
        }
    }

    // ==================== SELECTOR WINDOW CONTROLS ====================

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton != MouseButton.Left || e.ButtonState != MouseButtonState.Pressed)
            return;
        if (IsDescendantOfButton(e.OriginalSource as DependencyObject))
            return;
        try { DragMove(); } catch { }
    }

    private static bool IsDescendantOfButton(DependencyObject? dep)
    {
        while (dep != null)
        {
            if (dep is System.Windows.Controls.Primitives.ButtonBase)
                return true;
            dep = VisualTreeHelper.GetParent(dep);
        }
        return false;
    }

    private static readonly SolidColorBrush PinActiveBg = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EEF4FF"));
    private static readonly SolidColorBrush PinActiveStroke = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#386BFF"));
    private static readonly SolidColorBrush PinIdleStroke = new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#5B6370"));

    private void BtnPinTop_Click(object sender, RoutedEventArgs e)
    {
        SetPinnedTop(!_isPinnedTop);
    }

    private void SetPinnedTop(bool pinned)
    {
        _isPinnedTop = pinned;
        Topmost = pinned;
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            Win32.SetWindowPos(
                hwnd,
                pinned ? Win32.HWND_TOPMOST : Win32.HWND_NOTOPMOST,
                0, 0, 0, 0,
                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
        }

        BtnPinTop.Background = pinned ? PinActiveBg : System.Windows.Media.Brushes.Transparent;
        IconPinPath.Stroke = pinned ? PinActiveStroke : PinIdleStroke;
        IconPinPath.Fill = pinned ? PinActiveStroke : System.Windows.Media.Brushes.Transparent;
        IconPinRotate.Angle = pinned ? 0 : 45;
        BtnPinTop.ToolTip = pinned ? "已置顶（点击取消置顶）" : "置顶窗口（点击开启置顶）";
    }

    private async void BtnRefresh_Click(object sender, RoutedEventArgs e) => await ReloadProfilesFromMlioNixAsync();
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
        _masterBadge?.UpdatePosition();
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
