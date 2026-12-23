# 开发提示词：MlioNix 借鉴 MoreLogin 的 P0–P1 优化改造方案（不牺牲原有优点）

> 用途：交给开发 MlioNix 的 AI/工程师直接执行。  
> 前提：**保持 MlioNix 现有优点**——本地 profile 直启、内核级指纹（`--fingerprint-*`）、不注入检测扩展、`--disk-cache-size=20MB` 缓存上限、同步器按需启动、无启动期云端阻塞。只借鉴 MoreLogin 的工程化做法，不引入其重负担。  
> 仓库：`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`（`launcher.ts`、`window-sync.ts`、`sync-engine/`、`store.ts`、`ui.ts`、`web/`、`docs/`）。

---

## 0. 一句话目标

在**不改变 MlioNix 本地优先/轻量/指纹隔离**的前提下，借鉴 MoreLogin 的「阶段耗时观测、有界并发关闭、同步窗口后台节流豁免、磁盘缓存治理、低频模块按需化、内核启动参数精简」六项做法，降低常驻内存与启动耗时、提升多开稳定性。

**明确不做（红线）**：不引入 Electron/Node 常驻主程序；不注入 SBBackground/SBBackgroundV3 等检测扩展；不把 Cookie/Profile 改成启动期云端同步；不预装多内核版本；不照搬 MoreLogin 的 Python 同步 SDK；不默认开启 `--disable-backgrounding-occluded-windows` 等会牺牲隐私/指纹一致性的全局 flag；不降低指纹伪装强度。

---

## 1. 改造前必须了解的现状（MlioNix）

| 位置 | 现状 |
|---|---|
| `launcher.ts` 约 1775–1830 行 | 启动参数：`--remote-debugging-port`、`--remote-debugging-address=127.0.0.1`、`--user-data-dir`、`--window-size/position`、`--no-first-run`、`--no-default-browser-check`、`--disable-background-mode`、`--disk-cache-size=20971520`、`deriveFingerprintFlags(screen)`（`--fingerprint-*`、`--force-device-scale-factor`、`--ignore-gpu-blocklist` 等）、`--force-webrtc-ip-handling-policy`、`--proxy-server`/`--disable-quic`、`--load-extension`（仅已分配扩展 + 内置 helper） |
| 同上 约 1810–1820 行 | 仅当 `headless || keepAlive || preserveBackgroundPriority || forwardedArgs.length>0` 时加 `--disable-renderer-backgrounding`；注释明确“turn them off let a hidden tab run 10ms timers ~98 times/s … pages can measure” → **不能全局去掉节流** |
| `launcher.ts` 约 4622 行 | 已有 `CONCURRENCY = 8` 用于某种批量启动/探测 worker 池 |
| `launcher.ts` 1164、4113 行 | 同一 profile 的并发 `start()`/`stop()` 会合并（coalesce），需保持 |
| `launcher.ts` 约 565–580 行 | `AUTOMATION_RUNTIME_LAUNCH_ARGS` 里已有 `--disable-background-networking`、`--disable-sync`、`--js-flags=--max-old-space-size=512` 等（仅自动化运行时） |
| `store.ts` / `ui.ts` | SQLite/配置存储，`%APPDATA%\com.mlionix\profiles\<id>` 为 profile 目录；无云端 Cookie 同步 |
| `sync-engine/` | C#/.NET 10 WPF 同步器，`GlobalInputSyncService`、`Win32InputBackend`、`CdpController`、`LayoutEngine` 等；`mlio-sync-engine.exe` 仅在打开同步器窗口/开始同步时拉起 |
| `window-sync.ts` | 主程序拉起同步器 sidecar；进程退出检测/状态重置；`ensureSidecar`、`openStandaloneWindow` |

> 改造前先 `git status` / `git diff`，仓库可能有其他并行改动；**不要 commit/push**（除非用户明确要求）。

---

## 2. P0 任务（先做，低风险高收益）

