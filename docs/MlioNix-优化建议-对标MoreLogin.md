# MlioNix 全面优化建议（对标 MoreLogin 2.75.0.0）

> 依据：对 MoreLogin 2.75.0.0 的逆向分析（Electron 壳、`app.asar` 明文 JS、主进程 `.jsc` 内嵌字符串、`env-kit.exe`/`zx-sync-sdk.exe` 符号与运行日志、`chrome.dll` 字符串、前端 `umi.js` 与 async chunk）＋ 对 MlioNix 当前源码（`web/app.tsx`、`web/dev-hub.tsx`、`web/agent.tsx`、`web/rpa.tsx`、`window-sync.ts`、`dev-governance.ts`、`agent-runner.ts`、`rpa-engine.ts`、`sync-engine/` C# 工程等）的只读审阅。
>
> 结论先行：MlioNix 的指纹内核（C++ 源头改值）、安全治理（Bearer/Origin/限流/幂等/审计/临时沙箱/即焚）已经比 MoreLogin 更系统；真正的差距集中在 **同步器的工程完备度** 与 **AI/开发者页面的产品化体验** 两块。以下按「现状 → MoreLogin 做法 → 具体优化 → 优先级/验收」给出可执行清单。

---

## 0. 一页速览（TL;DR）

| 方向 | MlioNix 现状 | MoreLogin 做法 | 建议动作 | 优先级 |
|---|---|---|---|---|
| 同步器配置模型 | TS `SyncConfig` 仅 14 个字段；C# 侧另有热键/主控位置/避让区/自定义布局，且 C# 写自己的 `%APPDATA%\MlioNixSync\settings.json` | 一份 `SyncConfig` + 前端/日志实测字段（`sync_keyboard/async_keyboard/async_mouse_click/async_mouse_wheel/async_mouse_move/delay_range_before_click/web_hook_url/web_hook_actions/element_locator/ignore_not_valid_hwnd/is_click_serial/window_arrangement`） | 统一配置单一事实源；补齐 TS↔C# 字段；消除双写 | **P0** |
| 同步器可观测性 | 只有 `stateChanged` 事件与日志；无逐事件生命周期钩子 | `LifeHook`：`on_start/on_pause/on_resume/on_stop/on_sync_before/on_each_window_sync_before/on_each_window_sync_after/on_sync_after`；`EventResult(event_id, status, result_list)`；SSE 推给前端；可选 `web_hook_url` 回调 | 在 C# 同步引擎加事件总线 + 每窗口结果回执；主进程转 SSE；前端状态徽标 | **P0** |
| 同步器界面结构 | 独立 C# WPF 主窗 + 悬浮条 + 4 个对话框；React 侧只有一个"打开窗口"按钮 | 多个独立 React 窗口（选环境/主控制栏/设置/自定义布局/批量输入），状态用 store 共享；SSE 驱动控制栏 | 中期把同步器 UI 迁回 Web 前端或至少统一设计语言；短期给悬浮条加状态与错误反馈 | P1 |
| 同步器协议安全 | 主进程→C# 走 stdin/stdout JSON；HTTP `/ui/api/sync/*` 走 loopback+CSRF+nonce | 主进程启动独立 Python SDK，渲染层走 `127.0.0.1:29996` HTTP+SSE，`app-id/app-auth`（RSA-OAEP）校验 | 保持现状（更安全）；可选给独立同步窗加一次性 token 或复用 UI Nonce | P2 |
| AI/开发者：定时计划 | 无任何定时/周期调度能力（`schedul*` 命中全是刷新定时器） | `scheduled-plans` 加密 store + 主进程调度器（hourly/daily/weekly/monthly/yearly/once、时区变更重算、错过触发点处理、运行锁、run-requested/accept/complete 握手）+ AI Hub 计划管理 UI | 新增「定时计划」：先做本地 RPA/Agent 任务的调度；复用主进程状态机设计 | **P1** |
| AI/开发者：AI Hub | 单 Agent 对话（`AgentRunner`，单一主模型，工具约 40 个 Playwright+mlionix_*） | `commander-unified-v1` 会话模型；main/planner/executor 三角色模型；browser-use 子代理；`todo` 进度；`request_user_confirmation` 工具确认；历史会话分组与定时任务会话 | 增加模型角色配置、工具确认流、任务清单/进度可视化、会话分组 | P1 |
| AI/开发者：开发者页 | 已有 8 张卡：MCP 一键配置、四档权限、Skill 模板、审计、Local API 治理、文档工程、CLI、审计日志；偏"安全/治理" | 2 个 Tab：`开发者`（概览卡 + Local API 卡 + CLI 卡 + Open API 卡 + 白名单弹窗）与 `面向AI智能体`（Hero 提示词 + 可折叠的 Skill/MCP 卡 + 自适应 AI 引擎弹窗） | 保留治理优势，重排信息架构：先"连接方式"再"治理细节"；增加自适应 AI 引擎、MCP Server 列表管理、回调/域名白名单 | P1 |
| 前端架构 | `app.tsx` 单文件 10,598 行 / 551 KB；`styles.css` 7,097 行；无组件拆分；en-US 字典仅 2 个键 | 按路由 chunk 拆分（177 个 JS），页面组件化、CSS Modules；字典键用英文源文 | 拆分 `app.tsx`；按功能域抽 chunk；补全 en-US；引入设计 token | P2 |
| 可借鉴的内核/工程 | 已有 C++ 源头指纹、SHA-256 清单校验 | MoreLogin 另有 `fp` 噪声库（per-host、汉明距离、drew 文本）、`.checksum/.etag`、`pending→prepared→active` 回滚更新 | 借鉴 per-host 噪声策略与更新回滚；不要抄 JS 注入/硬编码密钥 | P2 |

---

## 1. 现状基线（MlioNix 0.1.0-beta.75）

### 1.1 进程与模块

- **Tauri 2 桌面壳（Rust）** `src-tauri/`：`productName: MlioNix`，`identifier: com.aliasmode.plus`，打包 `mlionix-sidecar`、`mlio-sync-engine.exe`、Firefox/Playwright 资源。
- **Bun/TS Sidecar**：入口 `cli.ts`；`web.ts`（Dashboard HTTP + 挂载 `WindowSyncController`/`DevGovernance`/`EphemeralManager`/`SecretBroker`）、`ui.ts`（245 KB，`/ui/api/*` 总路由）、`server.ts`（AdsPower 兼容 API）、`launcher.ts`（331 KB）、`store.ts`（107 KB，SQLite）。
- **前端**：React 19，`web/` 57 个 ts/tsx/css 共约 40,514 行；主文件 `web/app.tsx` 10,598 行（551 KB），`web/styles.css` 7,097 行；视图：`profiles | scripts | rpa | settings | extensions | proxies | trash | services | agent`；"Agent" 页四个 Tab：`对话助手 / 面向 AI 智能体接入 / 开发者 API / CLI / 远程Bot`。
- **同步引擎**：C#/.NET 10 WPF，`sync-engine/` 共 29 个 `.cs/.xaml`、约 1.17 MB（含约 189 KB 的 `AuditTestRunner.cs` 验收测试代码）；`GlobalInputSyncService.cs` 192 KB、`CdpController.cs` 221 KB、`SidecarHost.cs` 82 KB、`LayoutEngine.cs` 48 KB。能力：`WH_MOUSE_LL/WH_KEYBOARD_LL` 低级钩子、CDP `Input.dispatch*` 直投（`isTrusted=true`，无页面 JS 注入）、Omnibox UIA 辅助、Win32 `PostMessage` 路由到地址栏/标签栏/扩展弹窗、防关联随机延迟、单屏宫格/主控左侧/层叠/避让区/自定义布局、悬浮条、全局快捷键、批量输入、标签页管理。
- **Chromium 155 定制内核**：`D:\mlionix-chromium-build` 的补丁系列 `patches/series` 约 167 个非注释条目，指纹在 C++ 源头生成（canvas 噪声、字体、音频、WebGPU、WebRTC、时区、屏幕等）；本报告建议沿用"改源头不注入 JS"的路线。

### 1.2 同步器现有接口与配置

`/ui/api/sync/*`：`status / start / pause / resume / stop / config / layout / batch-input / tabs / floating-bar / window-fit / open-window`。TS `WindowSyncController` 通过 stdin/stdout NDJSON 驱动 C# sidecar（`ready`、`response`、`stateChanged` 事件）。

TS `SyncConfig`（14 字段）：`syncKeyboard/syncMouseClick/syncMouseWheel/syncMouseMove/enableClickDelay/clickDelayMin/MaxSec/delayRule/enableTypeDelay/typeDelayMin/MaxSec/sortRule/autoTileOnStart/showFloatingBar`。

C# `Models/ProfileItem.SyncConfig` 实际还有：`EnableLiveInputDelay/InputDelayMin/MaxSec`、`MasterPosition/MasterFixedIndex`、`HotkeyStartPause/StopSync/ToggleBar/ShowWindows`、`AvoidRegionLeft/Top/Width/Height`、`CustomLayout*`（Rows/Cols/Gap/Start/Width/Height/FollowMasterMove/AllowOverflow）——这些由 C# `SettingsDialog` 直接写入 `%APPDATA%\MlioNixSync\settings.json`，**不在 TS/SQLite 的 `windowSyncConfig` 里**。这是两套配置源，容易在"从主 UI 改配置"与"从悬浮条设置改配置"之间漂移，也会让 `/ui/api/sync/config` 无法设置主控位置、热键、避让区、自定义布局等已存在能力。

