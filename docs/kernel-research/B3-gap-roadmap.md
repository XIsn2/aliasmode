# B3 指纹补丁路线图（差距矩阵 + 优先级 + 补丁规格 + 验收）

> 日期：2026-12-26  
> 状态：**只读研究，不改 MlioNix 源码**（本轮仅新增 `docs/kernel-research/` 下文件）  
> 输入：B0 基线、B1 渲染端字段、B2 env-kit/内核静态证据 + MlioNix 155 行为实测  
> 原则：先测后改、按收益排序、每补丁独立开关（默认关）、clean-room 独立实现（不复制 Prism MITNC 代码/补丁文件，不复制 MoreLogin 反编译代码）

## 1. 差距矩阵（MlioNix 155 实测 vs MoreLogin 148.2 静态 vs Prism 144 公开补丁）

| # | 维度 | MlioNix 155 现状（实测） | MoreLogin 148.2（静态证据） | Prism 144（公开补丁） | 差距判定 |
|---|---|---|---|---|---|
| 1 | Canvas 主文档/iframe/OffscreenCanvas/Worker 一致性 | ✅ 同 seed 全为 `1565314531`（有头/无头均一致） | 内核逐站点校准：`canvas_fingerprint_info{url_regex,need_hash,drew_text,is_cpu}`、`canvas_fingerprint_keep_consistent_setting{square_side_length,hanming_distance,check_url,skip_cpu_renderering}`、`canvas_fingerprint_skip_hosts` | 020/021/023 渲染身份、034 序列化、036 读回一致、037 种子分散、042 校准真实性 | **已对齐基础一致**；MoreLogin 的逐站点校准为可选高级项 |
| 2 | Canvas 序列化回读一致性 | ✅ 本轮验证：`toBlob`/`toDataURL` 解码回像素哈希 = `getImageData` 哈希（均 `1565314531`） | 同上（内核处理） | 034/036 专门处理 | **已对齐**（有头安全上下文实测） |
| 3 | Canvas 种子分散（不同 seed 不同图） | ✅ 无头：seed 123456→`1565314531`，seed 654321→`2181046928` | 内核 seed+校准 | 037 | **已对齐** |
| 4 | WebGL 元数据/GPU 桶 | ✅ UNMASKED `Google Inc. (Intel)` / `ANGLE (Intel, Intel(R) UHD Graphics 770 …)`；seed 654321 切到 `NVIDIA GeForce RTX 2080 SUPER` | `webgl_vendor`/`webgl_renderer`/`webgl_parameter`/`webgl_fingerprint_info` | 033 快照/语音一致、038 校准真实性 | 基础已对齐；**校准面真实性待专项测** |
| 5 | WebGPU | ✅ 安全上下文（https/127.0.0.1）下 adapter 可用：`vendor=intel, architecture=gen-12lp`；**非安全上下文/about:blank 返回 null（测试环境差异，不是缺陷）** | `webgpu_parameter`、`webgpuutil.ShouldBlockWebGpu`、内核 `webgpu` 字段 | 032 模板身份（WebGPU 与 WebGL 元数据一致） | **部分对齐**：adapter 可用；**模板一致性（WebGPU vs WebGL 元数据）待测/待补** |
| 6 | **SpeechVoices** | ❌ 有头暴露**本机 24 个语音**（含 pt-BR/de-DE/es-ES/en-GB 等），与指纹 locale `en-US` 不一致；无头为 0 | `GoogleSpeechSynthesis`/`PlatformSpeechSynthesisList`、`ShouldImproveSpeechvoice`/`ImproveSpeechvoice`、`speech_voise{switcher,list}`、`is_audio…` | 030 Windows 原生 TTS、031 TTS runtime、035 locale speech catalog、029 原生 locale 面 | **高优先缺口**：未按指纹语言过滤/隔离语音清单 |
| 7 | **deviceMemory** | ⚠️ 当前应用层未传 `--fingerprint-device-memory`，安全上下文下 `navigator.deviceMemory = 32`（宿主真实内存）→ 与声明硬件（如 8GB）不一致；无头下 undefined | `deviceMemory` 字段、`memery_device`（真实/2/4/6/8GB） | 硬件模板（8GB 等） | **高优先、最低成本**：内核已支持 `--fingerprint-device-memory=`，**实测传 8 → `navigator.deviceMemory=8` 生效**；只需应用层传参（B4 应用层小改即可，不需要重编内核！） |
| 8 | AudioContext | ✅ 同 seed 稳定（`451869603`）、异 seed 分离（`1912413285`） | `is_audio_finger_printing_enable`、`audioFingerprintMask` | 043 噪声陷阱真实性（统计特征） | 基础已对齐；**噪声统计真实性待专项测** |
| 9 | DOMRect/ClientRects | ⚠️ 未验证噪声/一致性（有头实测 `[1171,18,8,162]` 真实测量；无头 `[1886,18,8,8]`） | `is_clientrects_finger_printing_enable`、`client_rects.switcher`、`--is_clientrects_finger_printing_enable` | 023（ClientRects 由 seed 确定性生成）、040 DOMRect 校准真实性 | **待测**：是否有 seed 确定性 ClientRects 噪声（无头 vs 有头值差异大是窗口/布局差异，需同窗口对比） |
| 10 | Fonts | 真实本机字体（Arial/Times New Roman/Courier New/Microsoft YaHei/SimSun/Consolas 均 true）；Windows 指纹下合理 | `font_list`/`full_font_list`/`font_fingerprint_mask`、`is_font_finger_printing_enable` | 039 原生字体清单真实性 | 待测：跨 OS 指纹（Windows 主机模拟 macOS）字体一致性 |
| 11 | WebRTC | 有 `--fingerprint-webrtc-ip`（未测泄漏）；内核支持 `--fingerprint-webrtc-udp` | 内核 `webrtc_fake_ip`/`local_ip`/`stun_servers`/`policy`/`is_webrtc_enable`，全模式（隐私/替换/转发/禁用UDP） | 019 代理地理定位 | 待测：ICE 候选是否泄漏真实 IP；多模式支持度 |
| 12 | 硬件模板/GPU 桶一致性 | `--fingerprint-noise` 已按 seed 切 GPU 桶（Intel UHD 770 ↔ RTX 2080 SUPER）；CPU 核数可传；deviceMemory 缺传参 | `AdvancedSetting` 完整字段（OS/UA/平台版本/分辨率/硬件并发/设备内存/设备名/MAC/蓝牙/电池/DNT/端口扫描/TLS） | 10+ 硬件模板 + GPU 桶 + renderIdentityVersion 1–4 | 模板目录/一致性可借鉴 |
| 13 | 逐站点校准（RealFpItems） | 无 | ✅ 内核级：`canvas_fingerprint_info`、`hanming_distance`、`need_hash`、`drew_text`、`is_cpu`、`skip_hosts`；服务端下发 | 无公开同类（靠补丁自身校准真实性） | **可选高级项**（维护成本高，不首期） |
| 14 | 端口扫描保护 / TLS 禁用 / 设备名 / MAC / 蓝牙 / 电池 / DNT | 无对应开关（本轮未见） | env-kit + 内核字段齐全（`port_scan_protection`、`ciphers`、`device_name`、`mac_address`、`bluetooth`、`battery`、`do_not_track`） | 未见同名公开补丁 | **产品化特性**，按需评估（非指纹一致性核心） |
| 15 | 界面语言 vs 指纹语言 | ✅ 已有 `--mlionix-ui-locale`（双 pak 零泄露） | `UiLang` 与 env locale 分离 | 独立 UI 语言 | **已优于/对齐** |
| 16 | 内核开关命名 | `--fingerprint`、`--fingerprint-noise`、`--fingerprint-device-memory`、`--fingerprint-hardware-concurrency`、`--fingerprint-gpu-vendor`、`--fingerprint-gpu-renderer`、`--fingerprint-locale`、`--fingerprint-platform`、`--fingerprint-timezone`、`--fingerprint-screen-width/height`、`--fingerprint-webrtc-udp`、`--fingerprint-anchor`、`--fingerprint-explain` | 加密 `init.json` + 少量 `--is_clientrects_finger_printing_enable`、`--disable-webgl`、`--cipher-suite-blacklist` | 命令行开关 + 27 公开补丁 | MlioNix 已有 10+ 个开关，**deviceMemory 内核已支持但应用层未传** |

