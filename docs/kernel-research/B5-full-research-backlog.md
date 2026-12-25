# B5 全部剩余项调研清单（一次性调研完，待统一动工）

> 日期：2026-12-26 02:20  
> 目的：用户要求“一次性全部调研完，最后再一起动工修改”。本文档汇总所有剩余项（SpeechVoices 本地化、P2 产品化项、MoreLogin 动态样本、Prism 其他可借鉴点）的**调研结论、实现路径、成本、风险、优先级**，作为后续统一施工的输入。  
> 当前已完成并落地：P0-A `--fingerprint-device-memory`（含 Edit UI / 云端编辑 / 测试）；B0–B4 研究文档。  
> 未动工：P1 SpeechVoices 本地化（需内核重编）；P2 产品化项；MoreLogin 动态样本。

## 1. 调研结论总表

| # | 项 | 来源/现状 | 内核是否已支持 | 实现路径 | 成本 | 风险 | 优先级 |
|---|---|---|---|---|---|---|---|
| 1 | **SpeechVoices 按指纹 locale 本地化** | Prism 144 zh-CN → 3 个 zh-CN 语音；MlioNix 155 zh-CN → 22 个多语言语音（windows-en-us.pt-br 目录，不随 `--fingerprint-locale` 变） | ❌ Windows voices option_sets 只有 `en-US`/`en-GB`/空串键；数据编译进 chrome.dll（删磁盘 voices.json 仍生效，已实验） | **路线 A（推荐）**：在 `resources/profiles/dispersion/voices.json` 为 Windows 增加 `zh-CN`（及 de-DE/ja-JP/fr-FR/es-ES/ru-RU/tr-TR/uk-UA/vi-VN/pt-BR/es-MX 等）option_sets（按 windows-11/windows-10-22h2/windows-11-22h2 各一组），填入该语言 Windows 真实本地语音清单（zh-CN：Microsoft Huihui/Kangkang/Yaoyao，`local_service:true`，default Huihui），跑 `scripts/generate-dispersion-tables.py` 重新生成表 → 重编 | 中（数据整理 + 构建数小时 + CI） | 低（不改 C++；compositor `ProjectLanguages()` 已按键精确匹配）；注意保留空串兜底、`catalogue_id`/`browser_build` 校验 | **P1** |
| 2 | WebGPU↔WebGL 模板一致性 | MlioNix 155 已有（WebGPU adapter 与 WebGL UNMASKED 同厂，如 nvidia turing / GTX 1650；`--fingerprint-explain` 显示同一 catalogue/anchor） | ✅ | 无需动工 | — | — | 已对齐 |
| 3 | ClientRects/文本噪声 | `--fingerprint-noise` 已覆盖（实测同 seed 稳定、异 seed 分离；每字体 1–4‰） | ✅ | 无需动工 | — | — | 已对齐 |
| 4 | Audio 噪声 | `--fingerprint-noise` 已覆盖（Oscillator/compressor；0167 等补丁），实测随 seed 变化 | ✅ | 无需动工 | — | — | 已对齐 |
| 5 | Canvas 序列化/读回/跨上下文 | MlioNix 155 实测主/iframe/OffscreenCanvas/Worker 一致；toBlob/toDataURL 解码回 = getImageData；不同 seed 分离 | ✅ | 无需动工 | — | — | 已对齐 |
| 6 | **电池 Battery** | MoreLogin 有 `battery: 隐私/真实`；aliasmode-chromium profile schema 有 `battery` 节（`present/charging/level/charging_time_seconds/discharging_time_seconds`），默认 desktop 无电池；MlioNix 未暴露给用户 | ✅（内核支持） | 应用层：给 Profile 增加 battery 选项（隐私=desktop present:false；真实=跟随宿主），生成/覆盖 profile 的 battery 节——但需确认如何把 `battery` 节传给内核（`--apostate-profile` 与 seed 互斥；看是否有其他参数/默认组合已按平台给 desktop 行为，见 §2） | 中 | 中 | P2 |
| 7 | **蓝牙 Bluetooth** | MoreLogin 有 `blueTooth: 隐私/真实`；aliasmode-chromium 补丁 `0017/0025`：WebBluetooth 跟随声称平台（Windows persona 暴露 navigator.bluetooth）；MlioNix 未给用户开关 | ✅（平台级） | 若需“隐私=隐藏”，可评估 `--disable-features=WebBluetooth` 或补丁；但可能与 persona 一致性冲突 | 低 | 中 | P3 |
| 8 | **DNT（Do Not Track）** | MoreLogin `dnt: 开启/关闭`；aliasmode-chromium 文档/补丁未见 DNT 支持 | ❌（无明确支持） | 可用 Chromium 原生偏好 `enable_do_not_track`（写入 Preferences）或 `--enable-do-not-track` 类开关；需实测 `navigator.doNotTrack`/DNT 头是否生效 | 低 | 低 | P2 |
| 9 | **TLS 禁用协议（ciphers）** | MoreLogin `ciphers {switcher, value}` → `--cipher-suite-blacklist=%s`；Chromium 原生支持该开关 | ✅（Chromium 原生） | 应用层透传 `--cipher-suite-blacklist=<value>`（需白名单校验，避免破坏 TLS 连接） | 低 | 低中 | P2 |
| 10 | **端口扫描保护 portsEnable** | MoreLogin 有开关 + 白名单端口；MlioNix 无；aliasmode-chromium 未见同名支持 | ❌（需补丁） | 内核级网络拦截（拦截页面访问 localhost/内网端口，白名单放行）；实现复杂、需改网络栈/Blink fetch/WebSocket | 高 | 中高 | P3 |
| 11 | **设备名 / MAC 地址** | MoreLogin `deviceName: 自定义/真实/基于UA匹配`、`macAddress: 自定义/真实/基于UA匹配`；aliasmode-chromium 补丁有 hostname/deviceName 相关（3 个文件含 hostname，6 个含 deviceName）但需确认覆盖 WebRTC mDNS/系统信息类暴露；MAC 无补丁 | 部分 | 先确认当前 MlioNix 暴露面（WebRTC mDNS、navigator 无直接 MAC）；若仅 WebRTC mDNS，可评估参数；MAC 需补丁 | 中高 | 中 | P3 |
| 12 | **地理位置 geo（询问/禁用/允许）** | MoreLogin `geo`；MlioNix 有代理时设 `--fingerprint-webrtc-ip` 等，但无显式 geolocation 权限策略 | 部分 | Chromium 权限默认（`geolocation` permission policy）+ 可选 `--fingerprint-geolocation`（aliasmode-chromium 文档有 `--fingerprint-geolocation` 开关！见 switches.mdx） | 低 | 低 | P2 |
| 13 | **逐站点 Canvas/WebGL 校准（RealFpItems）** | MoreLogin 内核 `canvas_fingerprint_info{url_regex,need_hash,drew_text,is_cpu}`、`hanming_distance`、`skip_hosts`；MlioNix 无逐站点校准（只有 seed 噪声） | ❌ | 需内核补丁（按 URL 匹配站点应用校准数据，含汉明距离约束），维护成本高 | 高 | 高 | P3（仅当检测需要） |
| 14 | **MoreLogin 动态样本（init.json/行为矩阵）** | MoreLogin 148.2 内核需 env-kit 加密 `init.json`/superBrowser IPC 才能启动；未采集动态样本 | — | 需经 MoreLogin 客户端启动环境（用户交互/账号），再 CDP 探测；或做 `init.json` 实时文件监控抓取 | 中 | 中 | P2（补证据） |
| 15 | **Prism 其它可借鉴点** | ① 启动诊断 `diagnose(id)`（进程/目录/内核/扩展/磁盘/代理/出口变化/时区/WebRTC）；② 运行期代理出口监控 + `proxyExitPolicy: warn/block`；③ CRX3 签名校验；④ 加密备份包/回收站/CSV 全量校验；⑤ 13 语言（MlioNix 已 10 种，缺 th/fr/hi）；⑥ 硬件模板目录 | 应用层（无需内核） | 按 P1/P2 排期应用层实现 | 中 | 低 | P2 |