另外 `SidecarHost.MergePartialConfig` 的 `sortRule` 只认 `SerialAsc/SerialDesc`，`BuildWireConfig` 也只输出这两种；而 C# `WindowSortOrder` 枚举有 `ByLaunchOrder/BySerialDesc/BySerialAsc/Random`，`SettingsDialog` 里"按启动顺序/随机"保存后经 wire 回传会退化成 `SerialAsc`。`BuildWireConfig` 同样只把 `Parallel` 映射成 `Random`、其余映射成 `Serial`，虽可用但语义命名不统一（TS 叫 `delayRule: Serial|Random`，C# 叫 `ClickDelayRule: Parallel|Serial`），建议统一命名。

### 1.3 AI / 开发者现有能力

- **AI 助手** `agent-runner.ts`（40 KB）：单一 `AgentRunner`，`AgentSettings{source:"mlionix"|"own", baseUrl, model, reasoningEffort, reasoningFormat, apiKey}`；OpenAI 兼容 chat；工具会话 `InProcessToolSession`/`McpHelperSession`；会话上限 200，工具结果截断 40,000 字符，图片 ≤4 张；`pause()/resume()` 仅用于切换账号/关闭；**无**工具调用前人工确认、无 planner/executor 角色、无 todo 进度、无子代理、无定时任务。
- **MCP/开发者治理** `dev-governance.ts`（38 KB）：Bearer `mlnx_local_*`、`X-MlioNix-Token`、Origin/Host 校验、四桶限流（read 300 / lifecycle 60 / mutate 30 / high_risk 15 per 60s）、`Idempotency-Key` 回执、四档 MCP 权限（只读/生命周期/页面动作/高危）、强制脱敏审计、`/api/openapi.json`、`/llms.txt`、`/llms-full.txt`、Skill 模板（OpenClaw/Hermes）、CLI shim 注册、客户端配置 Dry-Run/写入。MCP 工具：`mlionix_*` 9 个 + Playwright 工具 32 个（共 41 个）；OpenAPI 13 条路径。
- **隔离沙箱**：`ephemeral-manager.ts`（30 KB）临时环境 `sess_*` + 清理回执；`secret-broker.ts`（26 KB）阅后即焚 `sec_*`。
- **RPA** `rpa-engine.ts`（70 KB）+ `rpa-types.ts`：工作流、模板、发布/版本/回滚、运行、失败重跑、产物（截图）、条件/循环/变量/HTTP 等 30+ 步骤类型；前端 5 个 Tab（workflows/editor/templates/runs/api）。**无调度器**。
- **远程 Bot** `channels/`：Telegram、飞书、钉钉、企业微信四渠道配对、授权、测试；`agent-channels.tsx`（40 KB）与 `agent-control.ts`（35 KB）。
- **安全底座**：API 令牌落盘 `.mlionix-local-token`（用户 ACL）；同步器由主进程最小白名单环境变量注入令牌并构造后擦除；回环锁定；审计脱敏。

---

## 2. 同步器对标与优化（重点一）

### 2.1 MoreLogin 同步器架构要点（逆向结论）

- **进程模型**：主进程按需拉起 `zx-sync-sdk.exe`（Nuitka 打包 Python 3.7 + Tornado，42 MB），动态分配端口（实测 29996），子进程环境 `PYTHONUTF8/LC_ALL/GOTRACEBACK`；主日志 `Start sync-sdk port: 29996`、`sync sdk startTime…`、`sync sdk start 10s fail`、`Synchronizer sdk exited abnormally, stop sync`。前端通过 `SYNC_SDK_PORT` 事件得到 baseURL。
- **HTTP API**：`/v1/sdk/sync/{config,start,stop,pause,resume,input,input_list,cancel_event,cancel_event_all,event_status,event_sse,set_frame,arrange_window,arrange_window_pile_up,open_chrome,get_window_list}`；`config` 为 `PUT`，其余 `POST`；请求头 `app-id`+`app-auth`（对 `{app_id,method,nonce,timestamp,url}` 做 RSA-OAEP-SHA256）。
- **事件模型**：`LifeHook` 8 个钩子（`on_start/on_pause/on_resume/on_stop/on_sync_before/on_each_window_sync_before/on_each_window_sync_after/on_sync_after`）；`RunningEventManager` 维护 `EventResult(event_id,status=Running/Completed/Canceled,result_list,outer_event,inner_event)`；`on_sync_before` 日志字段实测：`{"eid","b_t":"left","e_t":"mouse_up","c_x","c_y","o_x","o_y","s_x","s_y","m_x","m_y","delay":[min,max],"scale":1.25,"path"}`；`on_sync_after` 携带每窗口 `[hwnd, ?, "mm:ss", [x,y]]` 列表；`on_each_window_sync_after` 用于逐窗口回执。前端用 SSE（`event_sse?sid=&action_list=…&event_type_list=mouse_click,custom_input`）消费，`on_sync_before` 重置状态、`on_each_window_sync_after` 记录 `code`（0 成功、30004 断开/失效、其余 partial_fail）、`on_sync_after` 汇总。
- **输入实现**：`pynput`/`win32_event_hook` 低级钩子抓主控原始事件 → `NativeSynchronizer`/`HybridSynchronizer` 拦截与延迟 → `WindowManager` 用 `PostMessage/SendMessage`（`WM_CHAR/WM_KEYDOWN/WM_KEYUP/WM_MOUSEMOVE/WM_LBUTTONDOWN/WM_LBUTTONUP/WM_MOUSEWHEEL/WM_MOUSEHWHEEL`）定向注入从控窗口；`ClickEventInterceptor` 按 `is_click_serial` 与 `delay_range_before_click` 注入随机延迟；`MouseAction` 有移动批处理与滚轮合并节流；`KeyboardAction` 支持 ctrl 组合。
- **扩展/内核协作**：标签页同步不经过 sync-sdk，而由主进程 `synchronizer.extension*` → `ForwardExtensionMessage` → 内置扩展 `SBBackground` 的 `sync_tab/sync_visit_urls/minimize_window/wakeup_window/chrome_theme_set` 等消息；`extensionSyncPage` 以 `i*150ms` 错峰下发，扩展端逐标签 `200ms` 打开；内核有 `window_to_tab / SyncEnable / MasterControl` 消息。
- **窗口排列**：主进程 jsc 内置网格算法（`getGridViewtParameters`、`bias correction`、`horizontalOverflow/verticalOverflow`），支持平铺与堆叠；前端有显示器选择（内建/外接/自定义布局）。
- **配置面**：`SyncConfig`（Python pydantic）：`sync_keyboard、async_keyboard、async_mouse_click、async_mouse_wheel、async_mouse_move、delay_range_before_click: List[int]（ms）、web_hook_url、web_hook_actions、element_locator、ignore_not_valid_hwnd、is_click_serial、window_arrangement`。前端设置另有：同步开关、仿真延迟、点击延迟规则（并行/串行）、窗口排序（启动顺序/序号升/降/随机）、主控窗口位置（始终第一/跟随列表/固定第 N）、子窗口打开方式（独立弹窗/标签页）、快捷键绑定；批量输入三模式（不同文本/相同文本/随机数字）+ 自动分列/追加回车/清空；批量打开网址（≤10）。
- **可观测性与扩展**：`web_hook_url/web_hook_actions` 可选把生命周期事件 POST 出去；`element_locator` + `core.locator.uia` 支持 UIA 元素路径定位（按 AutomationId/Name/ClassName/ControlType/兄弟相似度）；`ignore_not_valid_hwnd` 跳过失效窗口。

### 2.2 MlioNix 同步器的差距（具体）

1. **配置双源且 TS 侧字段缺失**：`window-sync.ts` 的 `SyncConfig` 与 C# `SidecarWireConfig` 只对齐 14 个字段；C# `SyncConfig` 的 `MasterPosition/MasterFixedIndex/Hotkeys/AvoidRegion/CustomLayout*/EnableLiveInputDelay` 不在 TS schema 与 SQLite 持久化里，而是 C# `SettingsDialog` 写 `%APPDATA%\MlioNixSync\settings.json`。`SidecarHost.MergePartialConfig` 也只解析这 14 个字段；`sortRule` 只认 `SerialAsc/SerialDesc`（C# 枚举有 `ByLaunchOrder/Random`，`BuildWireConfig` 会退化成 `SerialAsc`）。结果是：C# 面板能设的排序/主控位置/热键/避让区无法从主 UI 或 `/ui/api/sync/config` 设置，重启后两处配置可能不一致。
2. **没有事件级钩子与逐窗口回执**：C# 只 `WriteEvent("stateChanged", …)`；没有 `event_id`、`on_sync_before/after`、每窗口结果（成功/断开/部分失败），前端看不到"哪个从控窗口本次没跟上"。MoreLogin 的 `on_each_window_sync_after` + `30004` 语义值得直接照搬。
3. **无可编程事件出口**：没有 webhook/回调，也没有事件回放；外部自动化无法基于"某次点击已同步到 N 个窗口"做下一步。
4. **同步器 UI 与主应用割裂**：C# WPF 悬浮条/主窗/设置/批量输入/自定义布局全部是原生 WPF，与 React 设计体系（主题/字体/组件/国际化）不一致；而 MoreLogin 同步器页面是 React 独立窗口（选环境/主控栏/设置/自定义布局/批量输入），状态集中、易迭代、可复用主 UI 的组件与 i18n。
5. **热键与主控窗口位置体验**：MlioNix C# 已有 4 个热键，但主 UI 无法展示/编辑；MoreLogin 有更完整的快捷键清单（开始/暂停继续/停止/平铺/堆叠/点击延迟/中断仿真/隐藏控制栏/批量输入/标签页/显示收起窗口）与冲突检测。
6. **批量输入/标签页的细节**：MlioNix 已支持不同/相同/随机数字与自动分列等，但 MoreLogin 的 `SYNC_SETTING_DATA` 还有 `autoSplit/splitSeparator/splitType/splitGroupCount`、`addLastEnter`、`notAutoClick`、`needClean`、`delayInput` 等完整选项；MlioNix `BatchInputDialog` 有 `ChkOverwrite/ChkUseInputDelay/ChkAutoEnterAfter/ChkCustomDelimiter`，可对照补齐"分组数/分隔符类型/随机数字范围"等。
7. **跨平台**：`window-sync.ts` 明确 Windows only；MoreLogin 另有 macOS `mssvr` 与云手机同步控制台（作为参考，不必马上做）。