### P0-1 启动/关闭分阶段耗时埋点（观测先行）

**目标**：能量化每个环境“慢在哪”，并为后续优化提供回归基线。

- 在 `launcher.ts` 的启动链路加计时点（`performance.now()` / `Date.now()`）：
  - `t0` 发起 start（进入 `start()`）
  - `t1` 进程 `spawn` 返回 / PID 获得
  - `t2` 调试端口首次可用（现有探测 CDP `/json/version` 处）
  - `t3` 首次页面目标就绪 / 首个 `Page.loadEventFired` 或 `document.readyState==='complete'`
  - `t4` 扩展加载完成（`resolveExtensionsForLaunch` + 进程参数拼完/扩展就绪）
  - 关闭路径：`stop()` 发起 → 进程退出确认 → 端口/临时文件清理完成
- 写入现有日志（`logs/`）或新增结构化日志（JSON 行）：`{ts, profileId, phase, elapsedMs, ok, error?}`；字段可扩展但不要打印 Cookie/密码/Token 等敏感值。
- 在 UI 或诊断页可汇总：最近 N 次启动 P50/P90/Max 各阶段耗时（可选；至少日志可查）。
- **验收**：启动 3 个环境后日志能明确区分“进程创建 / CDP 就绪 / 首屏 / 扩展”各自耗时；无敏感信息泄漏；不增加可见延迟（埋点异步写日志）。

### P0-2 关闭环境改为有界并发池 + 后台清理

**目标**：借鉴 MoreLogin `browser close pool size 5`，批量关闭更快、UI 不卡、句柄/端口及时释放。

- 新增 `closePool`（`SemaphoreSlim(maxConcurrent: 5)` 或可配置 `closeConcurrency`，默认 5，范围 1–8）：
  - 批量关闭（关闭全部/多选关闭/退出应用）时并发度受限地执行“发关闭信号 → 等进程退出（超时后强杀）→ 清理临时文件/端口映射”。
  - 单环境关闭仍走原路径，保证 `stop()` 与 `start()` 的 coalesce 语义不变。
  - 与 `start()` 互斥：同一 profile 正在关闭时，新的 `start()` 等待或拒绝（沿用现有状态机，不破坏 `requireUnchangedProfile` 等校验）。
- 清理动作放后台（不阻塞 UI 线程）：端口释放、`userDataDir` 临时锁/临时扩展 junction（`cleanupManagedPersistentExtensions` 已有）、Crashpad 残留等。
- **验收**：同时关闭 10 个环境，总耗时明显低于串行；UI 不冻结；无残留 `chrome.exe`；同一环境关闭后立刻重启正常；不引入端口冲突。

### P0-3 同步窗口后台节流豁免（按需、可逆、不改指纹）

**目标**：借鉴 MoreLogin `--disable-backgrounding-occluded-windows` 的效果，但只对**正在参与同步**的窗口生效，非同步环境保持默认节流以省 CPU。

- 现状注释明确：全局加该 flag 会让被遮挡窗口保持“可见”，页面可通过计时器测出异常（指纹暴露），且更耗 CPU → **不能全局开启**。
- 方案：
  - 在同步会话生命周期内，对**当前被同步的窗口**应用后台节流豁免；同步停止/暂停/窗口移出同步后撤销。
  - 由于 Chromium 启动参数不可热改，优先评估两种实现：
    1. **重启窗口生效**：进入同步时若窗口未带豁免标记，记录并在下次启动该环境时追加 `--disable-backgrounding-occluded-windows`（需产品确认可接受重启）；退出同步后下次启动去掉。
    2. **CDP/页面级替代**：不重启，使用 `Emulation.setFocusEmulationEnabled` / `Page.setWebLifecycleState('active')` / `Emulation.setAutoDarkModeOverride` 等可控能力保持活跃（仅评估对定时器/遮挡节流的实际效果，避免伪造可见性导致指纹异常）。
  - 若两种都不可靠，**明确记录“不采用全局 flag”**，仅保留 `--disable-renderer-backgrounding` 的现有条件触发，并写清原因。