## 2. 各 P2 项的实现要点（待统一施工时细化）

### 2.1 电池 Battery
- aliasmode-chromium 的 profile `battery` 节：`present`、`charging`、`level`、`charging_time_seconds`、`discharging_time_seconds`；不带该节 → 宿主电池。
- 但 seed 组合默认是否生成 `battery` 节？`--fingerprint-explain` 输出 `battery dispersion catalogue-value absent`（本机 Windows 桌面 → 无电池），说明 seed 组合已把 battery 作为 dispersion 轴（按 machine_class/平台选 absent 或存在）。所以**默认 desktop 无电池可能已满足“隐私”**；用户“真实”=宿主有电池时显示宿主。需在真实笔记本上验证；若需要显式开关，需看是否能通过 profile 覆盖（`--apostate-profile` 与 seed 互斥 → 可能要内核补丁或应用层 Preferences）。
- 结论：P2 低优先，先验证默认行为是否已足够。

### 2.2 DNT
- Chromium 原生偏好：`enable_do_not_track`（Local State/Preferences），或命令行 `--enable-do-not-track`？需在 MlioNix 155 上实测 `navigator.doNotTrack` 与 DNT 请求头；实现简单（写 Preferences / 传 flag），应用层可做。

### 2.3 TLS ciphers
- MoreLogin 用 `--cipher-suite-blacklist=%s`（env-kit 字符串确认）；Chromium 原生支持。应用层增加 `ciphers` 配置 → 传给 `deriveFingerprintFlags` 或 `launcher`（需校验格式，避免注入/破坏连接）。低风险。