### 2.3 优化建议（同步器）

#### P0-1 统一同步配置模型（单一事实源）

- 在 TS `SyncConfig` 增加并持久化：`masterPosition: "AlwaysFirst"|"FollowSortOrder"|"FixedIndex"`、`masterFixedIndex`、`hotkeys{startPause,stopSync,toggleBar,showWindows}`、`avoidRegion{left,top,width,height}`、`customLayout{...}`、`enableLiveInputDelay`（与 `enableTypeDelay` 合并为同一语义，去掉双重命名）。`sortRule` 扩为 `SerialAsc|SerialDesc|LaunchOrder|Random`，`SidecarWireConfig`/`MergePartialConfig`/`BuildWireConfig` 同步支持，不再把 `Random/ByLaunchOrder` 退化。
- C# 的 `%APPDATA%\MlioNixSync\settings.json` 只作为"sidecar 离线兜底缓存"或干脆废弃；由 TS/SQLite `windowSyncConfig` 为唯一来源，通过 `updateConfig` 下发并回读 `stateChanged` 确认。迁移时读取旧文件一次并写入 SQLite。
- 验收：`window-sync.test.ts` 增加"配置字段 round-trip（TS→C#→TS）"和"主控位置/热键/避让区/自定义布局经 `/ui/api/sync/config` 持久化"用例；重启后两处一致。

#### P0-2 给同步引擎加事件总线与逐窗口回执

- 在 `GlobalInputSyncService` 内为每次主控输入分配 `eventId`（UUID），产生结构化事件：`sync.before{eventId, kind:mouse_click|key|custom_input, button, clientX/Y, screenX/Y, scale, delayRange}`、`sync.window.after{eventId, profileId, hwnd, ok, code, elapsedMs}`、`sync.after{eventId, okCount, failCount, totalMs}`；状态机 `RunningEventManager` 管理 `Running/Completed/Canceled`。
- 失败分类对齐 MoreLogin 语义：`0=成功`、`WINDOW_GONE`（对应 30004）、`ROUTING_MISS`、`TIMEOUT`、`CDP_ERROR` 等；前端/主进程可按窗口展示红/黄/绿状态与最近错误。
- 通过 `SidecarHost` 的 NDJSON 发 `syncEvent`；`window-sync.ts` 维护每会话事件缓冲（环形 500 条）与 `/ui/api/sync/events`（SSE，或至少轮询 `GET /events?after=`），供主 UI 与外部脚本消费；在 `/ui/api/sync/status` 增加 `lastEvent / perWindowHealth`。
- 可选 webhook：`webHookUrl/webHookActions`（仅允许 `http://127.0.0.1` 或显式白名单域名，禁止携带密码/Cookie），支持 `on_sync_before/after`、`on_window_fail`，带超时与重试。
- 验收：端到端测试中主控点击→从控窗口 `on_each_window_sync_after` 全部 code 0；人为关闭一个从控，出现 `WINDOW_GONE` 且其余窗口继续；事件顺序与 `eventId` 可关联。

#### P1-3 同步器 UI 统一到 React（渐进式）

- 第一步（低风险）：给现有 WPF 主窗/悬浮条补上状态与错误可见性（从控数量、每窗口健康点、最近错误气泡），并让 C# 设置对话框保存后通过 `stateChanged` 把完整配置回传，TS 写入 SQLite（先解决双源）。
- 第二步（中期）：把"选环境/主控栏/设置/批量输入/标签页管理/自定义布局"做成 React 独立窗口（可复用 `web/` 的 `store.tsx`、`i18n.tsx`、`styles.css` token、现有 `api.ts` 封装）；C# 只保留钩子/注入/窗口管理作为无 UI 的引擎（或保留最小托盘）。路由建议：`/sync/select`、`/sync/control`（透明置顶）、`/sync/settings`、`/sync/batch-input`、`/sync/custom-layout`，与 MoreLogin 的 `sync_env_select/sync_main/sync_setting/...` 对应。
- 视觉与交互借鉴 MoreLogin：选环境页的"分组/机型筛选 + 已选/主控标记 + 校验提示"；主控栏的"环境数/暂停继续/停止/排列/批量输入/点击延迟/标签页管理"分区；设置页的"同步开关/仿真操作/环境排序/主控位置/子窗口打开方式/快捷键"分组与冲突检测；自定义布局的显示器选择与预览。
- 验收：所有同步操作都能在一个 React 窗口内完成；WPF 主窗仅保留悬浮条或完全退出；主题/语言切换同步生效。

#### P1-4 标签页同步与扩展协作补齐

- 当前 MlioNix 通过 CDP 做标签页操作；MoreLogin 用扩展消息实现 `sync_tab`（主控 tabList 广播，从控逐个 200ms 打开、`i*150ms` 错峰）与 `sync_visit_urls`、`minimize_window/wakeup_window`、`chrome_theme_set` 主从配色。建议：
  - 标签页同步增加"主控当前活动标签、URL、标题、激活状态"的完整快照与 `isCheckPage` 类检测页保护；
  - 主从窗口主题色区分（可选）；最小化/唤醒全部同步窗口；
  - 统一标签页/关闭其他/关闭当前/关闭空白页/批量打开网址（≤10，每行一个）已有，可补"标签页顺序一致、固定/静音属性同步（如可行）"。
- 验收：主控开 5 个标签→从控 1.5s 内顺序一致；从控多余标签被关闭；检测页不被误关。

#### P1-5 输入与仿真的可调参数

- 现有 `delayRule=Parallel|Serial` 与 MoreLogin `is_click_serial` 对应；建议把 `delay_range_before_click` 与 `delay_range_before_input` 统一为 `[minMs,maxMs]` 毫秒（TS 现用秒，注意换算与边界 0–60s）。
- 补 `async_keyboard`（实时键盘打字是否走随机延迟，即 C# 的 `EnableLiveInputDelay`，已在 C# 存在但未进 TS 配置）；鼠标移动/滚轮的节流参数可暴露为"移动合并窗口/滚轮合并窗口"高级项（默认值对齐 MoreLogin 的批处理行为）。
- 可选 `ignoreNotValidHwnd`（失效窗口跳过并上报事件）与 `windowArrangement` 配置。
- 验收：配置在 UI 修改后即时生效（不重启同步）；延迟分布统计符合范围。

#### P2-6 安全与健壮性（保持并增强）

- MlioNix 的 loopback + CSRF + UI Nonce + 环境变量擦除已优于 MoreLogin 的 `app-id/app-auth`（公钥在前端、只是防误调）。保留现状；给 `/ui/api/sync/events` SSE 同样加 CSRF/Origin 校验与连接数上限。
- 借鉴 MoreLogin 的 `sync sdk start 10s fail` 启动超时、异常退出自动停止同步、`auto_fix_foreground_lock_timeout` 类前台锁保护；MlioNix 已有 10s ready 超时与崩溃恢复测试，可加"从控窗口失焦/最小化/全屏切换"的鲁棒性测试矩阵。

---

## 3. 「开发者 & AI」对标与优化（重点二）

### 3.1 MoreLogin 该模块的拆解（逆向结论）

**入口**：侧边栏分组「开发者 & AI」，三个路由 `/api`（开发者/面向AI智能体）、`/ai-hub`（Commander/Creator 两个 Tab）、`/ai-chat`（旧版 AI 对话独立窗口）。

**开发者页 `/api`**（`routes__api__index.6644092f.async.js`，82 KB）：

