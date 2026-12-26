# MlioNix 内核改造任务书（合并单文件）

> 生成日期：2026-12-26  
> 适用对象：接手 MlioNix 内核/应用层改造的 AI 或工程师  
> 合并来源：`B5-full-research-backlog.md`（全部剩余项调研）+ `B4-P1-speech-locale-design.md`（SpeechVoices 本地化设计）+ `B4-P0A-device-memory-implementation.md`（已完成项，避免重复）+ `B4-threeway-behavior-matrix.md`（实测证据）  
> 本文是自包含任务书：**只读本文件 + 访问 `aliasmode-chromium` 与 MlioNix 仓库即可开工**，无需再读 B0–B3。

---

## 0. 先看这里（执行摘要）

| 项 | 是否需重编内核 | 状态 |
|---|---|---|
| **P1 SpeechVoices 按指纹 locale 本地化（路线 A）** | **✅ 必须重编**（voices 数据编译进 chrome.dll） | **待做（唯一内核改造项）** |
| P2 TLS ciphers 透传、DNT | ❌ 应用层 | 待做 |
| P2 `--fingerprint-geolocation` | 155 需重编/升级；**159 已支持（免重编）** | 待做（建议走 159） |
| P2 电池/蓝牙现状实测 | ❌ 应用层验证 | 待做（先测） |
| P2 工程能力（启动诊断、代理出口监控/block、CRX3 校验、加密备份/回收站/CSV、th/fr/hi 语言） | ❌ 应用层 | 待做 |
| P3 端口扫描保护 | 155 需重编；**159 已支持 `--mlionix-closed-loopback-ports`（免重编）** | 可选（建议走 159 + 传开关） |
| P3 设备名/MAC | 部分需补丁（MAC 无补丁） | 可选（先实测暴露面） |
| P3 逐站点 Canvas/WebGL 校准（RealFpItems 式） | ✅ 需重编 | 可选（仅当检测需要） |
| MoreLogin 动态样本 | ❌ 仅研究/取证 | 可选（需用户配合启动 MoreLogin 环境抓 init.json） |
| **P0-A `--fingerprint-device-memory`** | 内核已支持；**已完成应用层**（勿重复） | ✅ 已完成（含 Edit UI/云端/测试） |

**结论：全部项中，只有 P1 SpeechVoices 本地化必须重编内核；P2 全部为应用层；P3 的端口扫描保护/geolocation 在 159 内核已支持（应用层传开关即可）；逐站点校准与 MAC 若要做才需补丁重编。**

---

## 1. 背景与目标

- 目标：收集 **MoreLogin** 与 **Prism Browser** 的内核优点，改进 MlioNix（不牺牲 MlioNix 原有优点）。
- 已完成研究阶段 B0–B4（基线、MoreLogin 渲染端字段、env-kit/内核静态证据、差距矩阵、三方行为矩阵、P0-A 实现）。
- 本文档把剩余所有项合并成一份可执行任务书，供 AI 直接动工。
- **红线**：不引入 Electron/Python SDK/多内核预装；不注入检测扩展；不把 Cookie/Profile 改成启动期云端同步；不降低指纹强度；保持本地 profile 直启、`--disk-cache-size=20MB`、Tauri 轻量、同步器/API/MCP 免费、Apache-2.0。**clean-room**：只参考思路/公开行为，不复制 Prism MITNC 代码/补丁文件，不复制 MoreLogin 反编译代码。

---

## 2. 关键证据与现状（精简版）

### 2.1 三方行为矩阵（2026-12-26 实测，Windows 有头、同一安全上下文页面、同一 CDP 探针）