### 2.4 地理位置
- aliasmode-chromium `switches.mdx` 有 `--fingerprint-geolocation`（The position navigator.geolocation gives a page, in place of the host's position）；MlioNix 目前未传。可评估应用层加开关（隐私=不传/拒绝权限；允许=传代理城市坐标）。低风险。

### 2.5 蓝牙
- `0017/0025` 补丁：WebBluetooth 跟随平台（Windows/macOS 暴露，Linux 隐藏）。MoreLogin 的“隐私”= 隐藏 navigator.bluetooth → 可用 `--disable-features=WebBluetooth` 或类似；需评估与 persona 一致性。低优先。

### 2.6 端口扫描保护
- MoreLogin 内核有 `black_white_list`/`exception_list` 等网络拦截字段；MlioNix 无对应补丁；需 C++ 网络拦截（复杂）。P3。

### 2.7 设备名/MAC
- 需先实测 MlioNix 155 暴露面：`navigator` 无 MAC 直接 API；WebRTC mDNS 可能暴露 hostname；aliasmode-chromium 有 hostname/deviceName 相关补丁（需确认覆盖）。P3。

### 2.8 逐站点 Canvas/WebGL 校准
- MoreLogin 内核有 `canvas_fingerprint_info`/`hanming_distance`/`need_hash`/`drew_text`/`is_cpu`/`skip_hosts`；MlioNix 无。需内核补丁 + 站点校准数据，维护重；P3（仅当 P0/P1 完成后仍不满足检测需求）。

## 3. 建议的统一动工顺序（用户批准后）

1. **P1 SpeechVoices 本地化（路线 A）**：先做 zh-CN option_sets 数据（3 个语音）→ 生成表 → CI 构建 Windows x64 → B4 探针验收；通过后再补齐其他 locale。
2. **P2 低风险应用层**：TLS ciphers 透传、DNT、`--fingerprint-geolocation` 开关、电池/蓝牙验证（先实测现状）。
3. **P2 工程能力（借鉴 Prism）**：启动诊断、代理出口监控/block、CRX3 校验、加密备份/回收站/CSV、th/fr/hi 语言。
4. **P3 高成本**：端口扫描保护、设备名/MAC、逐站点校准（按检测需求）。
5. **MoreLogin 动态样本**：需用户配合启动 MoreLogin 环境抓 `init.json`。

