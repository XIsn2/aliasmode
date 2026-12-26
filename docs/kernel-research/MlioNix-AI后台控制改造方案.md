# MlioNix「AI 控制环境窗口不前台显示」改造方案

> 版本：v1 · 2026-12-26  
> 适用对象：接手 MlioNix 应用层改造的 AI / 工程师  
> 目标仓库：MlioNix（`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`，TypeScript / Bun / Tauri）  
> 参考实现：Moltskin-Browser（`https://github.com/yushui2022/Moltskin-Browser`，commit `d842f2e`，Python + Chromium 159）  
> 本文自包含：只需本文 + MlioNix 仓库即可开工；Moltskin 仓库仅作行为参考（clean-room：只学思路与机制，不复制其代码/补丁文件）。

---

## 0. 一句话目标

**AI（内置 Side Agent / MCP / CLI / RPA）打开并操控有头 Chromium 环境时，环境窗口不抢焦点、不弹到前台、不出现在用户当前桌面视线里；页面操作照常（点击/输入/导航/截图/取快照），用户仍可显式「Bring to front」把它调到前台接管。**

非目标（明确不做）：
- ❌ 不用 `--headless` 替代（MlioNix 的指纹与反检测依赖有头真窗口；headless 引入新的指纹差异）。
- ❌ 不做「任务栏/Alt-Tab 完全不可见」的虚拟桌面/Window Station（成本高、可能被窗口枚举类指纹发现；Moltskin 也没做，接受为已知限制）。
- ❌ 不重编内核（Moltskin 的"不前台显示"全部在应用层；MlioNix 同样只需改应用层 TS/Node 代码）。
- ❌ 不改动手动「打开环境 / Bring to front」的默认前台行为。

---

## 1. 参考实现：Moltskin 是怎么做到的（机制摘要）

Moltskin 的「静默后台控制」= **真窗口 + 不抢前台 + 全程 CDP + 焦点仿真 + 后台合成器保活 + 面板投屏**。关键代码（均在 `moltskin/` 下）：

### 1.1 触发：AI 入口统一 `background=True`
- `services/core/agent_tools/profiles_tools.py:275/306/363`：`launcher.launch(pid, background=True)`。
- `browser_cli.py:806/883`：CLI 的 `background` 默认 `True`。
- `scheduler.py`、`scraper_ops/*`、`bookmarks_warmup.py`、`ecommerce_ops/*`、`email_otp.py` 等自动任务也全部 `background=True`。
- 手动 REST `POST /api/v1/profiles/{id}/launch` 默认 `background=false`（前台）；`/focus` 显式前台。

### 1.2 启动阶段（`services/core/launcher.py` `_launch_impl`，`background` 参数）
1. 启动前记录当前前台 PID：`front_pid = capture_frontmost_pid() if (background and not headless) else 0`（约 :982）。
   - Windows：`_platforms/windows.py:foreground_pid()` = `GetForegroundWindow()` + `GetWindowThreadProcessId()`。
   - macOS：`NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier`。
2. 给 Chromium 加后台保活参数（`chromium.py:288-293`，非 headless）：
   ```
   --disable-backgrounding-occluded-windows
   --disable-renderer-backgrounding
   ```
3. 启动后守护线程 `_keep_background_silent`（约 :1318-1341）：
   - **Windows**：
     ```python
     restore_frontmost_pid(pid_to_keep, 0.15)   # 0.15s 后把原前台（通常 Moltskin 面板）抢回前台
     cdp.minimize_browser_window(pdir)          # CDP Browser.setWindowBounds {windowState:"minimized"}
     restore_frontmost_pid(pid_to_keep, 0.35)
     restore_frontmost_pid(pid_to_keep, 0.70)
     ```
   - **macOS**：不最小化；`hide_pid_fast` → 进程内 ctypes/ObjC `NSRunningApplication.hide`（Dock 最小化会暂停 `ui::Compositor`，hide 保持 normal-compositing 且零闪烁），`hide` 成功 ≥2 次即止；另有 `chromium/panel_dock_shim.m` Dock 隔离。