| 字段 | MlioNix 155（seed 2882600168，zh-CN） | Prism 144（seed 2882600168，zh-CN） | Prism 144（seed 123456，zh-CN） |
|---|---|---|---|
| UA | Chrome/155.0.0.0 | Chrome/144.0.0.0 | Chrome/144.0.0.0 |
| languages | `zh-CN,zh` | `zh-CN,zh,en-US,en` | 同左 |
| hardwareConcurrency / deviceMemory | 8 / 8 | 8 / 8 | 8 / 8 |
| DPR | 1（显式 `--force-device-scale-factor=1`） | 1.3125（宿主缩放） | 1.3125 |
| **SpeechVoices** | **22 个多语言**（windows-en-us.pt-br 目录：en-US 4 + pt-BR 3 + de-DE/en-GB/es-ES/es-US/fr-FR 等） | **3 个 zh-CN**（Microsoft Huihui/Kangkang/Yaoyao） | **3 个 zh-CN** |
| WebGL UNMASKED | GTX 1650（seed 2882600168） | RTX 4090 | RTX 5080（seed 123456） |
| WebGPU adapter | nvidia/turing | nvidia/ada | nvidia/blackwell |
| Canvas 像素哈希 | 2372692927 | 2202720422 | 274491483 |
| Canvas 回读（toBlob/toDataURL 解码） | = 像素哈希 ✅ | = 像素哈希 ✅ | = 像素哈希 ✅ |
| Canvas 跨上下文（主/iframe/OffscreenCanvas/Worker） | 全一致 ✅ | 全一致 ✅ | 全一致 ✅ |
| AudioContext | 597574020（随 seed 变） | 953940739 | 953940739（同值） |
| DNT | null | null | null |

**结论**：
- MlioNix 155 已对齐：Canvas 跨上下文/序列化回读/种子分散、WebGL/WebGPU 同厂、Audio 噪声（`--fingerprint-noise` 默认开启，随 seed 变）、ClientRects/文本噪声（实测同 seed 稳定/异 seed 分离，每字体 1–4‰）、DPR 显式 1。
- **唯一明确落后 Prism 的点：SpeechVoices 不随 `--fingerprint-locale` 本地化**（Prism zh-CN 3 个 zh-CN 语音；MlioNix zh-CN 仍 22 个多语言语音）。
- Prism 在未启用 `--fingerprint-noise` 时 Audio 两 seed 同值；MlioNix 默认开启噪声，此项 MlioNix 更默认安全。
- MoreLogin 148.2 内核无法脱离 env-kit 加密 `init.json`/superBrowser IPC 直启（静态证据见历史文档，本文不展开）。

### 2.2 SpeechVoices 根因（源码级）

- 语音数据：`aliasmode-chromium/resources/profiles/dispersion/voices.json`，`schema: apostate/dispersion/1`，`axis: voices`，`conditioned_on: [platform, os_release, languages]`，共 21 个 option_sets。
- **Windows 的 voices option_sets 只有 `languages: en-US`、`en-GB` 和空串三种键**；没有任何 `zh-CN`/`de-DE`/`ja-JP` 等 locale 键。
  - 每个 option 的 `value.speech.voices` 是 Windows 参考机的语音列表：`windows-en-us` = 22 个（3 个 OneCore en-US：David/Mark/Zira + 19 个 network voices，含 zh-CN/de-DE/ja-JP 等 Google 网络语音，`local_service:false`）。
  - `windows-en-us.pt-br` = 24 个（多出 pt-BR 3 个本地语音）；`windows-en-us.de-de` = 25 个。
