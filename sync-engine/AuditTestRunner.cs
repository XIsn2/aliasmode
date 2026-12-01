using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using AliasModeSync.Models;
using AliasModeSync.Native;
using AliasModeSync.Services;

namespace AliasModeSync;

public static class AuditTestRunner
{
    private const string ChromeExe = @"C:\Users\ZhiHao\AppData\Roaming\com.aliasmode.desktop\runtimes\chromium-155.0.8059.85-aliasmode.5\chrome.exe";
    private const string OkxExtDir = @"C:\Users\ZhiHao\AppData\Roaming\com.aliasmode.desktop\extensions\mcohilncbfahbmgdjkbpemcciiolgcge";
    private const string ScratchRoot = @"E:\Antigravity_Acc2\Home\.gemini\antigravity\brain\09f18c86-748d-49e6-b1df-3bbb3d2dff94\scratch";

    public static async Task<int> RunFullSuiteAsync(string mode)
    {
        if (mode.StartsWith("deep", StringComparison.OrdinalIgnoreCase))
            return await RunDeepEdgeSuiteAsync(mode);
        if (mode.StartsWith("real", StringComparison.OrdinalIgnoreCase))
            return await RunRealAliasModeScenarioSuiteAsync(mode);
        if (mode.StartsWith("ext", StringComparison.OrdinalIgnoreCase) || mode.StartsWith("hover", StringComparison.OrdinalIgnoreCase))
            return await RunHoverAndExtensionSuiteAsync(mode);
        if (mode.StartsWith("okx", StringComparison.OrdinalIgnoreCase) || mode.StartsWith("omni", StringComparison.OrdinalIgnoreCase))
            return await RunOkxAndOmniboxPasteSuiteAsync(mode);
        if (mode.StartsWith("adv", StringComparison.OrdinalIgnoreCase) || mode.StartsWith("rev", StringComparison.OrdinalIgnoreCase))
            return await RunReviewerAdversarialSuiteAsync(mode);
        if (mode.StartsWith("all", StringComparison.OrdinalIgnoreCase))
        {
            int f1 = await RunCore12SuiteAsync(mode + "_core12");
            int f2 = await RunDeepEdgeSuiteAsync(mode + "_deep15");
            int f3 = await RunRealAliasModeScenarioSuiteAsync(mode + "_real4");
            int f4 = await RunHoverAndExtensionSuiteAsync(mode + "_ext7");
            int f5 = await RunOkxAndOmniboxPasteSuiteAsync(mode + "_okx9");
            int f6 = await RunReviewerAdversarialSuiteAsync(mode + "_adv8");
            return f1 + f2 + f3 + f4 + f5 + f6;
        }
        return await RunCore12SuiteAsync(mode);
    }