4. `cdp.minimize_browser_window`（`services/core/cdp.py:1096-1120`）：连 `DevToolsActivePort` → `Browser.getWindowForTarget` → `Browser.setWindowBounds {windowId, bounds:{windowState:"minimized"}}`。docstring："Minimize external Chromium OS window so background Agent work never covers Moltskin."
5. `restore_frontmost_pid`（`launcher.py:437+`）→ Windows `windows.py:_force_foreground()`：`IsIconic` 则 `ShowWindow(SW_RESTORE)` → `AttachThreadInput` → `BringWindowToTop` + `SetWindowPos(HWND_TOP, SWP_SHOWWINDOW)` + `SetForegroundWindow`；被系统拒绝时用一次 ALT `keybd_event` 解锁。
6. 非 background 才启动 `_bring_to_foreground` 线程（`window_manager.bring_profile_to_front`）。

### 1.3 控制阶段：全程 CDP，不调用任何激活窗口的 API
- `cdp.py:406-431 attach_page(activate=False)`：`Target.attachToTarget(flatten=True)`；需要焦点时用 `Emulation.setFocusEmulationEnabled {enabled:true}`。源码注释："Emulate Blink focus without `Target.activateTarget`, which invokes `BrowserWindowCocoa::Activate()` on macOS and steals OS foreground focus / un-hides the external Chromium window on every click, scroll, keypress, or navigation."
- 点击/悬停/拖拽：`Input.dispatchMouseEvent`（浏览器级可信事件 `isTrusted=true`），拟人轨迹 `send_async` 流式；键盘 `Input.dispatchKeyEvent`（`services/core/cdp_ops/input_ops.py`）。
- DOM 快照/取文本：`Page.createIsolatedWorld` + `Runtime.evaluate`，**不启用 Runtime.enable/Debugger.enable/Console.enable**。
- 新标签：`Target.createTarget {url, background:true}`（`cdp_ops/navigation.py:new_page_op`）。
- 截图：`Page.captureScreenshot` / `Page.startScreencast`（`cdp_ops/inspection.py`）。
- 窗口状态：`Browser.getWindowForTarget` 仅当 `windowState == minimized` 时才恢复（`inspection.py:72-89`）。

### 1.4 实时画面（`services/core/live_view.py`）
- AI 每次操作前 `live_manager.ensure_passive_ready(pid, pdir)`（`agent_tools/page_tools.py` 多处），创建 `passive=True` 的 `LiveViewportRelay`。
- `_host_minimized = not passive`（:194）：passive 模式不记录最小化；`_attach_and_start()`（:653-690）若发现窗口 minimized → `Browser.setWindowBounds {windowState:"normal"}` → macOS `hide_profile_window_fast` + `activate_panel_window_fast`；Windows 直接 `activate_panel_window_fast`（面板置前、浏览器留在后面）→ `Emulation.setFocusEmulationEnabled {enabled:true}`（注释：IncrementCapturerCount(stay_hidden=false) 让后台标签/最小化窗口仍 60fps 合成，且不调用 `Target.activateTarget`）→ `Page.startScreencast` + 首帧 `Page.captureScreenshot` → 回环 RFC6455 WebSocket 二进制帧（`[4B header][JSON header][JPEG]`）推给面板。
- `_fit_stage_locked(..., keep_minimized=True)` 改尺寸后保持隐藏。

### 1.5 Moltskin 方案的局限（别照抄的部分）
- Windows 仍是**真窗口 + 最小化**：任务栏/Alt-Tab 可见；`WINDOWS_AGENT_GUIDE.md:171-173` 自己承认最小化可能暂停部分合成器帧率，建议必要时移出屏外/置底；`SetForegroundWindow` 属于系统 hack，多窗口并发可能抖动。
- macOS hide 只是 App 级隐藏，不是独立桌面。
- 每窗口一个完整 Chromium 进程，资源开销大；靠 `--disable-renderer-backgrounding` 硬扛。
- **结论**：对「不抢焦点 + 不弹前台 + 面板可看」是当前性价比最高的方案；对「OS 级完全隐身」不够，也不建议追求。

---

## 2. MlioNix 现状（已读源码，2026-12-26）