## 4. 证据索引

- SpeechVoices 根因/实验：`B4-P1-speech-locale-design.md`（voices.json 仅 en-US/en-GB/空串键；数据编译进 chrome.dll）
- 三方矩阵：`B4-threeway-behavior-matrix.md`（Prism 144 zh-CN 3 语音 vs MlioNix 155 22 语音）
- P0-A 实现：`B4-P0A-device-memory-implementation.md`
- 差距矩阵/路线：`B3-gap-roadmap.md`
- 更多：`B0-baseline.md`、`B1-morelogin-renderer-fields.md`、`B2-morelogin-envkit-kernel-evidence.md`

## 5. 补充核实（2026-12-26 02:30）：哪些项需要重编内核

| 项 | 是否需要重编内核 | 依据 |
|---|---|---|
| **P1 SpeechVoices 本地化（路线 A）** | **是（唯一确定需要重编的项）** | `voices.json` 数据编译进 chrome.dll（删磁盘文件仍生效已实验）；Windows voices option_sets 仅 en-US/en-GB/空串键；159-mlionix.1 的 `--fingerprint-explain` 仍输出 `windows-en-us`，升级 159 也不解决 |
| P2 TLS ciphers | 否 | `--cipher-suite-blacklist` 为 Chromium 原生开关（MoreLogin env-kit 字符串确认用法）；仅应用层透传 |
| P2 DNT | 否 | chrome.dll 含 `enable_do_not_track` 偏好；应用层写 Preferences/开关即可 |
| P2 `--fingerprint-geolocation` | 155 **需重编/升级**；159 **已支持，无需重编** | 155 `aliasmode.5` 补丁系列止于 0173、chrome.dll 无 `fingerprint-geolocation` 字符串；159-mlionix.1 的 chrome.dll 含 `fingerprint-geolocation`（2 处）且补丁 0175 在 v159.0.8154.34-aliasmode.1；本机已装 159-mlionix.1。可改为应用层对 159 传 `--fingerprint-geolocation=lat,lon,acc`（需确认 geo 坐标来源） |
| P2 电池/蓝牙现状实测 | 否（先测） | 155 默认 `battery: absent`（desktop）；蓝牙 0017/0025 跟随平台；无需重编 |
| P2 工程能力（启动诊断、代理出口监控、CRX3、加密备份/回收站/CSV、th/fr/hi） | 否 | 纯应用层 TypeScript/Tauri |
| P3 端口扫描保护 | 155 **需重编**；159 **已支持** | 159-mlionix.1 chrome.dll 含 `mlionix-closed-loopback-ports` 开关（补丁 0176-network-listed-loopback-ports-answer-as-closed），155 无；若用 159 只需应用层传 `--mlionix-closed-loopback-ports=<ports>`（需确认白名单语义） |
| P3 设备名/MAC | 部分需重编 | 需先实测暴露面；aliasmode-chromium 有 hostname/deviceName 相关补丁（155/159 均部分覆盖），MAC 无补丁 |
| P3 逐站点 Canvas/WebGL 校准 | 是 | 需内核 C++ 补丁（按 URL 匹配 + 汉明距离约束） |
| MoreLogin 动态样本 | 否 | 只是研究/证据采集（需用户启动 MoreLogin 环境） |

> 结论：**全部项中只有 P1 SpeechVoices 本地化必须重编内核（数据+表生成+构建）；P2 全部为应用层（geolocation 在 159 内核上无需重编，155 需升级/回移）；P3 中端口扫描保护在 159 已支持（无需重编，仅传开关），设备名/MAC 部分需补丁，逐站点校准需重编。**