- 顶部两个 Tab（选中值存 `api_page_active_tab`，默认 `api`）：`开发者`（key `api`）与 `面向AI智能体`（key `mcp`）；按权限 `EFFICIENCY.API` / `EFFICIENCY.MCP` 显示，无 API 权限自动切 mcp，反之切 api。
- `开发者` Tab 卡片顺序：
  1. **API 概览卡**：标题「API概览与配置」+「API接口文档」按钮（打开 `localApiHelpUrl`，默认 `guide.morelogin.com/api-reference/local-api`）；描述「MoreLogin API 可帮你快速完成环境创建、启动、关闭与删除…」；标签「权限范围跟随团队角色」「单个接口请求限制 120次/分钟」。
  2. **Local API 卡**：标题 `Local API`，副标题「通过开启本地客户端调用接口，支持浏览器&云手机」，右上状态徽标 正常/失败（`portStatus` 由 `POST /status` 探测）；字段「接口地址」（只读+复制）、「安全校验」开关（说明「开启后，每次请求均需通过 API Key 验证」，调 `bizService.setLocalApiSecurityEnabled`）；开启后显示 `API Key` 密码框+显示/隐藏、复制、重置（确认框「重置Local API Key…旧值失效，若已使用MCP，需重新复制MCP配置」）；底部链接「回调地址」「域名白名单: N」（去重计数）→ 域名白名单弹窗（必须带 `http(s)://`、逗号分隔、示例 `https://example.com`）。
  3. **CLI 卡**：标题 `CLI`，副标题「通过系统命令行操控浏览器&云手机」；状态 正常/未安装/安装失败/升级失败；版本面板「CLI 版本 V x.y.z」+ 升级/重试按钮 + 安装进度条；只读命令框 `ml-cli`（可复制）；按钮「立即安装/立即升级/重新安装/重新升级」；底部「CLI 文档」。实现走模块化下载 store（`visibleModules/downloadedModules/getAllModules/getLatestVersion/startDownload/addModule/resetDownloadedCliModules`），筛选 `identify` 以 `_cli` 结尾的模块，读 `version/md5/url`。
  4. **Open API 卡**：标题 `Open API`，副标题「无需本地客户端调用接口，暂仅支持云手机」；字段「接口地址」（默认 `https://api.morelogin.com`）、`APP ID`（可复制）、`API Key`（密码显示/复制/重置，确认框「重置API Key…旧Key失效」）；底部「白名单: N」→ IP 白名单弹窗（仅 boss 角色 `isBoss` 可编辑，逗号分隔 IP 校验）。
- `面向AI智能体` Tab：
  1. **Hero 卡**（机器人图 `static/robot.fe0de922.png`）：大标题「AI 智能体连接 MoreLogin」/「你可以选择不同连接方式」，副标题「让您的AI智能体全面控制 MoreLogin 浏览器和云手机」；主按钮「复制到」+ Agent 图标行（Codex/Cursor/Claude 等 + “...”）；展开「把下面的提示词发到你的 AI 智能体桌面版应用的任意任务里」+ `agentPrompt` 文本（来自 `dictStore.website.agentPrompt`，按语言取）+ 复制按钮。
  2. **「自定义」折叠卡**（默认折叠）：展开后两个子卡：
     - **Skill 卡**：标题 `Skill`，「集成Skill到你的项目中，方便调用」；按钮「下载 Skill」（打开 `agentSkillDownloadUrl`）；底部「GitHub 文档」（`agentSkillGithubUrl`）。
     - **MCP 卡**：标题 `MCP`，「可配置到支持 MCP 的AI工具中」；状态徽标 正常/失败/未加载（`_mcp` 模块已下载、`apiHostValue` 就绪、`portStatus===1`）；按钮「复制 MCP 配置」生成：
       ```json
       { "mcpServers": { "morelogin-mcp": { "command": "<下载的 morelogin-mcp 可执行文件路径>",
         "env": { "MORELOGIN_API_URL": "http://127.0.0.1:<port>", "MORELOGIN_API_KEY": "<Local API 开启安全校验时的 key>", "CACHE_DIR": "<可选>" } } } }
       ```
       并提示「更新成功后，需重启已配置 MoreLogin-MCP 的 AI 客户端（如Cursor、Claude code 等）同步生效」；按钮「高级设置」→ 弹窗；底部「MCP 配置文档」。
     - **高级设置弹窗**（宽 640px）：标题「高级设置」；「自适应AI引擎」开关 + 说明「网页经常会更新或变动，导致自动化失效。此引擎能实时自动调整操作策略，应对界面变化」；开启后显示 Provider（`dictStore.env.mcpAIProviders`）、Model、API Key（密码）、Base URL；配置存 `localStorage["mcp_config_state_<userId>"]`；复制 MCP 配置时若开启，则往 `env` 追加 `MODEL_NAME`、`MODEL_API_KEY`（或 Provider 的 `loadEnvKey`）、`MODEL_BASE_URL`（Provider 允许 `showBaseUrl` 时）。

**AI Hub `/ai-hub`**（`p__ai-hub__index.*.async.js`，364 KB）：

- 路由：`/ai-agent` 与 `/ai-creator-hub` 仅 `history.replace("/ai-hub?tab=commander"|"?tab=creator")`；tab 来源优先级 URL `?tab=` → `localStorage["ai_hub_top_tab_<userId>"]` → `commander`；切换时写回。每个用户有 `historyScopeId`。
- **Commander 面板**（自动化/聊天/定时计划）：
  - 左侧 `historySidebar`：「新对话」按钮、「计划管理」按钮、「最近」分组下的会话/定时任务会话列表（未命名会话、删除/重命名、运行中标记、展开定时计划会话）。
  - 主区域：`chat` 模式为消息流+输入框（composer）；`plan-manager` 模式为计划管理（列表、历史分组、删除计划会话）；`of` 弹窗用于创建/修改计划。
  - **定时计划**：计划名（≤128 字符）、运行环境（本地浏览器可用；云浏览器/云手机当前灰显「即将支持」）、选择环境（多选，≤100 个，按 `environmentKind` 校验、去重键 `kind:envId|uniqueId|id`）、执行模式（`parallel` 同时运行 / `serial` 依次运行，≥2 环境时出现）、执行周期（`hourly/daily/weekly/monthly/yearly/once`）、执行时间（HH:mm，今天内只能选未来；weekly 选星期、monthly 选 1–31 日、yearly 选月/日、once 选日期）、指令 `instruction`（必填）。提交 `ipcCore.scheduledPlans.create/update(id,payload,{activate})`；若编辑已暂停计划弹「开启定时任务」二选一：仅保存 / 保存并开启。错误映射：`SCHEDULED_PLAN_ALREADY_RUNNING`→「该计划正在运行，请稍后再试。」、`SCHEDULED_PLAN_RUNTIME_UNAVAILABLE`→「本机执行服务暂不可用，请稍后再试。」、`SCHEDULED_PLAN_INVALID_INPUT`→「请检查计划内容和执行时间。」。删除提示「删除后不再触发新任务，已经产生的会话仍会保留。」。
  - 提交 payload：`{name, schedule:{frequency, ...}, runLocation:"local", environmentMode:"local-browser", executionMode, targetEnvironments:[{id,label,environmentKind,envId,envName,uniqueId}], instruction}`；各周期 schedule 形状：`hourly{frequency,minute}`、`daily{frequency,hour,minute}`、`weekly{frequency,weekdays[],hour,minute}`、`monthly{frequency,days[],hour,minute}`、`yearly{frequency,month,day,hour,minute}`、`once{frequency,year,month,day,hour,minute}`。
  - 会话/事件模型（`umi.js` 模块 5694）：会话类型 `cloud-phone/browser-automation/commander/browser-rpa-editor`，默认历史 scope `commander-unified-v1`；消息类型 `text/notice/done/error/thinking/browser-use-log/tool-call-start/tool-call-args/tool-call-success/tool-call-error/commander-outcome`；工具 `execute_morelogin_task、planner_tool、plan_task、plan_environment_task` 触发子任务/子代理；`request_user_confirmation` 触发前端确认，用户经 `ipcCore.chat.respondToolRequest(requestId, allow, remember)` 或自然语言 `classifyConfirmationReply` 回复；流式事件可 `attachStreams` 回放（chunk / tool-call-request），`onRpaBrowserPreview` 接收浏览器实时预览帧；`onRunningSessionsChanged` 同步运行状态；`onChunk(streamId)` 订阅 `chat-chunk-<streamId>`。
  - 模型角色（`umi.js` 模块 33791）：按 `businessType`（`commander/browser-automation/cloud-phone/browser-rpa-editor`）拼 `{businessRuntime, modelRoles:{main,planner,executor}}`；`businessRuntime` 开关 `planningEnabled、discoverOpenEnvironmentsForPlanning、runBrowserUseSubagent、runCloudPhoneAiTaskSubagent、exposeBrowserUseToolInDirectChat、exposeMcpTools`；`browserUseConfig` 默认 `{maxSteps:1000,maxFailures:3,includeToolCallExamples:true,maxActionsPerStep:2,useThinking:true,flashMode:false}`；模型角色名归一化匹配（`browserMain/browser_main/main/default` 等）。