### 2.1 已有基础设施（可复用）
| 位置 | 现状 |
|---|---|
| `launcher.ts:835` `BrowserOpenOptions` | 只有 `{ headless?: boolean }`，**没有 `background`** |
| `launcher.ts:839` `LaunchStartOptions` | 含 `headless?`、`autoNavigate?`、`restoreLocalSession?`、`restoreLastSession?`、`resetStorage?`、`keepAliveWithoutWindows?` 等 |
| `launcher.ts:1837 buildArgs(...)` | 已接收 `headless`、`keepAlive`、`preserveBackgroundPriority`；`:1892` `if (headless \|\| keepAlive \|\| preserveBackgroundPriority \|\| forwardedArgs.length > 0) args.push("--disable-renderer-backgrounding")`；**没有** `--disable-backgrounding-occluded-windows` |
| `launcher.ts:1865-1872` | 已有 `--window-size` / `--window-position` 计算（`resolveSavedWindowBounds` / `launchWindowSize`） |
| `launcher.ts:6184 raiseWindow(browserWsUrl)` | 已有裸 CDP WebSocket + `Browser.getWindowForTarget`/`Browser.setWindowBounds`/`Target.activateTarget` 的"置前"实现（minimize→normal 循环 + Linux 宽度 wiggle），可反向参考写"最小化"；`:4966 bringToFront` 调它，仅 UI「Bring to front」按钮（`ui.ts:5349-5351`）使用 |
| `launcher.ts:1874-1879` 注释 | 已说明「session launcher 用 /MIN 最小化启动不抢焦点；关闭后台节流会让隐藏标签定时器行为可被页面测量」——**注意该注释提醒：`--disable-backgrounding-occluded-windows` 只对 AI 后台会话开，普通用户窗口保持默认** |
| `launcher.ts:1893` `--disable-renderer-backgrounding` | 已存在，条件里加 `background` 即可 |
| `rpa-engine.ts` | 已用裸 CDP：`Runtime.evaluate`(:590)、`Page.captureScreenshot`(:643/:959)、`Input.dispatchMouseEvent`(:789+)、`Input.dispatchKeyEvent`(:841+)；**唯一抢焦点处**：`:742 switch_tab` 的 `Target.activateTarget`；`:1656 launcher.start(profileId, [], {headless: run.headless, autoNavigate:false})` 无 background |
| `playwright-worker.mjs` | 已有 `openCdp` 裸 CDP 工具（`:1348+`）与 `Target.createTarget {background:true, hidden:true}` 先例（`:1409-1411`）；但多处 `context.newPage()` 与 `bringToFront`（`:948/:1242/:1253-1260/:1461/:1522-1524`）会激活标签；`chromium.connectOverCDP`(:99) |
| `agent-control.ts:599 openProfile(params)` | 只解析 `headless`、`startupUrls`；`:638 this.deps.launcher.start(profileId, startupUrls, options)`；`:615-622` 已开则复用 |
| `agent/mlionix-mcp.ts` | `env open`(:328-331)、`browser.open`(:468-480) 只透传 `headless` |
| `agent/mcp-host.mjs` | `browser.open` schema `:152/:292 headless default:false`；`:664 runtime.call("browser.open", ...)` |
| `agent-runner.ts:179-181` 提示词 | 指导 AI `mlionix_browser_open` → `browser_navigate` → `browser_snapshot` → `browser_take_screenshot`，全程不涉及窗口焦点 |
| `server.ts` `/api/v1/browser/start` | 只调 `launcher.start(userId, launchArgs)`，无 background |
| `web/*` | **无 live view / screencast**（仅 RPA `Page.captureScreenshot` 单张） |

### 2.2 缺口
1. 启动无 `background` 模式：AI 打开环境时（默认有头）窗口会正常弹出并抢焦点（`Bun.spawn` 默认前台）。
2. `buildArgs` 无 `--disable-backgrounding-occluded-windows`（遮挡/后台时合成器可能降频）。
3. `rpa-engine.ts:742` 的 `Target.activateTarget` 会激活标签（在 macOS 会 un-hide/抢焦点；Windows 至少切换标签并可能把窗口带到前台）。
4. `playwright-worker.mjs` 的 `newPage()` / `bringToFront` 会激活标签；AI 工具（Playwright MCP 链路）未区分 background 会话。
5. 没有"启动后立即最小化/hide + 恢复原前台"的守护逻辑（只有反方向的 `raiseWindow`）。
6. 没有面板实时画面（可选，后做）。

