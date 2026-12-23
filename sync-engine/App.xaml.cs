using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using MlioNixSync.Native;
using MlioNixSync.Services;

namespace MlioNixSync;

public partial class App : System.Windows.Application
{
    private const string StandalonePipeName = "mlio-sync-standalone";
    private Mutex? _singleInstanceMutex;
    private bool _ownsSingleInstanceMutex;
    private SidecarHost? _sidecarHost;
    private CancellationTokenSource? _pipeCts;

    private void InstallGlobalExceptionHandlers()
    {
        DispatcherUnhandledException += (_, args) =>
        {
            LogCrash("DispatcherUnhandledException", args.Exception);
            args.Handled = true;
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            LogCrash("AppDomain.UnhandledException", args.ExceptionObject as Exception);
        };
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            LogCrash("TaskScheduler.UnobservedTaskException", args.Exception);
            args.SetObserved();
        };
    }

    internal static void LogCrash(string source, Exception? ex)
    {
        try
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MlioNix");
            Directory.CreateDirectory(dir);
            string path = Path.Combine(dir, "sync-crash.log");
            string entry = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] [{source}] {ex?.ToString() ?? "(null)"}{Environment.NewLine}";
            File.AppendAllText(path, entry, Encoding.UTF8);
        }
        catch { }
    }

    protected override async void OnStartup(System.Windows.StartupEventArgs e)
    {
        InstallGlobalExceptionHandlers();
        if (e.Args.Contains("--sidecar", StringComparer.OrdinalIgnoreCase))
        {
            ShutdownMode = System.Windows.ShutdownMode.OnExplicitShutdown;
            int sidecarParentPid = ParseParentPidArg(e.Args);
            _sidecarHost = new SidecarHost(this, sidecarParentPid);
            _sidecarHost.Start();
            return;
        }

        if (e.Args.Contains("--audit", StringComparer.OrdinalIgnoreCase))
        {
            ShutdownMode = System.Windows.ShutdownMode.OnExplicitShutdown;
            string round = e.Args.LastOrDefault(a => !a.StartsWith("--")) ?? "round1";
            int fails = await AuditTestRunner.RunFullSuiteAsync(round);
            Shutdown(fails == 0 ? 0 : 2);
            return;
        }

        if (e.Args.Contains("--e2etest", StringComparer.OrdinalIgnoreCase))
        {
            int code = await RunLiveDualBrowserE2ETestAsync();
            Shutdown(code);
            return;
        }

        if (e.Args.Contains("--selftest", StringComparer.OrdinalIgnoreCase))
        {
            int code = await RunSelfTestAsync(smokeUi: e.Args.Contains("--ui", StringComparer.OrdinalIgnoreCase));
            Shutdown(code);
            return;
        }

        string? apiUrl = ArgValue(e.Args, "--api-url");
        string? selectCsv = ArgValue(e.Args, "--select");
        int parentPid = ParseParentPidArg(e.Args);
        if (TrySignalExisting(selectCsv))
        {
            Shutdown();
            return;
        }

        _singleInstanceMutex = new Mutex(true, @"Local\MlioNixSynchronizerPro_SingleInstance", out bool createdNew);
        if (!createdNew)
        {
            for (int attempt = 0; attempt < 20; attempt++)
            {
                if (TrySignalExisting(selectCsv)) break;
                await Task.Delay(100);
            }
            Shutdown();
            return;
        }

        _ownsSingleInstanceMutex = true;
        try
        {
            base.OnStartup(e);
            var main = new MainWindow(apiUrl, selectCsv);
            MainWindow = main;
            main.Show();
            StartPipeServer();
            if (parentPid > 0) WatchParent(parentPid);
        }
        catch (Exception ex)
        {
            LogCrash("OnStartup", ex);
            Shutdown(1);
        }
    }

    private async Task<int> RunSelfTestAsync(bool smokeUi)
    {
        var lines = new List<string>();
        try
        {
            string? selfCmd = Win32.TryGetProcessCommandLine((uint)Environment.ProcessId);
            lines.Add($"[OK] Win32.TryGetProcessCommandLine len={(selfCmd?.Length ?? -1)}");

            var area = LayoutEngine.GetPrimaryWorkingArea();
            lines.Add($"[OK] PrimaryWorkingArea={area.Width}x{area.Height} at ({area.Left},{area.Top})");

            // Verify TileFullScreen & Uniform-Aspect TileAvoidingRegion invariants mathematically
            {
                var screen4k = new System.Drawing.Rectangle(0, 0, 3840, 2100);
                // Verify Multi-Display Selection, External-First Default, Mode Switching, ScaleFactor Mismatch & Negative-Coord Multi-Screen Layout
            {
                var dInternal = new Models.DisplayInfo(@"\\.\DISPLAY1", @"\\.\DISPLAY1", 0, 0, 1920, 1080, 2880, 1560, 1.5, IsInternal: true, IsPrimary: true);
                var dExtLeft = new Models.DisplayInfo(@"\\.\DISPLAY2", @"\\.\DISPLAY2", -2560, 0, 2560, 1440, 2560, 1400, 1.0, IsInternal: false, IsPrimary: false);
                var dExtRight = new Models.DisplayInfo(@"\\.\DISPLAY3", @"\\.\DISPLAY3", 2880, 0, 1920, 1080, 1920, 1040, 1.0, IsInternal: false, IsPrimary: false);

                var sorted = DisplayService.SortDisplaysExternalFirst(new[] { dInternal, dExtLeft, dExtRight });
                if (sorted[0].IsInternal || sorted[2].IsInternal == false)
                    throw new Exception("DisplayService external-first sort failed");

                var def = DisplayService.GetDefaultDisplay(sorted);
                if (def == null || def.IsInternal)
                    throw new Exception("DisplayService default display should prefer first external display");

                // Mode switch: Single (-2) -> Multiple expands to all display IDs
                var expanded = DisplayService.ConvertSelectionForMode(Models.DisplaySelectModes.Multiple, new[] { DisplayService.AllDisplaysSentinel }, sorted);
                if (expanded.Count != 3 || expanded.Contains(DisplayService.AllDisplaysSentinel))
                    throw new Exception("Single(-2) -> Multiple expansion failed");

                // Mode switch: Multiple -> Single collapses to first selected
                var collapsed = DisplayService.ConvertSelectionForMode(Models.DisplaySelectModes.Single, new[] { dExtRight.Id, dInternal.Id }, sorted);
                if (collapsed.Count != 1 || collapsed[0] != dExtRight.Id)
                    throw new Exception("Multiple -> Single collapse failed");

                // ScaleFactor mismatch check
                var allResolved = DisplayService.ResolveSelectionChange(new[] { DisplayService.AllDisplaysSentinel }, sorted, out bool mismatchAll);
                if (allResolved.Count != 3 || !mismatchAll)
                    throw new Exception("ScaleFactor mismatch detection failed for mixed 1.0 / 1.5 displays");

                var sameScaleResolved = DisplayService.ResolveSelectionChange(new[] { dExtLeft.Id, dExtRight.Id }, sorted, out bool mismatchSame);
                if (sameScaleResolved.Count != 2 || mismatchSame)
                    throw new Exception("ScaleFactor false-positive mismatch on two 1.0 displays");

                // Multi-display contiguous slicing (5 windows across 2 displays => [3, 2])
                var slices = LayoutEngine.ComputeDisplaySlices(5, 2);
                if (slices.Count != 2 || slices[0] != 3 || slices[1] != 2)
                    throw new Exception($"ComputeDisplaySlices(5,2) failed: [{string.Join(",", slices)}]");

                // Multi-display uniform tiling with negative-coordinate secondary monitor
                var orderedDisplays = DisplayService.OrderDisplaysForLayout(new[] { dExtLeft, dExtRight }, mainDisplayId: dExtLeft.Id, cursorDisplayId: dExtRight.Id);
                if (orderedDisplays[0].Id != dExtLeft.Id)
                    throw new Exception("OrderDisplaysForLayout mainDisplayId priority failed");

                var multiRects = LayoutEngine.ComputeMultiDisplayUniformRects(orderedDisplays, 5);
                if (multiRects.Count != 5)
                    throw new Exception($"ComputeMultiDisplayUniformRects(5) returned {multiRects.Count}");
                // First 3 windows must lie on dExtLeft (negative X coordinates)
                if (!multiRects.Take(3).All(r => r.Left >= dExtLeft.X && r.Right <= dExtLeft.X + dExtLeft.RealWidth))
                    throw new Exception("Multi-display left monitor (negative X) rects out of bounds");
                // Remaining 2 windows must lie on dExtRight
                if (!multiRects.Skip(3).All(r => r.Left >= dExtRight.X && r.Right <= dExtRight.X + dExtRight.RealWidth))
                    throw new Exception("Multi-display right monitor rects out of bounds");
                // Uniform cell size across displays
                if (multiRects.Select(r => (r.Width, r.Height)).Distinct().Count() != 1)
                    throw new Exception("Multi-display uniform cell size invariant violated");

                // Mixed-DPI (1.5x internal + 1.0x external) must unify logical DIP viewport width & height
                var mixedRects = LayoutEngine.ComputeMultiDisplayUniformRects(new[] { dInternal, dExtLeft }, 4);
                if (mixedRects.Count != 4)
                    throw new Exception("Mixed-DPI ComputeMultiDisplayUniformRects(4) failed");
                double dipW0 = mixedRects[0].Width / dInternal.ScaleFactor;
                double dipW2 = mixedRects[2].Width / dExtLeft.ScaleFactor;
                double dipH0 = mixedRects[0].Height / dInternal.ScaleFactor;
                double dipH2 = mixedRects[2].Height / dExtLeft.ScaleFactor;
                if (Math.Abs(dipW0 - dipW2) > 2.0 || Math.Abs(dipH0 - dipH2) > 2.0)
                    throw new Exception($"Mixed-DPI DIP unification failed: ({dipW0:F1}x{dipH0:F1}) vs ({dipW2:F1}x{dipH2:F1})");

                // CascadeStack must reject multi-display
                bool cascadeThrew = false;
                try { LayoutEngine.CascadeStack(Array.Empty<Models.ProfileItem>(), new Models.SyncConfig(), targetDisplays: orderedDisplays); }
                catch (InvalidOperationException) { cascadeThrew = true; }
                if (!cascadeThrew)
                    throw new Exception("CascadeStack should throw InvalidOperationException for multiple displays");

                lines.Add("[OK] Multi-Display DisplayService & LayoutEngine invariants verified (external-first, mode-switch, scaleFactor, negative-X slicing, stack guard)");

                // Verify MoreLogin-aligned TileUniform (平铺-智能) single-screen rules
                var disp1080 = new Models.DisplayInfo(@"\\.\DISPLAY_TEST1", @"\\.\DISPLAY_TEST1", 0, 0, 1920, 1080, 1920, 1040, 1.0, false, true);
                var ml4 = LayoutEngine.ComputeMoreLoginSingleDisplayTileRects(disp1080, 4);
                if (ml4.Count != 4 || ml4[0] != new System.Drawing.Rectangle(0, 0, 960, 520) || ml4[3] != new System.Drawing.Rectangle(960, 520, 960, 520))
                    throw new Exception($"MoreLogin 4-window 2x2 failed: {string.Join(" | ", ml4)}");

                var ml3 = LayoutEngine.ComputeMoreLoginSingleDisplayTileRects(disp1080, 3);
                if (ml3.Count != 3 || ml3[0].Width != 640 || ml3[0].Height != 1040 || ml3[1].Left != 640 || ml3[2].Top != 0)
                    throw new Exception($"MoreLogin 3-window single-row failed: {string.Join(" | ", ml3)}");

                var disp2k = new Models.DisplayInfo(@"\\.\DISPLAY_TEST2", @"\\.\DISPLAY_TEST2", 0, 0, 2560, 1440, 2560, 1400, 1.0, false, true);
                var ml5Plan = LayoutEngine.ComputeMoreLoginSingleTilePlan(5, 2560, 1400);
                if (ml5Plan.ColNum != 3)
                    throw new Exception($"MoreLogin 5-window 2-row balance failed: expected cols=3, got {ml5Plan.ColNum}");

                var ml8 = LayoutEngine.ComputeMoreLoginSingleDisplayTileRects(disp1080, 8);
                if (ml8.Count != 8 || Math.Abs(ml8[7].Bottom - 1040) > 2)
                    throw new Exception($"MoreLogin 8-window bottom-flush gapY failed: bottom={ml8[7].Bottom}");

                lines.Add($"[OK] MoreLogin TileUniform (平铺-智能) verified: 4win=2x2({ml4[0].Width}x{ml4[0].Height}), 3win=1row({ml3[0].Width}x{ml3[0].Height}), 5win2k=balanced({ml5Plan.ColNum}cols), 8win=bottomFlush({ml8[7].Bottom})");

                // Verify extension popup clamping (Row 3 bottom-overflow & narrow leftmost window left-edge)
                var wa1080 = new System.Drawing.Rectangle(0, 0, 1920, 1040);
                var row3Pop = LayoutEngine.ComputeClampedTopRightPopupRect(
                    new System.Drawing.Rectangle(384, 693, 384, 347), 376, 460, wa1080, 8);
                if (row3Pop.Bottom > wa1080.Bottom || row3Pop.Top != wa1080.Bottom - 460)
                    throw new Exception($"Row-3 popup bottom clamp failed: {row3Pop}");
                var leftPop = LayoutEngine.ComputeClampedTopRightPopupRect(
                    new System.Drawing.Rectangle(0, 0, 274, 520), 376, 504, wa1080, 8);
                if (leftPop.Left < wa1080.Left || leftPop.Left != 0)
                    throw new Exception($"Leftmost narrow window popup clamp failed: {leftPop}");
                lines.Add($"[OK] Extension popup work-area clamp verified: row3={row3Pop}, left={leftPop}");

                // Verify ResolveSlavePopupRelativeUrl (strip Master UUID on notification pages, preserve static routes)
                string strippedNotify = CdpController.ResolveSlavePopupRelativeUrl(
                    "notification.html#/connect/860e1441-ff17-4c4a-b478-41ffb13e320f", "notification.html");
                string keptStatic = CdpController.ResolveSlavePopupRelativeUrl(
                    "popup.html?tab=settings", "popup.html");
                string strippedUuidPopup = CdpController.ResolveSlavePopupRelativeUrl(
                    "popup.html?requestId=9824ff39-b554-4698-8e0d-7600d3891076", "popup.html");
                if (strippedNotify != "notification.html" || keptStatic != "popup.html?tab=settings" || strippedUuidPopup != "popup.html")
                    throw new Exception($"ResolveSlavePopupRelativeUrl failed: notify={strippedNotify}, static={keptStatic}, uuid={strippedUuidPopup}");
                lines.Add($"[OK] ResolveSlavePopupRelativeUrl verified: notify={strippedNotify}, static={keptStatic}");
            }

            var fs3 = LayoutEngine.ComputeFullScreenRects(screen4k, 3);
                if (fs3.Count != 3 || fs3.Any(r => r.Height != 2100) || fs3.Sum(r => r.Width) != 3840)
                    throw new Exception($"TileFullScreen(3 on 4K) failed: {string.Join(", ", fs3)}");
                lines.Add($"[OK] TileFullScreen(3 on 3840x2100) => {string.Join(" | ", fs3.Select(r => $"{r.Width}x{r.Height}@({r.Left},{r.Top})"))}");

                var cases = new[]
                {
                    (Name: "TopRight-5", Avoid: new System.Drawing.Rectangle(2400, 0, 1440, 1000), Count: 5),
                    (Name: "Center-4", Avoid: new System.Drawing.Rectangle(1400, 700, 1000, 700), Count: 4),
                    (Name: "BottomLeft-6", Avoid: new System.Drawing.Rectangle(0, 1100, 1200, 1000), Count: 6),
                };
                foreach (var c in cases)
                {
                    var rects = LayoutEngine.ComputeUniformAvoidRegionRects(screen4k, c.Avoid, c.Count);
                    if (rects.Count != c.Count)
                        throw new Exception($"Avoid({c.Name}) count mismatch: {rects.Count}");
                    int w0 = rects[0].Width, h0 = rects[0].Height;
                    for (int i = 0; i < rects.Count; i++)
                    {
                        var r = rects[i];
                        if (r.Width != w0 || r.Height != h0)
                            throw new Exception($"Avoid({c.Name}) non-uniform size: {r} vs {w0}x{h0}");
                        if (r.IntersectsWith(c.Avoid))
                            throw new Exception($"Avoid({c.Name}) intersects avoided region: {r}");
                        if (!screen4k.Contains(r))
                            throw new Exception($"Avoid({c.Name}) outside screen: {r}");
                        for (int j = i + 1; j < rects.Count; j++)
                        {
                            if (r.IntersectsWith(rects[j]))
                                throw new Exception($"Avoid({c.Name}) window overlap: {r} & {rects[j]}");
                        }
                    }
                    lines.Add($"[OK] Avoid({c.Name}) => {c.Count}x uniform {w0}x{h0} (ratio {(w0 / (double)h0):F2}, 0 overlap)");
                }

                // Verify Master-driven Custom Layout (overlap vs X/Y overflow)
                var screenFhd = new System.Drawing.Rectangle(0, 0, 1920, 1040);
                var overlapRects = LayoutEngine.ComputeMasterDrivenRects(screenFhd, 6, rowCount: 2, masterW: 800, masterH: 600, allowOverflowX: false, allowOverflowY: false);
                if (overlapRects.Count != 6
                    || overlapRects.Any(r => r.Width != 800 || r.Height != 600)
                    || overlapRects.Max(r => r.Right) > 1920
                    || overlapRects.Max(r => r.Bottom) > 1040)
                {
                    throw new Exception($"ComputeMasterDrivenRects(overlap) failed: {string.Join(", ", overlapRects)}");
                }
                var overflowRects = LayoutEngine.ComputeMasterDrivenRects(screenFhd, 6, rowCount: 2, masterW: 800, masterH: 600, allowOverflowX: true, allowOverflowY: true);
                if (overflowRects.Count != 6
                    || overflowRects[1].Left != 800 || overflowRects[2].Left != 1600 || overflowRects[3].Top != 600)
                {
                    throw new Exception($"ComputeMasterDrivenRects(overflow) failed: {string.Join(", ", overflowRects)}");
                }
                lines.Add("[OK] ComputeMasterDrivenRects (screen-contained overlap & X/Y overflow) passed");

                // Verify Advanced Custom Layout (min W=500, min H=200, distinct X/Y gaps)
                var advRects = LayoutEngine.ComputeAdvancedCustomRects(screenFhd, 4, colsPerRow: 2, startX: 10, startY: 20, winWidth: 320, winHeight: 150, gapX: 15, gapY: 25);
                if (advRects.Count != 4
                    || advRects[0] != new System.Drawing.Rectangle(10, 20, 500, 200)
                    || advRects[1] != new System.Drawing.Rectangle(525, 20, 500, 200)
                    || advRects[2] != new System.Drawing.Rectangle(10, 245, 500, 200)
                    || advRects[3] != new System.Drawing.Rectangle(525, 245, 500, 200))
                {
                    throw new Exception($"ComputeAdvancedCustomRects failed: {string.Join(", ", advRects)}");
                }
                lines.Add("[OK] ComputeAdvancedCustomRects (min 500x200 + startX/Y + gapX/Y) passed");

                // Verify Follow-Master-Move anchored positioning (including negative/off-screen & masterIndex > 0)
                var moveDefaultRects = LayoutEngine.ComputeMasterDrivenRects(screenFhd, 4, rowCount: 2, masterW: 700, masterH: 500, allowOverflowX: true, allowOverflowY: true, originX: -320, originY: 140);
                if (moveDefaultRects.Count != 4
                    || moveDefaultRects[0] != new System.Drawing.Rectangle(-320, 140, 700, 500)
                    || moveDefaultRects[1] != new System.Drawing.Rectangle(380, 140, 700, 500)
                    || moveDefaultRects[2] != new System.Drawing.Rectangle(-320, 640, 700, 500))
                {
                    throw new Exception($"ComputeMasterDrivenRects(anchored) failed: {string.Join(", ", moveDefaultRects)}");
                }
                var moveOffsetMasterRects = LayoutEngine.ComputeMasterDrivenRects(screenFhd, 4, rowCount: 2, masterW: 700, masterH: 500, allowOverflowX: true, allowOverflowY: true, originX: 500, originY: 100, masterIndex: 1);
                if (moveOffsetMasterRects.Count != 4
                    || moveOffsetMasterRects[1] != new System.Drawing.Rectangle(500, 100, 700, 500)
                    || moveOffsetMasterRects[0] != new System.Drawing.Rectangle(-200, 100, 700, 500))
                {
                    throw new Exception($"ComputeMasterDrivenRects(masterIndex=1) failed: {string.Join(", ", moveOffsetMasterRects)}");
                }
                var moveAdvRects = LayoutEngine.ComputeAdvancedCustomRects(screenFhd, 4, colsPerRow: 2, startX: 10, startY: 20, winWidth: 600, winHeight: 400, gapX: 15, gapY: 25, absoluteOriginX: -120, absoluteOriginY: 85);
                if (moveAdvRects.Count != 4
                    || moveAdvRects[0] != new System.Drawing.Rectangle(-120, 85, 600, 400)
                    || moveAdvRects[1] != new System.Drawing.Rectangle(495, 85, 600, 400)
                    || moveAdvRects[2] != new System.Drawing.Rectangle(-120, 510, 600, 400))
                {
                    throw new Exception($"ComputeAdvancedCustomRects(anchored) failed: {string.Join(", ", moveAdvRects)}");
                }
                lines.Add("[OK] Follow-Master-Move anchored geometry (Default & Advanced) passed");
            }

            var tracker = new WindowTracker();
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var running = tracker.ScanRunningWindows();
            sw.Stop();
            lines.Add($"[OK] WindowTracker.ScanRunningWindows found={running.Count} in {sw.ElapsedMilliseconds}ms");

            var api = new MlioNixClient();
            bool healthy = await api.CheckHealthAsync();
            lines.Add($"[OK] MlioNixClient.CheckHealthAsync={healthy}");
            if (healthy)
            {
                var profiles = await api.FetchAllProfilesAsync();
                lines.Add($"[OK] FetchAllProfilesAsync count={profiles.Count}, first={profiles.FirstOrDefault()?.DisplaySerial}, last={profiles.LastOrDefault()?.DisplaySerial}");
            }

            if (smokeUi)
            {
                var main = new MainWindow();
                MainWindow = main;
                main.Show();
                await Task.Delay(800);

                var bar = new FloatingBarWindow(main);
                bar.RefreshStatus(3, isPaused: false);
                bar.Show();

                using var dummyCdp = new CdpController();
                using var dummySync = new GlobalInputSyncService(() => null, () => Array.Empty<Models.ProfileItem>(), main.Config, dummyCdp, _ => { });
                var batch = new BatchInputDialog(() => Array.Empty<Models.ProfileItem>(), dummySync, dummyCdp);
                batch.Show();

                var settings = new SettingsDialog(main.Config);
                settings.Show();

                await Task.Delay(350);
                settings.Close();
                batch.Close();
                bar.Close();
                main.Close();
                lines.Add("[OK] V2 MainWindow + FloatingBarWindow + BatchInputDialog + SettingsDialog UI smoke test passed");
            }

            await VerifySidecarJsonLinesIpcAsync(lines);

            File.WriteAllLines(Path.Combine(AppContext.BaseDirectory, "selftest.log"), lines);
            return 0;
        }
        catch (Exception ex)
        {
            lines.Add($"[FAIL] {ex}");
            File.WriteAllLines(Path.Combine(AppContext.BaseDirectory, "selftest.log"), lines);
            return 1;
        }
    }

    private async Task<int> RunLiveDualBrowserE2ETestAsync()
    {
        var log = new List<string>();
        string logPath = @"E:\Antigravity_Acc2\Home\.gemini\antigravity\brain\09f18c86-748d-49e6-b1df-3bbb3d2dff94\scratch\e2e_v2_result.log";
        System.Diagnostics.Process? p1 = null, p2 = null;
        string dir1 = @"E:\Antigravity_Acc2\Home\.gemini\antigravity\brain\09f18c86-748d-49e6-b1df-3bbb3d2dff94\scratch\lab_p1";
        string dir2 = @"E:\Antigravity_Acc2\Home\.gemini\antigravity\brain\09f18c86-748d-49e6-b1df-3bbb3d2dff94\scratch\lab_p2";
        string htmlPath = @"E:\Antigravity_Acc2\Home\.gemini\antigravity\brain\09f18c86-748d-49e6-b1df-3bbb3d2dff94\scratch\test_sync_form.html";

        try
        {
            Directory.CreateDirectory(dir1);
            Directory.CreateDirectory(dir2);
            File.WriteAllText(htmlPath, @"<!DOCTYPE html><html><body style='margin:0;padding:0;background:#eef2ff;display:flex;align-items:center;justify-content:center;height:100vh'>
                <input id='q' style='width:70vw;height:22vh;font-size:28px;padding:12px;border:3px solid #386bff;border-radius:10px' placeholder='Type here...' />
            </body></html>");

            string chromeExe = @"C:\Users\ZhiHao\AppData\Roaming\com.mlionix\runtimes\chromium-155.0.8059.85-mlionix.5\chrome.exe";
            string fileUrl = new Uri(htmlPath).AbsoluteUri;

            p1 = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(chromeExe,
                $"--user-data-dir=\"{dir1}\" --remote-debugging-port=59411 --no-first-run --no-default-browser-check --window-position=60,80 --window-size=1050,760 \"{fileUrl}\"") { UseShellExecute = false });
            p2 = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(chromeExe,
                $"--user-data-dir=\"{dir2}\" --remote-debugging-port=59412 --no-first-run --no-default-browser-check --window-position=1150,80 --window-size=680,560 \"{fileUrl}\"") { UseShellExecute = false });

            await Task.Delay(2600);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            if (!wins.TryGetValue("lab_p1", out var w1) || !wins.TryGetValue("lab_p2", out var w2))
                throw new Exception($"Could not find lab_p1/lab_p2 windows. Found: {string.Join(",", wins.Keys)}");

            IntPtr rwh1 = w1.RenderHwnd, rwh2 = w2.RenderHwnd;
            bool okVp1 = WindowTracker.TryGetWebViewportScreenRect(w1.MainHwnd, w1.Pid, ref rwh1, out var r1);
            bool okVp2 = WindowTracker.TryGetWebViewportScreenRect(w2.MainHwnd, w2.Pid, ref rwh2, out var r2);
            log.Add($"[CHECK 1] Master VP=({r1.Left},{r1.Top} {r1.Width}x{r1.Height} rwh=0x{rwh1:X}), Slave VP=({r2.Left},{r2.Top} {r2.Width}x{r2.Height} rwh=0x{rwh2:X})");
            if (!okVp1 || !okVp2 || r1.Width < 300 || r2.Width < 300)
                throw new Exception("Viewport geometry resolver failed!");

            var mItem = new Models.ProfileItem { ProfileId = "lab_p1", Name = "lab_p1", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = w1.Pid, DebugPort = w1.DebugPort, Hwnd = w1.MainHwnd, RenderHwnd = w1.RenderHwnd };
            var sItem = new Models.ProfileItem { ProfileId = "lab_p2", Name = "lab_p2", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = w2.Pid, DebugPort = w2.DebugPort, Hwnd = w2.MainHwnd, RenderHwnd = w2.RenderHwnd };

            var cfg = new Models.SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(mItem.DebugPort);
            using var sync = new GlobalInputSyncService(() => mItem, () => new[] { sItem }, cfg, cdp, s => log.Add("[LOG] " + s));
            if (!sync.StartSync()) throw new Exception("Failed to install hooks");

            // Ensure Master window sits at top of Z-order so WindowFromPoint hits Master cleanly!
            Win32.SetWindowPos(mItem.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            await Task.Delay(150);

            // TEST A: Click center of Master's Web Page <input> & type "hello"
            int webCenterX = (r1.Left + r1.Right) / 2;
            int webCenterY = (r1.Top + r1.Bottom) / 2;
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, webCenterX, webCenterY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, webCenterX, webCenterY);
            await Task.Delay(350);

            foreach (uint vk in new uint[] { 0x48, 0x45, 0x4C, 0x4C, 0x4F }) // H E L L O
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(45);
            }
            await Task.Delay(400);

            string slaveInputVal = await EvalJsOnPortAsync(59412, "document.activeElement?.tagName + ':' + document.getElementById('q').value");
            log.Add($"[CHECK 2 - Web Input Real-Time Sync] Slave='{slaveInputVal}'");

            // TEST B: BatchInput overwrite into Slave ("0.00027")
            await sync.SendBatchTextToProfileAsync(sItem, "0.00027", clearFirst: true, useInputDelay: false);
            await Task.Delay(250);
            string slaveBatchVal = await EvalJsOnPortAsync(59412, "document.getElementById('q').value");
            log.Add($"[CHECK 3 - Batch Input Overwrite] Slave #q.value = '{slaveBatchVal}'");

            // TEST C: Click Master's Address Bar (Omnibox) & type "about:blank" + Enter!
            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(mItem.Hwnd) / 96.0);
            var omniPt = new Win32.POINT { X = (int)(240 * dpi), Y = (int)(62 * dpi) };
            Win32.ClientToScreen(mItem.Hwnd, ref omniPt);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(250);
            log.Add($"[DIAG] after omniClick IsOmniboxFocused={sync.IsOmniboxFocused}");

            // Type "https://example.com" via real key taps (e x a m p l e . c o m) + Enter!
            foreach (uint vk in new uint[] { 0x45, 0x58, 0x41, 0x4D, 0x50, 0x4C, 0x45, 0xBE, 0x43, 0x4F, 0x4D })
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(35);
            }
            await Task.Delay(150);
            sync.SimulateMasterKeyForTest(0x0D); // Enter!
            await Task.Delay(1800);

            var slaveTabs = await cdp.GetPageTargetsAsync(59412);
            string slaveNavUrl = slaveTabs.FirstOrDefault()?.Url ?? "";
            log.Add($"[CHECK 4 - Omnibox Click + Real-Time Type + Enter] Slave URL='{slaveNavUrl}'");

            sync.StopSync();
            File.WriteAllLines(logPath, log);

            bool ok = slaveInputVal.EndsWith(":hello", StringComparison.OrdinalIgnoreCase) &&
                      slaveBatchVal == "0.00027" &&
                      slaveNavUrl.Contains("example.com", StringComparison.OrdinalIgnoreCase);
            return ok ? 0 : 2;
        }
        catch (Exception ex)
        {
            log.Add($"[ERROR] {ex}");
            File.WriteAllLines(logPath, log);
            return 1;
        }
        finally
        {
            try { p1?.Kill(true); } catch { }
            try { p2?.Kill(true); } catch { }
        }
    }

    private static async Task<string> EvalJsOnPortAsync(int port, string expr)
    {
        using var http = new System.Net.Http.HttpClient(new System.Net.Http.SocketsHttpHandler { UseProxy = false });
        string listJson = await http.GetStringAsync($"http://127.0.0.1:{port}/json/list");
        using var doc = System.Text.Json.JsonDocument.Parse(listJson);
        string wsUrl = "";
        foreach (var el in doc.RootElement.EnumerateArray())
        {
            if (el.GetProperty("type").GetString() == "page" &&
                !el.GetProperty("url").GetString()!.StartsWith("chrome://omnibox", StringComparison.OrdinalIgnoreCase))
            {
                wsUrl = el.GetProperty("webSocketDebuggerUrl").GetString()!;
                break;
            }
        }
        using var ws = new System.Net.WebSockets.ClientWebSocket();
        await ws.ConnectAsync(new Uri(wsUrl), CancellationToken.None);
        byte[] sendBytes = System.Text.Encoding.UTF8.GetBytes(
            System.Text.Json.JsonSerializer.Serialize(new { id = 1, method = "Runtime.evaluate", @params = new { expression = expr, returnByValue = true } }));
        await ws.SendAsync(sendBytes, System.Net.WebSockets.WebSocketMessageType.Text, true, CancellationToken.None);
        var buf = new byte[16384];
        while (true)
        {
            var r = await ws.ReceiveAsync(buf, CancellationToken.None);
            using var rDoc = System.Text.Json.JsonDocument.Parse(buf.AsMemory(0, r.Count));
            if (rDoc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == 1)
            {
                return rDoc.RootElement.GetProperty("result").GetProperty("result").GetProperty("value").GetString() ?? "";
            }
        }
    }

    private static int ParseParentPidArg(string[] args)
    {
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            if (string.Equals(arg, "--parent-pid", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                if (int.TryParse(args[i + 1], out int pid) && pid > 0)
                    return pid;
            }
            else if (arg.StartsWith("--parent-pid=", StringComparison.OrdinalIgnoreCase))
            {
                if (int.TryParse(arg.AsSpan("--parent-pid=".Length), out int pid) && pid > 0)
                    return pid;
            }
        }
        return 0;
    }

    private static async Task VerifySidecarJsonLinesIpcAsync(List<string> lines)
    {
        string exePath = Environment.ProcessPath
                         ?? throw new InvalidOperationException("Environment.ProcessPath is null.");
        var utf8NoBom = new System.Text.UTF8Encoding(false);
        var psi = new System.Diagnostics.ProcessStartInfo(exePath)
        {
            Arguments = $"--sidecar --parent-pid {Environment.ProcessId}",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            StandardInputEncoding = utf8NoBom,
            StandardOutputEncoding = utf8NoBom,
        };

        using var proc = System.Diagnostics.Process.Start(psi)
                         ?? throw new InvalidOperationException("Failed to start sidecar child process.");
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));

            // 1. Verify startup ready event
            string? readyLine = await proc.StandardOutput.ReadLineAsync(cts.Token);
            if (string.IsNullOrWhiteSpace(readyLine))
                throw new InvalidOperationException("Sidecar exited without emitting ready event.");
            using (var readyDoc = System.Text.Json.JsonDocument.Parse(readyLine))
            {
                var r = readyDoc.RootElement;
                if (r.GetProperty("type").GetString() != "event" ||
                    r.GetProperty("event").GetString() != "ready" ||
                    r.GetProperty("state").GetProperty("status").GetString() != "stopped")
                {
                    throw new InvalidOperationException($"Unexpected ready payload: {readyLine}");
                }
            }

            // 2. Verify status command
            await proc.StandardInput.WriteLineAsync("{\"id\":\"t-status\",\"cmd\":\"status\",\"params\":{}}");
            await proc.StandardInput.FlushAsync();
            string? statusLine = await proc.StandardOutput.ReadLineAsync(cts.Token);
            using (var statusDoc = System.Text.Json.JsonDocument.Parse(statusLine ?? ""))
            {
                var r = statusDoc.RootElement;
                if (r.GetProperty("id").GetString() != "t-status" || !r.GetProperty("ok").GetBoolean())
                    throw new InvalidOperationException($"Status check failed: {statusLine}");
            }

            // 3. Verify updateConfig partial merge & camelCase round-trip
            await proc.StandardInput.WriteLineAsync("{\"id\":\"t-cfg\",\"cmd\":\"updateConfig\",\"params\":{\"config\":{\"enableClickDelay\":true,\"clickDelayMinSec\":0.12,\"delayRule\":\"Random\",\"autoTileOnStart\":\"MasterLeft\",\"showFloatingBar\":false}}}");
            await proc.StandardInput.FlushAsync();
            string? cfgLine = await proc.StandardOutput.ReadLineAsync(cts.Token);
            using (var cfgDoc = System.Text.Json.JsonDocument.Parse(cfgLine ?? ""))
            {
                var r = cfgDoc.RootElement;
                var cfg = r.GetProperty("state").GetProperty("config");
                if (!r.GetProperty("ok").GetBoolean() ||
                    !cfg.GetProperty("enableClickDelay").GetBoolean() ||
                    Math.Abs(cfg.GetProperty("clickDelayMinSec").GetDouble() - 0.12) > 1e-6 ||
                    cfg.GetProperty("delayRule").GetString() != "Random" ||
                    cfg.GetProperty("autoTileOnStart").GetString() != "MasterLeft" ||
                    cfg.GetProperty("showFloatingBar").GetBoolean())
                {
                    throw new InvalidOperationException($"updateConfig round-trip mismatch: {cfgLine}");
                }
            }

            // 4. Verify structured error response on unknown command
            await proc.StandardInput.WriteLineAsync("{\"id\":\"t-err\",\"cmd\":\"nonExistentCmd\",\"params\":{}}");
            await proc.StandardInput.FlushAsync();
            string? errLine = await proc.StandardOutput.ReadLineAsync(cts.Token);
            using (var errDoc = System.Text.Json.JsonDocument.Parse(errLine ?? ""))
            {
                var r = errDoc.RootElement;
                if (r.GetProperty("id").GetString() != "t-err" ||
                    r.GetProperty("ok").GetBoolean() ||
                    string.IsNullOrWhiteSpace(r.GetProperty("error").GetString()))
                {
                    throw new InvalidOperationException($"Expected ok:false error response, got: {errLine}");
                }
            }

            // 5. Verify clean exit 0 on stdin EOF
            proc.StandardInput.Close();
            await proc.WaitForExitAsync(cts.Token);
            if (proc.ExitCode != 0)
                throw new InvalidOperationException($"Sidecar exited with non-zero code {proc.ExitCode} on stdin EOF.");

            lines.Add("[OK] Sidecar JSON-Lines IPC (ready, status, updateConfig, error handling, stdin EOF exit=0) passed");
        }
        finally
        {
            try
            {
                if (!proc.HasExited) proc.Kill(true);
            }
            catch { }
        }
    }

    protected override void OnExit(System.Windows.ExitEventArgs e)
    {
        _pipeCts?.Cancel();
        _sidecarHost?.Dispose();
        if (_ownsSingleInstanceMutex)
        {
            try { _singleInstanceMutex?.ReleaseMutex(); } catch { }
        }
        _singleInstanceMutex?.Dispose();
        _pipeCts?.Dispose();
        base.OnExit(e);
    }

    private static string? ArgValue(string[] args, string name)
    {
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            if (string.Equals(arg, name, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                return args[i + 1];
            string prefix = name + "=";
            if (arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return arg[prefix.Length..];
        }
        return null;
    }

    private static bool TrySignalExisting(string? selectCsv)
    {
        try
        {
            using var client = new NamedPipeClientStream(".", StandalonePipeName, PipeDirection.Out);
            client.Connect(150);
            using var writer = new StreamWriter(client, Encoding.UTF8) { AutoFlush = true };
            writer.WriteLine(JsonSerializer.Serialize(new { select = selectCsv ?? "" }));
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void StartPipeServer()
    {
        _pipeCts = new CancellationTokenSource();
        CancellationToken token = _pipeCts.Token;
        _ = Task.Run(async () =>
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(StandalonePipeName, PipeDirection.In, NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                    await server.WaitForConnectionAsync(token);
                    using var reader = new StreamReader(server, Encoding.UTF8);
                    string? line = await reader.ReadLineAsync(token);
                    string? select = null;
                    if (!string.IsNullOrWhiteSpace(line))
                    {
                        using var doc = JsonDocument.Parse(line);
                        if (doc.RootElement.TryGetProperty("select", out JsonElement sel) && sel.ValueKind == JsonValueKind.String)
                            select = sel.GetString();
                    }
                    if (MainWindow is MainWindow window)
                        window.ActivateFromExternal(select);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception) when (token.IsCancellationRequested)
                {
                    break;
                }
                catch
                {
                    try { await Task.Delay(50, token); } catch { break; }
                }
            }
        }, token);
    }

    private void WatchParent(int pid)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                using var parent = System.Diagnostics.Process.GetProcessById(pid);
                parent.WaitForExit();
            }
            catch (ArgumentException)
            {
                // Parent process has already exited.
            }
            catch
            {
                // WaitForExit can fail with transient Win32Exception (access denied); poll safely instead of exiting prematurely.
                while (Win32.IsProcessAlive((uint)pid))
                {
                    try { await Task.Delay(2000); } catch { return; }
                }
            }
            try
            {
                if (!Dispatcher.HasShutdownStarted && !Dispatcher.HasShutdownFinished)
                    Dispatcher.Invoke(Shutdown);
            }
            catch { }
        });
    }
}