> 注：B2 早期在 `about:blank`/无头下看到的 `deviceMemory undefined`、`WebGPU null` 是**测试上下文问题**（非安全上下文/无头无 GPU），在 `http://127.0.0.1` 安全上下文有头实测已正常；B3 结论已修正。**真正已确认的缺口：SpeechVoices、deviceMemory 应用层传参、ClientRects 噪声待测、WebGPU 模板一致性待测、Audio 统计真实性待测、字体跨 OS 待测。**

## 2. 优先级与评分

评分：检测影响（高/中/低）× 一致性风险（高/中/低）× 成本（低/中/高）× 维护成本（Chromium 升级 rebase 难度）。

| 优先级 | 项 | 检测影响 | 一致性风险 | 成本 | 维护 | 是否重编内核 | 说明 |
|---|---|---|---|---|---|---|---|
| **P0** | 应用层传 `--fingerprint-device-memory=<profile.hardware.memory>` | 高（32GB 宿主 vs 声明 8GB 明显矛盾） | 低 | **极低** | 无 | **否**（内核 155 已支持，实测生效） | 立即可做，收益最大成本最低 |
| **P0** | SpeechVoices 隔离（按指纹 locale 过滤/映射） | 高（24 个语音暴露本机语言清单） | 中（需避免过滤出异常，参考 Prism 029 的教训） | 中 | 中 | **是** | 需改内核 TTS/语音清单；先补测有头/无头与 locale 匹配规则 |
| **P1** | ClientRects 确定性噪声（seed 驱动、跨上下文一致） | 中 | 中（影响布局测量，需幅度极小且确定性） | 中 | 中 | **是** | 先测 MlioNix 155 是否已有（同窗口同 seed 对比 ClientRects 值）；Prism 023 思路 |
| **P1** | WebGPU ↔ WebGL 元数据/模板一致性 | 中（`vendor=intel/gen-12lp` 与 WebGL `Intel UHD 770` 是否匹配待测） | 中 | 中 | 中 | **是** | 先测：WebGPU adapter info 与 WebGL UNMASKED 是否同源一致；不一致再补 |
| **P1** | Audio 噪声统计真实性 | 中 | 中（避免噪声陷阱） | 中 | 中 | **是** | 先测：Audio 指纹分布（均值/方差/相关性）是否被 CreepJS 标记；参考 Prism 043 思路 |
| **P2** | WebGL 快照/校准面真实性 | 中 | 中 | 中高 | 高 | **是** | 参考 Prism 033/038；先测 readPixels/快照在检测站的表现 |
| **P2** | 字体清单跨 OS 一致性 | 中 | 中 | 中高 | 中 | **是** | Windows 主机模拟 macOS 时字体清单需一致；Linux/macOS 已有 Firefox 字体包机制可参考 |
| **P2** | 硬件模板目录 + GPU 桶一致性（应用层 + 内核参数） | 中 | 低 | 中 | 低 | 否（参数已支持）+ 应用层 | 借鉴 Prism 10+ 模板；MlioNix 已有 `--fingerprint-gpu-vendor/renderer`、`--fingerprint-hardware-concurrency`、`--fingerprint-device-memory` |
| **P3** | WebRTC 多模式（隐私/替换/转发/禁用UDP）与泄漏验证 | 中 | 中 | 中 | 中 | 否/部分（已有 `--fingerprint-webrtc-udp`、`--fingerprint-webrtc-ip`） | 先测 ICE 泄漏；再决定是否补更多模式 |
| **P3** | 逐站点 Canvas/WebGL 校准（RealFpItems 式） | 中高 | 高（维护重、易误伤） | 高 | 高 | **是** | 仅当 P0/P1/P2 完成后仍不满足检测需求再评估 |
| **P3** | 端口扫描保护 / TLS 禁用 / 设备名 / MAC / 蓝牙 / 电池 / DNT | 低中 | 低中 | 中 | 中 | 是（部分可参数化） | 产品化特性，按客户需求排期 |