---

## 3. 改造方案（按文件/步骤）

> 总原则：**只在 AI/RPA/自动任务路径默认 `background=true`；手动 UI/REST/MCP 显式 open 保持前台**。所有改动应用层，不重编内核。  
> 工作区可能有他人未提交改动（`ui.ts`/`web/app.tsx`/`web/api.ts`/`src-tauri/*` 等），**不要 commit/push，不要覆盖他人改动**；改前先 `git status`/`git diff`。

### 步骤 1：启动选项加 `background`（`launcher.ts`）

1.1 `BrowserOpenOptions`（:835）：
```ts
export interface BrowserOpenOptions {
  headless?: boolean;
  /** Headful AI/RPA session: keep the OS window out of the foreground (minimized on Windows, hidden on macOS). */
  background?: boolean;
}
```
`LaunchStartOptions` 自动继承；`LaunchStartResult`/launch 记录（`store` 的 launch row）增加 `background?: boolean` 以便控制路径判断（见步骤 3/4）。

1.2 `start()`（:2320 起）读取 `options.background`，传给 `buildArgs`（:2838 的调用，签名加一个参数或在 `preserveBackgroundPriority` 后加 `background`）：
```ts
const args = this.buildArgs(profile, port, userDataDir, chromeArgs, relayPort, headless,
  restoreLastSession, webRtcIp, opts.keepAliveWithoutWindows, SESSION_LAUNCH || !!pendingSession, opts.background);
```
`buildArgs`（:1837）签名加 `background = false`：
```ts
if (headless || keepAlive || preserveBackgroundPriority || background || forwardedArgs.length > 0) {
  args.push("--disable-renderer-backgrounding");
}
// Only AI background sessions: keep occluded-window compositor alive; do NOT add to normal user launches
// (see existing comment at :1874-1879: disabling throttling is measurable by pages).
if (background && !headless) args.push("--disable-backgrounding-occluded-windows");
```
> 不要给普通用户打开的窗口加 `--disable-backgrounding-occluded-windows`，保持 MlioNix 原有"真实节流"的指纹一致性。

1.3 启动后守护逻辑（新函数，建议放 `launcher.ts` 紧邻 `raiseWindow`）——`keepBackgroundSilent(browserWsUrl, prevForegroundPid)`：
- 记录前台 PID：在 spawn 之前、仅当 `background && !headless` 时：
  - Windows：`powershell -NoProfile -Command "Add-Type ...; [Win32]::GetForegroundWindow() ..."` 或直接用 Bun/FFI 调 `user32.dll`（`GetForegroundWindow`/`GetWindowThreadProcessId`）；也可先读 `process.env`? 不可靠。**推荐用 PowerShell 一行或 `bun:ffi` 直接调 user32**（MlioNix 是 Bun，`bun:ffi` 可用；若不想引入 FFI，用 `powershell -NoProfile -Command` 子进程一次，耗时 ~200ms 可接受）。
  - macOS：`osascript -l JavaScript -e 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier'`（Moltskin 同款）。