- 约束：不得改变 `navigator`/计时器/可见性指纹；非同步环境默认节流；`headless`/自动化运行时现有参数保持。
- **验收**：同步中的被遮挡窗口输入/滚动/脚本计时不因遮挡降频；同步停止后恢复默认节流；指纹检测页（可见性/计时器）在非同步环境与改造前一致。

### P0-4 磁盘缓存治理与维护动作

**目标**：保持 `--disk-cache-size=20MB` 优点，补充可维护的缓存清理；降低磁盘占用与启动 IO。

- 保持现有 `--disk-cache-size=20971520`（20MB）；可评估是否同时加 `--media-cache-size=20971520`（注意与自动化运行时参数一致性，避免影响指纹）。
- 新增维护能力（设置页/诊断页按钮或 CLI/API）：“清理空闲环境缓存”：
  - 仅清理缓存类目录：`Cache`、`Code Cache`、`GPUCache`、`GrShaderCache`、`ShaderCache`、`DawnCache`、`DawnGraphiteCache`、`Service Worker/CacheStorage`（谨慎评估）；
  - **保留**：`Cookies`、`Network/Cookies`、`Local Storage`、`IndexedDB`、`WebStorage`、`Login Data`、`Preferences`、扩展数据；
  - 仅处理**未运行**的环境（检查进程/端口/锁）；运行中跳过并报告；
  - 统计清理前后大小并写日志；默认不自动执行（避免误删），可在设置提供“退出时清理缓存（可选，默认关）”。
- 评估定期清理旧运行时/旧内核目录（若 MlioNix 支持多运行时）；**不预装多内核版本**。
- **验收**：清理后环境可正常启动、登录态保留；运行中环境不被触碰；清理有日志与统计；不改变默认行为。

---

## 3. P1 任务（P0 稳定后做）

### P1-1 低频模块懒加载 / 按需进程 + 同步器空闲退出

**目标**：借鉴 MoreLogin 模块拆分思路（env-kit / sync-sdk / core-rpc 独立），降低常驻内存，但不照搬 Electron/Python。

- 梳理 MlioNix 主程序与 `mlionix-sidecar.exe` 当前常驻职责：把 AI workbench、RPA、cloud-cache、自动更新检查等低频功能改为**懒加载**或**按需子进程**（首次使用时拉起，空闲 N 分钟退出；N 可配置，默认如 10 分钟）。
- 同步器：保持“打开窗口/开始同步才拉起 `mlio-sync-engine.exe`”；增加**空闲自动退出**（无同步任务且窗口关闭后立即退出，现有已按需；若存在常驻等待，改为空闲超时退出），并确保退出时释放钩子（`WH_MOUSE_LL`/`WH_KEYBOARD_LL`）与端口。
- 不要引入新的大运行时；若未来考虑把浏览器生命周期管理下沉为独立小守护进程（类 env-kit，Go/Rust 单二进制），仅作为 P2 备选，不在 P1 实施。
- **验收**：仅打开主程序不启动 AI/RPA/同步器时，常驻进程数与内存低于改造前；首次打开对应功能正常；空闲退出后再次打开可恢复；同步器关闭后无残留进程/钩子。

### P1-2 内核启动参数精简（A/B 验证，低风险项）

**目标**：借鉴 MoreLogin 裁剪低风险 feature，减少 CPU/内存，但不影响指纹与功能。

- 候选（逐项 A/B，带开关，默认仅启用无副作用项）：
  - `--disable-features=TFLiteLanguageDetectionEnabled`（语言检测）
  - `--disable-features=TabHoverCards`（标签悬停卡片）
  - `--disable-features=AutofillEnableToolbarStatusChip`（自动填充工具条状态）
  - 评估 `--disable-background-networking`（谨慎：可能影响组件更新/安全浏览，需确认不影响指纹与登录）
  - 评估 `--disable-sync`（仅对不需要 Chrome 同步的环境；MlioNix 本身不依赖）