## 3. 补丁规格（P0/P1，可直接进入 B4 设计）

### 3.1 P0-A：应用层传 `--fingerprint-device-memory`

- **现状**：MlioNix 155 `chrome.dll` 支持 `--fingerprint-device-memory=`；实测传 `8` → `navigator.deviceMemory=8`；当前 `fingerprint.ts::deriveFingerprintFlags` 未传，导致安全上下文下返回宿主 `32`。
- **规格**：在 `deriveFingerprintFlags(profile)` 增加 `--fingerprint-device-memory=${profile.hardware.deviceMemory ?? 8}`（值取 2/4/6/8 等 Chromium 合法档位；与 `hardwareProfile` 联动；缺省 8；无头/自动化运行时保持兼容）。
- **开关**：`--fingerprint-device-memory` 由应用层配置控制（`profile.hardware` 或新字段），默认按 profile 硬件模板传值。
- **验收**：安全上下文 `navigator.deviceMemory` = 配置值（如 8）；与 `hardwareConcurrency`、UA/UA-CH 平台一致；同 seed 重启稳定；不改动其他指纹字段；**无需重编内核**。
- **注意**：这是 **B4 应用层小改**，用户当前要求不改源码 → 仅记录规格，待批准后实施。

### 3.2 P0-B：SpeechVoices 隔离（内核）