- spawn 成功后异步线程/定时（不阻塞 start 返回）：
  ```ts
  // after CDP ready (poll ws until Target.getTargets works)
  await sleep(150);
  await cdpBrowserSetWindowState(browserWsUrl, "minimized"); // Win/Linux
  // macOS: NSRunningApplication.hide(pid) via osascript/ObjC; do NOT minimize (Dock pauses ui::Compositor)
  await restoreForegroundPid(prevPid, 150);
  await restoreForegroundPid(prevPid, 350);
  await restoreForegroundPid(prevPid, 700);
  ```
  - `cdpBrowserSetWindowState(ws, state)`：复刻 `raiseWindow` 的裸 WebSocket（:6184-6250），改为：
    ```ts
    const { targetInfos } = await send("Target.getTargets");
    const page = targetInfos.find(t => t.type === "page") ?? targetInfos[0];
    const win = await send("Browser.getWindowForTarget", { targetId: page.targetId });
    await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { windowState: "minimized" } });
    ```
    失败重试 2–3 次（窗口可能尚未创建），**不要**调用 `Target.activateTarget`。
  - `restoreForegroundPid(pid, delay)`：Windows 复用/新增 `bringProcessToFront(pid)`：`EnumWindows`→找 visible top-level → `IsIconic` 则 `ShowWindow(SW_RESTORE)` → `AttachThreadInput`+`BringWindowToTop`+`SetWindowPos(HWND_TOP, SWP_SHOWWINDOW)`+`SetForegroundWindow`（`raiseWindow` 已有 Win32 注释可参考；可把 Moltskin `windows.py:_force_foreground` 的思路用 TS/PowerShell 实现）。macOS `NSRunningApplication.activateWithOptions`。
  - 注意：MlioNix 的 `SESSION_LAUNCH` 分支（服务会话经 `launch-in-session.ps1` 启动，`packaging/` 目录在当前工作区缺失，需确认 git 里是否有该文件）走的是交互桌面会话；background 逻辑在 `spawn` 返回并拿到 ws 后执行即可，与 spawn 方式无关。

1.4 可选更轻的起点（可先做）：Windows `Bun.spawn([...], { windowsHide: true })` 或让 Chromium 以 `SW_SHOWMINNOACTIVE` 出生——但 Chromium 在 Windows 上仍会创建可见窗口；建议以 1.3 的「CDP 最小化 + 恢复原前台」为准，`windowsHide` 可叠加。

### 步骤 2：AI / RPA 入口默认 `background: true`

| 文件 | 改动 |
|---|---|
| `agent-control.ts:599 openProfile` | 解析 `params.background`（boolean 校验）→ `options.background`；`options` 传给 `this.deps.launcher.start(profileId, startupUrls, options)`（:638）；已打开复用分支（:615-622）不变（不重新最小化已在前台的窗口；如需可加"若 existing 且 background 则顺手最小化"）。`profileStatus` 返回 `background: launch.background ?? false` |
| `agent-control.ts` 其它 `browser.open`/`open` 入口（:307 附近解析 headless 处） | 加 `background` 解析，AI 工具调用默认 `true`（见下） |
| `agent/mlionix-mcp.ts:328-331 env open`、`:466-480 browser.open` | body 增加 `background: true`（或读 `--background` flag，默认 true） |
| `agent/mcp-host.mjs:152/292` `browser.open` schema | 加 `background: { type: "boolean", default: true }`；`:664 runtime.call("browser.open", ...)` 透传 |
| `rpa-engine.ts:1656` | `this.launcher.start(profileId, [], { headless: run.headless, background: true, autoNavigate: false })`（RPA 批量/定时同样静默） |
| `server.ts` `/api/v1/browser/start`、`/api/v1/browser/open` 等 REST | **保持默认 `background=false`**（手动调用应看到窗口）；如需要可接受 query/body `background=1` 透传 |
| `ui.ts` 手动「打开」按钮路径 | 保持默认前台（不传 background） |

> 原则：**手动 UI 打开 = 前台**；**AI（Side Agent / MCP / CLI）/ RPA / 定时任务 = 后台**。若用户希望 AI 也能前台，给工具参数 `background:false` 留口子。

### 步骤 3：控制路径去激活（`rpa-engine.ts` / `playwright-worker.mjs`）