- **Creator 面板**（AI 创作者中心，`yu` 组件）：
  - 平台栏 `gu`：从云端 `/ai/aigc/scenes` 拉平台/场景/机型目录，平台≥2 时显示 Tab（GENERAL→「通用」）。
  - 配置面板 `cr`：模型选择/摘要、模式切换、提示词编辑（`@` 引用参考素材，最多 5 个，超限提示「最多仅可引入5个参考素材」；字数不足引用失败）、素材上传（本地/云盘/拖拽，`.jpg .jpeg .png .webp`、单文件≤10MB、数量受 `imageLimit` 限制默认 10，`fileList/fileThumbItem/progressCircle` 上传进度/重试）、场景/机型/参数（分辨率、宽高比、`videoTime`、`voice`、`outputCount`）；底部「{points} 积分 生成」+「内容生成后自动保存到网盘」。
  - 状态 store `Ht`：`platforms、scenesLoading、productsLoading、selectedPlatformCode/SceneCode/DeviceCode、outputCount、submitting、fileList、prompt、aigcConfig、selectedAiTypeCode/ModelCode/FieldValues、imageLimit、canGenerateMultiple/canGenerate`；表单持久化 `localStorage["creator_center_form_config_<user>"]`。
  - 提交校验：提示词非空且 ≤1000 字、至少 1 个素材、素材数 ≤ imageLimit、场景/机型有效、无上传中/失败素材 → 组装 `{name?, thumbnailUrl,url,aspectRatio,imageUrls,model,price,prompt,resolution,skuId,outputCount,videoTime,voice}` → 视频 `/ai/aigc/video`，通用 `/ai/aigc/image/batch`，特定产品对应接口；错误码 38015 积分不足、38017 模型积分已更新（刷新配置）、38034/38035 场景已更新（重选）。
  - API 模块：`/ai/token`、`/ai/teamToken`（按 teamId:userId:memberId:token 缓存）、`/app/sys/dict/load?attrTypes=`、`/ai/aigc/cancel|delete|tasks|rename|scenes|image/batch|video`、`/ai/rag/retrieve`、`/ai/product/queryAIGC`；上传 `businessType:"aigcMaterials"`。
- **主进程侧**：`AI_IPC_CHANNELS` 约 100+ 通道（`ai:get-providers/models/validate-config`、`chat:prewarm/browserUseResume/start/stop/stopSession/stopBatch/streams:attach/streams:ackPersisted/runningSessions:get/changed/history:list/load/save/upgradeLegacy/delete`、`tool-call-request`、`tool:respond`、`tool:classifyConfirmationReply`、`batch-started`、`rpa-ai:browser-preview(:get)`、`mcp:*` 30+、`scheduled-plan:*` 17、`execution-file-journal`、`website-policy:generate`、`ping`）；加密 store：`app-config` 目录下 `mcp-config`、`scheduled-plans`、`sessionIndexStore(s)`（`ensureEncryptedOnDisk`）；调度服务状态机事件（`plan.created/updated/paused`、`timer.armed/cleared`、`handleDueTimer`、`handlePeriodicReconcile`、`reconcileDuePlans`、`occurrence.dispatched/deferred/skipped`、`missed_late`、`markMissedOccurrence`、`plan_locked`、`activeRunStartedAtMs/activeRunStatus`、`state.recovered`、`runtime_interrupted`、`recoverPersistedState`、`recomputeForTimezoneChange`、`timezone_changed`、`schedule.recomputed`、`schedule.recompute_skipped`、`previousNextRunAtMs`、`getNextRun`、`planRunLocks`、`assertPrimarySender`、`hasActivePlanForCurrentMember`）；错误码族 `SCHEDULED_PLAN_*`、`MCP_*`。运行时 `core-rpc.exe`（Node 22 SEA）通过 `MORELOGIN_API_URL=http://127.0.0.1:40000` + `MORELOGIN_API_KEY` 调本地 API，工具面 `resolve_environment_targets、rpa_browser_*、browser_use_execute、browser_click/getElement/injectJavaScript/extractData/screenshotPage、browser_environment_open/preflight、cloud_phone_ai_task_execute/skus/last_failure、search_morelogin_knowledge`。
- **官方 Skill**：`resources/dist-bin/bundled-skills/morelogin` 83 个文件（`SKILL.md`、`local-api.yaml` 440 KB/113 路由、`API-INDEX.md`、bin/scripts/test/specs），带 `--confirm-*` 危险操作确认与密钥脱敏。

### 3.2 MlioNix 已有的优势（先肯定，避免走回头路）

- **安全治理更系统**：Bearer 默认开启 + 轮换/吊销 + 兼容免鉴权开关（吊销后仍强制拒绝）、四桶限流、`Idempotency-Key`、四档 MCP 权限、强制脱敏审计、`/api/openapi.json`、`/llms.txt`、`/llms-full.txt`、临时环境沙箱、即焚密钥。MoreLogin 仅有可选 Local API Key + Origin 白名单 + 120/min 限制，**没有**幂等、分桶、四档权限、即焚。
- **RPA 引擎已有**：工作流/模板/发布/版本/回滚/重跑/产物/条件/循环/变量，这是 MoreLogin 所没有的（MoreLogin 是 AI 驱动 + 官方 skill 调 API，不是本地可视化 RPA）。
- **多渠道 Bot**：Telegram/飞书/钉钉/企业微信四渠道配对/测试/授权，MoreLogin 只有 AI Hub 窗口内对话，无外部 IM 渠道。
- **内核层**：MlioNix Chromium 约 167 个补丁的 C++ 源头指纹比 MoreLogin 的注入式架构更彻底、更可审计。

### 3.3 差距与优化建议（AI & 开发者）

#### P1-1 新增「定时计划」子系统（直接借鉴 MoreLogin 的状态机设计）

- **数据模型**（建议存加密 SQLite 表或 `ui_preferences` 加密 JSON；沿用 `scheduled-plans` 结构）：
  ```ts
  interface ScheduledPlan {
    id: string; ownerUserId: string; name: string; definitionRevision: number;
    status: "active"|"paused"|"completed"|"expired";
    schedule:
      | { frequency:"hourly"; minute:number }
      | { frequency:"daily"|"weekly"|"monthly"|"yearly"|"once"; hour:number; minute:number; weekdays?:number[]; days?:number[]; month?:number; day?:number; year?:number };
    runLocation: "local";
    environmentMode: "local-browser"; // 预留 cloud-phone/cloud-browser
    executionMode: "parallel"|"serial";
    targetEnvironments: { id:string; label:string; environmentKind:"browser"; envId:string; envName?:string; uniqueId?:string }[];
    instruction: string; // 或 rpaWorkflowId / agentPrompt
    createdAtMs:number; updatedAtMs:number; lastRun?: RunRecord;
  }
  ```
  校验对齐 MoreLogin：名称 ≤128、目标环境 ≤100 且去重、`instruction` 非空、`once` 必须晚于当前时间、小时 0–23/分钟 0–59。
- **调度器**（主进程/`web.ts` 内的 `ScheduledPlanService`）：持久化恢复、单调时钟+墙钟采样、时区变更重算（`timezone_changed → recomputeForTimezoneChange`，区分 `schedule.recomputed/skipped/active_once_run`）、错过的触发点策略（`missed_late` 跳过或补跑，可配置）、运行锁（`plan_locked`、`ALREADY_RUNNING`）、运行握手（`run-requested → acceptRun → completeRun`，或本地直接执行 Agent/RPA 时记录 `startedAtMs/completedAtMs/errorCode`）、`runtime_interrupted` 崩溃恢复标记。
- **执行端**：MlioNix 已有 `AgentRunner`（对话任务）与 `rpa-engine`（工作流）。第一版让 `instruction` 走 `AgentRunner`（限定本机、工具权限沿用 `DevGovernance`），或 `rpaWorkflowId` 走 RPA 运行；目标环境为空/失效时跳过并记录；`executionMode=serial` 顺序执行，`parallel` 限制并发数（如 3）避免压垮本机。
- **UI**（放在「智能体 → 对话助手」侧栏，对标 MoreLogin `historySidebar` 的「计划管理」）：计划列表（名称、周期、下次运行、状态、操作：立即运行/暂停/恢复/编辑/删除）、创建/修改弹窗（分组：计划名/运行环境/选择环境/执行模式/执行周期/执行时间/指令）、暂停计划编辑时弹「仅保存/保存并开启」、删除提示「删除后不再触发新任务，已经产生的会话仍会保留。」、定时任务会话历史分组。
- **API/MCP**：`/ui/api/scheduled-plans/*`（list/create/update/pause/resume/delete/run-now/history-groups）与 MCP 工具 `mlionix_scheduled_plans_*`（纳入四档权限：创建/修改属于 mutate 或高危，需显式开启）。事件 `onPlansChanged` 推送前端。
- 验收：创建"每天 09:00 对 2 个环境串行执行某指令"→到点触发、写运行记录、重启后恢复计时；时区变化重算；错过触发点按策略处理；运行中再次触发被拒绝并提示。

#### P1-2 AI Hub：从"单 Agent 对话"升级为"Commander 工作台"

- **会话与历史**：把 `AgentRunner` 的会话列表升级为 MoreLogin 式 `historySidebar`：按用户/工作区隔离、最近分组、未命名会话、运行中标记、删除/重命名、定时任务会话分组；`commander-unified-v1` 的会话类型可映射为 `assistant` / `rpa-editor` / `scheduled`。
- **模型角色**：当前 `AgentSettings` 只有单一 `model/baseUrl/apiKey`。建议支持 `modelRoles:{main,planner,executor}`（按 `businessType` 匹配）与 `browserUseConfig{maxSteps,maxFailures,maxActionsPerStep,useThinking,flashMode}` 的 UI 高级设置；默认值可对齐 MoreLogin（`maxSteps:1000,maxFailures:3,maxActionsPerStep:2,useThinking:true`）。
- **工具确认流（human-in-the-loop）**：MoreLogin 的 `request_user_confirmation` / `TOOL_CALL_REQUEST` / `tool:respond(allow,remember)` 是高风险工具（删除、任意 JS、导出 Cookie）的关键闸门。MlioNix 目前 MCP 四档权限是"工具级白名单"，但内置 Agent 的 `browser_evaluate/browser_run_code/mlionix_profile_delete` 等仍可直接执行。建议：
  - 在 `AgentRunner` 的 tool call 循环里插入 `approvalHook`：命中高风险工具（可配置列表）时暂停，前端弹「允许本次/总是允许/拒绝」；`remember` 写入策略；超时默认拒绝；
  - 复用 `DevGovernance` 审计，记录 `tool_call/approval/result`（脱敏）；
  - 验收：内置 Agent 调用删除环境/任意 JS 时必弹确认，拒绝后不执行且会话可继续。