- **目标**：`speechSynthesis.getVoices()` 返回与指纹 locale/语言一致的语音清单，不暴露宿主真实语音；可切换 `隐私/真实` 模式（对齐 MoreLogin `speech_voise.switcher` 语义）。
- **现状**：有头 24 个本机语音（en-US/pt-BR/de-DE/es-ES/en-GB 混杂）；无头 0；内核 155 已有 `SpeechSynthesis` 相关代码但无过滤开关。
- **设计方向（clean-room）**：
  - 内核读取 `--fingerprint-locale` 与新增 `--fingerprint-speech-mode=isolated|real|hidden`（默认 isolated）。
  - `isolated`：仅暴露与指纹 locale 主语言匹配的语音（如 en-US 只保留 en-US/en-GB 类），或映射到模板语音清单（参考 Prism `035-locale-speech-catalog` 思路：按 locale 维护合理语音目录）；不暴露宿主系统真实语音集合差异。
  - 注意 Prism 029 的教训：**过滤后不能出现“语音数为 0”或明显缺项异常**；要保证与平台/语言/UA 一致，并保留 `voiceschanged` 事件语义。
  - 保留 `real` 模式（不改）用于对照；`hidden` 模式返回空或禁用（需评估检测风险）。
- **开关**：默认 `isolated` 仅在 `--fingerprint-noise`/profile 启用时生效？建议默认关（保持现行为）→ A/B 后默认开。
- **验收**：en-US 指纹下 `getVoices()` 不含 pt-BR/de-DE/es-ES；`voice.lang`/`default`/`localService` 字段自然；`speechSynthesis.speak` 不异常；重启稳定；`real` 模式与现行为一致；跨平台（Windows/macOS）一致。

### 3.3 P1-A：ClientRects 确定性噪声

- **先测**：同一窗口尺寸、同 seed 两次启动 vs 不同 seed，比较 `getClientRects/getBoundingClientRect` 值（当前有头 `[1171,18,8,162]` 受布局影响，需固定测试页元素与窗口尺寸）。
- **规格**：若测出无 seed 噪声，在 Blink DOMRect 路径按 seed 确定性微扰（幅度极小，如 1e-6 相对），保证主文档/iframe/Worker 一致、同 seed 稳定、不同 seed 分离；参考 Prism 023/040 思路（不复制代码）。
- **开关**：`--fingerprint-clientrects=noise|real`（默认 real 保持兼容，A/B 后默认 noise）。
- **验收**：同 seed 稳定；不同 seed 值不同；主文档/iframe/Worker 一致；不破坏布局/拖拽/点击命中；第三方检测无异常。

### 3.4 P1-B：WebGPU ↔ WebGL 模板一致性

- **先测**：有头安全上下文下 WebGPU adapter info（`vendor=intel, architecture=gen-12lp`）与 WebGL UNMASKED（`Intel UHD 770`）是否同源；不同 seed 时二者是否同步切换。
- **规格**：若不匹配/不同步，按 seed 选同一 GPU 模板（vendor/architecture/device ↔ WebGL vendor/renderer）；参考 Prism 032 思路。
- **开关**：`--fingerprint-webgpu=template|real|disabled`（默认 template 仅在有 GPU 时）。
- **验收**：WebGPU/WebGL 同 seed 同模板；不同 seed 分离；`requestAdapter()` 在无 GPU 环境不崩溃；检测页一致。

### 3.5 P1-C：Audio 噪声统计真实性