3.1 `rpa-engine.ts:737-745 switch_tab`：
```ts
case "switch_tab": {
  ...
  activeTabIndex = step.index;
  // 不再 Target.activateTarget（会抢焦点/un-hide）；只切换内部活动标签并仿真焦点
  const tab = tabs[activeTabIndex]!;
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }, tab.sessionId).catch(() => {});
  // 如 tab.sessionId 不存在则 attach：Target.attachToTarget {targetId: tab.targetId, flatten:true}
  detail = `tab[${step.index}]`;
  break;
}
```
- 首次 `setupTabSession` 时也不要调用 `Target.activateTarget`/`Page.bringToFront`；attach 后对当前活动标签发一次 `Emulation.setFocusEmulationEnabled {enabled:true}`。
- 检查 `rpa-engine.ts` 全文是否还有 `activateTarget`/`bringToFront`（当前 grep 仅 :742 一处）。
- `Page.captureScreenshot` 不需要窗口前台；若发现最小化窗口截图卡住，参考 Moltskin `inspection.py:72-89`：仅当 `windowState == minimized` 时临时 `setWindowBounds {windowState:"normal"}` → `Emulation.setFocusEmulationEnabled(true)` → 截图（并在 background 会话中随后再最小化或保持被面板遮挡；Windows 上可先依赖 `--disable-backgrounding-occluded-windows` 不恢复）。

3.2 `playwright-worker.mjs`（AI 的 Playwright MCP 链路）：
- 新增会话级 `background` 标记（由 `browser.open` 传入并随 tool 调用透传）；`background` 时：
  - 不调用 `page.bringToFront()`（`:948/:1242/:1253-1260/:1461/:1522-1524` 全部加 `if (!isBackground) ...`）；
  - 新建标签改用裸 CDP `Target.createTarget { url, background: true }`（`openCdp` 已有，见 `:1348-1411`），再 `Target.attachToTarget(flatten)`，而不是 `context.newPage()`（后者会激活标签）；
  - 需要焦点语义时 `Emulation.setFocusEmulationEnabled {enabled:true}`（在 attach 后发一次）。
- 注意 `chromium.connectOverCDP`（:99）本身会 attach 所有 tab 并启用 Runtime/Page（已有注释在 :1400 附近说明），AI 的 stealth 链路已有 `openCdp` 裸连接先例可参考；**不要**为此重构整个 worker，先做 `bringToFront` 守卫 + 新标签 `background:true` 即可。

### 步骤 4：焦点仿真（贯穿 attach 之后）

- 裸 CDP 会话 attach 目标页后：`Emulation.setFocusEmulationEnabled {enabled: true}`（Moltskin `cdp.py:428`、`live_view.py:675`）。作用：页面认为有焦点（`document.hasFocus()`、rAF、输入事件正常），但 OS 窗口不被激活。
- 关闭/切页时 `{enabled:false}` 释放（参考 `live_view.py:629`）。
- 放在：`rpa-engine.ts setupTabSession`、`playwright-worker.mjs` attach 之后（background 会话）。

### 步骤 5（可选，P2）：面板实时画面

MlioNix 目前无 live view。两条路：
- **先做按需截图轮询**（0.5–1 天）：`Page.captureScreenshot {format:"jpeg", quality:60}` 每 300–500ms 一次，推给前端 `<img>`；有客户端才轮询，无客户端停。
- **再做 screencast**（参考 Moltskin `live_view.py`）：`Page.startScreencast {format:"jpeg", quality, maxWidth, maxHeight, everyNthFrame:1}` → `Page.screencastFrame` 事件 → 回环 WebSocket 推二进制帧 → 面板 `<canvas>`；`Page.screencastFrameAck {sessionId}` 必须回（否则流停）。回环 WS 加 token（Moltskin `create_ws_session` 用 `secrets.token_urlsafe(32)` + 1h 过期）。
- 建议独立于本次核心改造，先交付 1–4。

### 步骤 6（可选，P3）：把窗口真正移出用户视线

- Windows 若任务栏可见不可接受：评估 `SetWindowPos` 移到虚拟屏外/另一显示器，或最小化（默认已做）。**不建议** CreateDesktop/Window Station（可能被窗口枚举类指纹检测，且实现重）。

---

## 4. 平台差异（必须区分）