- **任务清单与进度**：MoreLogin 有 `todo/write` 进度条（`> 进度 done/total：当前项`）与 `browser-use-log` 流式步骤。MlioNix 的 `agent.tsx` 已有 "Working…/Used 1 tool/Input/Result" 展示，可升级为：任务清单（待办/进行中/已完成，可折叠）、每步工具图标+耗时、当前环境/标签页、实时截图预览（对应 `onRpaBrowserPreview` 的帧流）；在长时间任务中提供"停止/暂停/继续"。
- **多代理/子代理（可选）**：MoreLogin 的 `planner_tool/plan_task/plan_environment_task/execute_morelogin_task` 把大任务拆给子代理并批量环境。MlioNix 可先在 `AgentRunner` 增加"planner 输出结构化步骤→执行器逐步调用工具"的轻量编排，不必马上上多进程子代理。
- **AI 对话流式与断线恢复**：MoreLogin 有 `chat:streams:attach` 回放（chunk/tool-call-request）、`ackPersisted`、`stopSession/stopBatch`、`onRunningSessionsChanged`。MlioNix `AgentRunner` 已是内存流式，建议加"刷新页面后恢复正在运行的会话"（attach 到现有 run、回放已产生事件）与"批量停止"。

#### P1-3 开发者页面信息架构重排（保留治理优势，借鉴 MoreLogin 的产品化）

MlioNix 现有 `dev-hub.tsx` 8 张卡（本地 MCP 一键配置/四档权限/安装提示词与 Skill/近期审计/Local API 治理/文档工程/CLI/审计日志）内容很强，但"治理"与"连接"混在一起，新用户第一眼看到的是一堆安全开关。建议改为 MoreLogin 式两级结构（保留现有能力，只重排与补充）：

- **顶栏 Tab**：`开发者`（API/CLI/Open API）｜`面向 AI 智能体`（提示词/Skill/MCP 接入/高级设置）｜`远程 Bot`（保留 MlioNix 独有）；`对话助手` 保留为一级。
- **`开发者` Tab**（顺序对照 MoreLogin）：
  1. **概览卡**：一句话说明 + 「API 文档」按钮（打开 `/api/openapi.json` 或在线文档）+ 标签「权限范围跟随团队角色」「限流 4 桶（read 300 / lifecycle 60 / mutate 30 / high_risk 15 每分钟）」——把 MoreLogin 的"120 次/分钟"换成 MlioNix 的真实分桶数值。
  2. **Local API 卡**：标题 `Local API`、副标题「通过开启本地客户端调用接口，支持浏览器&云手机」、状态徽标（由 `/api/v1/status` 或 `/ui/api/dev/overview` 的 portStatus 驱动）；「接口地址」只读+复制；「安全校验」开关（对应 `setDevAuthMode`/Bearer 开关，说明「开启后每次请求均需通过 Bearer Token 验证」）；API Key 密码框 + 显示/隐藏/复制/轮换（确认框「轮换后旧 Token 立即失效，已配置 MCP 的客户端需更新配置」）；底部「回调地址」「域名白名单: N」→ 白名单弹窗（如果暂无业务需求可先只读展示）。
  3. **CLI 卡**：`CLI` /「通过系统命令行操控浏览器&云手机」；状态 正常/未安装/失败；版本号 + 「重新注册到 PATH」/「升级」按钮；命令框 `mlionix-cli`（可复制）；底部「CLI 文档」。MlioNix 已有 `installDevCliShim` 与 `mlionix-mcp`，补一个版本显示与安装状态即可。
  4. **Open API 卡**（MlioNix 当前无云端 Open API，可显示"未启用/云模式可用"或作为 Cloud 模式入口，避免照抄 MoreLogin 的 APP ID 字段造成假功能）。
- **`面向 AI 智能体` Tab**：
  1. **Hero 卡**：大标题「AI 智能体连接 MlioNix」/「你可以选择不同连接方式」，副标题「让您的 AI 智能体全面控制 MlioNix 浏览器与隔离沙箱」；主按钮「复制到」+ 客户端图标（Cursor/Claude/Codex/OpenClaw/Hermes）；展开「把下面的提示词发到你的 AI 智能体桌面版应用的任意任务里」+ `agentPrompt`（复用 `dev-governance.ts` 现有 `buildSkillBundles` 的 prompt/OpenClaw/Hermes 模板）+ 复制按钮。
  2. **「自定义」折叠卡**（默认折叠，展开后）：
     - **Skill 卡**：标题 `Skill`、「集成 Skill 到你的项目中，方便调用」；「下载 Skill」（把现有 OpenClaw/Hermes 模板打包为 zip 或生成下载）；「GitHub 文档」。
     - **MCP 卡**：标题 `MCP`、「可配置到支持 MCP 的 AI 工具中」；状态徽标 正常/失败/未加载（`mlionix-mcp` 是否存在、Local API 是否可达、Token 是否有效）；按钮「复制 MCP 配置」（生成 `mcpServers.mlionix = {command, args:["serve"], env:{MLIONIX_API_URL, MLIONIX_LOCAL_API_TOKEN}}` 或现有 `spawnMcpHelper` 的格式）；按钮「高级设置」→ 弹窗；底部「MCP 配置文档」。
     - **高级设置弹窗**（对标 MoreLogin）：加入「自适应 AI 引擎」开关（说明同 MoreLogin 的"网页经常更新导致自动化失效，此引擎能实时自动调整操作策略"）→ 开启后显示 Provider/Model/API Key/Base URL，并把这些写进 MCP 配置的 `MODEL_NAME/MODEL_API_KEY/MODEL_BASE_URL`；MlioNix 已有 `agent-runner` 的 own-model 设置，可复用同一配置源（`agent/settings.json` 或加密 store），不要另建一份 localStorage。
     - **MCP Server 列表管理**（MlioNix 缺）：MoreLogin 主进程有 `mcp:get-servers/get-server/set-server/remove-server/toggle-server/validate-server/start-server/stop-server/restart-server/get-server-info(s)/get-all-tools/get-server-tools/call-tool/refresh-tools/import-config/export-config/is-available/get-running-servers/get-open-environments` 一整套 MCP 进程管理。MlioNix 目前只暴露固定的 `mlionix-mcp` helper（9 个 mlionix_* + 32 个 Playwright 工具），建议加"外部 MCP Server 注册表"：用户可添加 stdio/SSE 外部 MCP（如 Playwright、自定义工具），在 Agent 对话中按四档权限暴露；配置存加密 store，支持导入/导出 `mcpServers` JSON、启停/重启/工具发现/校验。这会让 MlioNix 的"开发者 & AI"从"接入自家"扩展到"可编排生态"。
- **四档权限卡**与**审计卡**保留在 `面向 AI 智能体` 或独立「安全治理」折叠区，避免首屏压迫；审计卡增加按来源（MCP/Local API/CLI/内置 Agent）筛选、时间范围、事件类型与"导出脱敏 CSV"。
- **文档工程**：MoreLogin 用 `local-api.yaml` 113 路由 + `API-INDEX.md` + `bundled-skills`；MlioNix 已有 `docs/public/local-api.openapi.json`（13 路径）+ `mcp-tools/*.json`（41 工具）+ `docs/mlionix-ai-developer-api.md`。建议补齐 `docs/public/llms.txt`（生成到磁盘，不只是运行时路由）与 `API-INDEX.md` 风格的关键词索引；每次发版把 OpenAPI 路径数/MCP 工具数写入 `manifest.json` 并在开发者页显示"文档与当前版本一致（sha256）"。

#### P1-4 AI 创作者中心（可选，产品化借鉴）

MoreLogin 的 Creator 是"云端 AIGC 生图/生视频"业务（`/ai/aigc/*`），与 MlioNix 的本地浏览器管理定位不同。不建议照搬云端计费生成，但可借鉴其**表单产品化**：
- 如果 MlioNix 要做"内容生成"类 AI 功能，可直接采用其布局：平台/场景/机型三段选择 → 模型/参数/素材上传（带进度/重试/上限提示）→ 提示词（`@` 引用素材、字数上限/计数）→ 结果/历史面板（缩略图、重命名、引用、下载、搜索、标签）。核心是"左配置右结果、历史可复用、积分/成本透明（`{points} 积分 生成`）"。
- 更贴合 MlioNix 的落地方式：把它做成 `AgentRunner` 的"任务模板/快捷指令"面板（例如"批量打开环境并执行 X"），而不是独立计费产品。

#### P1-5 模型/Provider 与成本可见性

- MoreLogin 有 `ai:get-providers/get-models/validate-config`、`mcpAIProviders` 字典（Provider/Model/loadEnvKey/showBaseUrl）、`{points} 积分 生成`、积分不足/模型积分已更新错误码。MlioNix 已有 `source:"mlionix"|"own"` 与 `reasoningEffort/Format`，建议补：Provider 预设列表（OpenAI/DeepSeek/OpenRouter/Anthropic/Ollama/LM Studio 的 baseUrl+默认模型+模型列表拉取）、"测试连接/验证配置"按钮、模型能力标签（是否支持图片输入/工具调用）、按会话的 token/费用显示（对齐 MoreLogin 的 `/status` 首 token 平均/输出速率/tokens 统计）。