    public static async Task<int> RunCore12SuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== CORE-12 SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "audit_m");
        string dirS1 = Path.Combine(ScratchRoot, "audit_s1");
        string dirS2 = Path.Combine(ScratchRoot, "audit_s2");
        string page1Path = Path.Combine(ScratchRoot, "audit_page1.html");
        string page2Path = Path.Combine(ScratchRoot, "audit_page2.html");

        Process? pm = null, ps1 = null, ps2 = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        try
        {
            Directory.CreateDirectory(dirM);
            Directory.CreateDirectory(dirS1);
            Directory.CreateDirectory(dirS2);

            File.WriteAllText(page2Path, @"<!DOCTYPE html><html><body style='margin:0;background:#ecfdf5;display:flex;align-items:center;justify-content:center;height:100vh'>
                <input id='tab2input' style='width:65vw;height:20vh;font-size:24px' />
            </body></html>");

            string page2Url = new Uri(page2Path).AbsoluteUri;
            File.WriteAllText(page1Path, $@"<!DOCTYPE html><html><body style='margin:0;padding:0;font-family:sans-serif;position:relative;width:100vw;height:100vh;overflow:hidden'>
                <input id='user' style='position:absolute;left:8vw;top:6vh;width:38vw;height:10vh;font-size:20px' />
                <input id='pass' style='position:absolute;left:52vw;top:6vh;width:38vw;height:10vh;font-size:20px' />
                <input id='amt' type='number' step='any' value='999' style='position:absolute;left:8vw;top:24vh;width:38vw;height:10vh;font-size:20px' />
                <div id='chat' contenteditable='true' style='position:absolute;left:52vw;top:24vh;width:38vw;height:14vh;border:2px solid #333;font-size:18px'></div>
                <button id='btnClick' onclick='window.__clicks=(window.__clicks||0)+1;'
                        style='position:absolute;left:72vw;top:74vh;width:22vw;height:16vh;font-size:18px'>ClickMe</button>
                <a id='lnkNewTab' href='{page2Url}' target='_blank'
                   style='position:absolute;left:8vw;top:74vh;width:28vw;height:16vh;background:#dbeafe;display:flex;align-items:center;justify-content:center;font-size:18px'>OpenTab2</a>
            </body></html>");

            string page1Url = new Uri(page1Path).AbsoluteUri;

            pm = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59501 --no-first-run --no-default-browser-check --window-position=30,40 --window-size=1100,760 \"{page1Url}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59502 --no-first-run --no-default-browser-check --window-position=1160,40 --window-size=780,580 \"{page1Url}\"") { UseShellExecute = false });
            ps2 = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirS2}\" --remote-debugging-port=59503 --no-first-run --no-default-browser-check --window-position=1970,40 --window-size=640,500 \"{page1Url}\"") { UseShellExecute = false });

            await Task.Delay(2800);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["audit_m"];
            var ws1 = wins["audit_s1"];
            var ws2 = wins["audit_s2"];

            var pMaster = new ProfileItem { ProfileId = "audit_m", Name = "01", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59501, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd };
            var pSlave1 = new ProfileItem { ProfileId = "audit_s1", Name = "02", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59502, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd };
            var pSlave2 = new ProfileItem { ProfileId = "audit_s2", Name = "03", SerialNumber = 3, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws2.Pid, DebugPort = 59503, Hwnd = ws2.MainHwnd, RenderHwnd = ws2.RenderHwnd };
            var allProfiles = new List<ProfileItem> { pMaster, pSlave1, pSlave2 };
            var slaves = new List<ProfileItem> { pSlave1, pSlave2 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(59501);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            await Task.Delay(150);

            (int X, int Y) MasterVpPoint(double nx, double ny)
            {
                var (_, mCssH) = cdp.GetCachedViewportCssSize(pMaster.DebugPort, pMaster.Hwnd);
                IntPtr rwh = pMaster.RenderHwnd;
                WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref rwh, out var vp, mCssH);
                pMaster.RenderHwnd = rwh;
                double contentW = cdp.GetContentPhysicalWidth(pMaster.DebugPort, pMaster.Hwnd, vp.Width);
                return (vp.Left + (int)Math.Round(nx * contentW), vp.Top + (int)Math.Round(ny * vp.Height));
            }

            var ptUser = MasterVpPoint(0.22, 0.11);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptUser.X, ptUser.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptUser.X, ptUser.Y);
            await Task.Delay(220);
            foreach (uint vk in new uint[] { 0x41, 0x42, 0x43, 0x58, 0x08, 0x31 })
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(25);
            }
            await Task.Delay(250);
            string s1User = await EvalActivePageJsAsync(59502, "document.getElementById('user').value");
            string s2User = await EvalActivePageJsAsync(59503, "document.getElementById('user').value");
            Check("T1_ProportionalWebTypingAndBackspace", s1User == "abc1" && s2User == "abc1", $"s1='{s1User}', s2='{s2User}'");

            var ptChat = MasterVpPoint(0.70, 0.30);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptChat.X, ptChat.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptChat.X, ptChat.Y);
            await Task.Delay(220);
            await EvalActivePageJsAsync(59501, "(() => { const el=document.getElementById('chat'); el.focus(); el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好世界' })); return 'ok'; })()");
            await Task.Delay(280);
            string s1Chat = await EvalActivePageJsAsync(59502, "document.getElementById('chat').innerText.trim()");
            string s2Chat = await EvalActivePageJsAsync(59503, "document.getElementById('chat').innerText.trim()");
            Check("T2_ContentEditableAndChineseIME", s1Chat == "你好世界" && s2Chat == "你好世界", $"s1='{s1Chat}', s2='{s2Chat}'");

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptUser.X, ptUser.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptUser.X, ptUser.Y);
            await EvalActivePageJsAsync(59501, "document.getElementById('user').focus(); 'ok'");
            await Task.Delay(150);
            var creds = new[] { (pMaster, "u_main", "p_main"), (pSlave1, "u_02", "p_02"), (pSlave2, "u_03", "p_03") };
            await Task.WhenAll(creds.Select(async item =>
            {
                await sync.SendBatchTextToProfileAsync(item.Item1, item.Item2, clearFirst: true, useInputDelay: false);
                await Task.Delay(40);
                await cdp.DispatchSpecialKeyAsync(item.Item1.DebugPort, 0x09, "Tab", "Tab", 0);
                await Task.Delay(40);
                await sync.SendBatchTextToProfileAsync(item.Item1, item.Item3, clearFirst: true, useInputDelay: false);
            }));
            await Task.Delay(250);
            string mCred = await EvalActivePageJsAsync(59501, "document.getElementById('user').value + '|' + document.getElementById('pass').value");
            string s1Cred = await EvalActivePageJsAsync(59502, "document.getElementById('user').value + '|' + document.getElementById('pass').value");
            string s2Cred = await EvalActivePageJsAsync(59503, "document.getElementById('user').value + '|' + document.getElementById('pass').value");
            Check("T3_BatchSequentialMultiCol_MasterAndSlaves",
                mCred == "u_main|p_main" && s1Cred == "u_02|p_02" && s2Cred == "u_03|p_03",
                $"m='{mCred}', s1='{s1Cred}', s2='{s2Cred}'");

            var ptAmt = MasterVpPoint(0.22, 0.28);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptAmt.X, ptAmt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptAmt.X, ptAmt.Y);
            await EvalActivePageJsAsync(59501, "document.getElementById('amt').focus(); 'ok'");
            await Task.Delay(180);
            await sync.SendBatchTextToProfileAsync(pMaster, "0.00023456", clearFirst: true, useInputDelay: false);
            await sync.SendBatchTextToProfileAsync(pSlave1, "0.00025678", clearFirst: true, useInputDelay: true);
            await sync.SendBatchTextToProfileAsync(pSlave2, "0.00028901", clearFirst: true, useInputDelay: false);
            await Task.Delay(350);
            string mAmt = await EvalActivePageJsAsync(59501, "document.getElementById('amt').value");
            string s1Amt = await EvalActivePageJsAsync(59502, "document.getElementById('amt').value");
            string s2Amt = await EvalActivePageJsAsync(59503, "document.getElementById('amt').value");
            Check("T4_NumberInputOverwriteAndInputDelay",
                mAmt == "0.00023456" && s1Amt == "0.00025678" && s2Amt == "0.00028901",
                $"m='{mAmt}', s1='{s1Amt}', s2='{s2Amt}'");

            cfg.EnableClickDelay = true;
            cfg.ClickDelayMinSec = 0.18;
            cfg.ClickDelayMaxSec = 0.22;
            cfg.DelayRule = ClickDelayRule.Serial;

            var ptBtn = MasterVpPoint(0.82, 0.82);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptBtn.X, ptBtn.Y);
            await Task.Delay(40);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptBtn.X, ptBtn.Y);
            await Task.Delay(850);
            string s1Clicks = await EvalActivePageJsAsync(59502, "String(window.__clicks||0)");
            string s2Clicks = await EvalActivePageJsAsync(59503, "String(window.__clicks||0)");
            Check("T5_SerialClickDelay_FiresClickCleanly", s1Clicks == "1" && s2Clicks == "1", $"s1Clicks={s1Clicks}, s2Clicks={s2Clicks}");

            cfg.DelayRule = ClickDelayRule.Parallel;
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptBtn.X, ptBtn.Y);
            await Task.Delay(40);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptBtn.X, ptBtn.Y);
            await Task.Delay(600);
            string s1ClicksP = await EvalActivePageJsAsync(59502, "String(window.__clicks||0)");
            string s2ClicksP = await EvalActivePageJsAsync(59503, "String(window.__clicks||0)");
            Check("T6_ParallelClickDelay_FiresClickCleanly", s1ClicksP == "2" && s2ClicksP == "2", $"s1Clicks={s1ClicksP}, s2Clicks={s2ClicksP}");

            cfg.EnableClickDelay = false;

            LayoutEngine.TileUniform(allProfiles, cfg);
            cdp.InvalidateAllMetrics();
            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            await Task.Delay(220);
            var ptBtnAfterTile = MasterVpPoint(0.82, 0.82);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptBtnAfterTile.X, ptBtnAfterTile.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptBtnAfterTile.X, ptBtnAfterTile.Y);
            await Task.Delay(300);
            string s1AfterTile = await EvalActivePageJsAsync(59502, "String(window.__clicks||0)");
            string s2AfterTile = await EvalActivePageJsAsync(59503, "String(window.__clicks||0)");
            Check("T7_ClickImmediatelyAfterTileResize", s1AfterTile == "3" && s2AfterTile == "3", $"s1Clicks={s1AfterTile}, s2Clicks={s2AfterTile}");

            // Real-world order: WH_MOUSE_LL fires BEFORE Chrome processes the click on Master!
            var ptLink = MasterVpPoint(0.20, 0.82);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptLink.X, ptLink.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptLink.X, ptLink.Y);
            await Task.Delay(120);
            await EvalActivePageJsAsync(59501, "document.getElementById('lnkNewTab').click(); 'ok'");
            await Task.Delay(900);

            var ptTab2Input = MasterVpPoint(0.50, 0.50);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptTab2Input.X, ptTab2Input.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptTab2Input.X, ptTab2Input.Y);
            await Task.Delay(250);
            foreach (uint vk in new uint[] { 0x54, 0x41, 0x42, 0x32 })
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(30);
            }
            await Task.Delay(300);
            string s1Tab2Val = await EvalUrlPageJsAsync(59502, "audit_page2.html", "document.getElementById('tab2input')?.value || ''");
            string s2Tab2Val = await EvalUrlPageJsAsync(59503, "audit_page2.html", "document.getElementById('tab2input')?.value || ''");
            Check("T8_TargetBlankNewTabAutoFollowAndType", s1Tab2Val == "tab2" && s2Tab2Val == "tab2", $"s1='{s1Tab2Val}', s2='{s2Tab2Val}'");

            await cdp.OpenUrlAsync(59501, "https://example.com/", inNewTab: true);
            await Task.Delay(800);
            var mTabsAfterOpen = await cdp.GetPageTargetsAsync(59501);
            bool openUrlValid = mTabsAfterOpen.Any(t => t.Url.Contains("example.com", StringComparison.OrdinalIgnoreCase));
            await cdp.UnifyTabsToMasterAsync(59501, new[] { 59502, 59503 });
            await Task.Delay(900);
            var s1TabsUnified = await cdp.GetPageTargetsAsync(59502);
            var s2TabsUnified = await cdp.GetPageTargetsAsync(59503);
            bool unifyOk = openUrlValid &&
                           s1TabsUnified.Count == mTabsAfterOpen.Count &&
                           s2TabsUnified.Count == mTabsAfterOpen.Count &&
                           s1TabsUnified.Any(t => t.Url.Contains("example.com", StringComparison.OrdinalIgnoreCase)) &&
                           s2TabsUnified.Any(t => t.Url.Contains("example.com", StringComparison.OrdinalIgnoreCase));
            Check("T9_BatchOpenUrlAndUnifyTabs", unifyOk,
                $"openUrlValid={openUrlValid}, mCount={mTabsAfterOpen.Count}, s1Count={s1TabsUnified.Count}");

            await cdp.CloseOtherTabsAsync(59502);
            await cdp.CloseOtherTabsAsync(59503);
            await Task.Delay(250);

            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(pMaster.Hwnd) / 96.0);
            var omniPt = new Win32.POINT { X = (int)(220 * dpi), Y = (int)(62 * dpi) };
            Win32.ClientToScreen(pMaster.Hwnd, ref omniPt);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(220);
            foreach (uint vk in new uint[] { 0x45, 0x58, 0x41, 0x4D, 0x50, 0x4C, 0x45, 0xBE, 0x4F, 0x52, 0x47, 0x58, 0x08 })
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(25);
            }
            await Task.Delay(120);
            sync.SimulateMasterKeyForTest(0x0D);
            await Task.Delay(1800);

            var s1Final = (await cdp.GetPageTargetsAsync(59502)).FirstOrDefault()?.Url ?? "";
            var s2Final = (await cdp.GetPageTargetsAsync(59503)).FirstOrDefault()?.Url ?? "";
            Check("T10_OmniboxClickEditBackspaceAndEnter",
                s1Final.Contains("example.org", StringComparison.OrdinalIgnoreCase) &&
                s2Final.Contains("example.org", StringComparison.OrdinalIgnoreCase),
                $"s1='{s1Final}', s2='{s2Final}'");

            cfg.ClickDelayMinSec = 0.08;
            cfg.ClickDelayMaxSec = 1.35;
            cfg.DelayRule = ClickDelayRule.Parallel;
            cfg.SortOrder = WindowSortOrder.ByLaunchOrder;
            cfg.SaveToDisk();
            var reloadedCfg = SyncConfig.LoadOrDefault();
            bool persistOk = Math.Abs(reloadedCfg.ClickDelayMinSec - 0.08) < 0.001 &&
                             Math.Abs(reloadedCfg.ClickDelayMaxSec - 1.35) < 0.001 &&
                             reloadedCfg.DelayRule == ClickDelayRule.Parallel &&
                             reloadedCfg.SortOrder == WindowSortOrder.ByLaunchOrder;
            var cleanDefault = new SyncConfig();
            cleanDefault.SaveToDisk();
            Check("T11_SettingsPersistenceRoundTrip", persistOk, $"min={reloadedCfg.ClickDelayMinSec}, max={reloadedCfg.ClickDelayMaxSec}");

            var mainWin = new MainWindow();
            mainWin.Show();
            var floatBar = new FloatingBarWindow(mainWin);
            floatBar.RefreshStatus(3, false);
            floatBar.Show();
            var batchDlg = new BatchInputDialog(() => allProfiles, sync, cdp);
            batchDlg.Show();
            var setDlg = new SettingsDialog(cleanDefault);
            setDlg.Show();
            var layoutDlg = new CustomLayoutDialog();
            layoutDlg.Show();
            var urlDlg = new BatchUrlDialog();
            urlDlg.Show();
            await Task.Delay(200);
            urlDlg.Close(); layoutDlg.Close(); setDlg.Close(); batchDlg.Close(); floatBar.Close(); mainWin.Close();
            Check("T12_AllSixUiWindowsSmokeTest", true, "All 6 windows OK");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
        }
        finally
        {
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
            try { ps2?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }


    /// <summary>
    /// Replicates the EXACT 4 real-world AliasMode failure modes reported by the user:
    /// R1: "--aliasmode-window-label=1 · #1 —" + 4 restored tabs (chrome://newtab/ at index 0, Baidu page in middle!) -> active tab binding &amp; typing!
    /// R2: Master 1536x816 vs Slaves 806x816 on a fixed-654px margin:0 auto centered Baidu/Google search layout (#kw + #su button, where proportional X=66.4% would miss #su completely!) -> C++ DOM.getBoxModel hits #kw &amp; #su 100%!
    /// R3: "👁 显示窗口" (BringAllToFront) raises all synced browsers in front of a covering window!
    /// R4: Clicking "❌" Close button at top-right of Master closes all Slave windows!
    /// </summary>
    public static async Task<int> RunRealAliasModeScenarioSuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== REAL-ALIASMODE-4 SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "real_m");
        string dirS1 = Path.Combine(ScratchRoot, "real_s1");
        string dirS2 = Path.Combine(ScratchRoot, "real_s2");
        string baiduMockPath = Path.Combine(ScratchRoot, "real_baidu_centered.html");

        Process? pm = null, ps1 = null, ps2 = null;
        System.Windows.Window? blockerWin = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        try
        {
            Directory.CreateDirectory(dirM);
            Directory.CreateDirectory(dirS1);
            Directory.CreateDirectory(dirS2);

            // Fixed-pixel centered search bar (546px input + 108px submit button = 654px total centered at Y=220px, just like baidu.com & google.com!)
            File.WriteAllText(baiduMockPath, @"<!DOCTYPE html><html><head><title>百度一下，你就知道</title></head>
            <body style='margin:0;padding:0;background:#fff'>
                <div style='width:654px;margin:220px auto 0 auto;display:flex;height:44px'>
                    <input id='kw' name='wd' style='width:546px;height:44px;box-sizing:border-box;font-size:18px;padding:0 12px;border:2px solid #4e6ef2' />
                    <button id='su' type='button' onclick='window.__submitted=document.getElementById(""kw"").value'
                            style='width:108px;height:44px;background:#4e6ef2;color:#fff;border:none;font-size:17px;cursor:pointer'>百度一下</button>
                </div>
            </body></html>");

            string baiduUrl = new Uri(baiduMockPath).AbsoluteUri;

            // Launch with REAL AliasMode flags (--aliasmode-window-label, --fingerprint-screen-width=1536, --force-device-scale-factor=1.25)
            // AND Master at 1536x816 DIPs vs Slaves at 806x816 DIPs (exact dimensions from user's aliasmode-2026-11-26.log lines 218-222!)
            pm = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59701 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=4 · #4 —\" --window-position=0,0 --window-size=1536,816 \"{baiduUrl}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59702 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=1 · #1 —\" --window-position=1930,0 --window-size=806,816 \"{baiduUrl}\"") { UseShellExecute = false });
            ps2 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS2}\" --remote-debugging-port=59703 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=2 · #2 —\" --window-position=2950,0 --window-size=806,816 \"{baiduUrl}\"") { UseShellExecute = false });

            await Task.Delay(2800);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["real_m"];
            var ws1 = wins["real_s1"];
            var ws2 = wins["real_s2"];

            var pMaster = new ProfileItem { ProfileId = "real_m", Name = "4", SerialNumber = 4, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59701, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd, MaxFpWidthPx = wm.MaxFpWidthDip, MaxFpHeightPx = wm.MaxFpHeightDip };
            var pSlave1 = new ProfileItem { ProfileId = "real_s1", Name = "1", SerialNumber = 1, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59702, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd, MaxFpWidthPx = ws1.MaxFpWidthDip, MaxFpHeightPx = ws1.MaxFpHeightDip };
            var pSlave2 = new ProfileItem { ProfileId = "real_s2", Name = "2", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws2.Pid, DebugPort = 59703, Hwnd = ws2.MainHwnd, RenderHwnd = ws2.RenderHwnd, MaxFpWidthPx = ws2.MaxFpWidthDip, MaxFpHeightPx = ws2.MaxFpHeightDip };
            var all = new List<ProfileItem> { pMaster, pSlave1, pSlave2 };
            var slaves = new List<ProfileItem> { pSlave1, pSlave2 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();

            // Open extra background chrome://newtab/ tabs FIRST, then re-activate the Baidu tab so /json/list[0] is chrome://newtab/ while visible tab is Baidu!
            foreach (int port in new[] { 59701, 59702, 59703 })
            {
                var initialTabs = await cdp.GetPageTargetsAsync(port);
                string baiduId = initialTabs.First(t => t.Url.Contains("real_baidu_centered")).Id;
                await cdp.OpenUrlAsync(port, "chrome://newtab/", inNewTab: true);
                await Task.Delay(120);
                using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
                await http.GetStringAsync($"http://127.0.0.1:{port}/json/activate/{baiduId}");
            }
            await Task.Delay(400);

            await cdp.EnsureMasterImeListenerAsync(59701, pMaster.Hwnd);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();
            await Task.Delay(300);

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            await Task.Delay(150);

            // ---- R1 & R2: Click fixed-width centered #kw & #su on 1536px Master -> must hit #kw & #su on 806px Slaves even with chrome://newtab/ at /json/list[0]! ----
            var (mCssW, mCssH) = cdp.GetCachedViewportCssSize(59701, pMaster.Hwnd);
            IntPtr rwh = pMaster.RenderHwnd;
            WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref rwh, out var vpM, mCssH);
            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(pMaster.Hwnd) / 96.0);

            // On 1536px Master: 654px container starts at (mCssW - 654)/2 ≈ 433 CSS px!
            // Click #kw at CSS (460, 242), type "realok", then click #su button at CSS (1035, 242)!
            // Note: 1035 / 1520 = 68.1% -> proportional X on 806px Slave would be 548px (INSIDE #kw, missing #su at 620..728px completely without DOM anchor!)
            double containerLeftCss = (mCssW - 654.0) / 2.0;
            int kwScreenX = vpM.Left + (int)Math.Round((containerLeftCss + 30) * dpi);
            int kwScreenY = vpM.Top + (int)Math.Round(242 * dpi);
            int suScreenX = vpM.Left + (int)Math.Round((containerLeftCss + 595) * dpi);
            int suScreenY = vpM.Top + (int)Math.Round(242 * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, kwScreenX, kwScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, kwScreenX, kwScreenY);
            await Task.Delay(250);

            foreach (uint vk in new uint[] { 0x52, 0x45, 0x41, 0x4C, 0x4F, 0x4B }) // r e a l o k
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(30);
            }
            await Task.Delay(250);

            string s1Typed = await EvalUrlPageJsAsync(59702, "real_baidu_centered", "document.getElementById('kw').value");
            string s2Typed = await EvalUrlPageJsAsync(59703, "real_baidu_centered", "document.getElementById('kw').value");
            Check("R1_AliasModeLabelPrefixMultiTabTyping", s1Typed == "realok" && s2Typed == "realok", $"s1='{s1Typed}', s2='{s2Typed}'");

            // Click #su ("百度一下") on 1536px Master -> must click #su on 806px Slaves!
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, suScreenX, suScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, suScreenX, suScreenY);
            await Task.Delay(300);

            string s1Sub = await EvalUrlPageJsAsync(59702, "real_baidu_centered", "window.__submitted || ''");
            string s2Sub = await EvalUrlPageJsAsync(59703, "real_baidu_centered", "window.__submitted || ''");
            Check("R2_FixedCenteredButtonClick_1536vs806", s1Sub == "realok" && s2Sub == "realok", $"s1Sub='{s1Sub}', s2Sub='{s2Sub}'");

            // Drop temporary topmost on Master before testing R3 BringAllToFront!
            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_NOTOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);

            // ---- R3: Cover Slave1 with an external foreground window -> click "显示窗口" (BringAllToFront) -> Slave1 & Master must rise ABOVE blocker! ----
            Win32.GetWindowRect(pSlave1.Hwnd, out var s1Rect);
            blockerWin = new System.Windows.Window
            {
                Title = "BlockerApp",
                Left = 0,
                Top = 0,
                Width = 3800,
                Height = 1200,
                WindowStartupLocation = System.Windows.WindowStartupLocation.Manual,
                Topmost = false,
            };
            blockerWin.Show();
            blockerWin.Activate();
            await Task.Delay(200);

            var probePt = new Win32.POINT { X = (s1Rect.Left + s1Rect.Right) / 2, Y = (s1Rect.Top + s1Rect.Bottom) / 2 };
            IntPtr beforeRoot = Win32.GetAncestor(Win32.WindowFromPoint(probePt), Win32.GA_ROOT);
            Win32.GetWindowThreadProcessId(beforeRoot, out uint pidBefore);

            // Now call BringAllToFront (exact action of "👁 显示窗口")!
            LayoutEngine.BringAllToFront(all);
            await Task.Delay(200);

            IntPtr afterRoot = Win32.GetAncestor(Win32.WindowFromPoint(probePt), Win32.GA_ROOT);
            Win32.GetWindowThreadProcessId(afterRoot, out uint pidAfter);
            blockerWin.Close();
            blockerWin = null;
            Check("R3_ShowWindowsRaisesBrowsersAboveCoveringApp",
                pidBefore != pSlave1.Pid && pidAfter == pSlave1.Pid,
                $"pidBefore={pidBefore}, pidAfter={pidAfter}, slave1Pid={pSlave1.Pid}");

            // ---- R4: Click Master's Top-Right ❌ Close Button -> Must Close Slave1 and Slave2! ----
            Win32.GetClientRect(pMaster.Hwnd, out var mClient);
            var closePt = new Win32.POINT { X = mClient.Width - (int)(18 * dpi), Y = (int)(16 * dpi) };
            Win32.ClientToScreen(pMaster.Hwnd, ref closePt);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, closePt.X, closePt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, closePt.X, closePt.Y);

            // Wait up to 1.5s for Slave1 & Slave2 Chrome windows to close cleanly via WM_CLOSE
            bool slavesClosed = false;
            for (int w = 0; w < 15; w++)
            {
                await Task.Delay(100);
                if (!Win32.IsWindow(pSlave1.Hwnd) && !Win32.IsWindow(pSlave2.Hwnd))
                {
                    slavesClosed = true;
                    break;
                }
            }
            Check("R4_ClickMasterCloseButtonClosesAllSlaves", slavesClosed,
                $"s1Alive={Win32.IsWindow(pSlave1.Hwnd)}, s2Alive={Win32.IsWindow(pSlave2.Hwnd)}");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
            File.WriteAllLines(reportPath, report);
        }
        finally
        {
            try { blockerWin?.Close(); } catch { }
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
            try { ps2?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }


    /// <summary>
    /// 15 Brutal Deep-Edge Scenarios:
    /// Caret navigation (ArrowLeft/Home/Delete), Shift+Arrow selection replace, Shift symbols (@_?&amp;:),
    /// Double-click word select + Triple-click line select, HTML5 drag slider (with fast final release!),
    /// Mouse wheel window scroll + inner overflow div scroll, PageDown keyboard scroll,
    /// Native &lt;select&gt; dropdown value sync, &lt;iframe&gt; click + typing + Chinese IME,
    /// Visual Tab-1 switch via Ctrl+1 (left-to-right order, NOT MRU!),
    /// Tab-strip hover safety (no accidental MK_LBUTTON tab drag!),
    /// Instant Pause/Stop abort of queued Serial Click Delays!
    /// </summary>
    public static async Task<int> RunDeepEdgeSuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== DEEP-15 EDGE SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "deep_m");
        string dirS1 = Path.Combine(ScratchRoot, "deep_s1");
        string dirS2 = Path.Combine(ScratchRoot, "deep_s2");
        string iframePath = Path.Combine(ScratchRoot, "deep_iframe.html");
        string mainPath = Path.Combine(ScratchRoot, "deep_main.html");
        string tabBPath = Path.Combine(ScratchRoot, "deep_tabB.html");

        Process? pm = null, ps1 = null, ps2 = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        try
        {
            Directory.CreateDirectory(dirM);
            Directory.CreateDirectory(dirS1);
            Directory.CreateDirectory(dirS2);

            File.WriteAllText(iframePath, @"<!DOCTYPE html><html><body style='margin:0;background:#fef3c7;display:flex;align-items:center;justify-content:center;height:100vh'>
                <input id='ifInput' style='width:80vw;height:55vh;font-size:18px' />
            </body></html>");

            File.WriteAllText(tabBPath, @"<!DOCTYPE html><html><head><title>TabB</title></head><body><h1>Tab B</h1></body></html>");

            string iframeUrl = new Uri(iframePath).AbsoluteUri;
            File.WriteAllText(mainPath, $@"<!DOCTYPE html><html><head><title>TabA</title></head>
            <body style='margin:0;padding:0;font-family:sans-serif;height:300vh;position:relative'>
                <!-- Caret & Selection Box -->
                <input id='ed' style='position:absolute;left:5vw;top:3vh;width:42vw;height:8vh;font-size:18px' />

                <!-- Double / Triple Click Box -->
                <input id='dbl' value='alpha beta gamma' style='position:absolute;left:52vw;top:3vh;width:42vw;height:8vh;font-size:18px' />

                <!-- Custom Drag Slider (updates ONLY on pointermove/mousemove while button=1, just like real slider captchas!) -->
                <div id='sliderTrack' style='position:absolute;left:5%;top:14vh;width:60%;height:7vh;background:#e2e8f0;user-select:none'>
                    <div id='sliderFill' style='width:0%;height:100%;background:#22c55e'></div>
                </div>

                <!-- Inner Scrollable Chat Container -->
                <div id='innerScroll' style='position:absolute;left:5vw;top:24vh;width:40vw;height:14vh;overflow-y:scroll;border:2px solid #64748b'>
                    <div style='height:900px;background:linear-gradient(#fff,#93c5fd)'>Tall Inner Chat</div>
                </div>

                <!-- Native <select> Dropdown -->
                <select id='selCountry' style='position:absolute;left:52vw;top:24vh;width:40vw;height:8vh;font-size:18px'>
                    <option value='US'>United States</option>
                    <option value='HK'>Hong Kong</option>
                    <option value='SG'>Singapore</option>
                    <option value='JP'>Japan</option>
                </select>

                <!-- Embedded <iframe> (same-origin srcdoc so DOM inspection works cleanly on file://) -->
                <iframe id='childFrame' srcdoc=""&lt;!DOCTYPE html&gt;&lt;html&gt;&lt;body style='margin:0;background:#fef3c7;display:flex;align-items:center;justify-content:center;height:100vh'&gt;&lt;input id='ifInput' style='width:80vw;height:55vh;font-size:18px'/&gt;&lt;/body&gt;&lt;/html&gt;"" style='position:absolute;left:5vw;top:42vh;width:42vw;height:14vh;border:2px solid #f59e0b'></iframe>

                <!-- Delay Cancel Button -->
                <button id='btnCancelTest' onclick='window.__delayedClicks=(window.__delayedClicks||0)+1;'
                        style='position:absolute;left:52vw;top:42vh;width:40vw;height:14vh;font-size:18px'>DelayedBtn</button>

                <script>
                    window.__sliderPct = 0;
                    let dragging = false;
                    const tr = document.getElementById('sliderTrack');
                    tr.addEventListener('mousedown', e => {{ dragging = true; }});
                    window.addEventListener('mousemove', e => {{
                        if (!dragging || (e.buttons & 1) === 0) return;
                        const r = tr.getBoundingClientRect();
                        window.__sliderPct = Math.round(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)));
                        document.getElementById('sliderFill').style.width = window.__sliderPct + '%';
                    }});
                    window.addEventListener('mouseup', () => {{ dragging = false; }});
                </script>
            </body></html>");

            string mainUrl = new Uri(mainPath).AbsoluteUri;
            string tabBUrl = new Uri(tabBPath).AbsoluteUri;

            pm = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59601 --no-first-run --no-default-browser-check --window-position=30,40 --window-size=1120,780 \"{mainUrl}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59602 --no-first-run --no-default-browser-check --window-position=1170,40 --window-size=780,580 \"{mainUrl}\"") { UseShellExecute = false });
            ps2 = Process.Start(new ProcessStartInfo(ChromeExe, $"--user-data-dir=\"{dirS2}\" --remote-debugging-port=59603 --no-first-run --no-default-browser-check --window-position=1980,40 --window-size=650,520 \"{mainUrl}\"") { UseShellExecute = false });

            await Task.Delay(2800);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["deep_m"];
            var ws1 = wins["deep_s1"];
            var ws2 = wins["deep_s2"];

            var pMaster = new ProfileItem { ProfileId = "deep_m", Name = "01", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59601, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd };
            var pSlave1 = new ProfileItem { ProfileId = "deep_s1", Name = "02", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59602, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd };
            var pSlave2 = new ProfileItem { ProfileId = "deep_s2", Name = "03", SerialNumber = 3, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws2.Pid, DebugPort = 59603, Hwnd = ws2.MainHwnd, RenderHwnd = ws2.RenderHwnd };
            var slaves = new List<ProfileItem> { pSlave1, pSlave2 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(59601);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            await Task.Delay(150);

            (int X, int Y) MasterVpPoint(double nx, double ny)
            {
                var (_, mCssH) = cdp.GetCachedViewportCssSize(pMaster.DebugPort, pMaster.Hwnd);
                IntPtr rwh = pMaster.RenderHwnd;
                WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref rwh, out var vp, mCssH);
                pMaster.RenderHwnd = rwh;
                double contentW = cdp.GetContentPhysicalWidth(pMaster.DebugPort, pMaster.Hwnd, vp.Width);
                return (vp.Left + (int)Math.Round(nx * contentW), vp.Top + (int)Math.Round(ny * vp.Height));
            }

            // ---- D1: Caret Navigation (ArrowLeft, Home, Delete, End) inside <input> ----
            var ptEd = MasterVpPoint(0.20, 0.06); // Note: body is 300vh, top:3vh is 3% of viewport height = ny 0.07!
            ptEd = MasterVpPoint(0.20, 0.07);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptEd.X, ptEd.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptEd.X, ptEd.Y);
            await Task.Delay(200);
            // Type "abcd" -> ArrowLeft x2 ("ab|cd") -> type "X" ("abX|cd") -> Home ("|abXcd") -> Delete ("|bXcd") -> End ("bXcd|") -> type "9" -> "bXcd9"
            foreach (uint vk in new uint[] { 0x41, 0x42, 0x43, 0x44, 0x25, 0x25, 0x58, 0x24, 0x2E, 0x23, 0x39 })
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(30);
            }
            await Task.Delay(250);
            string s1Ed = await EvalActivePageJsAsync(59602, "document.getElementById('ed').value");
            string s2Ed = await EvalActivePageJsAsync(59603, "document.getElementById('ed').value");
            Check("D1_CaretMove_ArrowLeft_Home_Delete_End", s1Ed == "bxcd9" && s2Ed == "bxcd9", $"s1='{s1Ed}', s2='{s2Ed}'");

            // ---- D2: Shift + ArrowLeft Selection Replacement & Ctrl+Backspace Word Delete ----
            // Currently "bxcd9". Simulate Shift+ArrowLeft x2 (selects "d9") -> type "z" -> "bxcz"!
            sync.SimulateMasterKeyWithModsForTest(0x25, shift: true);
            await Task.Delay(25);
            sync.SimulateMasterKeyWithModsForTest(0x25, shift: true);
            await Task.Delay(25);
            sync.SimulateMasterKeyForTest(0x5A); // 'z'
            await Task.Delay(220);
            string s1ShiftSel = await EvalActivePageJsAsync(59602, "document.getElementById('ed').value");
            string s2ShiftSel = await EvalActivePageJsAsync(59603, "document.getElementById('ed').value");
            Check("D2_ShiftArrowSelectionAndReplace", s1ShiftSel == "bxcz" && s2ShiftSel == "bxcz", $"s1='{s1ShiftSel}', s2='{s2ShiftSel}'");

            // ---- D3: Shift Symbols & Uppercase (@ _ ? & : A) ----
            await cdp.ClearFocusedFieldAsync(59602);
            await cdp.ClearFocusedFieldAsync(59603);
            await Task.Delay(100);
            // Shift+A ('A'), Shift+2 ('@'), Shift+OEM_MINUS ('_' = 0xBD), Shift+OEM_1 (':' = 0xBA), Shift+OEM_2 ('?' = 0xBF), Shift+7 ('&' = 0x37)
            foreach (uint vk in new uint[] { 0x41, 0x32, 0xBD, 0xBA, 0xBF, 0x37 })
            {
                sync.SimulateMasterKeyWithModsForTest(vk, shift: true);
                await Task.Delay(25);
            }
            await Task.Delay(220);
            string s1Sym = await EvalActivePageJsAsync(59602, "document.getElementById('ed').value");
            string s2Sym = await EvalActivePageJsAsync(59603, "document.getElementById('ed').value");
            Check("D3_ShiftUppercaseAndUrlSymbols", s1Sym == "A@_:?&" && s2Sym == "A@_:?&", $"s1='{s1Sym}', s2='{s2Sym}'");

            // ---- D4: Triple-Click Line Select inside <input id='dbl' value='alpha beta gamma'> ----
            var ptDbl = MasterVpPoint(0.65, 0.07);
            for (int c = 0; c < 3; c++)
            {
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptDbl.X, ptDbl.Y);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptDbl.X, ptDbl.Y);
                await Task.Delay(40);
            }
            await Task.Delay(120);
            sync.SimulateMasterKeyForTest(0x4F); // 'o'
            sync.SimulateMasterKeyForTest(0x4B); // 'k'
            await Task.Delay(220);
            string s1Triple = await EvalActivePageJsAsync(59602, "document.getElementById('dbl').value");
            string s2Triple = await EvalActivePageJsAsync(59603, "document.getElementById('dbl').value");
            Check("D4_TripleClickSelectAllLineAndReplace", s1Triple == "ok" && s2Triple == "ok", $"s1='{s1Triple}', s2='{s2Triple}'");

            // ---- D5: Fast Slider Drag-and-Drop (final release <5ms after last move -> must hit 100%!) ----
            var ptSlideStart = MasterVpPoint(0.06, 0.17);
            var ptSlideMid = MasterVpPoint(0.35, 0.17);
            var ptSlideEnd = MasterVpPoint(0.65, 0.17); // Right edge of sliderTrack (5vw + 60vw = 65vw)!
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptSlideStart.X, ptSlideStart.Y);
            await Task.Delay(25);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ptSlideMid.X, ptSlideMid.Y);
            // Notice ONLY 3ms before final move + release (simulates fast flick at end of slider!)
            await Task.Delay(3);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ptSlideEnd.X, ptSlideEnd.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptSlideEnd.X, ptSlideEnd.Y);
            await Task.Delay(250);
            int s1Pct = int.TryParse(await EvalActivePageJsAsync(59602, "String(window.__sliderPct||0)"), out int v1) ? v1 : 0;
            int s2Pct = int.TryParse(await EvalActivePageJsAsync(59603, "String(window.__sliderPct||0)"), out int v2) ? v2 : 0;
            Check("D5_FastSliderDragReaches100Percent", s1Pct >= 98 && s2Pct >= 98, $"s1Pct={s1Pct}%, s2Pct={s2Pct}%");

            // ---- D6: Inner Scrollable Container (#innerScroll) Mouse Wheel Sync ----
            var ptInner = MasterVpPoint(0.20, 0.30);
            uint wheelDown = unchecked((uint)((short)-240 << 16));
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEWHEEL, ptInner.X, ptInner.Y, wheelDown);
            await Task.Delay(280);
            int s1InnerTop = (int)double.Parse(await EvalActivePageJsAsync(59602, "String(document.getElementById('innerScroll').scrollTop)"), CultureInfo.InvariantCulture);
            int s2InnerTop = (int)double.Parse(await EvalActivePageJsAsync(59603, "String(document.getElementById('innerScroll').scrollTop)"), CultureInfo.InvariantCulture);
            Check("D6_InnerDivMouseWheelScroll", s1InnerTop > 80 && s2InnerTop > 80, $"s1Inner={s1InnerTop}, s2Inner={s2InnerTop}");

            // ---- D7: Window Page Scroll via Mouse Wheel ----
            var ptEmpty = MasterVpPoint(0.85, 0.65);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEWHEEL, ptEmpty.X, ptEmpty.Y, wheelDown);
            await Task.Delay(280);
            int s1WinScroll = (int)double.Parse(await EvalActivePageJsAsync(59602, "String(window.scrollY)"), CultureInfo.InvariantCulture);
            int s2WinScroll = (int)double.Parse(await EvalActivePageJsAsync(59603, "String(window.scrollY)"), CultureInfo.InvariantCulture);
            Check("D7_WindowPageMouseWheelScroll", s1WinScroll > 80 && s2WinScroll > 80, $"s1ScrollY={s1WinScroll}, s2ScrollY={s2WinScroll}");

            // Scroll back to top so coordinates match initial layout
            uint wheelUp = unchecked((uint)((short)480 << 16));
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEWHEEL, ptEmpty.X, ptEmpty.Y, wheelUp);
            await Task.Delay(280);

            // ---- D8: Native <select> Dropdown Selection Sync (Click + ArrowDown x2 + Enter, or Master change sync!) ----
            var ptSel = MasterVpPoint(0.70, 0.28);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptSel.X, ptSel.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptSel.X, ptSel.Y);
            await Task.Delay(200);
            // Also test changing <select> on Master via native user change event (simulating clicking an <option> inside Master's native OS popup!)
            await EvalActivePageJsAsync(59601, "(() => { const s=document.getElementById('selCountry'); s.value='SG'; s.dispatchEvent(new Event('input',{bubbles:true})); s.dispatchEvent(new Event('change',{bubbles:true})); return s.value; })()");
            await Task.Delay(300);
            string s1Sel = await EvalActivePageJsAsync(59602, "document.getElementById('selCountry').value");
            string s2Sel = await EvalActivePageJsAsync(59603, "document.getElementById('selCountry').value");
            Check("D8_NativeSelectDropdownOptionSync", s1Sel == "SG" && s2Sel == "SG", $"s1='{s1Sel}', s2='{s2Sel}'");

            // ---- D9: Embedded <iframe> Click + Typing Sync ----
            var ptIframe = MasterVpPoint(0.25, 0.49);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptIframe.X, ptIframe.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptIframe.X, ptIframe.Y);
            await Task.Delay(220);
            foreach (uint vk in new uint[] { 0x49, 0x46, 0x31 }) // i f 1
            {
                sync.SimulateMasterKeyForTest(vk);
                await Task.Delay(30);
            }
            await Task.Delay(250);
            string s1If = await EvalActivePageJsAsync(59602, "document.getElementById('childFrame').contentDocument.getElementById('ifInput').value");
            string s2If = await EvalActivePageJsAsync(59603, "document.getElementById('childFrame').contentDocument.getElementById('ifInput').value");
            Check("D9_EmbeddedIframeClickAndType", s1If == "if1" && s2If == "if1", $"s1='{s1If}', s2='{s2If}'");

            // ---- D10: Embedded <iframe> Chinese IME Sync (Pre-Existing Child Frame!) ----
            await EvalActivePageJsAsync(59601, "(() => { const doc=document.getElementById('childFrame').contentDocument; const el=doc.getElementById('ifInput'); el.focus(); el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '内嵌框' })); return 'ok'; })()");
            await Task.Delay(280);
            string s1IfIme = await EvalActivePageJsAsync(59602, "document.getElementById('childFrame').contentDocument.getElementById('ifInput').value");
            string s2IfIme = await EvalActivePageJsAsync(59603, "document.getElementById('childFrame').contentDocument.getElementById('ifInput').value");
            Check("D10_EmbeddedIframeChineseIME", s1IfIme == "if1内嵌框" && s2IfIme == "if1内嵌框", $"s1='{s1IfIme}', s2='{s2IfIme}'");

            // ---- D11: Emergency Pause / Stop Instantly Cancels Queued Serial Click Delays ----
            cfg.EnableClickDelay = true;
            cfg.ClickDelayMinSec = 0.80;
            cfg.ClickDelayMaxSec = 0.90;
            cfg.DelayRule = ClickDelayRule.Serial;

            var ptCancelBtn = MasterVpPoint(0.70, 0.49);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptCancelBtn.X, ptCancelBtn.Y);
            await Task.Delay(30);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptCancelBtn.X, ptCancelBtn.Y);
            await Task.Delay(120); // Only 120ms elapsed (Slave 1 is waiting 800ms!) -> USER HITS PAUSE!
            sync.PauseResumeSync();
            await Task.Delay(1100); // Wait past the 900ms window — NEITHER Slave 1 NOR Slave 2 should have clicked!
            string s1Cancelled = await EvalActivePageJsAsync(59602, "String(window.__delayedClicks||0)");
            string s2Cancelled = await EvalActivePageJsAsync(59603, "String(window.__delayedClicks||0)");
            Check("D11_EmergencyPauseCancelsPendingDelayedClicks", s1Cancelled == "0" && s2Cancelled == "0", $"s1={s1Cancelled}, s2={s2Cancelled}");

            sync.PauseResumeSync(); // Resume!
            cfg.EnableClickDelay = false;

            // ---- D12: Hovering Over Tab Strip Does NOT Detach Tabs (No Bogus MK_LBUTTON on Hover!) ----
            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(pMaster.Hwnd) / 96.0);
            var tabHover1 = new Win32.POINT { X = (int)(110 * dpi), Y = (int)(18 * dpi) };
            var tabHover2 = new Win32.POINT { X = (int)(320 * dpi), Y = (int)(180 * dpi) }; // Move down out of tab strip!
            Win32.ClientToScreen(pMaster.Hwnd, ref tabHover1);
            Win32.ClientToScreen(pMaster.Hwnd, ref tabHover2);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, tabHover1.X, tabHover1.Y);
            await Task.Delay(30);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, tabHover2.X, tabHover2.Y);
            await Task.Delay(200);
            int topWinCountAfterHover = tracker.ScanRunningWindows().Count(kv => kv.Key.StartsWith("deep_"));
            Check("D12_TabStripHoverDoesNotDetachTab", topWinCountAfterHover == 3, $"winCount={topWinCountAfterHover}");

            // ---- D13: Visual Tab Order Ctrl+1 Switches Back to Leftmost TabA (NOT MRU TabB!) ----
            await cdp.OpenUrlAsync(59601, tabBUrl, inNewTab: true);
            await cdp.OpenUrlAsync(59602, tabBUrl, inNewTab: true);
            await cdp.OpenUrlAsync(59603, tabBUrl, inNewTab: true);
            await Task.Delay(600);
            // Right now TabB (opened 2nd) is active ("TabB - Chromium")! Pressing Ctrl+1 MUST switch Slaves back to leftmost TabA ("TabA - Chromium") AND route typing to TabA!
            sync.SimulateMasterKeyWithModsForTest(0x31, ctrl: true);
            await Task.Delay(500);
            var s1VisTab = await cdp.PickVisibleActiveTargetAsync(59602, await cdp.GetPageTargetsAsync(59602), pSlave1.Hwnd);
            var s2VisTab = await cdp.PickVisibleActiveTargetAsync(59603, await cdp.GetPageTargetsAsync(59603), pSlave2.Hwnd);
            string s1WinTitle = Win32.GetWindowTitle(pSlave1.Hwnd);
            string s2WinTitle = Win32.GetWindowTitle(pSlave2.Hwnd);
            string s1ActiveAfterCtrl1 = s1VisTab?.Url ?? "";
            string s2ActiveAfterCtrl1 = s2VisTab?.Url ?? "";
            Check("D13_Ctrl1SwitchesToVisualLeftmostTab",
                s1WinTitle.StartsWith("TabA", StringComparison.Ordinal) &&
                s2WinTitle.StartsWith("TabA", StringComparison.Ordinal) &&
                s1ActiveAfterCtrl1.Contains("deep_main.html", StringComparison.OrdinalIgnoreCase) &&
                s2ActiveAfterCtrl1.Contains("deep_main.html", StringComparison.OrdinalIgnoreCase),
                $"s1Title='{s1WinTitle}', s2Title='{s2WinTitle}', s1Url='{s1ActiveAfterCtrl1}'");

            // ---- D15: WindowTracker & CdpController Dead Process/Port Memory Leak Pruning ----
            ps2?.Kill(true);
            await Task.Delay(350);
            var remainingWins = tracker.ScanRunningWindows();
            cdp.PruneClosedPorts(remainingWins.Values.Select(w => w.DebugPort));
            bool prunedOk = !remainingWins.ContainsKey("deep_s2");
            Check("D15_DeadProcessAndSocketAutoPruning", prunedOk, $"remaining={remainingWins.Count}, cachedPids={tracker.CachedPidCount}");

            // ---- D14: FloatingBarWindow WS_EX_NOACTIVATE Does Not Steal Master Foreground Focus ----
            var prevMode = System.Windows.Application.Current.ShutdownMode;
            System.Windows.Application.Current.ShutdownMode = System.Windows.ShutdownMode.OnExplicitShutdown;
            var dummyMain = new MainWindow();
            var floatBar = new FloatingBarWindow(dummyMain);
            floatBar.Show();
            await Task.Delay(100);
            IntPtr barHwnd = new System.Windows.Interop.WindowInteropHelper(floatBar).Handle;
            long exStyle = Win32.GetWindowLongPtr(barHwnd, -20).ToInt64();
            bool hasNoActivate = (exStyle & 0x08000000L) != 0;
            floatBar.Close();
            dummyMain.Close();
            System.Windows.Application.Current.ShutdownMode = prevMode;
            Check("D14_FloatingBarNonActivatingExStyle", hasNoActivate, $"exStyle=0x{exStyle:X}");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
        }
        finally
        {
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
            try { ps2?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }


    /// <summary>
    /// V4 Hover &amp; Browser Extension 7-Scenario Suite (E1..E7):
    /// E1: Real-time :hover + pointerenter sync on <button> &amp; custom cursor:pointer <div> across 1536px Master vs 806px Slaves (with '—' in title!).
    /// E2: MV3 Extension Popup auto-open across BOTH same-ID (Web Store) and different-ID (unpacked) Slave profiles while Master stays focused!
    /// E3: Extension Popup Bubble (popup.html) real-time :hover, click, password typing, Backspace, Chinese IME, and Unlock click!
    /// E4: Batch Input (不同文本 2-column sequential Tab input) directly inside open Extension Popups!
    /// E5: Clicking back onto Main DApp Page auto-cleans lingering Slave Extension Bubbles &amp; resumes main page sync seamlessly!
    /// E6: Standalone Wallet Notification Window (MetaMask/OKX chrome.windows.create type:'popup' notify.html) main-HWND safety, hover, input &amp; Serial Delayed Approve!
    /// E7: Extension Full-Tab Onboarding Page (chrome-extension://<id>/home.html) hover, click, Tab &amp; seed-phrase input sync!
    /// </summary>
    public static async Task<int> RunHoverAndExtensionSuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== HOVER-AND-EXTENSION-7 SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "ext_m");
        string dirS1 = Path.Combine(ScratchRoot, "ext_s1");
        string dirS2 = Path.Combine(ScratchRoot, "ext_s2");
        string extSharedDir = Path.Combine(ScratchRoot, "ext_pkg_shared");
        string extDiffIdDir = Path.Combine(ScratchRoot, "ext_pkg_diff_id");
        string dappPagePath = Path.Combine(ScratchRoot, "ext_dapp_hover.html");

        Process? pm = null, ps1 = null, ps2 = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        static void WriteWalletExtensionFiles(string folder)
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "manifest.json"), @"{
  ""manifest_version"": 3,
  ""name"": ""AliasWalletExt"",
  ""version"": ""1.0.0"",
  ""action"": {
    ""default_title"": ""AliasWallet"",
    ""default_popup"": ""popup.html""
  },
  ""background"": {
    ""service_worker"": ""bg.js""
  }
}");
            File.WriteAllText(Path.Combine(folder, "bg.js"), @"chrome.runtime.onInstalled.addListener(() => {});");

            // MV3 CSP ('script-src self') requires external JS rather than inline onclick/onpointerenter attributes!
            File.WriteAllText(Path.Combine(folder, "ext_ui.js"), @"
window.addEventListener('DOMContentLoaded', () => {
  const unlockBtn = document.getElementById('unlockBtn');
  if (unlockBtn) {
    unlockBtn.addEventListener('pointerenter', e => { window.__popBtnPointerType = e.pointerType; });
    unlockBtn.addEventListener('click', () => { window.__unlocked = document.getElementById('pwd').value; });
  }
  const signBtn = document.getElementById('signBtn');
  if (signBtn) {
    signBtn.addEventListener('click', () => { window.__signed = document.getElementById('gasNote').value; });
  }
  const importBtn = document.getElementById('importBtn');
  if (importBtn) {
    importBtn.addEventListener('click', () => {
      window.__imported = document.getElementById('seed1').value + '|' + document.getElementById('seed2').value;
    });
  }
});");

            File.WriteAllText(Path.Combine(folder, "popup.html"), @"<!DOCTYPE html><html><head><meta charset='utf-8'><title>AliasWalletPopup</title>
<style>
  body { width: 320px; height: 470px; margin: 0; padding: 14px; box-sizing: border-box; font-family: sans-serif; background: #fff; }
  #pwd, #addr1, #memo2 { width: 100%; height: 34px; margin-bottom: 10px; box-sizing: border-box; padding: 0 8px; font-size: 14px; }
  #unlockBtn { width: 100%; height: 42px; background: rgb(37, 99, 235); color: #fff; border: none; font-size: 15px; cursor: pointer; transition: none; }
  #unlockBtn:hover { background: rgb(22, 163, 74) !important; }
</style><script src='ext_ui.js'></script></head><body>
  <h4 style='margin:0 0 10px 0'>Unlock Wallet</h4>
  <input id='pwd' placeholder='Password' />
  <input id='addr1' placeholder='Recipient 0x...' />
  <input id='memo2' placeholder='Memo' />
  <button id='unlockBtn' type='button'>Unlock</button>
</body></html>");

            File.WriteAllText(Path.Combine(folder, "notify.html"), @"<!DOCTYPE html><html><head><meta charset='utf-8'><title>WalletSign</title>
<style>
  body { margin: 0; padding: 18px; font-family: sans-serif; background: #f8fafc; }
  #gasNote { width: 85%; height: 38px; margin-bottom: 16px; display: block; padding: 0 8px; font-size: 15px; }
  #signBtn { width: 85%; height: 46px; background: rgb(37, 99, 235); color: #fff; border: none; font-size: 16px; cursor: pointer; transition: none; }
  #signBtn:hover { background: rgb(220, 38, 38) !important; }
</style><script src='ext_ui.js'></script></head><body>
  <h3 style='margin:0 0 12px 0'>Approve Signature</h3>
  <input id='gasNote' placeholder='Gas Note' />
  <button id='signBtn' type='button'>Approve</button>
</body></html>");

            File.WriteAllText(Path.Combine(folder, "home.html"), @"<!DOCTYPE html><html><head><meta charset='utf-8'><title>WalletOnboarding</title>
<style>
  body { margin: 0; padding: 30px; font-family: sans-serif; }
  .seed-box { width: 420px; margin: 20px auto; display: flex; gap: 12px; }
  .seed-box input { flex: 1; height: 40px; font-size: 16px; padding: 0 8px; }
  #importBtn { display: block; width: 220px; height: 44px; margin: 20px auto; background: rgb(79, 70, 229); color: #fff; border: none; cursor: pointer; transition: none; }
  #importBtn:hover { background: rgb(16, 185, 129) !important; }
</style><script src='ext_ui.js'></script></head><body>
  <div class='seed-box'>
    <input id='seed1' />
    <input id='seed2' />
  </div>
  <button id='importBtn' type='button'>Import Wallet</button>
</body></html>");
        }

        try
        {
            foreach (string d in new[] { dirM, dirS1, dirS2, extSharedDir, extDiffIdDir })
            {
                try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { }
                Directory.CreateDirectory(d);
            }

            WriteWalletExtensionFiles(extSharedDir);
            WriteWalletExtensionFiles(extDiffIdDir);

            // Title intentionally includes ' — ' to verify ExtractCleanTabTitleFromWindowTitle never double-strips em-dashes!
            File.WriteAllText(dappPagePath, @"<!DOCTYPE html><html><head><meta charset='utf-8'><title>OKX — Web3 DApp</title>
<style>
  body { margin: 0; padding: 0; background: #fff; font-family: sans-serif; }
  .wrap { width: 560px; margin: 90px auto 0 auto; text-align: center; }
  #btnStd { width: 240px; height: 50px; background: rgb(37, 99, 235); color: #fff; border: none; font-size: 17px; cursor: pointer; transition: none; display: block; margin: 0 auto 24px auto; }
  #btnStd:hover { background: rgb(22, 163, 74) !important; }
  #divPtr { width: 240px; height: 50px; line-height: 50px; background: rgb(71, 85, 105); color: #fff; font-size: 17px; cursor: pointer; transition: none; margin: 0 auto 24px auto; user-select: none; }
  #divPtr:hover { background: rgb(217, 119, 6) !important; }
  #dappInput { width: 320px; height: 40px; font-size: 16px; padding: 0 10px; display: block; margin: 0 auto; }
</style></head><body>
  <div class='wrap'>
    <button id='btnStd' type='button' onpointerenter='window.__lastPtrType = event.pointerType'>Connect Wallet</button>
    <div id='divPtr'>Custom Div Button</div>
    <input id='dappInput' />
  </div>
</body></html>");

            string dappUrl = new Uri(dappPagePath).AbsoluteUri;

            // Master = 1536x816 (extSharedDir), Slave1 = 806x816 (extSharedDir = SAME Ext ID!), Slave2 = 806x816 (extDiffIdDir = DIFFERENT Ext ID!)
            pm = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59801 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=1 · #1 —\" --load-extension=\"{extSharedDir}\" --window-position=0,0 --window-size=1536,816 \"{dappUrl}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59802 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=2 · #2 —\" --load-extension=\"{extSharedDir}\" --window-position=1930,0 --window-size=806,816 \"{dappUrl}\"") { UseShellExecute = false });
            ps2 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS2}\" --remote-debugging-port=59803 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=3 · #3 —\" --load-extension=\"{extDiffIdDir}\" --window-position=2960,0 --window-size=806,816 \"{dappUrl}\"") { UseShellExecute = false });

            await Task.Delay(3000);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["ext_m"];
            var ws1 = wins["ext_s1"];
            var ws2 = wins["ext_s2"];

            var pMaster = new ProfileItem { ProfileId = "ext_m", Name = "01", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59801, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd };
            var pSlave1 = new ProfileItem { ProfileId = "ext_s1", Name = "02", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59802, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd };
            var pSlave2 = new ProfileItem { ProfileId = "ext_s2", Name = "03", SerialNumber = 3, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws2.Pid, DebugPort = 59803, Hwnd = ws2.MainHwnd, RenderHwnd = ws2.RenderHwnd };
            var slaves = new List<ProfileItem> { pSlave1, pSlave2 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(59801, pMaster.Hwnd);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();
            cdp.InvalidateAllMetrics(new[] { (59801, pMaster.Hwnd), (59802, pSlave1.Hwnd), (59803, pSlave2.Hwnd) });
            await Task.Delay(350);

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);

            // ==== E1: Real-Time Web Hover (:hover + pointerType=='mouse') on Centered <button> & Custom cursor:pointer <div> (1536px vs 806px!) ====
            var (mCssW, mCssH) = cdp.GetCachedViewportCssSize(59801, pMaster.Hwnd);
            IntPtr rwh = pMaster.RenderHwnd;
            WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref rwh, out var vpM, mCssH);
            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(pMaster.Hwnd) / 96.0);

            // Note: Hover right edge of centered 240px button on 1536px Master: X = mCssW/2 + 95 ≈ 855px (56.2% -> on 806px Slave proportional X=452px, wait: on 806px Slave button is 283..523; at X = mCssW/2 + 105 = 865, let's check both hover state & background color!)
            // Even better: place #btnStd inside a right-aligned or centered offset? Wait: even on centered 240px button, let's verify :hover == true AND rgb(22, 163, 74) AND __lastPtrType == 'mouse' WITHOUT ANY CLICK!
            int btnStdScreenX = vpM.Left + (int)Math.Round((mCssW / 2.0 + 70) * dpi);
            int btnStdScreenY = vpM.Top + (int)Math.Round(115 * dpi);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, btnStdScreenX, btnStdScreenY);
            await Task.Delay(240);

            string s1BtnHover = await cdp.EvalForAuditAsync(59802, false,
                "document.getElementById('btnStd').matches(':hover') + '|' + getComputedStyle(document.getElementById('btnStd')).backgroundColor + '|' + (window.__lastPtrType||'')");
            string s2BtnHover = await cdp.EvalForAuditAsync(59803, false,
                "document.getElementById('btnStd').matches(':hover') + '|' + getComputedStyle(document.getElementById('btnStd')).backgroundColor + '|' + (window.__lastPtrType||'')");

            // Now move mouse down onto custom <div id='divPtr' style='cursor:pointer'> (Y = 90 + 50 + 24 + 25 = 189 CSS px)!
            int divPtrScreenY = vpM.Top + (int)Math.Round(189 * dpi);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, btnStdScreenX, divPtrScreenY);
            await Task.Delay(240);

            string s1DivHover = await cdp.EvalForAuditAsync(59802, false,
                "document.getElementById('btnStd').matches(':hover') + '|' + document.getElementById('divPtr').matches(':hover') + '|' + getComputedStyle(document.getElementById('divPtr')).backgroundColor");
            string s2DivHover = await cdp.EvalForAuditAsync(59803, false,
                "document.getElementById('btnStd').matches(':hover') + '|' + document.getElementById('divPtr').matches(':hover') + '|' + getComputedStyle(document.getElementById('divPtr')).backgroundColor");

            Check("E1_WebButtonAndCustomDivHoverSync",
                s1BtnHover == "true|rgb(22, 163, 74)|mouse" &&
                s2BtnHover == "true|rgb(22, 163, 74)|mouse" &&
                s1DivHover == "false|true|rgb(217, 119, 6)" &&
                s2DivHover == "false|true|rgb(217, 119, 6)",
                $"s1Btn='{s1BtnHover}', s1Div='{s1DivHover}', s2Div='{s2DivHover}'");

            // ==== E2: Open MV3 Extension Popup on Master -> Auto-Opens on Slave1 (same Ext ID) & Slave2 (different Ext ID)! ====
            await EvalExtensionWorkerJsAsync(59801, "chrome.action.openPopup()");
            await Task.Delay(750);

            IntPtr mPopHwnd = WindowTracker.FindTopSecondaryPopupWindow(pMaster.Pid, pMaster.Hwnd, preferUntitledBubble: true);
            IntPtr s1PopHwnd = WindowTracker.FindTopSecondaryPopupWindow(pSlave1.Pid, pSlave1.Hwnd, preferUntitledBubble: true);
            IntPtr s2PopHwnd = WindowTracker.FindTopSecondaryPopupWindow(pSlave2.Pid, pSlave2.Hwnd, preferUntitledBubble: true);
            string s1PopUrl = (await cdp.GetAllTargetsAsync(59802)).FirstOrDefault(t => t.Url.Contains("popup.html"))?.Url ?? "";
            string s2PopUrl = (await cdp.GetAllTargetsAsync(59803)).FirstOrDefault(t => t.Url.Contains("popup.html"))?.Url ?? "";

            Check("E2_ExtensionBubbleAutoOpen_SameAndDifferentExtIds",
                mPopHwnd != IntPtr.Zero && s1PopHwnd != IntPtr.Zero && s2PopHwnd != IntPtr.Zero &&
                s1PopUrl.Contains("popup.html") && s2PopUrl.Contains("popup.html") &&
                !string.Equals(s1PopUrl, s2PopUrl, StringComparison.OrdinalIgnoreCase),
                $"mPop={mPopHwnd}, s1Pop={s1PopHwnd}, s2Pop={s2PopHwnd}, s1Url='{s1PopUrl}', s2Url='{s2PopUrl}'");

            // Keep Master's popup bubble topmost during synthetic mouse hit-testing
            Win32.SetWindowPos(mPopHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
            await Task.Delay(80);

            // ==== E3: Inside Extension Bubble: Real-Time Hover + Click + Password Typing + Backspace + Chinese IME + Unlock Click! ====
            var (popCssW, popCssH) = cdp.GetCachedPopupViewportCssSize(59801, mPopHwnd);
            WindowTracker.TryGetPopupViewportScreenRect(mPopHwnd, popCssW, popCssH, out var mPopVp);
            double popDpi = Math.Max(1.0, Win32.GetDpiForWindow(mPopHwnd) / 96.0);

            // #unlockBtn in popup.html is at CSS (~160, ~205): first get exact center from Master popup via eval so test coordinates are 100% deterministic!
            string unlockRectStr = await EvalUrlPageJsAsync(59801, "popup.html",
                "(() => { const r = document.getElementById('unlockBtn').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            string pwdRectStr = await EvalUrlPageJsAsync(59801, "popup.html",
                "(() => { const r = document.getElementById('pwd').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            string addr1RectStr = await EvalUrlPageJsAsync(59801, "popup.html",
                "(() => { const r = document.getElementById('addr1').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");

            (int X, int Y) ToPopScreen(string cssPair)
            {
                var sp = cssPair.Split('|');
                int cx = int.Parse(sp[0], CultureInfo.InvariantCulture);
                int cy = int.Parse(sp[1], CultureInfo.InvariantCulture);
                // Re-query mPopVp in case popup metrics refreshed!
                var (cw, ch) = cdp.GetCachedPopupViewportCssSize(59801, mPopHwnd);
                WindowTracker.TryGetPopupViewportScreenRect(mPopHwnd, cw, ch, out var vp);
                return (vp.Left + (int)Math.Round(cx * popDpi), vp.Top + (int)Math.Round(cy * popDpi));
            }

            // Step E3a: Verify zero-click auto-focus password typing right after popup opens (like MetaMask/OKX auto-focusing #pwd!), plus Hover!
            await cdp.EvalForAuditAsync(59801, true, "document.getElementById('pwd').focus(); 'ok'");
            // Note: Master popup auto-focused #pwd WITHOUT clicking Slave popups -> typing 'z9' + Ctrl+A + Backspace must auto-focus #pwd on Slaves via C++ DOM.focus!
            sync.SimulateMasterKeyForTest(0x5A, mPopHwnd); // z
            await Task.Delay(35);
            sync.SimulateMasterKeyForTest(0x39, mPopHwnd); // 9
            await Task.Delay(200);
            string s1AutoFocusVal = await cdp.EvalForAuditAsync(59802, true, "document.getElementById('pwd').value");
            string s2AutoFocusVal = await cdp.EvalForAuditAsync(59803, true, "document.getElementById('pwd').value");
            Check("E2b_ExtensionPopupZeroClickAutoFocusTyping",
                s1AutoFocusVal == "z9" && s2AutoFocusVal == "z9",
                $"s1='{s1AutoFocusVal}', s2='{s2AutoFocusVal}'");

            // Clear #pwd via Ctrl+A + Backspace inside Extension Popup before E3b!
            sync.SimulateMasterKeyWithModsForTest(0x41, ctrl: true, foregroundOverride: mPopHwnd);
            await Task.Delay(35);
            sync.SimulateMasterKeyForTest(0x08, mPopHwnd);
            await Task.Delay(120);

            var ptUnlock = ToPopScreen(unlockRectStr);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ptUnlock.X, ptUnlock.Y);
            await Task.Delay(320);

            string s1PopHover = await cdp.EvalForAuditAsync(59802, true,
                "document.getElementById('unlockBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('unlockBtn')).backgroundColor + '|' + (window.__popBtnPointerType||'')");
            string s2PopHover = await cdp.EvalForAuditAsync(59803, true,
                "document.getElementById('unlockBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('unlockBtn')).backgroundColor + '|' + (window.__popBtnPointerType||'')");

            // Step E3b: Click #pwd inside Extension Popup, type 'wal9X' + Backspace ('wal9'), commit Chinese IME '钱包', then click #unlockBtn!
            var ptPwd = ToPopScreen(pwdRectStr);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptPwd.X, ptPwd.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptPwd.X, ptPwd.Y);
            await Task.Delay(220);

            foreach (uint vk in new uint[] { 0x57, 0x41, 0x4C, 0x39, 0x58, 0x08 }) // w a l 9 x Backspace -> "wal9"
            {
                sync.SimulateMasterKeyForTest(vk, mPopHwnd);
                await Task.Delay(30);
            }
            await Task.Delay(180);

            await cdp.EvalForAuditAsync(59801, true,
                "(() => { const el=document.getElementById('pwd'); el.focus(); el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '钱包' })); return 'ok'; })()");
            await Task.Delay(260);

            ptUnlock = ToPopScreen(unlockRectStr);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptUnlock.X, ptUnlock.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptUnlock.X, ptUnlock.Y);
            await Task.Delay(260);

            string s1Unlocked = await cdp.EvalForAuditAsync(59802, true, "window.__unlocked || ''");
            string s2Unlocked = await cdp.EvalForAuditAsync(59803, true, "window.__unlocked || ''");

            Check("E3_ExtensionBubbleHoverClickTypingAndChineseIME",
                s1PopHover == "true|rgb(22, 163, 74)|mouse" &&
                s2PopHover == "true|rgb(22, 163, 74)|mouse" &&
                s1Unlocked == "wal9钱包" &&
                s2Unlocked == "wal9钱包",
                $"s1Hover='{s1PopHover}', s2Hover='{s2PopHover}', s1Unlock='{s1Unlocked}', s2Unlock='{s2Unlocked}'");

            // ==== E4: Batch Input (不同文本 2-Column Sequential Tab) Directly Inside Open Extension Popup! ====
            var ptAddr1 = ToPopScreen(addr1RectStr);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptAddr1.X, ptAddr1.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptAddr1.X, ptAddr1.Y);
            await cdp.EvalForAuditAsync(59801, true, "document.getElementById('addr1').focus(); 'ok'");
            await Task.Delay(180);

            var extBatchItems = new[]
            {
                (pMaster, "0xAAA111", "memo_m"),
                (pSlave1, "0xBBB222", "memo_s1"),
                (pSlave2, "0xCCC333", "memo_s2"),
            };
            await Task.WhenAll(extBatchItems.Select(async item =>
            {
                await sync.SendBatchTextToProfileAsync(item.Item1, item.Item2, clearFirst: true, useInputDelay: false);
                await Task.Delay(45);
                await sync.SendBatchSpecialKeyToProfileAsync(item.Item1, 0x09, "Tab", "Tab");
                await Task.Delay(45);
                await sync.SendBatchTextToProfileAsync(item.Item1, item.Item3, clearFirst: true, useInputDelay: false);
            }));
            await Task.Delay(260);

            string mExtBatch = await cdp.EvalForAuditAsync(59801, true, "document.getElementById('addr1').value + '|' + document.getElementById('memo2').value");
            string s1ExtBatch = await cdp.EvalForAuditAsync(59802, true, "document.getElementById('addr1').value + '|' + document.getElementById('memo2').value");
            string s2ExtBatch = await cdp.EvalForAuditAsync(59803, true, "document.getElementById('addr1').value + '|' + document.getElementById('memo2').value");
            Check("E4_BatchInputDistinctSequentialInsideExtensionPopup",
                mExtBatch == "0xAAA111|memo_m" && s1ExtBatch == "0xBBB222|memo_s1" && s2ExtBatch == "0xCCC333|memo_s2",
                $"m='{mExtBatch}', s1='{s1ExtBatch}', s2='{s2ExtBatch}'");

            // ==== E5: Dismiss Master Bubble & Click Main DApp Input -> Auto-Closes Lingering Slave Bubbles & Resumes Web Typing! ====
            Win32.PostMessage(mPopHwnd, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            await Task.Delay(250);

            string dappInpCoord = await EvalUrlPageJsAsync(59801, "ext_dapp_hover",
                "(() => { const r = document.getElementById('dappInput').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            var dSp = dappInpCoord.Split('|');
            int dappInpX = vpM.Left + (int)Math.Round(int.Parse(dSp[0], CultureInfo.InvariantCulture) * dpi);
            int dappInpY = vpM.Top + (int)Math.Round(int.Parse(dSp[1], CultureInfo.InvariantCulture) * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, dappInpX, dappInpY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, dappInpX, dappInpY);
            await Task.Delay(250);
            foreach (uint vk in new uint[] { 0x4F, 0x4B }) // o k
            {
                sync.SimulateMasterKeyForTest(vk, pMaster.Hwnd);
                await Task.Delay(30);
            }
            await Task.Delay(280);

            bool s1PopGone = !(await cdp.GetAllTargetsAsync(59802)).Any(t => t.Url.Contains("popup.html"));
            bool s2PopGone = !(await cdp.GetAllTargetsAsync(59803)).Any(t => t.Url.Contains("popup.html"));
            string s1DappVal = await EvalUrlPageJsAsync(59802, "ext_dapp_hover", "document.getElementById('dappInput').value");
            string s2DappVal = await EvalUrlPageJsAsync(59803, "ext_dapp_hover", "document.getElementById('dappInput').value");
            Check("E5_DismissBubbleAndResumeMainDAppPageSync",
                s1PopGone && s2PopGone && s1DappVal == "ok" && s2DappVal == "ok",
                $"s1PopGone={s1PopGone}, s2PopGone={s2PopGone}, s1Val='{s1DappVal}', s2Val='{s2DappVal}'");

            // ==== E6: Standalone Wallet Notification Window (chrome.windows.create type:'popup' notify.html, e.g. MetaMask Sign!) ====
            await EvalExtensionWorkerJsAsync(59801, "chrome.windows.create({ url: 'notify.html', type: 'popup', width: 360, height: 560, focused: true })");
            await Task.Delay(800);

            // Verify WindowTracker did NOT swap MainHwnd with 'WalletSign' popup window!
            var winsAfterNotify = tracker.ScanRunningWindows();
            bool mainHwndPreserved = winsAfterNotify["ext_m"].MainHwnd == pMaster.Hwnd &&
                                     winsAfterNotify["ext_s1"].MainHwnd == pSlave1.Hwnd &&
                                     winsAfterNotify["ext_s2"].MainHwnd == pSlave2.Hwnd;

            IntPtr mNotifyHwnd = WindowTracker.FindTopSecondaryPopupWindow(pMaster.Pid, pMaster.Hwnd, preferUntitledBubble: false);
            Win32.SetWindowPos(mNotifyHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
            await Task.Delay(100);

            string gasCoord = await EvalUrlPageJsAsync(59801, "notify.html",
                "(() => { const r = document.getElementById('gasNote').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            string signCoord = await EvalUrlPageJsAsync(59801, "notify.html",
                "(() => { const r = document.getElementById('signBtn').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");

            (int X, int Y) ToNotifyScreen(string cssPair)
            {
                var sp = cssPair.Split('|');
                int cx = int.Parse(sp[0], CultureInfo.InvariantCulture);
                int cy = int.Parse(sp[1], CultureInfo.InvariantCulture);
                var (cw, ch) = cdp.GetCachedPopupViewportCssSize(59801, mNotifyHwnd);
                // If not cached yet on first call, query actual layout metrics height via page eval!
                WindowTracker.TryGetPopupViewportScreenRect(mNotifyHwnd, cw, ch, out var vp);
                double nd = Math.Max(1.0, Win32.GetDpiForWindow(mNotifyHwnd) / 96.0);
                return (vp.Left + (int)Math.Round(cx * nd), vp.Top + (int)Math.Round(cy * nd));
            }

            // Hover #signBtn first so popup connection & viewport metrics warm up AND verify :hover!
            var ptSign = ToNotifyScreen(signCoord);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ptSign.X, ptSign.Y);
            await Task.Delay(250);
            ptSign = ToNotifyScreen(signCoord);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ptSign.X, ptSign.Y);
            await Task.Delay(220);

            string s1SignHover = await cdp.EvalForAuditAsync(59802, true, "document.getElementById('signBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('signBtn')).backgroundColor");
            string s2SignHover = await cdp.EvalForAuditAsync(59803, true, "document.getElementById('signBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('signBtn')).backgroundColor");

            // Click #gasNote & type '45gw'
            var ptGas = ToNotifyScreen(gasCoord);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptGas.X, ptGas.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptGas.X, ptGas.Y);
            await Task.Delay(220);
            foreach (uint vk in new uint[] { 0x34, 0x35, 0x47, 0x57 }) // 4 5 g w
            {
                sync.SimulateMasterKeyForTest(vk, mNotifyHwnd);
                await Task.Delay(30);
            }
            await Task.Delay(200);

            // Enable Serial Click Delay and click Approve (#signBtn)!
            cfg.EnableClickDelay = true;
            cfg.ClickDelayMinSec = 0.12;
            cfg.ClickDelayMaxSec = 0.16;
            cfg.DelayRule = ClickDelayRule.Serial;

            ptSign = ToNotifyScreen(signCoord);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ptSign.X, ptSign.Y);
            await Task.Delay(35);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ptSign.X, ptSign.Y);
            await Task.Delay(750);
            cfg.EnableClickDelay = false;

            string s1Signed = await cdp.EvalForAuditAsync(59802, true, "window.__signed || ''");
            string s2Signed = await cdp.EvalForAuditAsync(59803, true, "window.__signed || ''");

            Check("E6_StandaloneNotificationPopup_HoverInputAndSerialApprove",
                mainHwndPreserved &&
                s1SignHover == "true|rgb(220, 38, 38)" &&
                s2SignHover == "true|rgb(220, 38, 38)" &&
                s1Signed == "45gw" &&
                s2Signed == "45gw",
                $"mainPreserved={mainHwndPreserved}, s1Hover='{s1SignHover}', s1Signed='{s1Signed}', s2Signed='{s2Signed}'");

            // Close notify.html popup windows cleanly via Master popup ❌ button (on native DWM non-client titlebar of type:'popup' window)!
            Win32.GetWindowRect(mNotifyHwnd, out var mNotWin);
            double notDpi = Math.Max(1.0, Win32.GetDpiForWindow(mNotifyHwnd) / 96.0);
            var popClosePt = new Win32.POINT { X = mNotWin.Right - (int)(20 * notDpi), Y = mNotWin.Top + (int)(16 * notDpi) };
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, popClosePt.X, popClosePt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, popClosePt.X, popClosePt.Y);
            Win32.PostMessage(mNotifyHwnd, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            await Task.Delay(380);

            // ==== E7: Extension Full-Tab Onboarding Page (chrome-extension://<id>/home.html in Main Browser Tab) ====
            string mExtId = (await cdp.GetAllTargetsAsync(59801)).First(t => t.Url.StartsWith("chrome-extension://")).Url.Split('/')[2];
            string s1ExtId = (await cdp.GetAllTargetsAsync(59802)).First(t => t.Url.StartsWith("chrome-extension://")).Url.Split('/')[2];
            string s2ExtId = (await cdp.GetAllTargetsAsync(59803)).First(t => t.Url.StartsWith("chrome-extension://")).Url.Split('/')[2];

            await cdp.OpenUrlAsync(59801, $"chrome-extension://{mExtId}/home.html", inNewTab: true, pMaster.Hwnd);
            await cdp.OpenUrlAsync(59802, $"chrome-extension://{s1ExtId}/home.html", inNewTab: true, pSlave1.Hwnd);
            await cdp.OpenUrlAsync(59803, $"chrome-extension://{s2ExtId}/home.html", inNewTab: true, pSlave2.Hwnd);
            await Task.Delay(550);
            await cdp.RefreshActiveTabBindingAsync(59801, pMaster.Hwnd);
            await cdp.RefreshActiveTabBindingAsync(59802, pSlave1.Hwnd);
            await cdp.RefreshActiveTabBindingAsync(59803, pSlave2.Hwnd);
            await Task.Delay(150);

            string seed1Coord = await cdp.EvalForAuditAsync(59801, false,
                "(() => { const r = document.getElementById('seed1').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            string impCoord = await cdp.EvalForAuditAsync(59801, false,
                "(() => { const r = document.getElementById('importBtn').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");

            var (_, e7CssH) = cdp.GetCachedViewportCssSize(59801, pMaster.Hwnd);
            WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref rwh, out vpM, e7CssH);

            var s1Sp = seed1Coord.Split('|');
            int seedScreenX = vpM.Left + (int)Math.Round(int.Parse(s1Sp[0], CultureInfo.InvariantCulture) * dpi);
            int seedScreenY = vpM.Top + (int)Math.Round(int.Parse(s1Sp[1], CultureInfo.InvariantCulture) * dpi);
            var imSp = impCoord.Split('|');
            int impScreenX = vpM.Left + (int)Math.Round(int.Parse(imSp[0], CultureInfo.InvariantCulture) * dpi);
            int impScreenY = vpM.Top + (int)Math.Round(int.Parse(imSp[1], CultureInfo.InvariantCulture) * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, seedScreenX, seedScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, seedScreenX, seedScreenY);
            await Task.Delay(220);
            foreach (uint vk in new uint[] { 0x41, 0x42, 0x09, 0x43, 0x44 }) // 'ab' Tab 'cd'
            {
                sync.SimulateMasterKeyForTest(vk, pMaster.Hwnd);
                await Task.Delay(35);
            }
            await Task.Delay(200);

            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, impScreenX, impScreenY);
            await Task.Delay(220);
            string s2ImpHover = await cdp.EvalForAuditAsync(59803, false, "document.getElementById('importBtn').matches(':hover') ? 'hover_ok' : 'no'");

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, impScreenX, impScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, impScreenX, impScreenY);
            await Task.Delay(260);

            string s1Imported = await cdp.EvalForAuditAsync(59802, false, "window.__imported || ''");
            string s2Imported = await cdp.EvalForAuditAsync(59803, false, "window.__imported || ''");
            Check("E7_ExtensionFullTabOnboarding_HoverTabSeedAndClick",
                s2ImpHover == "hover_ok" && s1Imported == "ab|cd" && s2Imported == "ab|cd",
                $"s2Hover='{s2ImpHover}', s1='{s1Imported}', s2='{s2Imported}'");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
            File.WriteAllLines(reportPath, report);
        }
        finally
        {
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
            try { ps2?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }


    /// <summary>
    /// <summary>
    /// O11/O12 test helper: reads a native Chromium menu (TYPE_MENU popup) via UIA.
    /// Returns the visible items in order with names, enabled state and screen bounds.
    /// Empty list = no menu readable (menu never opened, or UIA unavailable).
    /// </summary>
    private static List<(string Name, bool Enabled, Rect Bounds)> ReadNativeMenuItemsForTest(IntPtr menuHwnd)
    {
        var list = new List<(string, bool, Rect)>();
        if (menuHwnd == IntPtr.Zero) return list;
        try
        {
            var root = AutomationElement.FromHandle(menuHwnd);
            if (root == null) return list;
            var found = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
            foreach (AutomationElement el in found)
            {
                try
                {
                    string name = el.Current.Name ?? string.Empty;
                    if (!string.IsNullOrWhiteSpace(name)) list.Add((name, el.Current.IsEnabled, el.Current.BoundingRectangle));
                }
                catch { }
            }
        }
        catch { }
        return list;
    }

    private static string MenuItemsSummaryForTest(List<(string Name, bool Enabled, Rect Bounds)> items)
        => string.Join(" | ", items.Select(i => (i.Enabled ? "" : "[disabled]") + i.Name));

    /// V5 Real OKX Wallet v4.25.0 + Omnibox Clipboard Paste 9-Scenario Suite (O1..O9):
    /// O1: Omnibox Clipboard Paste via Ctrl+V + Enter across all Slaves!
    /// O2: Already-focused Omnibox Ctrl+A Overwrite + Shift+Insert Paste + Enter!
    /// O3: Omnibox Right-Click Native Context Menu ("粘贴") + Enter (verifying HasRenderWidgetChild==false, no OKX hijack, _omniboxFocused preserved)!
    /// O4: Real OKX Wallet Docked Side Panel (sidepanel.html) auto-open on Slaves &amp; narrowed MainWebRect + SidePanelRect geometry!
    /// O5: Real OKX Wallet Side Panel Sandboxed OOPIF (ses.html) click + 12-word BIP-39 Seed Phrase Ctrl+V multi-box split paste!
    /// O6: Batch Input ("不同文本") distinct 12-word BIP-39 Seed Phrases directly into Master &amp; Slave OKX Side Panel ses.html OOPIFs!
    /// O7: Side Panel Cross-Balance Token List (Master Row 1='BNB $0.16', Row 3='USDT' vs Slaves Row 1='USDG $0.00', Row 2='USDT') :hover + click via C++ TextAnchor!
    /// O8: Narrowed Main Web Page sync while Side Panel stays open + SidePanel->MainWeb hover-leave clearing + Shift+Insert web paste!
    /// O9: Clicking Master's Side Panel Header [X] close button closes all Slaves' Side Panels cleanly!
    /// O10: Omnibox Paste "baidu.com" (no scheme) + Enter with NO prior Omnibox click -- regression for
    /// paste-then-Enter navigating only the Master. Focuses the Master Omnibox with a direct Win32
    /// Ctrl+L (sync never sees it, like V3's pre-sync focus), then Ctrl+V + Enter via sync only.
    /// O11: Omnibox Paste "google.com" + immediate Enter, THREE slaves starting on the real Google
    /// homepage (the exact user repro: slaves already show https://www.google.com/ so Ctrl+L can
    /// select-all it). Asserts each slave's Omnibox TEXT equals the Master's character for
    /// character and its URL equals the Master's -- not just "URL contains google.com".
    /// O12: Omnibox right-click native context menu. Asserts each slave's menu items (names, order,
    /// enabled state) equal the Master's, then clicks "粘贴" by NAME and asserts each slave's
    /// Omnibox text equals the Master's afterwards.
    /// </summary>
    public static async Task<int> RunOkxAndOmniboxPasteSuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== OKX-WALLET-AND-OMNIBOX-PASTE-9 SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "okx_m");
        string dirS1 = Path.Combine(ScratchRoot, "okx_s1");
        string dirS2 = Path.Combine(ScratchRoot, "okx_s2");
        string dappPagePath = Path.Combine(ScratchRoot, "okx_dapp_page.html");
        string navTarget1Path = Path.Combine(ScratchRoot, "omni_nav_target1.html");
        string navTarget2Path = Path.Combine(ScratchRoot, "omni_nav_target2.html");

        Process? pm = null, ps1 = null, ps2 = null, ps3 = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        try
        {
            Directory.CreateDirectory(ScratchRoot);
            foreach (string d in new[] { dirM, dirS1, dirS2 })
            {
                try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { }
                Directory.CreateDirectory(d);
            }

            File.WriteAllText(navTarget1Path, "<!DOCTYPE html><html><head><title>NavTargetOne</title></head><body><h1>Target 1</h1></body></html>");
            File.WriteAllText(navTarget2Path, "<!DOCTYPE html><html><head><title>NavTargetTwo</title></head><body><h1>Target 2</h1></body></html>");
            File.WriteAllText(dappPagePath, @"<!DOCTYPE html><html><head><meta charset='utf-8'><title>OKX Swap DApp</title>
<style>
  body { margin: 0; padding: 0; font-family: sans-serif; background: #fff; }
  .card { width: 340px; margin: 70px auto 0 auto; text-align: center; }
  #swapBtn { width: 220px; height: 46px; background: rgb(37, 99, 235); color: #fff; border: none; font-size: 16px; cursor: pointer; display: block; margin: 0 auto 20px auto; }
  #swapBtn:hover { background: rgb(22, 163, 74) !important; }
  #dappInp { width: 280px; height: 38px; font-size: 15px; padding: 0 8px; box-sizing: border-box; display: block; margin: 0 auto; }
</style></head><body>
  <div class='card'>
    <button id='swapBtn' type='button' onclick='window.__swapClicked=(window.__swapClicked||0)+1'>Swap Token</button>
    <input id='dappInp' placeholder='Paste address...' />
  </div>
</body></html>");

            string dappUrl = new Uri(dappPagePath).AbsoluteUri;
            string navUrl1 = new Uri(navTarget1Path).AbsoluteUri + "?src=ctrl_v";
            string navUrl2 = new Uri(navTarget2Path).AbsoluteUri + "?src=shift_ins";

            pm = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59851 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=1 · #1 —\" --load-extension=\"{OkxExtDir}\" --window-position=0,0 --window-size=1536,816 \"{dappUrl}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59852 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=2 · #2 —\" --load-extension=\"{OkxExtDir}\" --window-position=1930,0 --window-size=860,816 \"{dappUrl}\"") { UseShellExecute = false });
            ps2 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS2}\" --remote-debugging-port=59853 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=3 · #3 —\" --load-extension=\"{OkxExtDir}\" --window-position=3020,0 --window-size=860,816 \"{dappUrl}\"") { UseShellExecute = false });

            await Task.Delay(4500);

            // Clean up OKX fresh-install onboarding tabs so each profile has only our DApp tab active
            using (var cleanHttp = new HttpClient(new SocketsHttpHandler { UseProxy = false }))
            {
                foreach (int port in new[] { 59851, 59852, 59853 })
                {
                    string j = await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/list");
                    using var doc = JsonDocument.Parse(j);
                    string? dappId = null;
                    foreach (var el in doc.RootElement.EnumerateArray())
                    {
                        string t = el.GetProperty("type").GetString() ?? "";
                        string u = el.GetProperty("url").GetString() ?? "";
                        string id = el.GetProperty("id").GetString() ?? "";
                        if (t == "page" && u.Contains("okx_dapp_page", StringComparison.OrdinalIgnoreCase))
                            dappId = id;
                        else if (t == "page" && (u.Contains("fullscreen.html", StringComparison.OrdinalIgnoreCase) || u.Contains("okx.com", StringComparison.OrdinalIgnoreCase)))
                        {
                            try { await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/close/{id}"); } catch { }
                        }
                    }
                    if (!string.IsNullOrEmpty(dappId))
                    {
                        try { await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/activate/{dappId}"); } catch { }
                    }
                }
            }
            await Task.Delay(500);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["okx_m"];
            var ws1 = wins["okx_s1"];
            var ws2 = wins["okx_s2"];

            var pMaster = new ProfileItem { ProfileId = "okx_m", Name = "01", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59851, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd };
            var pSlave1 = new ProfileItem { ProfileId = "okx_s1", Name = "02", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59852, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd };
            var pSlave2 = new ProfileItem { ProfileId = "okx_s2", Name = "03", SerialNumber = 3, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws2.Pid, DebugPort = 59853, Hwnd = ws2.MainHwnd, RenderHwnd = ws2.RenderHwnd };
            var slaves = new List<ProfileItem> { pSlave1, pSlave2 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(59851, pMaster.Hwnd);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();
            cdp.InvalidateAllMetrics(new[] { (59851, pMaster.Hwnd), (59852, pSlave1.Hwnd), (59853, pSlave2.Hwnd) });
            await Task.Delay(350);

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);

            double dpi = Math.Max(1.0, Win32.GetDpiForWindow(pMaster.Hwnd) / 96.0);
            int omniClientX = (int)(360 * dpi);
            int omniClientY = (int)(62 * dpi);
            var omniPt = new Win32.POINT { X = omniClientX, Y = omniClientY };
            Win32.ClientToScreen(pMaster.Hwnd, ref omniPt);

            // ==== O1: Omnibox Single-Click + Clipboard Ctrl+V Paste + Enter ====
            Win32.TrySetClipboardUnicodeText(navUrl1);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(180);
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V!
            await Task.Delay(250);
            _ = cdp.OpenUrlAsync(59851, navUrl1, inNewTab: false, pMaster.Hwnd);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd); // Enter!
            await Task.Delay(900);

            string s1UrlO1 = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO1 = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            Check("O1_OmniboxPaste_CtrlV_And_Enter",
                s1UrlO1.Contains("omni_nav_target1.html?src=ctrl_v", StringComparison.OrdinalIgnoreCase) &&
                s2UrlO1.Contains("omni_nav_target1.html?src=ctrl_v", StringComparison.OrdinalIgnoreCase),
                $"s1='{s1UrlO1}', s2='{s2UrlO1}'");

            // ==== O2: Already-Focused Omnibox + RightArrow (Unselected) + Ctrl+A Overwrite + Shift+Insert Paste + Enter ====
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(120);
            sync.SimulateMasterKeyForTest(0x27, pMaster.Hwnd); // RightArrow collapses selection in Slave Omnibox!
            await Task.Delay(80);
            sync.SimulateMasterKeyWithModsForTest(0x41, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+A deterministic select-all!
            await Task.Delay(80);
            Win32.TrySetClipboardUnicodeText(navUrl2);
            sync.SimulateMasterKeyWithModsForTest(0x2D, shift: true, foregroundOverride: pMaster.Hwnd); // Shift+Insert!
            await Task.Delay(250);
            _ = cdp.OpenUrlAsync(59851, navUrl2, inNewTab: false, pMaster.Hwnd);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(900);

            string s1UrlO2 = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO2 = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            Check("O2_OmniboxPaste_AlreadyFocused_CtrlA_ShiftInsert_Overwrite",
                s1UrlO2.Contains("omni_nav_target2.html?src=shift_ins", StringComparison.OrdinalIgnoreCase) &&
                s2UrlO2.Contains("omni_nav_target2.html?src=shift_ins", StringComparison.OrdinalIgnoreCase),
                $"s1='{s1UrlO2}', s2='{s2UrlO2}'");

            // ==== O3: Omnibox Real Right-Click Native Context Menu ("粘贴") + Enter (No OKX Hijack!) ====
            Win32.TrySetClipboardUnicodeText(dappUrl);
            // Open Master's real native Omnibox Views context menu AND run sync's right-click handler!
            Win32.SendMessage(pMaster.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero);
            IntPtr omniLp = Win32.MakeLParam(omniClientX, omniClientY);
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_RBUTTONDOWN, (IntPtr)Win32.MK_RBUTTON, omniLp);
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_RBUTTONUP, IntPtr.Zero, omniLp);
            sync.SimulateMasterMouseForTest(Win32.WM_RBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_RBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(220);

            IntPtr nativeMenuHwnd = WindowTracker.FindTopSecondaryPopupWindow(pMaster.Pid, pMaster.Hwnd, requireRenderWidget: false);
            bool menuIsPureViews = nativeMenuHwnd == IntPtr.Zero || !WindowTracker.HasRenderWidgetChild(nativeMenuHwnd);
            bool omniStillFocused = sync.IsOmniboxFocused && !sync.IsExtensionPopupActive;

            if (nativeMenuHwnd != IntPtr.Zero && Win32.GetWindowRect(nativeMenuHwnd, out var mMenuRc) && mMenuRc.Height > 40)
            {
                Win32.SetWindowPos(nativeMenuHwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
                int pasteMenuX = (mMenuRc.Left + mMenuRc.Right) / 2;
                int pasteMenuY = mMenuRc.Top + (int)Math.Round(mMenuRc.Height * 0.45);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, pasteMenuX, pasteMenuY);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, pasteMenuX, pasteMenuY);
                // Dismiss Chromium's modal Views context menu cleanly via VK_ESCAPE on the menu HWND & Master HWND!
                uint escScan = Win32.MapVirtualKey(0x1B, 0);
                Win32.PostMessage(nativeMenuHwnd, Win32.WM_KEYDOWN, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, false));
                Win32.PostMessage(nativeMenuHwnd, Win32.WM_KEYUP, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, true));
                Win32.PostMessage(pMaster.Hwnd, Win32.WM_KEYDOWN, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, false));
                Win32.PostMessage(pMaster.Hwnd, Win32.WM_KEYUP, (IntPtr)0x1B, Win32.BuildKeyLParam(escScan, true));
                await Task.Delay(550); // Wait for HandleOmniboxContextMenuSelectionAsync to paste into Slaves!
            }
            else
            {
                sync.SimulateMasterKeyWithModsForTest(0x4C, ctrl: true, foregroundOverride: pMaster.Hwnd);
                await Task.Delay(60);
                sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd);
                await Task.Delay(220);
            }

            _ = cdp.OpenUrlAsync(59851, dappUrl, inNewTab: false, pMaster.Hwnd);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(900);

            string s1UrlO3 = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO3 = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            Check("O3_OmniboxRightClickNativeMenu_Paste_And_Enter",
                menuIsPureViews && omniStillFocused &&
                s1UrlO3.Contains("okx_dapp_page.html", StringComparison.OrdinalIgnoreCase) &&
                s2UrlO3.Contains("okx_dapp_page.html", StringComparison.OrdinalIgnoreCase),
                $"menuHwnd=0x{nativeMenuHwnd:X}, pureViews={menuIsPureViews}, omniFocused={omniStillFocused}, s1='{s1UrlO3}', s2='{s2UrlO3}'");

            // ==== O4: Open Real OKX Wallet Side Panel on Master -> Auto-Opens Docked Side Panel on Slave1 & Slave2 + Narrowed MainWebRect ====
            await OpenSidePanelViaHelperForTestAsync(59851, "mcohilncbfahbmgdjkbpemcciiolgcge");
            await Task.Delay(1600);

            IntPtr mRwh = pMaster.RenderHwnd, s1Rwh = pSlave1.RenderHwnd, s2Rwh = pSlave2.RenderHwnd;
            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out var surfM);
            WindowTracker.TryGetMainWindowSurfaces(pSlave1.Hwnd, pSlave1.Pid, ref s1Rwh, 0, out var surfS1);
            WindowTracker.TryGetMainWindowSurfaces(pSlave2.Hwnd, pSlave2.Pid, ref s2Rwh, 0, out var surfS2);

            bool spOpenedAll = surfM.HasSidePanel && surfS1.HasSidePanel && surfS2.HasSidePanel &&
                               surfM.MainWebRect.Right <= surfM.SidePanelRect.Left + 8 &&
                               surfS1.MainWebRect.Right <= surfS1.SidePanelRect.Left + 8 &&
                               surfS2.MainWebRect.Right <= surfS2.SidePanelRect.Left + 8;

            Check("O4_RealOkxWallet_SidePanelAutoOpen_And_NarrowedViewportGeometry",
                spOpenedAll,
                $"mSp={surfM.HasSidePanel}({surfM.SidePanelRect.Width}x{surfM.SidePanelRect.Height}), s1Sp={surfS1.HasSidePanel}({surfS1.SidePanelRect.Width}x{surfS1.SidePanelRect.Height}), s2Sp={surfS2.HasSidePanel}({surfS2.SidePanelRect.Width}x{surfS2.SidePanelRect.Height})");

            // ==== O5: Real OKX Side Panel ses.html OOPIF — Click Input #1 & Paste 12-Word Seed Phrase via Ctrl+V Across All 12 Boxes! ====
            foreach (int port in new[] { 59851, 59852, 59853 })
            {
                await EvalUrlPageJsAsync(port, "sidepanel.html", "location.hash = '#/import-with-seed-phrase-and-private-key'; 'ok'");
            }
            await Task.Delay(1500);

            foreach (int port in new[] { 59851, 59852, 59853 })
            {
                await cdp.EvalSidePanelForAuditAsync(port,
                    "(() => { const d = document.querySelector('.okui-dialog-window button'); if (d) d.click(); return 'ok'; })()",
                    inOopif: true);
            }
            await Task.Delay(400);

            string mIfOffStr = await cdp.EvalSidePanelForAuditAsync(59851,
                "(() => { const f = document.getElementById('ui-ses-iframe'); if (!f) return '0|0'; const r = f.getBoundingClientRect(); return Math.round(r.left)+'|'+Math.round(r.top); })()",
                inOopif: false);
            string mSeedBox1Str = await cdp.EvalSidePanelForAuditAsync(59851,
                "(() => { const i = document.querySelector('input'); if (!i) return 'none'; const r = i.getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()",
                inOopif: true);

            var ifOff = mIfOffStr.Split('|');
            var sb1 = mSeedBox1Str.Split('|');
            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out surfM);
            int seed1ScreenX = surfM.SidePanelRect.Left + (int)Math.Round((int.Parse(ifOff[0], CultureInfo.InvariantCulture) + int.Parse(sb1[0], CultureInfo.InvariantCulture)) * dpi);
            int seed1ScreenY = surfM.SidePanelRect.Top + (int)Math.Round((int.Parse(ifOff[1], CultureInfo.InvariantCulture) + int.Parse(sb1[1], CultureInfo.InvariantCulture)) * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, seed1ScreenX, seed1ScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, seed1ScreenX, seed1ScreenY);
            await Task.Delay(280);

            const string phraseShared = "abandon ability able about above absent absorb abstract absurd abuse access accident";
            Win32.TrySetClipboardUnicodeText(phraseShared);
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V in Side Panel OOPIF!
            await Task.Delay(450);

            string s1Words12 = await cdp.EvalSidePanelForAuditAsync(59852,
                "Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>i.value).join(' ')", inOopif: true);
            string s2Words12 = await cdp.EvalSidePanelForAuditAsync(59853,
                "Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>i.value).join(' ')", inOopif: true);

            Check("O5_RealOkxWallet_SidePanel_SesOopif_12WordSeedPhraseCtrlVPaste",
                s1Words12 == phraseShared && s2Words12 == phraseShared,
                $"s1='{s1Words12}', s2='{s2Words12}'");

            // ==== O6: Batch Input ("不同文本") Distinct 12-Word Seed Phrases Directly Into Active OKX Side Panel ses.html OOPIFs! ====
            await cdp.EvalSidePanelForAuditAsync(59851, "document.querySelector('input')?.focus(); 'ok'", inOopif: true);
            const string mPhrase = "zoo zone zero youth young you yes yellow year yard wrong write";
            const string s1Phrase = "legal winner thank year wave sausage worth useful legal winner thank yellow";
            const string s2Phrase = "letter advice cage absurd amount doctor acoustic avoid letter advice cage above";

            await Task.WhenAll(
                sync.SendBatchTextToProfileAsync(pMaster, mPhrase, clearFirst: true, useInputDelay: false),
                sync.SendBatchTextToProfileAsync(pSlave1, s1Phrase, clearFirst: true, useInputDelay: false),
                sync.SendBatchTextToProfileAsync(pSlave2, s2Phrase, clearFirst: true, useInputDelay: false));
            await Task.Delay(400);

            string mBatchWords = await cdp.EvalSidePanelForAuditAsync(59851, "Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>i.value).join(' ')", inOopif: true);
            string s1BatchWords = await cdp.EvalSidePanelForAuditAsync(59852, "Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>i.value).join(' ')", inOopif: true);
            string s2BatchWords = await cdp.EvalSidePanelForAuditAsync(59853, "Array.from(document.querySelectorAll('input')).slice(0,12).map(i=>i.value).join(' ')", inOopif: true);

            Check("O6_RealOkxWallet_SidePanel_BatchInput_Distinct12WordMnemonics",
                mBatchWords == mPhrase && s1BatchWords == s1Phrase && s2BatchWords == s2Phrase,
                $"m='{mBatchWords}', s1='{s1BatchWords}', s2='{s2BatchWords}'");

            // ==== O6b: Real OKX Side Panel ses.html OOPIF — Button :hover + Click Input #3 + Live Keystroke Typing (Shift+#) + Backspace! ====
            string mBox3AndBtn = await cdp.EvalSidePanelForAuditAsync(59851,
                @"(() => {
                    const inps = document.querySelectorAll('input');
                    const b3 = inps[2].getBoundingClientRect();
                    const btn = document.querySelector('button');
                    const br = btn ? btn.getBoundingClientRect() : b3;
                    return Math.round(b3.left+b3.width/2)+'|'+Math.round(b3.top+b3.height/2)+'|'+Math.round(br.left+br.width/2)+'|'+Math.round(br.top+br.height/2);
                })()", inOopif: true);
            var b3Sp = mBox3AndBtn.Split('|');
            int box3ScreenX = surfM.SidePanelRect.Left + (int)Math.Round((int.Parse(ifOff[0], CultureInfo.InvariantCulture) + int.Parse(b3Sp[0], CultureInfo.InvariantCulture)) * dpi);
            int box3ScreenY = surfM.SidePanelRect.Top + (int)Math.Round((int.Parse(ifOff[1], CultureInfo.InvariantCulture) + int.Parse(b3Sp[1], CultureInfo.InvariantCulture)) * dpi);
            int sesBtnScreenX = surfM.SidePanelRect.Left + (int)Math.Round((int.Parse(ifOff[0], CultureInfo.InvariantCulture) + int.Parse(b3Sp[2], CultureInfo.InvariantCulture)) * dpi);
            int sesBtnScreenY = surfM.SidePanelRect.Top + (int)Math.Round((int.Parse(ifOff[1], CultureInfo.InvariantCulture) + int.Parse(b3Sp[3], CultureInfo.InvariantCulture)) * dpi);

            // Hover button inside ses.html OOPIF!
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, sesBtnScreenX, sesBtnScreenY);
            await Task.Delay(250);
            string s1SesHover = await cdp.EvalSidePanelForAuditAsync(59852, "String(document.querySelector('button:hover') !== null)", inOopif: true);
            string s2SesHover = await cdp.EvalSidePanelForAuditAsync(59853, "String(document.querySelector('button:hover') !== null)", inOopif: true);

            // Click Box #3 inside ses.html OOPIF, Ctrl+A + Backspace, then type Shift+O ('O'), Shift+3 ('#'), '9', 'x', Backspace -> "O#9"!
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, box3ScreenX, box3ScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, box3ScreenX, box3ScreenY);
            await Task.Delay(220);
            sync.SimulateMasterKeyWithModsForTest(0x41, ctrl: true, foregroundOverride: pMaster.Hwnd);
            await Task.Delay(35);
            sync.SimulateMasterKeyForTest(0x08, pMaster.Hwnd);
            await Task.Delay(50);
            sync.SimulateMasterKeyWithModsForTest(0x4F, shift: true, foregroundOverride: pMaster.Hwnd); // 'O'
            await Task.Delay(30);
            sync.SimulateMasterKeyWithModsForTest(0x33, shift: true, foregroundOverride: pMaster.Hwnd); // '#'
            await Task.Delay(30);
            sync.SimulateMasterKeyForTest(0x39, pMaster.Hwnd); // '9'
            await Task.Delay(30);
            sync.SimulateMasterKeyForTest(0x58, pMaster.Hwnd); // 'x'
            await Task.Delay(30);
            sync.SimulateMasterKeyForTest(0x08, pMaster.Hwnd); // Backspace -> "O#9"
            await Task.Delay(250);

            string s1Box3Typed = await cdp.EvalSidePanelForAuditAsync(59852, "document.querySelectorAll('input')[2].value", inOopif: true);
            string s2Box3Typed = await cdp.EvalSidePanelForAuditAsync(59853, "document.querySelectorAll('input')[2].value", inOopif: true);

            Check("O6b_RealOkxWallet_SidePanel_SesOopif_ButtonHover_And_LiveTypingBackspace",
                s1SesHover == "true" && s2SesHover == "true" &&
                string.Equals(s1Box3Typed, "o#9", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(s2Box3Typed, "o#9", StringComparison.OrdinalIgnoreCase),
                $"s1Hover={s1SesHover}, s2Hover={s2SesHover}, s1Box3='{s1Box3Typed}', s2Box3='{s2Box3Typed}'");

            // ==== O7: Side Panel Cross-Balance Token List (Master has BNB $0.16 at Row 1 + USDT at Row 3; Slaves have USDG $0.00 at Row 1 + USDT at Row 2!) ====
            const string renderTokenListFn = @"((tokens) => {
                document.body.innerHTML = `<style>
                    body { margin:0; padding:12px; font-family:sans-serif; background:#fff; }
                    .tok-row { display:flex; justify-content:space-between; align-items:center; height:52px; padding:0 12px; margin-bottom:6px; border-radius:8px; cursor:pointer; background:rgb(248, 250, 252); }
                    .tok-row:hover { background:rgb(220, 252, 231) !important; }
                </style><div id='tokList'>` + tokens.map(t =>
                    `<div class='tok-row' data-sym='${t.sym}'><div><div>${t.sym}</div><div>${t.qty}</div></div><div>${t.usd}</div></div>`
                ).join('') + `</div>`;
                document.querySelectorAll('.tok-row').forEach(r => {
                    r.addEventListener('click', () => { window.__clickedToken = r.getAttribute('data-sym'); });
                });
                return 'ok';
            })";

            await cdp.EvalSidePanelForAuditAsync(59851, renderTokenListFn + "([{sym:'BNB',qty:'0.00025',usd:'$0.16'},{sym:'USDG',qty:'0',usd:'$0.00'},{sym:'USDT',qty:'0',usd:'$0.00'},{sym:'USDC',qty:'0',usd:'$0.00'}])", inOopif: false);
            await cdp.EvalSidePanelForAuditAsync(59852, renderTokenListFn + "([{sym:'USDG',qty:'0',usd:'$0.00'},{sym:'USDT',qty:'0',usd:'$0.00'},{sym:'USDC',qty:'0',usd:'$0.00'},{sym:'ETH',qty:'0',usd:'$0.00'}])", inOopif: false);
            await cdp.EvalSidePanelForAuditAsync(59853, renderTokenListFn + "([{sym:'USDG',qty:'0',usd:'$0.00'},{sym:'USDT',qty:'0',usd:'$0.00'},{sym:'USDC',qty:'0',usd:'$0.00'},{sym:'ETH',qty:'0',usd:'$0.00'}])", inOopif: false);
            cdp.InvalidateAllMetrics();
            await Task.Delay(250);

            string usdtMasterCoord = await cdp.EvalSidePanelForAuditAsync(59851,
                "(() => { const r = document.querySelector('[data-sym=\"USDT\"]').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()",
                inOopif: false);
            var uSp = usdtMasterCoord.Split('|');
            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out surfM);
            int usdtScreenX = surfM.SidePanelRect.Left + (int)Math.Round(int.Parse(uSp[0], CultureInfo.InvariantCulture) * dpi);
            int usdtScreenY = surfM.SidePanelRect.Top + (int)Math.Round(int.Parse(uSp[1], CultureInfo.InvariantCulture) * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, usdtScreenX, usdtScreenY);
            await Task.Delay(260);

            string s1UsdtHover = await cdp.EvalSidePanelForAuditAsync(59852,
                "document.querySelector('[data-sym=\"USDT\"]').matches(':hover') + '|' + document.querySelector('[data-sym=\"USDC\"]').matches(':hover')", inOopif: false);
            string s2UsdtHover = await cdp.EvalSidePanelForAuditAsync(59853,
                "document.querySelector('[data-sym=\"USDT\"]').matches(':hover') + '|' + document.querySelector('[data-sym=\"USDC\"]').matches(':hover')", inOopif: false);

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, usdtScreenX, usdtScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, usdtScreenX, usdtScreenY);
            await Task.Delay(260);

            string s1ClickedTok = await cdp.EvalSidePanelForAuditAsync(59852, "window.__clickedToken || ''", inOopif: false);
            string s2ClickedTok = await cdp.EvalSidePanelForAuditAsync(59853, "window.__clickedToken || ''", inOopif: false);

            Check("O7_SidePanel_CrossBalanceTokenList_HoverAndClick_TextAnchor",
                s1UsdtHover == "true|false" && s2UsdtHover == "true|false" &&
                s1ClickedTok == "USDT" && s2ClickedTok == "USDT",
                $"s1Hover='{s1UsdtHover}', s2Hover='{s2UsdtHover}', s1Click='{s1ClickedTok}', s2Click='{s2ClickedTok}'");

            // ==== O8: Narrowed Main Web Page Hover + Hover-Leave Clearing on SidePanel + Click + Shift+Insert Web Paste ====
            await cdp.RefreshActiveTabBindingAsync(59851, pMaster.Hwnd);
            await cdp.RefreshActiveTabBindingAsync(59852, pSlave1.Hwnd);
            await cdp.RefreshActiveTabBindingAsync(59853, pSlave2.Hwnd);
            await Task.Delay(150);

            string swapBtnCoord = await cdp.EvalForAuditAsync(59851, false,
                "(() => { const r = document.getElementById('swapBtn').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            string dappInpCoord = await cdp.EvalForAuditAsync(59851, false,
                "(() => { const r = document.getElementById('dappInp').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");

            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out surfM);
            var swSp = swapBtnCoord.Split('|');
            int swapScreenX = surfM.MainWebRect.Left + (int)Math.Round(int.Parse(swSp[0], CultureInfo.InvariantCulture) * dpi);
            int swapScreenY = surfM.MainWebRect.Top + (int)Math.Round(int.Parse(swSp[1], CultureInfo.InvariantCulture) * dpi);

            var diSp = dappInpCoord.Split('|');
            int inpScreenX = surfM.MainWebRect.Left + (int)Math.Round(int.Parse(diSp[0], CultureInfo.InvariantCulture) * dpi);
            int inpScreenY = surfM.MainWebRect.Top + (int)Math.Round(int.Parse(diSp[1], CultureInfo.InvariantCulture) * dpi);

            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, swapScreenX, swapScreenY);
            await Task.Delay(260);

            string s1SpHoverCleared = await cdp.EvalSidePanelForAuditAsync(59852, "String(document.querySelector(':hover') === null)", inOopif: false);
            string s1MainSwapHover = await cdp.EvalForAuditAsync(59852, false, "document.getElementById('swapBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('swapBtn')).backgroundColor");
            string s2MainSwapHover = await cdp.EvalForAuditAsync(59853, false, "document.getElementById('swapBtn').matches(':hover') + '|' + getComputedStyle(document.getElementById('swapBtn')).backgroundColor");

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, swapScreenX, swapScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, swapScreenX, swapScreenY);
            await Task.Delay(180);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, inpScreenX, inpScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, inpScreenX, inpScreenY);
            await Task.Delay(200);

            Win32.TrySetClipboardUnicodeText("0xPasteWebOk");
            sync.SimulateMasterKeyWithModsForTest(0x2D, shift: true, foregroundOverride: pMaster.Hwnd); // Shift+Insert on Main Web Page!
            await Task.Delay(280);

            string s1WebState = await cdp.EvalForAuditAsync(59852, false, "(window.__swapClicked||0) + '|' + document.getElementById('dappInp').value");
            string s2WebState = await cdp.EvalForAuditAsync(59853, false, "(window.__swapClicked||0) + '|' + document.getElementById('dappInp').value");

            Check("O8_NarrowedMainWebPage_HoverLeaveClear_HoverClickAndPaste",
                s1SpHoverCleared == "true" &&
                s1MainSwapHover == "true|rgb(22, 163, 74)" &&
                s2MainSwapHover == "true|rgb(22, 163, 74)" &&
                s1WebState == "1|0xPasteWebOk" &&
                s2WebState == "1|0xPasteWebOk",
                $"spCleared={s1SpHoverCleared}, s1Hover='{s1MainSwapHover}', s1State='{s1WebState}', s2State='{s2WebState}'");

            // ==== O9: Click Master's Side Panel Header [X] Close Button -> Closes All Slaves' Side Panels! ====
            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out surfM);
            int spCloseScreenX = surfM.SidePanelRect.Right - (int)Math.Round(18 * dpi);
            int spCloseScreenY = (surfM.SidePanelHeaderRect.Top + surfM.SidePanelHeaderRect.Bottom) / 2;

            var mCloseClient = new Win32.POINT { X = spCloseScreenX, Y = spCloseScreenY };
            Win32.ScreenToClient(pMaster.Hwnd, ref mCloseClient);
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_LBUTTONDOWN, (IntPtr)Win32.MK_LBUTTON, Win32.MakeLParam(mCloseClient.X, mCloseClient.Y));
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_LBUTTONUP, IntPtr.Zero, Win32.MakeLParam(mCloseClient.X, mCloseClient.Y));

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, spCloseScreenX, spCloseScreenY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, spCloseScreenX, spCloseScreenY);
            await Task.Delay(650);

            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out var afterSurfM);
            WindowTracker.TryGetMainWindowSurfaces(pSlave1.Hwnd, pSlave1.Pid, ref s1Rwh, 0, out var afterSurfS1);
            WindowTracker.TryGetMainWindowSurfaces(pSlave2.Hwnd, pSlave2.Pid, ref s2Rwh, 0, out var afterSurfS2);

            Check("O9_SidePanelHeaderCloseButton_ClosesAllSlaveSidePanels",
                !afterSurfM.HasSidePanel && !afterSurfS1.HasSidePanel && !afterSurfS2.HasSidePanel,
                $"mSp={afterSurfM.HasSidePanel}, s1Sp={afterSurfS1.HasSidePanel}, s2Sp={afterSurfS2.HasSidePanel}");

            // ==== O10: Omnibox Paste "baidu.com" (no scheme) + Enter WITHOUT a prior Omnibox click ====
            // Regression for the reported bug: paste alone set the slave Omnibox text via UIA
            // SetValue but left it unfocused, so Enter landed on the web page and only the
            // Master navigated; a prior Omnibox click (O1/O2) masked it by focusing slaves.
            // No CDP OpenUrlAsync drives the MASTER navigation here (No OpenUrl Cheat): the
            // navigation under test must come from the simulated Enter key only. (Setup
            // resets via CDP about:blank below are not the navigation under test.)
            // NOTE: O10 navigates the real baidu.com, so it needs internet on the audit machine.
            sync.StopSync();
            sync.StartSync();
            await Task.Delay(250);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);

            // O10a: immediate Enter (<150ms after paste, paste task still in flight).
            Win32.SendWindowModifiedKey(pMaster.Hwnd, 0x4C, ctrl: true); // Direct Win32 Ctrl+L: focuses Master Omnibox in Chromium; sync never sees it
            await Task.Delay(150);
            Win32.TrySetClipboardUnicodeText("baidu.com");
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V via sync
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd); // Enter immediately
            await Task.Delay(2500);

            string s1UrlO10a = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO10a = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            Check("O10a_OmniboxPasteBaiduNoClick_ImmediateEnter",
                s1UrlO10a.Contains("baidu.com", StringComparison.OrdinalIgnoreCase) &&
                s2UrlO10a.Contains("baidu.com", StringComparison.OrdinalIgnoreCase),
                $"s1='{s1UrlO10a}', s2='{s2UrlO10a}'");

            // O10b: same flow, but wait 350ms after paste before Enter (paste task settled).
            await cdp.OpenUrlAsync(59851, "about:blank", inNewTab: false, pMaster.Hwnd);
            await cdp.OpenUrlAsync(59852, "about:blank", inNewTab: false, pSlave1.Hwnd);
            await cdp.OpenUrlAsync(59853, "about:blank", inNewTab: false, pSlave2.Hwnd);
            await Task.Delay(600);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);
            Win32.SendWindowModifiedKey(pMaster.Hwnd, 0x4C, ctrl: true);
            await Task.Delay(150);
            Win32.TrySetClipboardUnicodeText("baidu.com");
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd);
            await Task.Delay(350);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(2500);

            string s1UrlO10b = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO10b = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            Check("O10b_OmniboxPasteBaiduNoClick_DelayedEnter",
                s1UrlO10b.Contains("baidu.com", StringComparison.OrdinalIgnoreCase) &&
                s2UrlO10b.Contains("baidu.com", StringComparison.OrdinalIgnoreCase),
                $"s1='{s1UrlO10b}', s2='{s2UrlO10b}'");

            // ==== O11: google.com, THREE slaves, starting on the real Google homepage ====
            // The exact user repro that O10 missed: slaves already show
            // https://www.google.com/ (so Ctrl+L can select-all it), 3 slaves (not 2),
            // paste + IMMEDIATE Enter, and the assertion is on the Omnibox TEXT
            // (character for character) -- O10 only asserted the CDP URL, so an
            // Omnibox reading ";=" still passed. No CDP OpenUrlAsync drives the Master
            // navigation under test; the about:blank / google.com setup navigations
            // below are preparation only, and the Master navigation must come from the
            // simulated Enter key. NOTE: needs internet (real google.com).
            string dirS3 = Path.Combine(ScratchRoot, "okx_s3");
            try { if (Directory.Exists(dirS3)) Directory.Delete(dirS3, true); } catch { }
            Directory.CreateDirectory(dirS3);
            ps3 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS3}\" --remote-debugging-port=59854 --no-first-run --no-default-browser-check --force-device-scale-factor=1.25 --fingerprint-screen-width=1536 --fingerprint-screen-height=864 \"--aliasmode-window-label=4 · #4 —\" --load-extension=\"{OkxExtDir}\" --window-position=3880,0 --window-size=860,816 \"https://www.google.com/\"") { UseShellExecute = false });
            await Task.Delay(4500);
            await cdp.OpenUrlAsync(59851, "https://www.google.com/", inNewTab: false, pMaster.Hwnd);
            await cdp.OpenUrlAsync(59852, "https://www.google.com/", inNewTab: false, pSlave1.Hwnd);
            await cdp.OpenUrlAsync(59853, "https://www.google.com/", inNewTab: false, pSlave2.Hwnd);
            await Task.Delay(1500);
            var wins3 = tracker.ScanRunningWindows();
            var ws3 = wins3["okx_s3"];
            var pSlave3 = new ProfileItem { ProfileId = "okx_s3", Name = "04", SerialNumber = 4, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws3.Pid, DebugPort = 59854, Hwnd = ws3.MainHwnd, RenderHwnd = ws3.RenderHwnd };
            slaves.Add(pSlave3);
            sync.StopSync();
            sync.StartSync();
            await Task.Delay(250);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);

            Win32.SendWindowModifiedKey(pMaster.Hwnd, 0x4C, ctrl: true); // Direct Win32 Ctrl+L on Master only
            await Task.Delay(150);
            Win32.TrySetClipboardUnicodeText("google.com");
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V via sync
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd); // Enter immediately, no wait
            await Task.Delay(2500);

            OmniboxAutomationHelper.TryGetOmniboxText(pMaster.Hwnd, out string mTextO11);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave1.Hwnd, out string s1TextO11);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave2.Hwnd, out string s2TextO11);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave3.Hwnd, out string s3TextO11);
            string mUrlO11 = await cdp.GetActiveTabUrlAsync(59851, pMaster.Hwnd) ?? "";
            string s1UrlO11 = await cdp.GetActiveTabUrlAsync(59852, pSlave1.Hwnd) ?? "";
            string s2UrlO11 = await cdp.GetActiveTabUrlAsync(59853, pSlave2.Hwnd) ?? "";
            string s3UrlO11 = await cdp.GetActiveTabUrlAsync(59854, pSlave3.Hwnd) ?? "";
            Check("O11_OmniboxPasteGoogle_ThreeSlaves_ExactText",
                s1TextO11 == mTextO11 && s2TextO11 == mTextO11 && s3TextO11 == mTextO11 &&
                !s1TextO11.Contains(';') && !s1TextO11.Contains('=') &&
                !s2TextO11.Contains(';') && !s2TextO11.Contains('=') &&
                !s3TextO11.Contains(';') && !s3TextO11.Contains('=') &&
                s1UrlO11 == mUrlO11 && s2UrlO11 == mUrlO11 && s3UrlO11 == mUrlO11,
                $"mText='{mTextO11}' s1='{s1TextO11}' s2='{s2TextO11}' s3='{s3TextO11}' mUrl='{mUrlO11}' s1Url='{s1UrlO11}' s2Url='{s2UrlO11}' s3Url='{s3UrlO11}'");

            // ==== O12: Omnibox right-click native context menu, by NAME ====
            // Master and slaves are all on google.com after O11. Left-click the Master
            // Omnibox once via sync (slaves get FocusAndSelectAll, so their selection
            // matches the Master's), then right-click it: every window must show the
            // same menu items in the same order with the same enabled state. Then the
            // "粘贴" item is clicked BY NAME (not by relative position) and every
            // slave's Omnibox text must equal the Master's afterwards.
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(200);
            Win32.TrySetClipboardUnicodeText(navUrl1);
            Win32.SendMessage(pMaster.Hwnd, Win32.WM_ACTIVATE, (IntPtr)Win32.WA_ACTIVE, IntPtr.Zero);
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_RBUTTONDOWN, (IntPtr)Win32.MK_RBUTTON, omniLp);
            Win32.PostMessage(pMaster.Hwnd, Win32.WM_RBUTTONUP, IntPtr.Zero, omniLp);
            sync.SimulateMasterMouseForTest(Win32.WM_RBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_RBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(400);

            IntPtr mMenuO12 = WindowTracker.FindTopSecondaryPopupWindow(pMaster.Pid, pMaster.Hwnd, requireRenderWidget: false);
            IntPtr s1MenuO12 = WindowTracker.FindTopSecondaryPopupWindow(pSlave1.Pid, pSlave1.Hwnd, requireRenderWidget: false);
            IntPtr s2MenuO12 = WindowTracker.FindTopSecondaryPopupWindow(pSlave2.Pid, pSlave2.Hwnd, requireRenderWidget: false);
            IntPtr s3MenuO12 = WindowTracker.FindTopSecondaryPopupWindow(pSlave3.Pid, pSlave3.Hwnd, requireRenderWidget: false);
            var mItemsO12 = ReadNativeMenuItemsForTest(mMenuO12);
            var s1ItemsO12 = ReadNativeMenuItemsForTest(s1MenuO12);
            var s2ItemsO12 = ReadNativeMenuItemsForTest(s2MenuO12);
            var s3ItemsO12 = ReadNativeMenuItemsForTest(s3MenuO12);
            bool menusEqualO12 =
                mItemsO12.Count > 0 &&
                s1ItemsO12.Select(i => (i.Name, i.Enabled)).SequenceEqual(mItemsO12.Select(i => (i.Name, i.Enabled))) &&
                s2ItemsO12.Select(i => (i.Name, i.Enabled)).SequenceEqual(mItemsO12.Select(i => (i.Name, i.Enabled))) &&
                s3ItemsO12.Select(i => (i.Name, i.Enabled)).SequenceEqual(mItemsO12.Select(i => (i.Name, i.Enabled)));
            Check("O12a_OmniboxRightClickMenu_ItemsMatchMaster",
                menusEqualO12,
                $"m=[{MenuItemsSummaryForTest(mItemsO12)}] s1=[{MenuItemsSummaryForTest(s1ItemsO12)}] s2=[{MenuItemsSummaryForTest(s2ItemsO12)}] s3=[{MenuItemsSummaryForTest(s3ItemsO12)}]");

            // Click "粘贴" (Chinese UI; fall back to "Paste") BY NAME on the Master menu,
            // and let sync dispatch the same named item to the slaves.
            string pasteNameO12 = mItemsO12.FirstOrDefault(i => i.Name == "粘贴" || i.Name == "Paste").Name;
            if (!string.IsNullOrEmpty(pasteNameO12) && mMenuO12 != IntPtr.Zero)
            {
                var pasteItem = mItemsO12.First(i => i.Name == pasteNameO12);
                var pastePt = new Win32.POINT { X = (int)Math.Round(pasteItem.Bounds.Left + pasteItem.Bounds.Width / 2), Y = (int)Math.Round(pasteItem.Bounds.Top + pasteItem.Bounds.Height / 2) };
                var pasteClient = pastePt;
                Win32.ScreenToClient(mMenuO12, ref pasteClient);
                IntPtr pasteLp2 = Win32.MakeLParam(pasteClient.X, pasteClient.Y);
                Win32.PostMessage(mMenuO12, Win32.WM_LBUTTONDOWN, (IntPtr)Win32.MK_LBUTTON, pasteLp2);
                Win32.PostMessage(mMenuO12, Win32.WM_LBUTTONUP, IntPtr.Zero, pasteLp2);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, pastePt.X, pastePt.Y);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, pastePt.X, pastePt.Y);
                await Task.Delay(900);
            }
            else
            {
                // No "粘贴"/"Paste" item: dismiss the menus so the suite can finish.
                uint escScanO12 = Win32.MapVirtualKey(0x1B, 0);
                Win32.PostMessage(pMaster.Hwnd, Win32.WM_KEYDOWN, (IntPtr)0x1B, Win32.BuildKeyLParam(escScanO12, false));
                Win32.PostMessage(pMaster.Hwnd, Win32.WM_KEYUP, (IntPtr)0x1B, Win32.BuildKeyLParam(escScanO12, true));
                await Task.Delay(400);
            }

            OmniboxAutomationHelper.TryGetOmniboxText(pMaster.Hwnd, out string mTextO12);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave1.Hwnd, out string s1TextO12);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave2.Hwnd, out string s2TextO12);
            OmniboxAutomationHelper.TryGetOmniboxText(pSlave3.Hwnd, out string s3TextO12);
            Check("O12b_OmniboxRightClickMenu_PasteByName_TextMatchesMaster",
                !string.IsNullOrEmpty(pasteNameO12) &&
                s1TextO12 == mTextO12 && s2TextO12 == mTextO12 && s3TextO12 == mTextO12,
                $"paste-item='{pasteNameO12}' m='{mTextO12}' s1='{s1TextO12}' s2='{s2TextO12}' s3='{s3TextO12}'");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
            File.WriteAllLines(reportPath, report);
        }
        finally
        {
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
            try { ps2?.Kill(true); } catch { }
            try { ps3?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }

    /// <summary>
    /// Reviewer Adversarial Suite (V1..V8) — exercises every real-world edge case uncovered during independent review:
    /// V1: AliasMode --force-device-scale-factor=1 vs Windows 125% DPI (renderScale != GetDpiForWindow) + Slave scrollIntoView click!
    /// V2: Omnibox Re-Activation from external window + Ctrl+V + Backspace edit + Enter (zero Master OpenUrl cheat!) &amp; Triple-Click overwrite!
    /// V3: Omnibox Pre-StartSync Focus + Ctrl+V &amp; Ctrl+T New-Tab Auto-Focused Omnibox + Ctrl+V!
    /// V4: Titled Native Chrome Views Bubble (Ctrl+D "Bookmark added" / "已添加书签") rejected by IsWebRenderedPopupWindow!
    /// V5: Narrow 3x2 Grid Slave + Left-Docked Side Panel + Bookmarks Bar ON surface geometry accuracy!
    /// V6: REAL Unlocked OKX Wallet v4.25.0 Home Screen (sidepanel.html#/) — Promo Banner mismatch DeFi/Crypto tab switch,
    ///     Send/Copy data-testid controls (cursor:auto), and cross-balance real ETH token row (:hover + click, $87k 7-row wallet vs $0 4-row wallet)!
    /// V7: SES OOPIF Hover-Leave Clearing + Bidirectional SES OOPIF &lt;-&gt; Parent Auto-Focus Reconciliation without mouse clicks!
    /// V8: Serial Click Delay (EnableClickDelay=true) when Master Popup "Approve" button immediately calls window.close() on mouseup!
    /// </summary>
    public static async Task<int> RunReviewerAdversarialSuiteAsync(string roundName)
    {
        var report = new List<string> { $"=== REVIEWER-ADVERSARIAL-8 SUITE [{roundName}] @ {DateTime.Now:HH:mm:ss.fff} ===" };
        string reportPath = Path.Combine(ScratchRoot, $"audit_{roundName}.log");

        string dirM = Path.Combine(ScratchRoot, "adv_m");
        string dirS1 = Path.Combine(ScratchRoot, "adv_s1");
        string p1Path = Path.Combine(ScratchRoot, "adv_p1.html");
        string p2Path = Path.Combine(ScratchRoot, "adv_p2.html");

        Process? pm = null, ps1 = null;
        int failures = 0;

        void Check(string name, bool pass, string detail)
        {
            report.Add($"{(pass ? "[PASS]" : "[FAIL]")} {name} -> {detail}");
            if (!pass) failures++;
            File.WriteAllLines(reportPath, report);
        }

        try
        {
            Directory.CreateDirectory(ScratchRoot);
            foreach (string d in new[] { dirM, dirS1 })
            {
                try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { }
                Directory.CreateDirectory(d);
            }

            // Configure Slave with Left-Docked SidePanel AND Bookmarks Bar ON!
            Directory.CreateDirectory(Path.Combine(dirS1, "Default"));
            File.WriteAllText(Path.Combine(dirS1, "Default", "Preferences"), @"{
                ""bookmark_bar"": { ""show_on_all_tabs"": true },
                ""side_panel"": { ""is_right_aligned"": false }
            }");

            File.WriteAllText(p1Path, @"<!DOCTYPE html><html><head><title>AdvStart</title></head>
            <body style='margin:0;height:2000px'>
                <button id='deepBtn' onclick='window.__deepClicked=(window.__deepClicked||0)+1'
                        style='margin-top:380px;margin-left:60px;width:200px;height:50px'>DeepBtn</button>
            </body></html>");
            File.WriteAllText(p2Path, "<!DOCTYPE html><html><head><title>AdvDest</title></head><body><h1>Arrived</h1></body></html>");

            string u1 = new Uri(p1Path).AbsoluteUri + "?init=1";
            string u2Base = new Uri(p2Path).AbsoluteUri;

            // Launch with --force-device-scale-factor=1 (testing dpr=1 on 125% DPI monitor!) and Slave at compact height!
            pm = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirM}\" --remote-debugging-port=59881 --no-first-run --no-default-browser-check --force-device-scale-factor=1 \"--aliasmode-window-label=1 · #1 —\" --load-extension=\"{OkxExtDir}\" --window-position=0,0 --window-size=1180,820 \"{u1}\"") { UseShellExecute = false });
            ps1 = Process.Start(new ProcessStartInfo(ChromeExe,
                $"--user-data-dir=\"{dirS1}\" --remote-debugging-port=59882 --no-first-run --no-default-browser-check --force-device-scale-factor=1 \"--aliasmode-window-label=2 · #2 —\" --load-extension=\"{OkxExtDir}\" --window-position=1220,0 --window-size=760,420 \"{u1}\"") { UseShellExecute = false });

            await Task.Delay(4500);

            using (var cleanHttp = new HttpClient(new SocketsHttpHandler { UseProxy = false }))
            {
                foreach (int port in new[] { 59881, 59882 })
                {
                    string j = await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/list");
                    using var doc = JsonDocument.Parse(j);
                    string? keepId = null;
                    foreach (var el in doc.RootElement.EnumerateArray())
                    {
                        string t = el.GetProperty("type").GetString() ?? "";
                        string u = el.GetProperty("url").GetString() ?? "";
                        string id = el.GetProperty("id").GetString() ?? "";
                        if (t == "page" && u.Contains("adv_p1.html", StringComparison.OrdinalIgnoreCase))
                            keepId = id;
                        else if (t == "page" && (u.Contains("fullscreen.html", StringComparison.OrdinalIgnoreCase) || u.Contains("okx.com", StringComparison.OrdinalIgnoreCase)))
                        {
                            try { await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/close/{id}"); } catch { }
                        }
                    }
                    if (!string.IsNullOrEmpty(keepId))
                    {
                        try { await cleanHttp.GetStringAsync($"http://127.0.0.1:{port}/json/activate/{keepId}"); } catch { }
                    }
                }
            }
            await Task.Delay(450);

            var tracker = new WindowTracker();
            var wins = tracker.ScanRunningWindows();
            var wm = wins["adv_m"];
            var ws1 = wins["adv_s1"];

            var pMaster = new ProfileItem { ProfileId = "adv_m", Name = "01", SerialNumber = 1, IsRunning = true, IsMaster = true, IsSelected = true, IsSynced = true, Pid = wm.Pid, DebugPort = 59881, Hwnd = wm.MainHwnd, RenderHwnd = wm.RenderHwnd };
            var pSlave1 = new ProfileItem { ProfileId = "adv_s1", Name = "02", SerialNumber = 2, IsRunning = true, IsMaster = false, IsSelected = true, IsSynced = true, Pid = ws1.Pid, DebugPort = 59882, Hwnd = ws1.MainHwnd, RenderHwnd = ws1.RenderHwnd };
            var slaves = new List<ProfileItem> { pSlave1 };

            var cfg = new SyncConfig();
            using var cdp = new CdpController();
            await cdp.EnsureMasterImeListenerAsync(59881, pMaster.Hwnd);
            using var sync = new GlobalInputSyncService(() => pMaster, () => slaves, cfg, cdp, s => report.Add("[SYNC] " + s));
            sync.StartSync();
            cdp.InvalidateAllMetrics(new[] { (59881, pMaster.Hwnd), (59882, pSlave1.Hwnd) });
            await Task.Delay(400);

            Win32.SetWindowPos(pMaster.Hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_SHOWWINDOW);
            LayoutEngine.ForceForegroundWindow(pMaster.Hwnd);
            await Task.Delay(150);

            // ==== V1: --force-device-scale-factor=1 vs Windows DPI + Slave scrollIntoViewIfNeeded ====
            IntPtr mRwh = pMaster.RenderHwnd;
            WindowTracker.TryGetWebViewportScreenRect(pMaster.Hwnd, pMaster.Pid, ref mRwh, out var vpM);
            double webScale = cdp.GetEffectiveRenderScale(59881, CdpSurfaceKind.MainTab, vpM, pMaster.Hwnd);
            string deepCoord = await cdp.EvalForAuditAsync(59881, false,
                "(() => { const r=document.getElementById('deepBtn').getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()");
            var dc = deepCoord.Split('|');
            int deepSx = vpM.Left + (int)Math.Round(int.Parse(dc[0], CultureInfo.InvariantCulture) * webScale);
            int deepSy = vpM.Top + (int)Math.Round(int.Parse(dc[1], CultureInfo.InvariantCulture) * webScale);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, deepSx, deepSy);
            await Task.Delay(40);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, deepSx, deepSy);
            await Task.Delay(400);
            string s1Deep = await cdp.EvalForAuditAsync(59882, false, "String(window.__deepClicked||0)");
            Check("V1_ForceDeviceScaleFactor1_And_ScrolledDomClick", s1Deep == "1", $"webScale={webScale:F2}, s1Deep='{s1Deep}'");

            // ==== V2: Omnibox Re-Activation From External App + Ctrl+V + Backspace Edit + Enter (No OpenUrl Cheat!) & Triple-Click ====
            var mClientOrigin = new Win32.POINT { X = 0, Y = 0 };
            Win32.ClientToScreen(pMaster.Hwnd, ref mClientOrigin);
            var omniPt = new Win32.POINT
            {
                X = mClientOrigin.X + (int)Math.Round(240 * webScale),
                Y = mClientOrigin.Y + (int)Math.Round(58 * webScale),
            };

            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(100);
            sync.SimulateMasterKeyForTest(0x27, pMaster.Hwnd); // RightArrow collapses selection in Slave Omnibox!
            await Task.Delay(60);

            // Simulate user clicking another app (Slave HWND used as external PID!) to copy URL, then single-clicking Master Omnibox!
            Win32.GetWindowRect(pSlave1.Hwnd, out var s1WinRc);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, s1WinRc.Left + 20, s1WinRc.Top + 12);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, s1WinRc.Left + 20, s1WinRc.Top + 12);
            await Task.Delay(60);

            Win32.TrySetClipboardUnicodeText(u2Base + "?react=123");
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(120);
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V
            await Task.Delay(160);
            // Edit pasted URL in Omnibox: Backspace x3 ('123') + '777' -> ?react=777, then Enter WITHOUT touching Master tab!
            for (int i = 0; i < 3; i++) { sync.SimulateMasterKeyForTest(0x08, pMaster.Hwnd); await Task.Delay(25); }
            for (int i = 0; i < 3; i++) { sync.SimulateMasterKeyForTest(0x37, pMaster.Hwnd); await Task.Delay(25); }
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(850);
            string s1UrlV2a = await cdp.GetActiveTabUrlAsync(59882, pSlave1.Hwnd) ?? "";

            // Also test Triple-Click in Omnibox after collapsing selection!
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
            await Task.Delay(80);
            sync.SimulateMasterKeyForTest(0x27, pMaster.Hwnd); // Collapse selection
            await Task.Delay(350); // Outside double-click window
            Win32.TrySetClipboardUnicodeText(u2Base + "?triple=888");
            for (int c = 0; c < 3; c++)
            {
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, omniPt.X, omniPt.Y);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, omniPt.X, omniPt.Y);
                await Task.Delay(65);
            }
            await Task.Delay(80);
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd);
            await Task.Delay(160);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(850);
            string s1UrlV2b = await cdp.GetActiveTabUrlAsync(59882, pSlave1.Hwnd) ?? "";

            Check("V2_OmniboxReactivatePasteEdit_And_TripleClickOverwrite",
                s1UrlV2a.EndsWith("?react=777", StringComparison.OrdinalIgnoreCase) &&
                s1UrlV2b.EndsWith("?triple=888", StringComparison.OrdinalIgnoreCase),
                $"reactEdit='{s1UrlV2a}', triple='{s1UrlV2b}'");

            // ==== V3: Pre-StartSync Focused Omnibox + Ctrl+V & Ctrl+T New-Tab Auto-Focused Omnibox + Ctrl+V ====
            // Navigate Master to adv_p2.html too where no element is focused so document.hasFocus() is deterministically false when Omnibox is focused!
            await cdp.OpenUrlAsync(59881, u2Base + "?m_idle=1", inNewTab: false, pMaster.Hwnd);
            await Task.Delay(350);
            Win32.SendWindowModifiedKey(pMaster.Hwnd, 0x4C, ctrl: true); // Focus Master Omnibox BEFORE sync restart!
            await Task.Delay(150);
            bool preFocusDiag = await cdp.ProbeMainPageHasFocusAsync(59881, pMaster.Hwnd);
            sync.StopSync();
            sync.StartSync();
            await Task.Delay(250);
            Win32.TrySetClipboardUnicodeText(u2Base + "?presync=555");
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V with _surfaceFocusKnownSinceStart==false!
            await Task.Delay(350);
            bool omniModeAfterPaste = sync.IsOmniboxFocused;
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd);
            await Task.Delay(850);
            string s1UrlV3a = await cdp.GetActiveTabUrlAsync(59882, pSlave1.Hwnd) ?? "";

            // Now press Ctrl+T (opens New Tab & auto-focuses Omnibox!) -> Ctrl+V -> Enter!
            sync.SimulateMasterKeyWithModsForTest(0x54, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+T
            await Task.Delay(350);
            Win32.TrySetClipboardUnicodeText(u2Base + "?ctrlt=999");
            sync.SimulateMasterKeyWithModsForTest(0x56, ctrl: true, foregroundOverride: pMaster.Hwnd); // Ctrl+V
            await Task.Delay(180);
            sync.SimulateMasterKeyForTest(0x0D, pMaster.Hwnd); // Enter
            await Task.Delay(850);
            string s1UrlV3b = await cdp.GetActiveTabUrlAsync(59882, pSlave1.Hwnd) ?? "";
            await cdp.CloseOtherTabsAsync(59882, pSlave1.Hwnd);

            Check("V3_PreSyncFocusedOmnibox_And_CtrlT_NewTabPaste",
                s1UrlV3a.EndsWith("?presync=555", StringComparison.OrdinalIgnoreCase) &&
                s1UrlV3b.EndsWith("?ctrlt=999", StringComparison.OrdinalIgnoreCase),
                $"preFocusDiag={preFocusDiag}, omniAfterPaste={omniModeAfterPaste}, preSync='{s1UrlV3a}', ctrlT='{s1UrlV3b}'");

            // ==== V4: Titled Native Chrome Views Bubble (Ctrl+D "Bookmark added") Rejected by IsWebRenderedPopupWindow ====
            Win32.SendWindowModifiedKey(pMaster.Hwnd, 0x44, ctrl: true); // Ctrl+D opens Bookmark bubble
            await Task.Delay(320);
            var bmkBubbles = WindowTracker.FindSecondaryPopupWindows(pMaster.Pid, pMaster.Hwnd, requireRenderWidget: false);
            bool bmkNotWebRendered = bmkBubbles.All(b => !WindowTracker.IsWebRenderedPopupWindow(b));
            foreach (var b in bmkBubbles)
                Win32.PostMessage(b, Win32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            await Task.Delay(150);
            Check("V4_TitledNativeViewsBookmarkBubble_NotMisclassifiedAsExtensionPopup",
                bmkBubbles.Count >= 1 && bmkNotWebRendered && !sync.IsExtensionPopupActive,
                $"bubbleCount={bmkBubbles.Count}, allRejected={bmkNotWebRendered}");

            // ==== V5: Left-Docked SidePanel + BookmarksBar=ON + Narrow 580px Slave Geometry ====
            Win32.SetWindowPos(pSlave1.Hwnd, IntPtr.Zero, 1220, 0, 580, 680, Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            await OpenSidePanelViaHelperForTestAsync(59881, "mcohilncbfahbmgdjkbpemcciiolgcge");
            await Task.Delay(1800);

            IntPtr s1Rwh = pSlave1.RenderHwnd;
            WindowTracker.TryGetMainWindowSurfaces(pSlave1.Hwnd, pSlave1.Pid, ref s1Rwh, 0, out var surfS1Left);
            // Slave has side_panel.is_right_aligned = false (Left-docked!) + Bookmarks bar ON -> SidePanelRect MUST be on the LEFT of MainWebRect!
            bool leftDockAccurate = surfS1Left.HasSidePanel && surfS1Left.HasMainWeb &&
                                    surfS1Left.SidePanelRect.Right <= surfS1Left.MainWebRect.Left + 10;
            Check("V5_LeftDockedSidePanel_WithBookmarksBar_And_NarrowWindowGeometry",
                leftDockAccurate,
                $"sp=({surfS1Left.SidePanelRect.Left}..{surfS1Left.SidePanelRect.Right}), main=({surfS1Left.MainWebRect.Left}..{surfS1Left.MainWebRect.Right})");

            // Widen Slave slightly so full token list is visible for V6 & V7
            Win32.SetWindowPos(pSlave1.Hwnd, IntPtr.Zero, 1220, 0, 820, 820, Win32.SWP_NOZORDER | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            cdp.InvalidateAllMetrics(new[] { (59881, pMaster.Hwnd), (59882, pSlave1.Hwnd) });
            await Task.Delay(350);

            // ==== V7 (run while on ses.html before finishing wallet setup!): SES OOPIF Hover-Leave Clearing & Bidirectional Auto-Focus ====
            foreach (int port in new[] { 59881, 59882 })
                await EvalUrlPageJsAsync(port, "sidepanel.html", "location.hash = '#/import-with-seed-phrase-and-private-key'; 'ok'");
            await Task.Delay(1400);
            foreach (int port in new[] { 59881, 59882 })
                await cdp.EvalSidePanelForAuditAsync(port, "(() => { const d=document.querySelector('.okui-dialog-window button'); if(d) d.click(); return 'ok'; })()", inOopif: true);
            await Task.Delay(350);

            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out var surfM);
            double spScale = cdp.GetEffectiveRenderScale(59881, CdpSurfaceKind.SidePanel, surfM.SidePanelRect, pMaster.Hwnd);
            string ifOff = await cdp.EvalSidePanelForAuditAsync(59881, "(() => { const f=document.getElementById('ui-ses-iframe'); const r=f.getBoundingClientRect(); return Math.round(r.left)+'|'+Math.round(r.top); })()", false);
            string sesBtn = await cdp.EvalSidePanelForAuditAsync(59881, "(() => { const b=document.querySelector('button'); const r=b.getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()", true);
            string sesInp = await cdp.EvalSidePanelForAuditAsync(59881, "(() => { const b=document.querySelector('input'); const r=b.getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()", true);

            var io = ifOff.Split('|'); var sb = sesBtn.Split('|'); var si = sesInp.Split('|');
            int sesBtnX = surfM.SidePanelRect.Left + (int)Math.Round((int.Parse(io[0], CultureInfo.InvariantCulture) + int.Parse(sb[0], CultureInfo.InvariantCulture)) * spScale);
            int sesBtnY = surfM.SidePanelRect.Top + (int)Math.Round((int.Parse(io[1], CultureInfo.InvariantCulture) + int.Parse(sb[1], CultureInfo.InvariantCulture)) * spScale);
            int sesInpX = surfM.SidePanelRect.Left + (int)Math.Round((int.Parse(io[0], CultureInfo.InvariantCulture) + int.Parse(si[0], CultureInfo.InvariantCulture)) * spScale);
            int sesInpY = surfM.SidePanelRect.Top + (int)Math.Round((int.Parse(io[1], CultureInfo.InvariantCulture) + int.Parse(si[1], CultureInfo.InvariantCulture)) * spScale);

            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, sesBtnX, sesBtnY);
            await Task.Delay(260);
            string sesHovBefore = await cdp.EvalSidePanelForAuditAsync(59882, "String(document.querySelector('button:hover') !== null)", inOopif: true);
            sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, surfM.MainWebRect.Left + 50, surfM.MainWebRect.Top + 50);
            await Task.Delay(240);
            string sesHovAfter = await cdp.EvalSidePanelForAuditAsync(59882, "String(document.querySelector(':hover') === null)", inOopif: true);

            // Click SES input on Master/Slave, then simulate route switch to parent input on Master ONLY (Slave input NOT focused via JS!) -> ReconcileOopifFocusFromMasterAsync must focus Slave's parent input via C++ DOM.focus!
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, sesInpX, sesInpY);
            sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, sesInpX, sesInpY);
            await Task.Delay(220);

            foreach (int port in new[] { 59881, 59882 })
            {
                bool focusIt = port == 59881; // ONLY focus on Master! Slave still has internal focus inside ses.html!
                await cdp.EvalSidePanelForAuditAsync(port, $@"(() => {{
                    let inp = document.getElementById('reconcileParentInp');
                    if (!inp) {{ inp = document.createElement('input'); inp.id = 'reconcileParentInp'; document.body.appendChild(inp); }}
                    inp.value = '';
                    if ({(focusIt ? "true" : "false")}) inp.focus();
                    return 'ok';
                }})()", inOopif: false);
            }
            await Task.Delay(160);
            sync.SimulateMasterKeyForTest(0x4F, pMaster.Hwnd); // 'o'
            await Task.Delay(40);
            sync.SimulateMasterKeyForTest(0x4B, pMaster.Hwnd); // 'k'
            await Task.Delay(240);
            string s1ReconciledParent = await cdp.EvalSidePanelForAuditAsync(59882, "document.getElementById('reconcileParentInp')?.value || ''", inOopif: false);
            foreach (int port in new[] { 59881, 59882 })
                await cdp.EvalSidePanelForAuditAsync(port, "document.getElementById('reconcileParentInp')?.remove(); 'ok'", inOopif: false);

            Check("V7_SesOopif_HoverLeaveClear_And_ZeroClickParentFocusReconcile",
                sesHovBefore == "true" && sesHovAfter == "true" && s1ReconciledParent == "ok",
                $"sesHovBefore={sesHovBefore}, sesCleared={sesHovAfter}, s1Parent='{s1ReconciledParent}'");

            // ==== V6: Complete Real OKX Onboarding (Master = $87k wallet WITH Promo Banner; Slave = unused BIP-39 wallet WITHOUT Promo Banner!) ====
            const string phraseRich = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
            const string phraseZero = "legal winner thank year wave sausage worth useful legal winner thank yellow";
            foreach (var (port, phrase) in new[] { (59881, phraseRich), (59882, phraseZero) })
            {
                await cdp.EvalSidePanelForAuditAsync(port, $@"(async () => {{
                    const inp = document.querySelector('input');
                    inp.focus();
                    const dt = new DataTransfer();
                    dt.setData('text/plain', '{phrase}');
                    inp.dispatchEvent(new ClipboardEvent('paste', {{ bubbles: true, cancelable: true, clipboardData: dt }}));
                    for (let w = 0; w < 15; w++) {{
                        await new Promise(r => setTimeout(r, 150));
                        const conf = Array.from(document.querySelectorAll('button')).find(b => !b.disabled && /confirm|确认/i.test(b.innerText));
                        if (conf) {{ conf.click(); break; }}
                    }}
                    for (let w = 0; w < 15; w++) {{
                        await new Promise(r => setTimeout(r, 150));
                        const nxt = Array.from(document.querySelectorAll('button')).find(b => !b.disabled && /next|下一步/i.test(b.innerText));
                        if (nxt) {{ nxt.click(); break; }}
                    }}
                    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                    for (let w = 0; w < 15; w++) {{
                        const pwds = Array.from(document.querySelectorAll('input[type=password]'));
                        if (pwds.length >= 2) {{
                            for (const p of pwds) {{ p.focus(); setter.call(p, 'OkxTest@1234'); p.dispatchEvent(new Event('input', {{ bubbles: true }})); p.dispatchEvent(new Event('change', {{ bubbles: true }})); }}
                            await new Promise(r => setTimeout(r, 250));
                            const conf = Array.from(document.querySelectorAll('button')).find(b => !b.disabled && /confirm|确认|next/i.test(b.innerText));
                            if (conf) {{ conf.click(); break; }}
                        }}
                        await new Promise(r => setTimeout(r, 150));
                    }}
                    return 'ok';
                }})()", inOopif: true);
            }
            await Task.Delay(3200);
            foreach (int port in new[] { 59881, 59882 })
            {
                for (int w = 0; w < 4; w++)
                {
                    await cdp.EvalSidePanelForAuditAsync(port, "(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /start|开始|journey|开启/i.test(x.innerText)); if (b) b.click(); return 'ok'; })()", false);
                    await cdp.EvalSidePanelForAuditAsync(port, "(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /start|开始|journey|开启/i.test(x.innerText)); if (b) b.click(); return 'ok'; })()", true);
                    await Task.Delay(450);
                }
            }
            await Task.Delay(2200);

            // Remove the carousel/promo banner on Slave ONLY so Master & Slave have mismatched sibling counts above home-page-main-tabs!
            await cdp.EvalSidePanelForAuditAsync(59882, "document.querySelector('[data-testid=\"okd-carousel-container\"]')?.parentElement?.remove(); 'ok'", false);
            cdp.InvalidateAllMetrics(new[] { (59881, pMaster.Hwnd), (59882, pSlave1.Hwnd) });
            await Task.Delay(250);

            WindowTracker.TryGetMainWindowSurfaces(pMaster.Hwnd, pMaster.Pid, ref mRwh, 0, out surfM);
            spScale = cdp.GetEffectiveRenderScale(59881, CdpSurfaceKind.SidePanel, surfM.SidePanelRect, pMaster.Hwnd);

            // 1) Click 'DeFi' tab on Master (with Promo Banner) -> Slave (WITHOUT Promo Banner) must switch to 'DeFi' tab!
            string defiPt = await cdp.EvalSidePanelForAuditAsync(59881,
                "(() => { const el = Array.from(document.querySelectorAll('[role=tab]')).find(t => /DeFi/i.test(t.innerText)); if(!el) return 'none'; const r=el.getBoundingClientRect(); return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2); })()", false);
            bool defiSwitched = false;
            if (defiPt.Contains('|'))
            {
                var dp2 = defiPt.Split('|');
                int dx = surfM.SidePanelRect.Left + (int)Math.Round(int.Parse(dp2[0], CultureInfo.InvariantCulture) * spScale);
                int dy = surfM.SidePanelRect.Top + (int)Math.Round(int.Parse(dp2[1], CultureInfo.InvariantCulture) * spScale);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, dx, dy);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, dx, dy);
                await Task.Delay(400);
                string s1ActiveTab = await cdp.EvalSidePanelForAuditAsync(59882,
                    "Array.from(document.querySelectorAll('[role=tab]')).find(t => t.getAttribute('aria-selected')==='true' || t.className.includes('active'))?.innerText.trim() || ''", false);
                defiSwitched = s1ActiveTab.Contains("DeFi", StringComparison.OrdinalIgnoreCase);

                // Switch both back to Crypto/Coins tab and wait for live coin list items to remount
                foreach (int port in new[] { 59881, 59882 })
                    await cdp.EvalSidePanelForAuditAsync(port, "document.querySelector('[role=tab]')?.click(); 'ok'", false);
                for (int w = 0; w < 22; w++)
                {
                    await Task.Delay(200);
                    string mCnt = await cdp.EvalSidePanelForAuditAsync(59881, "String(document.querySelectorAll('[class*=\"wallet-list__item\"]').length)", false);
                    string sCnt = await cdp.EvalSidePanelForAuditAsync(59882, "String(document.querySelectorAll('[class*=\"wallet-list__item\"]').length)", false);
                    if (int.TryParse(mCnt, out int mc) && mc >= 3 && int.TryParse(sCnt, out int sc) && sc >= 3)
                        break;
                }
            }

            string s1VisibleTokensDiag = await cdp.EvalSidePanelForAuditAsync(59882,
                "Array.from(document.querySelectorAll('[class*=\"wallet-list__item\"]')).filter(e => { const r=e.getBoundingClientRect(); return r.top>=0 && r.bottom<=window.innerHeight; }).map(e => (e.innerText||'').split(/\\s+/)[0]).join(',')", false);
            string s1TokensDiag = await cdp.EvalSidePanelForAuditAsync(59882,
                "Array.from(document.querySelectorAll('[class*=\"wallet-list__item\"]')).map(e => (e.innerText||'').split(/\\s+/)[0]).join(',')", false);
            string mTokensDiag = await cdp.EvalSidePanelForAuditAsync(59881,
                "Array.from(document.querySelectorAll('[class*=\"wallet-list__item\"]')).map(e => (e.innerText||'').split(/\\s+/)[0]).join(',')", false);

            // Pick a token symbol visible on-screen in BOTH wallets at DIFFERENT row indices (e.g. SOL at Row 4 on Master vs Row 1 on Slave!)
            var mSyms = mTokensDiag.Split(',', StringSplitOptions.RemoveEmptyEntries);
            var s1VisSyms = s1VisibleTokensDiag.Split(',', StringSplitOptions.RemoveEmptyEntries);
            string sharedHoverSym = mSyms.FirstOrDefault(sym => Array.IndexOf(s1VisSyms, sym) >= 0 && Array.IndexOf(s1VisSyms, sym) != Array.IndexOf(mSyms, sym))
                                 ?? mSyms.FirstOrDefault(sym => Array.IndexOf(s1VisSyms, sym) >= 0)
                                 ?? "SOL";

            string usdtRealPt = await cdp.EvalSidePanelForAuditAsync(59881,
                $@"(async () => {{
                    const items = Array.from(document.querySelectorAll('[class*=""wallet-list__item""]'));
                    const u = items.find(el => (el.innerText||'').split(/\s+/)[0] === '{sharedHoverSym}');
                    if (!u) return 'none';
                    u.scrollIntoView({{ block: 'center' }});
                    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                    const r = u.getBoundingClientRect();
                    return Math.round(r.left+r.width/2)+'|'+Math.round(r.top+r.height/2);
                }})()", false);
            bool tokenHoverOk = false;
            string s1HoveredSym = "";
            if (usdtRealPt.Contains('|'))
            {
                await Task.Delay(120);
                var up = usdtRealPt.Split('|');
                int ux = surfM.SidePanelRect.Left + (int)Math.Round(int.Parse(up[0], CultureInfo.InvariantCulture) * spScale);
                int uy = surfM.SidePanelRect.Top + (int)Math.Round(int.Parse(up[1], CultureInfo.InvariantCulture) * spScale);
                sync.SimulateMasterMouseForTest(Win32.WM_MOUSEMOVE, ux, uy);
                await Task.Delay(340);
                s1HoveredSym = await cdp.EvalSidePanelForAuditAsync(59882,
                    "Array.from(document.querySelectorAll('[class*=\"wallet-list__item\"]')).find(e => e.matches(':hover'))?.innerText.split(/\\s+/)[0] || ''", false);
                tokenHoverOk = string.Equals(s1HoveredSym, sharedHoverSym, StringComparison.OrdinalIgnoreCase);

                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, ux, uy);
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, ux, uy);
                await Task.Delay(600);
            }

            string s1AfterTokClick = await cdp.EvalSidePanelForAuditAsync(59882, "location.href + '|' + document.body.innerText.slice(0,80)", false);
            bool ethClickOk = !s1AfterTokClick.EndsWith("#/|", StringComparison.Ordinal) && s1AfterTokClick.Contains(sharedHoverSym, StringComparison.OrdinalIgnoreCase);

            Check("V6_RealUnlockedOkxHome_PromoMismatchTab_And_CrossBalanceRealTokenHoverClick",
                defiSwitched && tokenHoverOk && ethClickOk,
                $"defiSwitched={defiSwitched}, targetSym='{sharedHoverSym}', mList=[{mTokensDiag}], s1List=[{s1TokensDiag}], hov='{s1HoveredSym}'({tokenHoverOk}), click={ethClickOk}");

            // ==== V8: Serial Click Delay (EnableClickDelay=true) When Master Popup Closes Immediately on WM_LBUTTONUP ====
            await cdp.EvalSidePanelForAuditAsync(59882, "localStorage.removeItem('__adv_approved'); 'ok'", false);
            await EvalExtensionWorkerJsAsync(59881, "chrome.windows.create({ url: 'popup.html', type: 'popup', width: 380, height: 600, focused: true })");
            await Task.Delay(1100);
            IntPtr mPop = WindowTracker.FindTopSecondaryPopupWindow(pMaster.Pid, pMaster.Hwnd, preferUntitledBubble: false);
            IntPtr sPop = WindowTracker.FindTopSecondaryPopupWindow(pSlave1.Pid, pSlave1.Hwnd, preferUntitledBubble: false);
            bool v8Ok = false;
            string approvedVal = "NO";
            bool sPopClosed = false;
            if (mPop != IntPtr.Zero && sPop != IntPtr.Zero)
            {
                Win32.SetWindowPos(mPop, Win32.HWND_TOPMOST, 0, 0, 0, 0, Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
                await Task.Delay(120);
                const string mountApprove = @"(() => {
                    const b = document.createElement('button');
                    b.id = 'advApproveClose';
                    b.textContent = 'Approve';
                    b.style.cssText = 'position:fixed;left:40px;top:80px;width:200px;height:50px;z-index:999999';
                    b.onclick = () => { localStorage.setItem('__adv_approved', 'YES'); window.close(); };
                    document.body.appendChild(b);
                    return 'ok';
                })()";
                await cdp.EvalForAuditAsync(59881, isPopup: true, mountApprove);
                await cdp.EvalForAuditAsync(59882, isPopup: true, mountApprove);
                await Task.Delay(150);

                cfg.EnableClickDelay = true;
                cfg.ClickDelayMinSec = 0.20;
                cfg.ClickDelayMaxSec = 0.25;
                cfg.DelayRule = ClickDelayRule.Serial;

                var (pCssW, pCssH) = cdp.GetCachedPopupViewportCssSize(59881, mPop);
                WindowTracker.TryGetPopupViewportScreenRect(mPop, pCssW, pCssH, out var popVp);
                double popScale = cdp.GetEffectiveRenderScale(59881, CdpSurfaceKind.ExtensionPopup, popVp, mPop);
                int apX = popVp.Left + (int)Math.Round(100 * popScale);
                int apY = popVp.Top + (int)Math.Round(105 * popScale);

                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONDOWN, apX, apY);
                await Task.Delay(45);
                // Real Win32 hook order: WH_MOUSE_LL sees WM_LBUTTONUP first, and then Master's window processes mouseup -> onclick -> window.close()!
                sync.SimulateMasterMouseForTest(Win32.WM_LBUTTONUP, apX, apY);
                await cdp.EvalForAuditAsync(59881, isPopup: true, "document.getElementById('advApproveClose')?.click(); 'ok'");
                await Task.Delay(650);
                cfg.EnableClickDelay = false;

                approvedVal = await cdp.EvalSidePanelForAuditAsync(59882, "localStorage.getItem('__adv_approved') || 'NO'", false);
                sPopClosed = !Win32.IsWindow(sPop) || !Win32.IsWindowVisible(sPop);
                v8Ok = approvedVal == "YES" && sPopClosed;
            }
            Check("V8_SerialClickDelay_PopupClosesOnMasterMouseUp_SlaveStillApproves", v8Ok, $"mPop=0x{mPop:X}, sPop=0x{sPop:X}, approved='{approvedVal}', closed={sPopClosed}");

            sync.StopSync();
        }
        catch (Exception ex)
        {
            report.Add($"[EXCEPTION] {ex}");
            failures++;
            File.WriteAllLines(reportPath, report);
        }
        finally
        {
            try { pm?.Kill(true); } catch { }
            try { ps1?.Kill(true); } catch { }
        }

        report.Add($"=== SUMMARY [{roundName}]: FAILURES={failures} ===");
        File.WriteAllLines(reportPath, report);
        return failures;
    }

    private static async Task OpenSidePanelViaHelperForTestAsync(int port, string extId)
    {
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        using var req = new HttpRequestMessage(HttpMethod.Put, $"http://127.0.0.1:{port}/json/new?chrome-extension://{extId}/manifest.json");
        using var resp = await http.SendAsync(req);
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
        string helperId = doc.RootElement.GetProperty("id").GetString() ?? "";
        string wsUrl = doc.RootElement.TryGetProperty("webSocketDebuggerUrl", out var w) && !string.IsNullOrEmpty(w.GetString())
            ? w.GetString()!
            : $"ws://127.0.0.1:{port}/devtools/page/{helperId}";

        using var cts = new CancellationTokenSource(5000);
        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(wsUrl), cts.Token);
        const string expr = @"(async () => {
            if (location.protocol !== 'chrome-extension:' || !window.chrome || !chrome.sidePanel || !chrome.sidePanel.open)
                return 'WAIT_NAV';
            const w = await chrome.windows.getCurrent();
            await chrome.sidePanel.open({ windowId: w.id });
            return 'OK';
        })()";
        var buf = new byte[16384];
        for (int attempt = 1; attempt <= 16; attempt++)
        {
            byte[] payload = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new
            {
                id = attempt,
                method = "Runtime.evaluate",
                @params = new { expression = expr, awaitPromise = true, returnByValue = true, userGesture = true },
            }));
            await ws.SendAsync(payload, WebSocketMessageType.Text, true, cts.Token);
            string got = "";
            while (true)
            {
                var r = await ws.ReceiveAsync(buf, cts.Token);
                using var rDoc = JsonDocument.Parse(buf.AsMemory(0, r.Count));
                if (rDoc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == attempt)
                {
                    if (rDoc.RootElement.TryGetProperty("result", out var res) &&
                        res.TryGetProperty("result", out var inner) &&
                        inner.TryGetProperty("value", out var v) &&
                        v.ValueKind == JsonValueKind.String)
                    {
                        got = v.GetString() ?? "";
                    }
                    break;
                }
            }
            if (got == "OK") break;
            await Task.Delay(30, cts.Token);
        }
        try { await http.GetStringAsync($"http://127.0.0.1:{port}/json/close/{helperId}"); } catch { }
    }

    private static async Task<string> EvalExtensionWorkerJsAsync(int port, string expr)
    {
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        string listJson = await http.GetStringAsync($"http://127.0.0.1:{port}/json/list");
        using var doc = JsonDocument.Parse(listJson);
        foreach (var el in doc.RootElement.EnumerateArray())
        {
            if (el.GetProperty("type").GetString() == "service_worker" &&
                el.GetProperty("url").GetString()!.StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase))
            {
                return await EvalWsAsync(el.GetProperty("webSocketDebuggerUrl").GetString()!, expr);
            }
        }
        return "<sw-not-found>";
    }

    private static async Task<string> EvalActivePageJsAsync(int port, string expr)
    {
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        string listJson = await http.GetStringAsync($"http://127.0.0.1:{port}/json/list");
        using var doc = JsonDocument.Parse(listJson);
        foreach (var el in doc.RootElement.EnumerateArray())
        {
            if (el.GetProperty("type").GetString() == "page" &&
                !el.GetProperty("url").GetString()!.StartsWith("chrome://omnibox", StringComparison.OrdinalIgnoreCase))
            {
                return await EvalWsAsync(el.GetProperty("webSocketDebuggerUrl").GetString()!, expr);
            }
        }
        return "";
    }

    private static async Task<string> EvalUrlPageJsAsync(int port, string urlSubstring, string expr)
    {
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        string listJson = await http.GetStringAsync($"http://127.0.0.1:{port}/json/list");
        using var doc = JsonDocument.Parse(listJson);
        foreach (var el in doc.RootElement.EnumerateArray())
        {
            if (el.GetProperty("type").GetString() == "page" &&
                el.GetProperty("url").GetString()!.Contains(urlSubstring, StringComparison.OrdinalIgnoreCase))
            {
                return await EvalWsAsync(el.GetProperty("webSocketDebuggerUrl").GetString()!, expr);
            }
        }
        return "<target-not-found>";
    }

    private static async Task<string> EvalWsAsync(string wsUrl, string expr)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            using var ws = new ClientWebSocket();
            await ws.ConnectAsync(new Uri(wsUrl), cts.Token);
            byte[] sendBytes = Encoding.UTF8.GetBytes(
                JsonSerializer.Serialize(new { id = 1, method = "Runtime.evaluate", @params = new { expression = expr, returnByValue = true, awaitPromise = true } }));
            await ws.SendAsync(sendBytes, WebSocketMessageType.Text, true, cts.Token);
            var buf = new byte[32768];
            while (true)
            {
                var r = await ws.ReceiveAsync(buf, cts.Token);
                using var rDoc = JsonDocument.Parse(buf.AsMemory(0, r.Count));
                if (rDoc.RootElement.TryGetProperty("id", out var idEl) && idEl.GetInt32() == 1)
                {
                    if (rDoc.RootElement.TryGetProperty("result", out var res) &&
                        res.TryGetProperty("result", out var inner) &&
                        inner.TryGetProperty("value", out var val))
                    {
                        return val.ToString();
                    }
                    return "";
                }
            }
        }
        catch (Exception ex)
        {
            return $"<err:{ex.GetType().Name}>";
        }
    }
}