| 平台 | 启动后隐藏 | 保活参数 | 恢复前台 |
|---|---|---|---|
| **Windows** | CDP `Browser.setWindowBounds {windowState:"minimized"}`（失败重试）；可选 `Bun.spawn windowsHide`/`SW_SHOWMINNOACTIVE` | `--disable-renderer-backgrounding` + `--disable-backgrounding-occluded-windows`（仅 background） | `AttachThreadInput` + `BringWindowToTop`/`SetWindowPos` + `SetForegroundWindow`（被拒时 ALT `keybd_event` 解锁） |
| **macOS** | `NSRunningApplication.hide`（**不要最小化**，Dock miniaturize 会暂停 `ui::Compositor`；参考 Moltskin `launcher.py:1321-1332`） | 同上 | `NSRunningApplication.activateWithOptions:` |
| **Linux** | 窗口管理器最小化或移出可视区（`windowState:"minimized"` 在部分 WM 下是 no-op；MlioNix `raiseWindow` 已有 Linux 宽度 wiggle 的反向参考） | 同上 | `Target.activateTarget` 仅在显式前台时 |

> 平台判断用 MlioNix 已有的 `this.hostPlatform`（`win32`/`darwin`/`linux`）或 `process.platform`。

---

## 5. 验收标准

### 5.1 功能验收（Windows 优先，macOS 同样过一遍）
| # | 用例 | 期望 |
|---|---|---|
| 1 | Side Agent 调 `mlionix_browser_open` 打开一个环境 | 环境窗口不出现在前台（任务栏可见/最小化即可）；当前前台窗口（MlioNix 面板或用户其他窗口）保持前台；无 200ms 以上可见弹窗闪跳 |
| 2 | AI 连续执行 `browser_navigate` / `browser_snapshot` / `browser_click` / `browser_type` / `browser_take_screenshot` | 全部成功；`document.hasFocus()` 在 background 会话为 true（焦点仿真生效）；截图内容正确（非黑帧） |
| 3 | AI `switch_tab` | 活动标签切换，窗口不跳到前台；后续输入落到新标签 |
| 4 | AI 打开新标签（`new_page`/`open_or_reuse_tab`） | 新标签在后台创建，不激活窗口；`Target.createTarget background:true` |
| 5 | RPA 批量跑 3 个环境 | 3 个窗口都不抢前台；任务完成 |
| 6 | 用户手动点「打开」/REST `/browser/start` | 照旧前台弹出（回归） |
| 7 | 用户点「Bring to front」 | 窗口恢复到前台（回归） |
| 8 | AI 打开后再由用户手动操作同一窗口 | 用户能正常接管；AI 后续操作仍不抢焦点 |
| 9 | macOS：AI 打开环境 | 窗口不出现在前台（App hide），Dock 不出现最小化弹跳；AI 截图/点击正常 |
| 10 | 多窗口并发（2–3 个环境） | 都保持后台；原前台 PID 稳定（不互相抢） |

### 5.2 回归
- `bun run typecheck` exit 0。
- `bun test launcher.test.ts agent-control.test.ts agent-commander.test.ts agent-runner.test.ts rpa-engine.test.ts` 通过（注意工作区已有预存失败，以改动前基线为准：改前先跑一遍记录 pass/fail 数）。
- 普通（非 background）启动参数快照不变（现有测试对 args 精确断言，新增参数只在 `background` 时出现）。
- `--disable-backgrounding-occluded-windows` 不出现在普通启动参数中。

### 5.3 性能/资源
- background 会话空闲时 CPU/GPU 不应持续满载（若做 screencast，无客户端时停流）。
- 后台窗口最小化时 AI 截图/点击延迟可接受（< 1s 级）。

---

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| Windows 最小化后部分 GPU 合成器节流导致截图黑帧/超时 | 已加 `--disable-backgrounding-occluded-windows`；仍不行则参考 Moltskin `inspection.py`：截图前临时 `setWindowBounds {windowState:"normal"}`（不激活），截图后再最小化；或把窗口移到屏外而非最小化 |
| `--disable-backgrounding-occluded-windows` 改变隐藏标签定时器行为，页面可测 | 仅 background 会话加；普通用户窗口保持默认；文档注明这是 AI 会话的指纹取舍 |
| 恢复原前台 PID 抢回失败/抖动 | 参考 Moltskin：`restore_frontmost_pid` 在 150/350/700ms 各试一次；`AttachThreadInput`+ALT 键解锁；失败不阻塞（只是窗口可能留在前台） |
| `Bun.spawn` 在 Windows 上仍弹窗一瞬 | `windowsHide:true` + 尽快最小化；可接受"启动瞬间一帧"（Moltskin 同样存在） |
| Playwright `newPage()`/`bringToFront` 难以全部改 | 先加守卫 + background 会话用裸 CDP `Target.createTarget {background:true}`；不重构 worker |
| 改动触及 `ui.ts`/`web/app.tsx` 等他人未提交文件 | 本方案核心改动在 `launcher.ts`/`agent-control.ts`/`rpa-engine.ts`/`playwright-worker.mjs`/`agent/*`，尽量不碰 `ui.ts`/`web/*`；必须先 `git diff` 确认 |
| macOS hide 后 `getVoices`/合成器行为 | hide 保持 normal-compositing（Moltskin 已验证）；不要用 minimize |