#### P2-6 借鉴但不照抄的点（明确红线）

- **不照抄** MoreLogin 的：`.jsc` V8 字节码 + bytenode、私有加密配置、前端 RSA 公钥 `app-auth`（公钥在前端只能防误调，不是强认证）、硬编码 zip 密码/内置 API Key、扩展注入式指纹（MlioNix 的 C++ 源头指纹更正确）。
- **可以借鉴**的工程细节：`fp` per-host 噪声库 + 汉明距离 + `*_skip_hosts` + `*_keep_consistent_setting`（MlioNix 已有 0165/0168/0171 噪声补丁，可加按 host 策略表与一致性缓存）；`.checksum/.etag` 双校验与 `pending→prepared→active` 热更新回滚（MlioNix 已有 SHA-256 清单与签名更新，可补回滚）；本地 API 的 `/status` 轻量探测 + 白名单/回调地址的产品化呈现；日志脱敏字段表（MlioNix `dev-governance` 已有 `redactSensitiveText`，可补 `MCP_*`/`SCHEDULED_PLAN_*` 错误码统一映射表，前端展示友好中文提示）。

---

## 4. 前端整体优化建议（对标 MoreLogin 的组件化前端）

### 4.1 现状问题

1. **单文件巨石**：`web/app.tsx` 10,598 行 / 551 KB，包含 22 个函数组件与几乎全部页面（profiles/scripts/rpa/settings/extensions/proxies/trash/services/agent 的壳），`styles.css` 7,097 行全局样式；任何小改动都触碰大文件，review/diff 噪声大，React 重渲染边界不清（`useCallback` 仅 10 处、`useMemo` 17 处）。
2. **页面无路由/无独立 chunk**：当前是 `useState<view>` 条件渲染；无法深链到"某个环境的设置""某个 RPA 运行""某个定时计划"，刷新/崩溃恢复弱；也无法按需加载。
3. **国际化缺口**：`web/locales/zh-CN.json` 1,766 行、`ru-RU.json` 约 89 KB，但 `en-US.json` 只有 2 个键（`language.label`、`language.nativeName`）——英文界面靠 key 回退显示源文（当前源文大量是中文硬编码），英文/俄文用户体验不完整。MoreLogin 的 `umi.js` 用英文源文 key + 多语言字典（中文、英文、日文、俄文、葡萄牙文等），并且按语言切换。
4. **无组件库/设计 token 复用不足**：MoreLogin 有 CSS Modules（`xxx___hash`）+ 统一 `Modal/Button/Tooltip/Switch/Input` 组件与图标体系；MlioNix 多数是手写 className 字符串拼接（`btn xs primary`），`dev-hub.css`/`agent.css`/`rpa.css` 与 `styles.css` 之间 token 命名不统一。
5. **同步器是 WPF 原生 UI**：与 React 视觉/主题/语言割裂（见第 2 节）。
6. **大量 `confirm()`/`alert()`**：如 `agent.tsx` 用 `window.confirm`；MoreLogin 用统一确认弹窗（含危险操作红色按钮、确认文案说明后果）。

### 4.2 具体建议

- **按功能域拆目录**（渐进，不要求一次重写）：
  ```
  web/
    shell/ (导航、主题、全局快捷键、toast)
    pages/profiles/ (RosterTable、BatchBar、ProfileEditor、ProxyCell)
    pages/agent/ (AgentHost、ChatPanel、HistorySidebar、AiConnectPanel、DeveloperConsolePanel、ChannelsPanel)
    pages/rpa/ (WorkflowList、WorkflowEditor、RunsPanel、Templates)
    pages/sync/ (SyncEnvSelect、SyncControlBar、SyncSettings、BatchInput、CustomLayout)  ← 新增
    components/ (Button、Modal、ConfirmDialog、Tabs、Switch、Input、Tooltip、DataTable、EmptyState、StatusBadge)
    hooks/ (useApi、usePolling、useSSE、useI18n、useTheme)
    styles/ (tokens.css、base.css、utilities.css)
  ```
  先把 `agent` 页从 `app.tsx` 抽出来（已有 `agent.tsx`/`dev-hub.tsx`/`agent-channels.tsx` 三个文件可继续细拆），再拆 `rpa`、`profiles` 表格与批量操作；`app.tsx` 只留壳。
- **引入轻量路由**：用 hash 路由（如 `#/profiles`、`#/agent?tab=developer`、`#/rpa?tab=runs&runId=...`）或 `history.pushState`，不引入重依赖；实现"刷新后停留当前页/Tab/选中环境"。MoreLogin 的 `?tab=commander|creator` + `localStorage["ai_hub_top_tab_<userId>"]` 记忆逻辑可直接借鉴。
- **性能**：大表格（150+ 环境）使用虚拟滚动或分页（已有 100/页分页）；对行组件 `React.memo` + 稳定 key；拆分 `store.tsx` 的全局 context，避免任意状态变化触发全树重渲染；按页面 `React.lazy` + `Suspense`（Tauri 打包内联时也可用动态 import 拆 chunk）。
- **统一弹窗与确认**：实现 `ConfirmDialog`/`Modal`（带标题、危险色、确认文案、loading），替换 `window.confirm/alert`；对照 MoreLogin 的确认文案风格（说明后果："轮换后旧 Token 立即失效…"）。
- **国际化**：以英文为源文（或至少保证 key 英文），补全 `en-US.json`；清理 `zh-CN.json` 重复键（`"Admin"/"admin"` 已有重复告警）；把 `dev-hub.tsx` 中的硬编码中文接入 `t()`；语言切换即时生效并记住；MoreLogin 支持的语言列表可作目标。
- **设计 token/主题**：把现有 `--color/--space/--radius/--font` 归并到 `tokens.css`；暗色/亮色用同一套语义 token；`dev-hub.css`/`agent.css` 改为引用 token；统一图标组件（现有 `Icon/Glyph` 可扩展）；动效保持轻量（`prefers-reduced-motion`）。
- **可访问性与交互细节**：Tab 用 `role="tablist"/aria-selected`（`agent.tsx` 已做）；表单错误就近提示 + `aria-live`；复制按钮统一"已复制"反馈（MoreLogin 的 `copyToClipboard` 模式）；长任务进度条与"停止/暂停"始终可达；空状态给下一步引导（MoreLogin 的 `请选择至少一个环境`/`请先在同步器设置中勾选「同步鼠标点击事件」` 式可操作提示）。
- **前端状态与后端契约**：`web/api.ts` 2,836 行也可按域拆分（profiles/rpa/agent/dev/sync）；所有 `/ui/api/*` 错误统一为 `{ok:false,error,code}` 并在 UI 映射中文提示（参考 MoreLogin 的 `ef(e)` 错误码→文案映射函数）。
- **验收**：`bun run typecheck`、`bun test`、`dashboard-ui.test.ts`、`window-sync.test.ts` 通过；`app.tsx` 行数降到 <3,000；每个页面 chunk 独立可懒加载；en-US 与 zh-CN 键集合一致（可加测试）。

---

## 5. 路线图（建议顺序与工作量估算）

### 阶段 1（1–2 周，P0）：同步器配置统一 + 事件回执
1. TS `SyncConfig` 扩字段、C# `SidecarWireConfig/MergePartialConfig/BuildWireConfig` 对齐、废弃 C# 独立 settings 或迁移；补 `window-sync.test.ts` round-trip 测试。
2. C# 同步引擎加 `eventId` 与 `on_sync_before/on_each_window_sync_after/on_sync_after` 结构化事件；`SidecarHost` 输出 `syncEvent`；TS 提供 `/ui/api/sync/events`（SSE 或轮询）与 `perWindowHealth`。
3. 前端同步控制栏（至少主 UI 的同步状态区）展示每窗口健康与最近错误；悬浮条状态文本同步。

### 阶段 2（2–4 周，P1）：定时计划 + AI Hub 升级
1. `ScheduledPlanService`（状态机+持久化+时区重算+运行锁+握手）+ `/ui/api/scheduled-plans/*` + MCP 工具 + 侧栏「计划管理」UI + 创建/编辑弹窗。
2. `AgentRunner`：工具确认流（approvalHook + 审计）、模型角色（main/planner/executor）与 `browserUseConfig`、会话历史分组/重命名/删除、流式断线恢复（attach/replay）。
3. 开发者页重排为「开发者 / 面向 AI 智能体 / 远程 Bot」Tab；新增 Hero+自定义折叠卡、MCP 配置复制（含高级设置）、MCP Server 列表管理（外部 MCP 注册表）、CLI 版本/状态卡。

### 阶段 3（2–3 周，P1/P2）：前端拆分 + 同步器 UI 统一
1. `app.tsx` 按域拆分、hash 路由、懒加载、`ConfirmDialog`、i18n 补全、tokens 统一。
2. 同步器页面 React 化（选环境/控制栏/设置/批量输入/自定义布局），WPF 退为引擎或仅悬浮条；补主控位置/热键/避让区/自定义布局的 UI 与持久化。