- **不要动**：Cookie/SameSite、登录、WebRTC、指纹相关 feature、`--force-device-scale-factor`、`--fingerprint-*`、`--ignore-gpu-blocklist` 等。
- 所有新增 flag 必须通过现有 `deriveFingerprintFlags`/启动参数组装集中管理，带配置开关与回滚；记录“启用后与基线指纹检测页对比无差异”。
- **验收**：默认配置下指纹检测结果（Canvas/WebGL/Audio/ClientRects/Timer/Visibility 等）与改造前一致；内存/CPU 有可测改善（日志或任务管理器采样）；任一 flag 可单独关闭。

### P1-3 非同步、非主控环境的后台标签休眠/丢弃

**目标**：多开时显著省内存，同时不影响同步。

- 仅对**未参与同步、非主控、且用户一段时间未交互**的环境/标签页启用：
  - 优先用 CDP `Page.setWebLifecycleState({state:'frozen'})` 或 `Target.setAutoAttach` 管理（需评估版本支持与恢复语义）；或 Chromium 自带 Memory Saver 类能力（如可用）。
  - 排除：同步中的窗口、主控窗口、正在执行 RPA/自动化任务、有未提交表单/媒体播放/弹窗的页面（可通过启发式或用户白名单）。
- 必须可逆：切回该环境/标签时立即 `active` 并恢复；页面状态保留（不丢输入/登录）；记录冻结/恢复日志。
- 若当前 Chromium 运行时/指纹要求不允许冻结（可能导致页面可见性/计时器异常被检测），则**只做“建议关闭闲置标签”的提示**，不自动冻结。
- **验收**：20+ 环境多开时内存明显下降（记录前后数据）；同步窗口不受影响；恢复后页面可交互；指纹检测页无异常。

### P1-4 启动并发与失败隔离（借鉴有界并发，不借鉴串行阻塞）

- 批量启动（多选启动/自动登录等）使用有界并发（建议默认 3–5，可配置；与现有 `CONCURRENCY=8` 的用途区分，避免叠加放大）。
- 每个环境独立超时与失败隔离：一个环境启动失败/超时不影响其他环境；失败原因写入日志并在 UI 标记（复用现有 `start()` 错误状态）。
- 保持 `start()` 同 profile coalesce、启动前 `requireUnchangedProfile` 校验、端口分配唯一性、代理/扩展初始化顺序不变。
- **验收**：同时启动 10 个环境，无端口冲突/串号/指纹串用；单个失败不拖垮批次；总耗时优于纯串行且不超过并发上限。

---

## 4. 红线与回归要求（必须写进 PR 说明）

1. **不牺牲 MlioNix 原有优点**：
   - 本地 profile 直启、无云端 Cookie/Profile 强同步阻塞；
   - 内核级指纹参数与隔离不变（改造前后对同一 profile 跑指纹检测页对比：Canvas/WebGL/Audio/ClientRects/Timezone/Locale/HardwareConcurrency/WebRTC/Screen 等一致）；
   - 不注入 MoreLogin 式检测扩展；`--load-extension` 仍仅加载已分配扩展与内置 helper；
   - 保持 `--disk-cache-size=20MB`、`--disable-background-mode`、`--no-first-run` 等现有参数语义；
   - 同步器仍按需启动，不变成常驻重进程。
2. **不照搬 MoreLogin 重负担**：不引入 Electron/Python SDK/多内核预装；不做关闭时打包上传；不默认关闭后台节流/可见性（会暴露指纹）。
3. **兼容性**：旧配置/旧 profile 直接可用；`settings.json`/SQLite 新字段有默认值与迁移；Windows 10/11、现有 Chromium 运行时版本通过。
4. **测试**：
   ```powershell
   cd E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode
   bun test
   bun run typecheck
   # sync-engine（若涉及）
   cd sync-engine; dotnet build -c Release; dotnet publish -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o <temp>
   <exe> --selftest
   ```
   另加人工/自动化验证：单环境启动、10 环境并发启动、10 环境并发关闭、同步中遮挡窗口输入、指纹对比页、缓存清理后登录态保留、空闲自动退出。
