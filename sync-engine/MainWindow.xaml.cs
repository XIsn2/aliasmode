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
    private readonly DispatcherTimer _toastTimer;
    private readonly MasterResizeFollowWatcher _masterResizeWatcher;

    private readonly MasterWindowIndicatorService _masterIndicator = new();

    private GlobalHotkeyManager? _hotkeyManager;
    private FloatingBarWindow? _floatingBar;
    private BatchInputDialog? _batchInputDialog;
    private string? _lastShiftAnchorId;
    private bool _shiftTargetSelected = true;
    private HashSet<string>? _shiftBaseSelected;
    private int _scanBusy;
    private bool _hasAuthoritativeApiRoster;
    private bool _isPinnedTop;
    private bool _initialBringToFrontDone;
    private int _bringToFrontSeq;
    private volatile bool _isClosing;
    private HashSet<string>? _pendingSelect;
    private HashSet<string>? _lockedSyncProfileIds;

    public SyncConfig Config { get; } = SyncConfig.LoadOrDefault();

    public MainWindow(string? apiUrl = null, string? selectCsv = null)
    {
        InitializeComponent();
        if (MlioNixClient.TryValidateLoopbackBaseUrl(apiUrl, out string validatedBaseUrl))
        {
            _api.BaseUrl = validatedBaseUrl;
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
        _scanTimer.Tick += async (_, _) =>
        {
            if (_isClosing) return;
            try { await RefreshLiveWindowsAsync(); }
            catch (Exception ex) { App.LogCrash("ScanTimer.Tick", ex); }
        };

        _toastTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        _toastTimer.Tick += (_, _) =>
        {
            _toastTimer.Stop();
            TopToastOverlay.Visibility = Visibility.Collapsed;
        };

        _masterResizeWatcher = new MasterResizeFollowWatcher(
            Dispatcher,
            GetMasterProfile,
            OnMasterWindowResized,
            OnMasterWindowMoved);

        Loaded += MainWindow_Loaded;
        ContentRendered += MainWindow_ContentRendered;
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
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            DisplayService.NormalizeAndPersistSelection(Config, DisplayService.GetAllDisplays(), saveIfChanged: true);
            RegisterGlobalHotkeys();
            UpdateHotkeyHints();
            BringToFrontForcefully();
            await ReloadProfilesFromMlioNixAsync();
            if (!_isClosing) _scanTimer.Start();
        }
        catch (Exception ex)
        {
            App.LogCrash("MainWindow_Loaded", ex);
        }
    }

    private void MainWindow_ContentRendered(object? sender, EventArgs e)
    {
        if (_initialBringToFrontDone || _isClosing) return;
        _initialBringToFrontDone = true;
        BringToFrontForcefully();
        UiMotion.PlaySlideFromLeftEntrance(WindowRoot);
    }

    private void MainWindow_Closing(object? sender, CancelEventArgs e)
    {
        _isClosing = true;
        Config.SaveToDisk();
        _ = _api.SetWindowFitPausedAsync(false);
        _scanTimer.Stop();
        _toastTimer.Stop();
        _masterResizeWatcher.Dispose();
        UnregisterGlobalHotkeys();
        _masterIndicator.Dispose();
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
        ClearShiftAnchor();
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
            _hasAuthoritativeApiRoster = true;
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

    private void BringToFrontForcefully()
    {
        if (_isClosing || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished) return;
        try
        {
            if (!IsVisible) Show();
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;

            IntPtr hwnd = new WindowInteropHelper(this).EnsureHandle();
            if (hwnd == IntPtr.Zero)
            {
                Activate();
                return;
            }

            Win32.ShowWindow(hwnd, Win32.IsIconic(hwnd) ? Win32.SW_RESTORE : Win32.SW_SHOW);

            IntPtr fgHwnd = Win32.GetForegroundWindow();
            uint fgTid = fgHwnd != IntPtr.Zero ? Win32.GetWindowThreadProcessId(fgHwnd, out _) : 0;
            uint curTid = Win32.GetCurrentThreadId();
            bool attached = false;
            if (fgTid != 0 && fgTid != curTid)
            {
                attached = Win32.AttachThreadInput(curTid, fgTid, true);
            }

            try
            {
                int seq = ++_bringToFrontSeq;
                Win32.SetWindowPos(
                    hwnd,
                    Win32.HWND_TOPMOST,
                    0, 0, 0, 0,
                    Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
                Win32.BringWindowToTop(hwnd);
                Win32.SetForegroundWindow(hwnd);
                Activate();
                if (!_isPinnedTop)
                {
                    _ = Dispatcher.InvokeAsync(async () =>
                    {
                        try
                        {
                            await Task.Delay(120);
                            if (_isClosing || _bringToFrontSeq != seq || _isPinnedTop) return;
                            IntPtr currentHwnd = new WindowInteropHelper(this).Handle;
                            if (currentHwnd == IntPtr.Zero) return;
                            Win32.BringWindowToTop(currentHwnd);
                            Win32.SetForegroundWindow(currentHwnd);
                            Win32.SetWindowPos(
                                currentHwnd,
                                Win32.HWND_NOTOPMOST,
                                0, 0, 0, 0,
                                Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
                        }
                        catch { }
                    }, DispatcherPriority.ApplicationIdle);
                }
            }
            finally
            {
                if (attached)
                {
                    Win32.AttachThreadInput(curTid, fgTid, false);
                }
            }
        }
        catch (Exception ex)
        {
            App.LogCrash("BringToFrontForcefully", ex);
        }
    }

    public void ActivateFromExternal(string? selectCsv)
    {
        if (_isClosing || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished) return;
        try
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (_isClosing) return;
                try
                {
                    BringToFrontForcefully();
                    UiMotion.PlaySlideFromLeftReActivate(WindowRoot);
                    if (!string.IsNullOrWhiteSpace(selectCsv))
                    {
                        _pendingSelect = ParseSelect(selectCsv);
                        ApplyPendingSelection();
                    }
                }
                catch (Exception ex)
                {
                    App.LogCrash("ActivateFromExternal", ex);
                }
            });
        }
        catch { }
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

            if (!_hasAuthoritativeApiRoster)
            {
                var knownIds = new HashSet<string>(_profiles.Select(x => x.ProfileId), StringComparer.Ordinal);
                foreach (var kv in runningMap)
                {
                    if (!knownIds.Contains(kv.Key))
                    {
                        int sn = int.TryParse(kv.Key, out int parsed) ? parsed : 0;
                        bool joinSync = !_syncService.IsSyncing;
                        _profiles.Add(new ProfileItem
                        {
                            ProfileId = kv.Key,
                            Name = kv.Key,
                            SerialNumber = sn,
                            IsSelected = joinSync,
                            IsSynced = joinSync,
                        });
                    }
                }
            }

            bool wasSyncing = _syncService.IsSyncing;
            string? activeMasterId = wasSyncing ? GetMasterProfile()?.ProfileId : null;
            bool masterClosedDuringSync = false;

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
                        bool joinSync = !_syncService.IsSyncing;
                        p.IsSelected = joinSync;
                        p.IsSynced = joinSync;
                    }
                    runningCount++;
                }
                else if (p.IsRunning)
                {
                    if (wasSyncing && (p.IsMaster || string.Equals(p.ProfileId, activeMasterId, StringComparison.Ordinal)))
                        masterClosedDuringSync = true;
                    p.IsRunning = false;
                    p.IsMaster = false;
                    p.IsSelected = false;
                    p.IsSynced = false;
                    p.Pid = 0;
                    p.Hwnd = IntPtr.Zero;
                    p.RenderHwnd = IntPtr.Zero;
                    p.PopupHwnd = IntPtr.Zero;
                    p.DebugPort = 0;
                    p.WindowTitle = "";
                    _lockedSyncProfileIds?.Remove(p.ProfileId);
                    _shiftBaseSelected?.Remove(p.ProfileId);
                }
            }

            // Exit sync immediately when Master closes or fewer than 2 locked synced windows remain,
            // BEFORE auto-master promotion so unrelated running windows are never pulled into sync.
            bool exitedSyncOnClose = false;
            if (wasSyncing)
            {
                int remainingLockedRunning = _lockedSyncProfileIds != null
                    ? _profiles.Count(p => p.IsRunning && _lockedSyncProfileIds.Contains(p.ProfileId))
                    : 0;
                if (masterClosedDuringSync || remainingLockedRunning < 2)
                {
                    StopSyncAndReturnToSelector();
                    SetNotice(masterClosedDuringSync
                        ? "主控窗口已关闭，已自动退出同步状态"
                        : "正在同步的环境已关闭，已自动退出同步状态");
                    exitedSyncOnClose = true;
                }
            }

            if (!exitedSyncOnClose && runningCount > 0 && !_profiles.Any(p => p.IsRunning && p.IsMaster))
            {
                var masterPool = _syncService.IsSyncing && _lockedSyncProfileIds != null
                    ? _profiles.Where(p => p.IsRunning && _lockedSyncProfileIds.Contains(p.ProfileId)).ToList()
                    : _profiles.Where(p => p.IsRunning && p.IsSelected).ToList();
                var first = LayoutEngine.OrderForLayout(masterPool, Config).FirstOrDefault()
                            ?? masterPool.FirstOrDefault();
                if (first != null)
                {
                    first.IsMaster = true;
                    first.IsSelected = true;
                    first.IsSynced = true;
                    if (_syncService.IsSyncing)
                        _syncService.AttachMasterImeIfPossible();
                }
            }

            if (RbFilterRunning.IsChecked == true)
                _profilesView.Refresh();

            UpdateCountsAndEmptyState();
            if (_syncService.IsSyncing) RefreshMasterIndicator();

            if (!exitedSyncOnClose && _syncService.IsSyncing && GetOrderedSyncedProfiles().Count < 2)
            {
                StopSyncAndReturnToSelector();
                SetNotice("正在同步的环境已关闭，已自动退出同步状态");
            }
        }
        catch (Exception ex)
        {
            App.LogCrash("RefreshLiveWindowsAsync", ex);
        }
        finally
        {
            Interlocked.Exchange(ref _scanBusy, 0);
        }
    }

    private void ReconcileMasterWithSelection()
    {
        if (_syncService.IsSyncing) return;

        foreach (var p in _profiles)
        {
            if (p.IsMaster && (!p.IsRunning || !p.IsSelected))
                p.IsMaster = false;
        }

        if (!_profiles.Any(p => p.IsRunning && p.IsSelected && p.IsMaster))
        {
            var selectedRunning = _profiles.Where(p => p.IsRunning && p.IsSelected).ToList();
            var candidate = LayoutEngine.OrderForLayout(selectedRunning, Config).FirstOrDefault()
                            ?? selectedRunning.FirstOrDefault();
            if (candidate != null)
                candidate.IsMaster = true;
        }
    }

    private void UpdateCountsAndEmptyState()
    {
        ReconcileMasterWithSelection();

        var visibleItems = _profilesView.Cast<ProfileItem>().ToList();
        int runningCount = _profiles.Count(p => p.IsRunning);
        int selectedCount = visibleItems.Count(p => p.IsSelected);
        int syncedCount = GetOrderedSyncedProfiles().Count;

        RbFilterRunning.Content = $"运行中 ({runningCount})";
        RbFilterAll.Content = $"全部 ({_profiles.Count})";
        TxtSelectedCount.Text = $"已选 {selectedCount} 个";
        ChkSelectAllVisible.IsChecked = visibleItems.Count > 0 && selectedCount == visibleItems.Count;

        bool emptyRunningView = RbFilterRunning.IsChecked == true && runningCount == 0;
        TxtEmptyHint.Visibility = emptyRunningView ? Visibility.Visible : Visibility.Collapsed;

        _floatingBar?.RefreshStatus(syncedCount, _syncService.IsPaused);
    }

    // ==================== CORE PROFILE QUERIES ====================

    public ProfileItem? GetMasterProfile()
        => _syncService.IsSyncing
            ? _profiles.FirstOrDefault(p => p.IsRunning && p.IsMaster)
            : _profiles.FirstOrDefault(p => p.IsRunning && p.IsSelected && p.IsMaster);

    public IReadOnlyList<ProfileItem> GetOrderedSyncedProfiles()
    {
        var raw = _syncService.IsSyncing && _lockedSyncProfileIds != null
            ? _profiles.Where(p => p.IsRunning && _lockedSyncProfileIds.Contains(p.ProfileId)).ToList()
            : _profiles.Where(p => p.IsRunning && p.IsSelected).ToList();
        return LayoutEngine.OrderForLayout(raw, Config);
    }

    public IReadOnlyList<ProfileItem> GetOrderedActiveSlaves()
        => GetOrderedSyncedProfiles().Where(p => !p.IsMaster).ToList();

    // ==================== START / PAUSE / STOP FLOW (MORELOGIN UX) ====================

    private void BtnStartSync_Click(object sender, RoutedEventArgs e) => StartSyncAndEnterFloatingMode();

    private void ShowTopToast(string message)
    {
        if (_isClosing) return;
        TxtTopToast.Text = message;
        TopToastOverlay.Visibility = Visibility.Visible;
        UiMotion.PlayToastEntrance(TopToastOverlay, 170);
        _toastTimer.Stop();
        _toastTimer.Start();
    }

    public void StartSyncAndEnterFloatingMode()
    {
        var selectedRunning = _profiles.Where(p => p.IsRunning && p.IsSelected).ToList();
        if (selectedRunning.Count <= 1)
        {
            ShowTopToast("请勾选至少 2 个环境窗口");
            return;
        }

        ReconcileMasterWithSelection();
        var master = GetMasterProfile();
        if (master == null)
        {
            foreach (var p in _profiles) p.IsMaster = false;
            var candidate = LayoutEngine.OrderForLayout(selectedRunning, Config).FirstOrDefault()
                            ?? selectedRunning.First();
            candidate.IsMaster = true;
            candidate.IsSynced = true;
            master = candidate;
        }
        var synced = LayoutEngine.OrderForLayout(selectedRunning, Config);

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

        var lockedIds = synced.Select(p => p.ProfileId).ToHashSet(StringComparer.Ordinal);
        _lockedSyncProfileIds = lockedIds;
        foreach (var p in _profiles)
            p.IsSynced = lockedIds.Contains(p.ProfileId);

        // Start sync & warm up CDP connections AFTER tiling so post-tile viewport dimensions are 100% exact from frame 1!
        if (!_syncService.StartSync())
        {
            _lockedSyncProfileIds = null;
            return;
        }

        _cdp.InvalidateAllMetrics(synced.Select(p => (p.DebugPort, p.Hwnd)));
        _floatingBar.RefreshStatus(synced.Count, _syncService.IsPaused);
        RefreshMasterIndicator();

        Hide();
        if (master.Hwnd != IntPtr.Zero && Win32.IsWindow(master.Hwnd))
        {
            IntPtr pop = WindowTracker.FindTopSecondaryPopupWindow(master.Pid, master.Hwnd);
            LayoutEngine.ForceForegroundWindow(pop != IntPtr.Zero ? pop : master.Hwnd);
        }
    }

    private List<DisplayInfo> ResolveTargetDisplays()
        => DisplayService.ResolveTargetDisplays(Config.SelectedDisplayIds, mainDisplayId: Config.MainDisplayId);

    private void ApplyPersistedLayoutMode(IReadOnlyList<ProfileItem> synced, IntPtr barHwnd)
    {
        var displays = ResolveTargetDisplays();
        string mode = (Config.AutoTileOnStart ?? "Uniform").Trim();
        if (displays.Count > 1 && mode.Equals("Cascade", StringComparison.OrdinalIgnoreCase))
            mode = "Uniform";

        switch (mode.ToLowerInvariant())
        {
            case "fullscreen":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(true);
                LayoutEngine.TileFullScreen(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;

            case "cascade":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.CascadeStack(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                break;

            case "masterleft":
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.TileMasterLeftSlavesRight(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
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
                        instant: true,
                        targetDisplays: displays);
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
                        barHwnd,
                        targetDisplays: displays);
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
                    LayoutEngine.TileAvoidingRegion(synced, Config, avoid, floatingBarHwnd: barHwnd, targetDisplays: displays);
                }
                else
                {
                    _ = _api.SetWindowFitPausedAsync(false);
                    LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
                }
                break;

            default:
                _masterResizeWatcher.Stop();
                _ = _api.SetWindowFitPausedAsync(false);
                LayoutEngine.TileUniform(synced, Config, floatingBarHwnd: barHwnd, targetDisplays: displays);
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
        _lockedSyncProfileIds = null;
        _ = _api.SetWindowFitPausedAsync(false);
        _masterIndicator.Clear();
        _batchInputDialog?.PersistBatchStateNow();
        _batchInputDialog?.Hide();
        _floatingBar?.Hide();
        _profilesView.Refresh();
        UpdateCountsAndEmptyState();
        BringToFrontForcefully();
    }

    private void RefreshMasterIndicator()
        => _masterIndicator.Apply(GetMasterProfile(), GetOrderedActiveSlaves(), _syncService.IsSyncing, _syncService.IsPaused);

    private void OnSyncStateChanged()
    {
        Dispatcher.BeginInvoke(() =>
        {
            _floatingBar?.RefreshStatus(GetOrderedSyncedProfiles().Count, _syncService.IsPaused);
            RefreshMasterIndicator();
        });
    }

    // ==================== FLOATING BAR ACTIONS ====================

    private IntPtr FloatingBarHwnd => _floatingBar != null ? new WindowInteropHelper(_floatingBar).Handle : IntPtr.Zero;

    private IEnumerable<(int Port, IntPtr Hwnd)> SyncedPortHwnds => GetOrderedSyncedProfiles().Select(p => (p.DebugPort, p.Hwnd));

    private void SaveSelectedLayoutMode(string mode)
    {
        Config.AutoTileOnStart = mode;
        Config.LastLayoutMethod = mode;
        Config.SaveToDisk();
        _floatingBar?.RefreshLayoutSelection();
    }

    public void OnDisplayModeChanged(string mode)
    {
        Config.DisplaySelectMode = mode;
        Config.SaveToDisk();
    }

    public void OnDisplaySelectionChanged(string mode, IReadOnlyList<string> rawSelectedIds)
    {
        var displays = DisplayService.GetAllDisplays();
        var resolvedIds = DisplayService.ResolveSelectionChange(rawSelectedIds, displays, out bool scaleMismatch);
        Config.DisplaySelectMode = mode;
        Config.SelectedDisplayIds = resolvedIds;
        Config.SaveToDisk();
        _floatingBar?.RefreshLayoutSelection();

        _ = scaleMismatch; // Handled inline via DisplaySelector non-blocking amber banner & DIP-unified layout

        ApplyLastLayoutMethod();
    }

    private void ApplyLastLayoutMethod()
    {
        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;

        string last = !string.IsNullOrWhiteSpace(Config.LastLayoutMethod)
            ? Config.LastLayoutMethod
            : (Config.AutoTileOnStart ?? "Uniform");

        if (string.IsNullOrWhiteSpace(last) ||
            (Config.SelectedDisplayIds.Count > 1 && last.Equals("Cascade", StringComparison.OrdinalIgnoreCase)))
        {
            ApplyUniformTile();
            return;
        }

        switch (last.Trim().ToLowerInvariant())
        {
            case "fullscreen":
                ApplyFullScreenTile();
                break;
            case "cascade":
                ApplyCascadeStack();
                break;
            case "masterleft":
                ApplyMasterLeftTile();
                break;
            case "avoidregion":
                if (Config.HasAvoidRegion) ApplyAvoidRegionTile();
                else ApplyUniformTile();
                break;
            case "custom":
                ApplyCurrentCustomLayout();
                break;
            default:
                ApplyUniformTile();
                break;
        }
    }

    private void ApplyCurrentCustomLayout()
    {
        var displays = ResolveTargetDisplays();
        var synced = GetOrderedSyncedProfiles();
        if (synced.Count == 0) return;
        _ = _api.SetWindowFitPausedAsync(true);
        if (!Config.CustomLayoutAdvanced)
        {
            var (ax, ay, aw, ah) = LayoutEngine.TileMasterDriven(
                synced,
                Config,
                Config.CustomLayoutRows,
                Config.CustomLayoutAllowOverflowX,
                Config.CustomLayoutAllowOverflowY,
                floatingBarHwnd: FloatingBarHwnd,
                instant: true,
                targetDisplays: displays);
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
                FloatingBarHwnd,
                targetDisplays: displays);
            if (Config.CustomLayoutFollowMasterMove && aw > 0 && ah > 0)
                _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
            else
                _masterResizeWatcher.Stop();
        }
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void ApplyUniformTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("Uniform");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.TileUniform(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void ApplyFullScreenTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("FullScreen");
        _ = _api.SetWindowFitPausedAsync(true);
        LayoutEngine.TileFullScreen(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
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
        LayoutEngine.TileAvoidingRegion(GetOrderedSyncedProfiles(), Config, avoid, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void SelectAvoidRegionAndTile()
    {
        bool barWasVisible = _floatingBar?.IsVisible == true;
        if (barWasVisible) _floatingBar?.Hide();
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
            RefreshMasterIndicator();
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
        }
    }

    public void ApplyCascadeStack()
    {
        var displays = ResolveTargetDisplays();
        if (displays.Count > 1)
        {
            ApplyUniformTile();
            return;
        }
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("Cascade");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.CascadeStack(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: displays);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void ApplyMasterLeftTile()
    {
        _masterResizeWatcher.Stop();
        SaveSelectedLayoutMode("MasterLeft");
        _ = _api.SetWindowFitPausedAsync(false);
        LayoutEngine.TileMasterLeftSlavesRight(GetOrderedSyncedProfiles(), Config, floatingBarHwnd: FloatingBarHwnd, targetDisplays: ResolveTargetDisplays());
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void ApplyUnifyWindowSize()
    {
        LayoutEngine.UnifySizeToMaster(GetOrderedSyncedProfiles(), floatingBarHwnd: FloatingBarHwnd);
        _cdp.InvalidateAllMetrics(SyncedPortHwnds);
    }

    public void BringSyncedWindowsToFront()
    {
        LayoutEngine.BringAllToFront(GetOrderedSyncedProfiles(), FloatingBarHwnd);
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
            Config.DisplaySelectMode = dlg.SelectedDisplayMode;
            if (dlg.SelectedDisplayIds.Count > 0)
                Config.SelectedDisplayIds = dlg.SelectedDisplayIds;
            SaveSelectedLayoutMode("Custom");
            _ = dlg.HasScaleFactorMismatch;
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
                    instant: true,
                    targetDisplays: ResolveTargetDisplays());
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
                    FloatingBarHwnd,
                    targetDisplays: ResolveTargetDisplays());
                if (Config.CustomLayoutFollowMasterMove && aw > 0 && ah > 0)
                    _masterResizeWatcher.Start(ax, ay, aw, ah, watchResize: false, watchMove: true);
                else
                    _masterResizeWatcher.Stop();
            }

            _cdp.InvalidateAllMetrics(SyncedPortHwnds);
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
            _batchInputDialog = new BatchInputDialog(GetOrderedSyncedProfiles, _syncService, _cdp, Config);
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
        var initialTargets = GetOrderedSyncedProfiles();
        var dlg = new BatchUrlDialog(Config, initialTargets.Count);
        if (dlg.ShowDialog() != true) return;
        var targets = GetOrderedSyncedProfiles();
        if (targets.Count == 0) return;

        int intervalMs = Math.Max(0, dlg.IntervalMs);
        if (dlg.PerEnvironmentMode)
        {
            int n = Math.Min(targets.Count, dlg.Urls.Count);
            var tasks = new List<Task>(n);
            for (int i = 0; i < n; i++)
            {
                if (i > 0 && intervalMs > 0) await Task.Delay(intervalMs);
                tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, dlg.Urls[i], dlg.OpenInNewTab, targets[i].Hwnd));
            }
            await Task.WhenAll(tasks);
        }
        else
        {
            foreach (string url in dlg.Urls)
            {
                if (intervalMs <= 0)
                {
                    await Task.WhenAll(targets.Select(t => _cdp.OpenUrlAsync(t.DebugPort, url, dlg.OpenInNewTab, t.Hwnd)));
                }
                else
                {
                    var tasks = new List<Task>(targets.Count);
                    for (int i = 0; i < targets.Count; i++)
                    {
                        if (i > 0) await Task.Delay(intervalMs);
                        tasks.Add(_cdp.OpenUrlAsync(targets[i].DebugPort, url, dlg.OpenInNewTab, targets[i].Hwnd));
                    }
                    await Task.WhenAll(tasks);
                }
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
        UiMotion.AnimateRotation(IconPinRotate, pinned ? 0 : 45, 180);
        BtnPinTop.ToolTip = pinned ? "已置顶（点击取消置顶）" : "置顶窗口（点击开启置顶）";
    }

    private async void BtnRefresh_Click(object sender, RoutedEventArgs e)
    {
        try { await ReloadProfilesFromMlioNixAsync(); }
        catch (Exception ex) { App.LogCrash("BtnRefresh_Click", ex); }
    }
    private void BtnSettings_Click(object sender, RoutedEventArgs e) => OpenSettingsDialog();
    private void BtnMinimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void BtnClose_Click(object sender, RoutedEventArgs e) => Close();

    private void ClearShiftAnchor()
    {
        _lastShiftAnchorId = null;
        _shiftTargetSelected = true;
        _shiftBaseSelected = null;
    }

    private void ChkSelectAllVisible_Click(object sender, RoutedEventArgs e)
    {
        ClearShiftAnchor();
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
        if (shiftHeld && !string.IsNullOrEmpty(_lastShiftAnchorId))
        {
            var visible = _profilesView.Cast<ProfileItem>().ToList();
            int i1 = visible.FindIndex(p => string.Equals(p.ProfileId, _lastShiftAnchorId, StringComparison.Ordinal));
            int i2 = visible.IndexOf(clicked);
            if (i1 >= 0 && i2 >= 0)
            {
                if (_shiftBaseSelected != null)
                {
                    foreach (var item in visible)
                        item.IsSelected = _shiftBaseSelected.Contains(item.ProfileId);
                }
                for (int i = Math.Min(i1, i2); i <= Math.Max(i1, i2); i++)
                    visible[i].IsSelected = _shiftTargetSelected;
                UpdateCountsAndEmptyState();
                e.Handled = true;
                return;
            }
        }

        bool nextState = !clicked.IsSelected;
        _lastShiftAnchorId = clicked.ProfileId;
        _shiftTargetSelected = nextState;
        var baseSet = new HashSet<string>(StringComparer.Ordinal);
        foreach (var p in _profiles)
        {
            if (p.IsSelected) baseSet.Add(p.ProfileId);
        }
        if (nextState) baseSet.Add(clicked.ProfileId);
        else baseSet.Remove(clicked.ProfileId);
        _shiftBaseSelected = baseSet;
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

        ClearShiftAnchor();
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
        SetNotice($"正在批量启动 {targets.Count} 个环境（间隔 0.5 秒）...");
        const int staggerIntervalMs = 500;
        int ok = 0;
        var launchTasks = new List<Task>(targets.Count);

        for (int i = 0; i < targets.Count; i++)
        {
            if (_isClosing) break;
            var profile = targets[i];
            if (i > 0)
            {
                await Task.Delay(staggerIntervalMs);
                if (_isClosing) break;
            }

            profile.StatusText = "启动中...";
            launchTasks.Add(Task.Run(async () =>
            {
                var res = await _api.StartProfileAsync(profile.ProfileId);
                if (res.Ok) Interlocked.Increment(ref ok);
            }));
        }

        await Task.WhenAll(launchTasks);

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
        RefreshMasterIndicator();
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
        if (string.IsNullOrWhiteSpace(msg)) return;
        string trimmed = msg.Trim();
        if (trimmed.StartsWith("[DIAG", StringComparison.OrdinalIgnoreCase)) return;
        Dispatcher.BeginInvoke(() => TxtFooterNotice.Text = trimmed);
    }
}