### 阶段 4（持续，P2）：体验与生态
- AI Creator 式模板面板（可选）、Provider 预设与模型能力/成本显示、审计导出、webhook、OpenAPI/文档自动同步与版本显示。
- 指纹侧可借鉴 MoreLogin 的 per-host 噪声策略/一致性缓存（在 MlioNix Chromium 的 C++ 源头实现，不注入 JS）。

---

## 6. 验收清单（可直接转为测试用例）

**同步器**
- [ ] `SyncConfig` 全字段（含主控位置/热键/避让区/自定义布局/排序 4 种）经 `/ui/api/sync/config` 写入、重启后保留、C# 侧生效；不再出现 TS 与 `%APPDATA%\MlioNixSync\settings.json` 分叉。
- [ ] 主控点击产生 `eventId`；N 个从控窗口各返回 `ok/code/elapsedMs`；人为关闭一个从控后该窗口标记 `WINDOW_GONE`，其余继续同步；`on_sync_after` 汇总计数正确。
- [ ] `/ui/api/sync/events`（SSE/轮询）可按 `eventId` 关联 before/after；页面刷新可重放最近 500 条。
- [ ] 批量输入三模式、自动分列/分隔符/追加回车/清空/延迟选项与 MoreLogin 语义一致；标签页同步 150ms 错峰、200ms 逐标签打开，从控多余标签被关闭。
- [ ] 全局热键冲突检测与自定义；悬浮条与 React 控制栏状态一致；所有操作有错误提示与可恢复路径。

**AI / 开发者**
- [ ] 定时计划 6 种频率（hourly/daily/weekly/monthly/yearly/once）创建→到点触发→运行记录；时区变更重算；错过触发点按策略跳过/补跑；重启恢复；运行中重复触发被拒并提示「该计划正在运行，请稍后再试。」。
- [ ] 定时计划删除时提示「删除后不再触发新任务，已经产生的会话仍会保留。」；暂停计划编辑时弹「仅保存/保存并开启」。
- [ ] 内置 Agent 调用高风险工具（删除环境、任意 JS、导出 Cookie）必须弹确认；拒绝不执行；`always allow` 生效并可撤销；所有调用写入脱敏审计。
- [ ] AI 会话：刷新后运行中会话可恢复/回放；模型角色 main/planner/executor 可配置并生效；`browserUseConfig` 可调；每会话显示 token/耗时/费用。
- [ ] 开发者页：两个 Tab 权限门控（无 API 权限自动切 mcp、无 MCP 权限自动切 api）；Local API 状态徽标由真实端口探测驱动；Token 轮换后旧 Token 立即失效并提示更新 MCP 配置；MCP 配置复制内容与实际 helper/Token 一致。
- [ ] MCP Server 列表：添加/启停/重启/校验/工具发现/导入导出；外部 MCP 工具受四档权限约束；审计按来源筛选。
- [ ] `/api/openapi.json`、`/llms.txt`、`/llms-full.txt` 与磁盘 `docs/public/*` 的 sha256 一致并在 UI 显示版本。

**前端**
- [ ] `app.tsx` 拆分后 typecheck/test 全过；核心页面可深链、刷新不丢 Tab/筛选/分页；`en-US` 与 `zh-CN` 键集合一致；`ConfirmDialog` 替代全部 `window.confirm`。
- [ ] 150+ 环境列表滚动/批量选择流畅；主题切换无闪烁；`prefers-reduced-motion` 生效。

---

## 7. 附：关键证据位置（便于复核）

**MoreLogin 2.75.0.0（只读分析对象）**
- 同步器前端：`resources/assets/home/resource/p__sync-page__main__index.eae0b73a.async.js`、`p__sync-page__env-select__index.16261251.async.js`、`p__sync-page__console__index.7982d9fa.async.js`、`2302.b679972e.async.js`（设置）、`p__sync-page__batch-operations__index.3ac44792.async.js`；同步 SDK 封装与事件模型在 `umi.js` 模块 47040、10593、30566、5398、94042、2038。
- 同步 SDK 二进制：`resources/assets/window/envkit/sync/zx-sync-sdk.exe`（Nuitka Python 模块名：`server.sync.*`、`core.synchronizer.*`、`core.win_hook.*`、`core.win_manager.*`、`core.locator.uia.*`）；运行日志 `%APPDATA%\MoreLogin\logs\sync-sdk-logs\sync_*.log`、`http_*.log`（实测字段 `eid/b_t/e_t/c_x/c_y/s_x/s_y/scale/delay`）。
- 主进程同步器字符串：`packages/main/dist/index.jsc` 内嵌字符串 offset 630k（`Start sync-sdk port`、`sync-sdk-logs`、`sync sdk start 10s fail`）、847k（`Synchronizer current status port`、`startSync/restartSync`）、295k（`getGridViewtParameters`、`bias correction`）、3752k（`SYNC_SDK_PORT` 等状态键）、3762k（`SYNC_MAIN_*` 窗口消息）。
- 内置扩展同步处理器：`resources/assets/extension/SBBackground.zip` 解包后的 `js/bundle_background.js`（`syncTabList/syncVisitUrls/removeOtherTab/removeWhitePage/minimize/wakeup`）。
- 开发者页：`resources/assets/home/resource/routes__api__index.6644092f.async.js`（`G` Local API 卡、`Ie` CLI 卡、`An` Open API 卡、`bn/Bt` 面向 AI 智能体、`Qe` 高级设置弹窗、`Kn` Tab 容器）。
- AI Hub：`resources/assets/home/resource/p__ai-hub__index.8ad713cd.async.js`（`Om` 壳、`km` Commander、`of` 计划弹窗、`bl` payload 构造、`Ht` Creator store、`yu` Creator 面板）；`umi.js` 模块 4420（路由常量）、5694（`commander-unified-v1`/消息类型/工具名/限额 128/100）、33791（`/ai/aigc/*`、`/ai/rag/retrieve`、`/ai/product/queryAIGC`、`modelRoles`、`businessRuntime`、`browserUseConfig`）。
- 主进程 AI 调度：`index.jsc` offset 1362k–1370k（`runLocation/executionMode/targetEnvironments/planId/definitionRevision/scheduled/startedAtMs/lastRun` 等计划字段）、3635k–3647k（`mcp-config`、`scheduled-plans`、`sessionIndexStore`、`ensureEncryptedOnDisk`）、3655k–3690k（`SCHEDULED_PLAN_*`、`getNextRun`、`plan_locked`、`timer.armed`、`occurrence.dispatched/deferred/skipped`、`recomputeForTimezoneChange`、`runtime_interrupted`、`recoverPersistedState`、`core-rpc.exe` 启动路径）、1430k–1443k（`MCP_*` 错误码）、1140k（preload `AI_IPC_CHANNELS`）。
- 本地 API 文档与 Skill：`resources/dist-bin/bundled-skills/morelogin/{SKILL.md,local-api.yaml,API-INDEX.md}`（113 路由）；`resources/assets/config/modules.json`（模块版本管理）。

**MlioNix 源码（`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`，分支 `fix/omnibox-paste-enter`，HEAD `1d9d802`）**
- 同步器桥接：`window-sync.ts`（SyncConfig/mergeValidatedSyncConfig/WindowSyncController）；C#：`sync-engine/Models/ProfileItem.cs`（SyncConfig/ConfigFilePath）、`sync-engine/SidecarHost.cs`（SidecarWireConfig/MergePartialConfig/BuildWireConfig/OpenSettingsDialog）、`sync-engine/SettingsDialog.xaml(.cs)`、`sync-engine/FloatingBarWindow.xaml(.cs)`、`sync-engine/Services/GlobalInputSyncService.cs`、`CdpController.cs`、`LayoutEngine.cs`、`OmniboxAutomationHelper.cs`、`Native/Win32.cs`。
- UI API：`ui.ts`（`/ui/api/sync/*`、`/ui/api/dev/*`、`/ui/api/rpa/*`、`/ui/api/ephemeral/*`、`/ui/api/secrets/*`、`/ui/api/agent/*`）；`web.ts`（挂载 WindowSyncController/DevGovernance 等）；`web/api.ts`（同步 API 客户端 2021–2220 行）。
- AI/开发者：`dev-governance.ts`、`ephemeral-manager.ts`、`secret-broker.ts`、`agent-runner.ts`、`rpa-engine.ts`、`rpa-types.ts`、`agent/mcp-host.mjs`（`mlionix_*` 工具）、`channels/gateway.ts`；前端 `web/dev-hub.tsx`、`web/dev-hub.css`、`web/agent.tsx`、`web/agent-channels.tsx`、`web/rpa.tsx`。
- 前端：`web/app.tsx`（10,598 行）、`web/styles.css`（7,097 行）、`web/i18n.tsx`、`web/theme.ts`、`web/locales/{zh-CN,ru-RU,en-US}.json`。
- 文档：`docs/mlionix-ai-developer-api.md`、`docs/public/local-api.openapi.json`（13 路径）、`docs/public/mcp-tools/current-source.json`（41 工具）、`docs/public/manifest.json`。

> 说明：本报告为只读分析产物，未修改 MlioNix 任何源码；文中的优先级/工期为建议值，实施时请按 `AGENTS.md` 与 `AI_HANDOFF_PROMPT.md` 的硬约束（不执行 `git push`、不触碰 `identifier: com.aliasmode.plus`、不直接跑 `desktop:prepare`、同步引擎不得在钩子线程同步调 UIA/Clipboard、不得对被控窗口 `SetFocus/SetForegroundWindow`）执行。