- **先测**：OfflineAudioContext 输出的统计特征（均值/方差/相关性/低熵区域）在不同 seed 下是否自然；是否被 CreepJS 标记为异常噪声。
- **规格**：若异常，按 seed 做“保统计特征的置换/校准”（Prism 043 的“保持 multiset/sum/extrema”思路，clean-room），避免非零样本异常。
- **开关**：`--fingerprint-audio=calibrated|noise|real`。
- **验收**：统计特征与真实设备分布一致；同 seed 稳定；不同 seed 分离；无噪声陷阱告警。

## 4. 先测后改：B3 之后必须补的验证项

| 验证 | 方法 | 判定 |
|---|---|---|
| ClientRects seed 噪声 | 固定测试页 + 固定窗口尺寸，同 seed 两次 vs 不同 seed，比较 DOMRect 值 | 有/无噪声、是否跨上下文一致 |
| WebGPU↔WebGL 模板一致 | 多 seed 采集 WebGPU adapter info + WebGL UNMASKED，比较是否同 GPU 桶 | 同步/不同步 |
| Audio 统计真实性 | 采集多 seed AudioBuffer 统计（均值/方差/低熵段），对比真实浏览器分布 | 异常/正常 |
| Fonts 跨 OS | Windows 主机 profile.platform=macos 时字体清单/Canvas 字体回退 | 一致/暴露 |
| WebRTC 泄漏 | 有头 + 代理下 ICE 候选收集，检查真实 IP/本地 IP | 泄漏/安全 |
| SpeechVoices 有头/无头/多 locale | 不同 `--fingerprint-locale` 下 `getVoices()` 清单 | 与 locale 匹配度 |
| MoreLogin 行为矩阵 | 经 MoreLogin 客户端启动环境（带 init.json/token）→ CDP 探测同矩阵 | 补全三方对比 |
| Prism 144 行为矩阵 | 取得 Prism 内核/安装包后同矩阵 | 补全三方对比 |

## 5. 工程化要求（B4 执行时）

- 每个补丁：独立开关（默认关 → A/B → 灰度）；可回滚；写入 `kernel-lock`（上游 tag/commit/补丁顺序/SHA-256）；CI 构建（GitHub Actions，参考 Prism 官方 32GB 内存 + 300GB SSD 建议）。
- **不改指纹强项**：保持本地 profile 直启、`--disk-cache-size=20MB`、不注入检测扩展、Tauri 轻量、同步器/API/MCP 免费、Apache-2.0；不引入 Electron/Python SDK/多内核预装。
- **clean-room**：只参考思路与公开行为证据；不复制 Prism 的 MITNC 代码/补丁文件，不复制 MoreLogin 反编译代码。
- 验收：同 seed 稳定、不同 seed 分离、跨上下文一致、重启稳定、第三方检测不下降（目标字段改善）、压力/长稳门禁通过。
- **本轮不修改 MlioNix 源码**（用户要求）；以上为 B3 路线图与 B4 规格，待用户批准后再进入 B4。

## 6. 关键修正（B2 → B3）

1. `deviceMemory undefined` / `WebGPU null` 是无头/about:blank 非安全上下文的测试偏差；安全上下文有头下：`deviceMemory=32`（宿主，未传参）、WebGPU adapter 可用（intel/gen-12lp）。
2. MlioNix 155 内核已支持 `--fingerprint-device-memory`，**实测传 8 生效** → P0 应用层传参即可，不需重编内核。
3. Canvas 跨上下文与序列化回读**已对齐**（本轮实测 toBlob/toDataURL 解码回像素 = getImageData 哈希）。
4. 真正高优先缺口：**SpeechVoices（24 个本机语音未隔离）**、**deviceMemory 未传参**（应用层）、其余 P1 为“先测再定”。

## 7. 证据文件

- `evidence/2026-12-26/mlionix-155-headful-securecontext-sample1.json`（安全上下文有头：dm=32、WebGPU intel/gen-12lp、toBlob/dataURL 回读一致、voices=24）
- `evidence/2026-12-26/mlionix-155-headful-sample1.json`（about:blank 有头：dm undefined、WebGPU null、voices=24）
- `evidence/2026-12-26/mlionix-155-headless-*.json`（无头：同 seed 稳定、不同 seed 分离）
- `scripts/ml_b2_probe.mjs`、`ml_b2_probe_headful.mjs`（可复现探针）