- compositor（`0081-apostate-profile-compositor.patch` 的 `ProjectLanguages()`，约 211–227 行）：把 `--fingerprint-locale` 的 accept-languages 投影到 voices 表的 `languages` 键；找不到 `zh-CN` 键 → 返回空串 → 落到 `languages:""` 的 option_set（options 与 en-US 相同）→ seed 抽到 `windows-en-us.pt-br` 等。**这就是 zh-CN 下 22 个多语言语音的原因。**
- 数据由 `scripts/generate-dispersion-tables.py` 编译为 C++ 表（输出注释：Produced by scripts/generate-dispersion-tables.py from resources/profiles/dispersion/*.json and corpus/anchors/*.json）嵌入 `chrome.dll`。
- **实验验证**：复制 155 运行时到临时目录，修改副本 `voices.json` 新增 zh-CN option_set → `--fingerprint-explain` 仍 `voices windows-en-us`；再**删除副本 voices.json** → 仍 `windows-en-us` → **运行时磁盘文件不生效，必须改数据/源码并重编**。
- 159-mlionix.1 的 `--fingerprint-explain` 在 zh-CN 下仍输出 `windows-en-us` → 升级 159 也不能解决 SpeechVoices。

---

## 3. 待执行任务清单

### 3.1 P1（唯一必须重编内核）：SpeechVoices 按指纹 locale 本地化

#### 推荐路线 A：数据驱动 —— 增加 locale 专属 voices option_sets

1. 在 `aliasmode-chromium/resources/profiles/dispersion/voices.json` 为 `platform: windows` 增加 locale option_sets：
   - 键：`{platform:"windows", os_release:"windows-11"|"windows-10-22h2"|"windows-11-22h2", languages:"zh-CN"}`（先做 zh-CN；之后按同样方式加 de-DE/ja-JP/fr-FR/es-ES/ru-RU/tr-TR/uk-UA/vi-VN/pt-BR/es-MX 等）。
   - 每个 option：`value.speech.voices` 填该语言 Windows 参考机真实本地语音清单；zh-CN 参考（Prism 144 实测命名，数据需自行按 Windows 真实语言包测量/整理，clean-room）：
     ```json
     {"default": true,  "lang": "zh-CN", "local_service": true, "name": "Microsoft Huihui - Chinese (Simplified, PRC)"},
     {"default": false, "lang": "zh-CN", "local_service": true, "name": "Microsoft Kangkang - Chinese (Simplified, PRC)"},
     {"default": false, "lang": "zh-CN", "local_service": true, "name": "Microsoft Yaoyao - Chinese (Simplified, PRC)"}
     ```
   - 保留 `languages:""` 的兜底 option_set（未测量 locale 仍回落）。
   - 若要保留 seed 分散：同一 locale option_set 可给多个候选 option（如 windows-zh-cn-a/b），否则同 locale 下所有 seed 语音相同（可接受）。
2. 重新生成表：`python3 scripts/generate-dispersion-tables.py --data-root <repo> --out-cc <path> --out-h <path>`（见脚本头部说明；可能需要同步 `catalogue.json` 的 `catalogue_id`/`browser_build`/校验）。
3. 构建：`scripts/bootstrap.sh` → `fetch-sources.sh` → `apply-patches.sh` → `configure.sh` → `build.sh` → `package-artifact.sh`（Windows 需 VS 2022 C++ 工具链 + 约 70GB 磁盘 + 数小时；建议 GitHub Actions）。
4. 发布：更新 `build/MANIFEST.lock`、发布 SHA-256；MlioNix 端更新 `mlionix-chromium.ts` 的 release URL / `archiveSha256` / `executableSha256`。
5. 验收：见 §4。

#### 备选路线 B（代码，风险较高）

- compositor 或 profile 生成处：拿到 seed 抽出的 `speech.voices` 后按 `--fingerprint-locale` 主语言过滤/替换（`0082-apostate-compositor-tests.patch` 有 voices 轴测试）。
- 需改 C++ 与测试，风险高于路线 A；可作“无对应 option_set 时过滤无关语言”的兜底（注意不要出现 0 语音）。

#### 不可行方案

- `--apostate-profile`（含 `speech.voices`）会**完全抑制 seed 组合**（文档明确 authored profile 与 `--fingerprint` 不能组合），会丢失 seed 的 GPU/屏幕/字体等组合身份，不可用。

### 3.2 P2 低风险应用层（不需要重编内核）

| 项 | 现状 | 做法 | 注意 |
|---|---|---|---|
| **TLS ciphers 透传** | MlioNix 无；MoreLogin 用 `--cipher-suite-blacklist=%s`（env-kit 字符串确认） | 应用层给 profile 增加 ciphers 配置（或全局设置）→ `launcher.ts` 组装参数时加 `--cipher-suite-blacklist=<value>`；UI 可参考 MoreLogin「禁用 TLS 协议：默认/自定义」 | 校验格式，避免注入/破坏 TLS 连接；默认不传保持现行为 |
| **DNT（Do Not Track）** | MlioNix 无；chrome.dll 含 `enable_do_not_track` 偏好 | 应用层写 Preferences（`enable_do_not_track: true/false`）或启动开关；实测 `navigator.doNotTrack` 与 DNT 请求头 | 先用 155 内核实测哪种方式生效；默认关闭（现状 null）保持兼容 |
| **`--fingerprint-geolocation` 开关** | MlioNix 未传；155 内核无该开关（155 补丁止于 0173、chrome.dll 无字符串）；**159-mlionix.1 已含**（补丁 0175，`chrome.dll` 有 `fingerprint-geolocation`） | 方案 1：应用层对 159 内核传 `--fingerprint-geolocation=lat,lon,acc`（需确认 geo 坐标来源：代理城市级坐标）；方案 2：155 上回移 0175 补丁并重编（不推荐，建议走 159） | 开关不授予权限，页面仍走正常权限提示；格式 `LAT,LON[,ACC]`，ACC 默认 50m；默认 Off 保持兼容 |
| **电池/蓝牙现状实测** | 155 默认 `battery: absent`（desktop，`--fingerprint-explain` 确认）；蓝牙 `0017/0025` 补丁已跟随平台（Win/mac 暴露 WebBluetooth） | 实测 155 有头下 `navigator.getBattery()` 与 `navigator.bluetooth` 的当前值；判断默认是否已满足“隐私”需求；如需显式开关再评估（可能需内核/偏好） | 先测再定，不盲目加开关 |

### 3.3 P2 工程能力（借鉴 Prism，纯应用层）

| 项 | 做法 |
|---|---|
| **启动诊断** | 借鉴 Prism `diagnose(id)`：进程占用/遗留、数据目录身份、内核可执行/完整性、扩展、磁盘阈值（<200MB error / <1GB warning）、代理可用性/过期（>24h 警告）、出口 IP 变化、时区一致性、WebRTC、硬件/渲染策略；UI 展示 + 日志 |
| **运行期代理出口监控 + block 策略** | 定期（如 5 分钟）复检代理出口；认证失败或 60 秒内连续 3 次失败告警；`proxyExitPolicy: warn|block`；出口 IP 变化按策略处理 |
| **CRX3 签名校验** | Chrome Web Store 扩展下载后校验 CRX3 签名（CRX3 magic/header/proof/公钥）再安装；限制大小（如 200MB） |
| **加密备份 / 回收站 / CSV 全量校验** | 加密导出包、导入为新环境、回收站；CSV 批量导入先校验全部数据（任一行错误不创建） |
| **界面语言 th/fr/hi** | 当前 10 种（zh-CN/zh-TW/en-US/ja-JP/tr-TR/vi-VN/es-LA/pt-BR/ru-RU/uk-UA），补 泰语/法语/印地语 → 13 种；参考 `docs/MlioNix-参考MoreLogin软件界面语言切换实现.md` 与 Prism `i18n.ts` 结构；Tauri 托盘/原生菜单本地化（当前 `src-tauri/src/lib.rs` 硬编码中文） |

### 3.4 P3 高成本（按检测需求，可选）

| 项 | 是否需重编 | 说明 |
|---|---|---|
| **端口扫描保护** | 155 需重编；**159 已支持，免重编** | 159-mlionix.1 chrome.dll 含 `mlionix-closed-loopback-ports` 开关（补丁 0176-network-listed-loopback-ports-answer-as-closed）：`--mlionix-closed-loopback-ports=<ports 与 a-b 范围>`，让页面访问列出的 127.0.0.0/8、[::1]、localhost 端口时表现为 closed（同错误/时序，不触达服务）；覆盖 fetch/XHR/子资源/iframe/CORS preflight/WebSocket/TURN over TCP+TLS；仅 http(s) 页面或更公开地址空间的 opaque origin 生效，浏览器自身/扩展/loopback 页面不受影响。用 159 时应用层传开关即可（需确认白名单语义） |
| **设备名 / MAC** | 部分需补丁 | MoreLogin `deviceName/macAddress: 自定义/真实/基于UA匹配`；aliasmode-chromium 有 hostname/deviceName 相关补丁（部分），MAC 无补丁。先实测 MlioNix 155 暴露面（WebRTC mDNS 等）；若仅 mDNS 可评估参数；MAC 需内核补丁 |
| **逐站点 Canvas/WebGL 校准（RealFpItems 式）** | ✅ 需重编 | MoreLogin 内核 `canvas_fingerprint_info{url_regex,need_hash,drew_text,is_cpu}`、`hanming_distance`、`square_side_length`、`skip_hosts`；MlioNix 只有 seed 噪声。需 C++ 补丁 + 站点校准数据，维护重；仅当 P1/P2 完成后仍不满足检测需求再做 |

### 3.5 MoreLogin 动态样本（可选，需用户配合）

- MoreLogin 148.2 内核需 env-kit 加密 `init.json`/superBrowser IPC 才能启动；直接裸启立即退出。
- 需经 MoreLogin 客户端启动一个环境（账号交互），再对其 `--remote-debugging-port` 做 CDP 探测；或做文件系统监控抓 `init.json` 的写入路径/加密/生命周期。
- 纯研究/取证，不阻塞施工。

---

## 4. P1 验收标准（重编后）

| 用例 | 期望 |
|---|---|
| `--fingerprint-locale=zh-CN`，Windows persona | `speechSynthesis.getVoices()` 仅 zh-CN 语音（Huihui/Kangkang/Yaoyao），数量 ≥1，无 de-DE/es-ES/fr-FR 等无关语言 |
| `--fingerprint-locale=en-US` | 保持现有 windows-en-us* 行为（含 network voices） |
| `--fingerprint-locale=ja-JP / de-DE / …` | 对应语言本地语音清单（按新增 option_sets） |
| 未指定 locale / 未测量 locale | 回落到现有 `languages:""` 行为（不变） |
| 同 seed 两次启动 | 语音清单/顺序完全一致（确定性） |
| 不同 seed | 同 locale option_set 内仍可分散（若提供多个 option）；只有 1 个 option 则同 locale 相同（可接受） |
| 跨上下文 | 主文档/iframe/Worker 的 `getVoices()` 一致 |
| 回归 | Canvas/WebGL/Audio/WebGPU/`--fingerprint-noise` 测试与第三方检测不下降 |

探针：`docs/kernel-research/scripts/ml_b2_probe_headful.mjs` / `ml_b3_probe.mjs`（同安全上下文页面 `http://127.0.0.1:8777/`，CDP 采集 voices/Canvas/WebGL/WebGPU/Audio/DOMRect/字体）；也可用 `--fingerprint-explain` 快速看 `voices` 行（应变为 `windows-zh-cn` 等）。

---

## 5. 构建与仓库信息

- 内核仓库：`https://github.com/aliasmode/aliasmode-chromium`（补丁/脚本/数据；本地临时克隆可放 `%TEMP%\aliasmode-chromium`）
- 构建脚本：`scripts/bootstrap.sh` → `fetch-sources.sh` → `apply-patches.sh` → `configure.sh` → `build.sh` → `smoke-binary.sh` → `package-artifact.sh`
- Windows 构建：VS 2022 C++ 工具链 + 约 70GB 磁盘 + 数小时；本机有 VS 2022、磁盘 C 58.8GB / D 233GB / E 291GB / F 246GB（未检出 Chromium 源码，需先 fetch）；建议 GitHub Actions
- 当前内核：MlioNix 内置 155.0.8059.85-mlionix.5（`mlionix-chromium.ts`：`OWN_VERSION=155.0.8059.85`、`OWN_RELEASE=aliasmode.5`、archive/executable SHA-256 已钉）；本机另装 155.0.8059.85-mlionix.6、159.0.8154.34-mlionix.1
- 155 `aliasmode.5` 补丁系列止于 0173；**0175（geolocation）、0176（closed loopback ports）、0177（media）只在 159/main**
- 159-mlionix.1 已含：`--fingerprint-geolocation`、`--mlionix-closed-loopback-ports`、`--fingerprint-device-memory`、`--fingerprint-noise` 等
- MlioNix 仓库：`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`；注意工作区有他人未提交改动（`ui.ts`、`web/app.tsx`、`web/api.ts`、`src-tauri/*`、`web/locales/*` 等），改动前先 `git status`/`git diff`，不要覆盖；**不 commit/push**（除非用户明确要求）

---

## 6. 已完成项（勿重复做）：P0-A `--fingerprint-device-memory`

- 现状：MlioNix 155 内核已支持 `--fingerprint-device-memory`（实测 2/4/8/16/32 原样、64 钳制 32、256 崩；`navigator.deviceMemory` 只暴露 2/4/8/16/32）；此前应用层未传 → 安全上下文下返回宿主值（32）。
- 已实现（12 个文件，+260/-317 含他人改动）：
  - `types.ts`：`ProfileHardware.deviceMemory?: number`
  - `fingerprint.ts`：`normalizeProfileHardware` 仅接受 `{2,4,8,16,32}` 桶值；`editedProfileHardware` 改 cores 保留 memory；`deriveFingerprintFlags` 对 Chromium 155 且存在 memory 时发 `--fingerprint-device-memory=<bucket>`（按 `totalmem()` 取 ≤ 宿主内存的最大桶值钳制）
  - `launcher.ts`：首次打开捕获 `sample.deviceMemory`（1..32 整数）随 cores 一起存 `hardware`
  - `parse.ts`：`parseStrictDeviceMemory`
  - `ui.ts`/`cloud-profile-editor.ts`：编辑 `deviceMemory`（设置/清空只清 memory 保留 cores；要求已有 hardware/cores）
  - `web/api.ts`/`web/app.tsx`/`web/components/fingerprint-settings.tsx`：Edit Profile 的 Fingerprint settings 增加 Memory 下拉（Automatic / 2/4/8/16/32 GB，仅 `chromiumRuntime==="mlionix"` 显示）
  - 测试：`profile-hardware.test.ts`（桶值/钳制/保留/拒绝）、`launcher.test.ts`（首次捕获+二次固定）、`ui.test.ts`（设置/改 cores/清空/非法）
- 验证：`bun run typecheck` exit 0；`bun test profile-hardware fingerprint fingerprint-capture portable-profile parse cloud-profile-editor` 125 pass / 0 fail；`ui.test.ts` 220 pass / 31 pre-existing fail（他人未提交 UI/i18n 改动导致）
- **不要重做**；若要改，先看 `docs/kernel-research/B4-P0A-device-memory-implementation.md`。

---

## 7. 建议执行顺序

1. **P1 SpeechVoices 本地化（路线 A）**：先 zh-CN option_sets（3 语音）→ 重新生成表 → CI 构建 Windows x64 → 用探针/`--fingerprint-explain` 验收 `zh-CN → 3 个语音`；通过后再补其他 locale。
2. **P2 低风险应用层**：TLS ciphers 透传、DNT、`--fingerprint-geolocation` 开关（建议走 159 内核）；电池/蓝牙先实测现状。
3. **P2 工程能力（借鉴 Prism）**：启动诊断、代理出口监控/block、CRX3 校验、加密备份/回收站/CSV、th/fr/hi 语言。
4. **P3 高成本**：端口扫描保护（159 已有开关，应用层透传即可）、设备名/MAC（先测）、逐站点校准（按检测需求）。
5. **MoreLogin 动态样本**：需用户配合启动 MoreLogin 环境抓 `init.json`。

---

## 8. 原始证据文件（需要时查阅，不必先读）

- `docs/kernel-research/B0-baseline.md`：基线（commit、内核 SHA-256、现有参数/补丁）
- `docs/kernel-research/B1-morelogin-renderer-fields.md`：MoreLogin 高级配置字段/枚举/服务端字段名
- `docs/kernel-research/B2-morelogin-envkit-kernel-evidence.md`：env-kit（Go 1.20.14、15,531 函数）与 chrome.dll superBrowser 静态证据、MlioNix 155 首轮行为
- `docs/kernel-research/B3-gap-roadmap.md`：差距矩阵/优先级（部分结论已被 B4 修正，以本文为准）
- `docs/kernel-research/B4-P0A-device-memory-implementation.md`：P0-A 实现细节（已完成）
- `docs/kernel-research/B4-P1-speech-locale-design.md`：SpeechVoices 设计原文
- `docs/kernel-research/B4-threeway-behavior-matrix.md`：三方实测矩阵
- `docs/kernel-research/B5-full-research-backlog.md`：全量调研清单（含 §5 重编核实）
- `docs/kernel-research/evidence/2026-12-26/*.json`：MlioNix 155 / Prism 144 样本
- `docs/kernel-research/scripts/*.py|*.mjs`：env-kit 反汇编脚本、行为探针