---

## 7. 工作分解与建议顺序

| 阶段 | 内容 | 预估 |
|---|---|---|
| P1 | 步骤 1（`launcher.ts` background 选项 + buildArgs + 最小化/hide + 恢复原前台守护） | 1–2 天 |
| P2 | 步骤 2（agent-control / mlionix-mcp / mcp-host / rpa-engine 默认 background）+ 步骤 3（rpa switch_tab、playwright-worker bringToFront 守卫 + background 新标签）+ 步骤 4 焦点仿真 | 1–2 天 |
| P3（可选） | 步骤 5 面板实时画面（先截图轮询，后 screencast） | 2–3 天 |
| 验收 | 第 5 节用例 + 回归 | 0.5 天 |

**合计核心 P1+P2 约 2–3 天；全部应用层，不需要重编内核。**

---

## 8. 关键代码参考（Moltskin，仅作机制对照）

| 机制 | Moltskin 位置 |
|---|---|
| 后台启动入口 | `moltskin/services/core/launcher.py` `_launch_impl(background=...)`；`agent_tools/profiles_tools.py:275` |
| 最小化浏览器窗口 | `moltskin/services/core/cdp.py:1096-1120 minimize_browser_window` |
| 恢复原前台 PID | `moltskin/services/core/launcher.py:437+ restore_frontmost_pid`；`_platforms/windows.py:228-273 _force_foreground` |
| macOS hide | `moltskin/services/core/launcher.py:310-400 hide_pid_fast/hide_profile_window_fast` |
| 后台保活参数 | `moltskin/services/core/chromium.py:288-293` |
| 焦点仿真（替代 activateTarget） | `moltskin/services/core/cdp.py:406-431`；`cdp_ops/inspection.py:72-92`；`live_view.py:675` |
| 后台新标签 | `moltskin/services/core/cdp_ops/navigation.py:new_page_op`；`live_view.py:_pick_target` |
| passive live view | `moltskin/services/core/live_view.py:1191-1270 ensure_passive_ready/create_ws_session` |
| AI 工具默认后台 | `moltskin/services/core/agent_tools/profiles_tools.py:275/306/363`；`browser_cli.py:806/883` |

> 再次强调：只借鉴机制与思路，不复制 Moltskin 的 Python 代码或 `chromium/patches/*` 文件；MlioNix 用 TypeScript/Bun 重新实现。

---

## 9. 给执行 AI 的交付要求

1. 只改 MlioNix 应用层（`launcher.ts`、`agent-control.ts`、`agent/*`、`rpa-engine.ts`、`playwright-worker.mjs` 等），**不改内核、不重编**。
2. 不 commit/push；不覆盖他人未提交改动（先 `git status`/`git diff`）。
3. 每个阶段补对应单测：`buildArgs` 在 `background:true` 时含 `--disable-backgrounding-occluded-windows` 与 `--disable-renderer-backgrounding`、普通启动不含新参数；`agent-control.openProfile` 透传 `background`；`rpa-engine` 不再调用 `Target.activateTarget`；`playwright-worker` background 时不调用 `bringToFront`。
4. 完成后按第 5 节跑 `bun run typecheck` + 相关测试 + 实测（Windows 有头真窗口，AI 打开环境观察前台是否被抢；截图/点击是否正常）。
5. 输出：改动文件清单、测试结果、已知限制（任务栏/Alt-Tab 仍可见、启动瞬间可能有 1 帧）。