5. **不 commit/push**（除非用户明确要求）；改动前看 `git status`，避免覆盖并行改动；报告改动文件、测试结果、风险与回滚方式。

---

## 5. 交付物清单

- [ ] P0-1：启动/关闭阶段耗时埋点（日志字段、采样汇总）
- [ ] P0-2：有界并发关闭池（默认 5）+ 后台清理 + 互斥处理
- [ ] P0-3：同步窗口后台节流豁免方案（按需/可逆/不改指纹；或明确不采用全局 flag 的评估结论）
- [ ] P0-4：磁盘缓存治理（保留 20MB 上限 + 手动/可选自动清理缓存类目录，保留登录数据）
- [ ] P1-1：低频模块懒加载/按需进程 + 同步器空闲退出
- [ ] P1-2：内核 feature 精简 A/B（带开关与指纹回归）
- [ ] P1-3：非同步环境后台标签休眠/丢弃（或降级为提示的评估结论）
- [ ] P1-4：批量启动有界并发 + 单环境超时/失败隔离
- [ ] 回归报告：指纹对比、内存/启动耗时前后对比、测试命令结果
- [ ] 更新 `docs/`（实现说明与开关/回滚方式）

---

## 6. 证据与参考（MoreLogin 实测口径，2026-12-23）

| 项 | 证据 |
|---|---|
| MoreLogin 关闭池 | `%APPDATA%\MoreLogin\logs\env-kit.2026-12-23.out`：`set close browser pool size` size=5；`init browser close pool, size: 5` |
| MoreLogin 启动阶段 | 同上 `elapsed`：cookie P50 1.67s / avg 3.70s / max 110.2s；profile 0–2ms；total P50 1.72s / max 110.4s（1142 次样本） |
| 慢启动根因 | `download cookie`（`cdn-ml-env.yoxuba.com//cookie/<id>_` 预签名 S3）→ 110s 后 `warn init ... unexpected EOF`；关闭时 `upload cookie`（约 240–290KB）/`upload profile`（约 16–18MB，打包 3.9s + 上传 4–6s） |
| MoreLogin 常驻基线 | Electron 12 进程 ~1.70GB WS + env-kit 39MB + zx-sync-sdk 80MB + core-rpc 65MB ≈ 1.9GB |
| MoreLogin 每环境缓存 | `F:\.MoreLogin\cache\chrome_<id>` ≈ 2.0GB（Service Worker 544MB、Code Cache 534MB、Cache 269MB、Extensions 195MB…） |
| MlioNix 单环境实测 | profile 1（含 OKX 钱包扩展）：16 进程 WS ≈ 2.5–3.0GB（renderer 9 个 1.77GB、GPU 318MB、browser 282MB、utility 154MB）；profile 磁盘 0.11–0.41GB |
| MlioNix 常驻基线 | mlionix 38MB + sidecar 148MB + taskbar helper 32MB ≈ 0.2GB |
| MlioNix 启动参数 | `launcher.ts` 1775–1830：`--disable-background-mode`、`--disk-cache-size=20971520`、`deriveFingerprintFlags`、按条件 `--disable-renderer-backgrounding`；4622 行 `CONCURRENCY = 8`；565–580 行自动化运行时参数（`--js-flags=--max-old-space-size=512` 等） |

> 结论口径：同配置同负载下 MlioNix 更轻（常驻基线少约 1.7GB、每环境磁盘缓存小 5–10 倍、启动无云端阻塞）；但 MlioNix 单环境在重页面/多扩展下也可达 2.5–3GB，说明页面与扩展是内存主导，优化需以实测埋点为依据。
