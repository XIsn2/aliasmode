# B4 三方行为矩阵（MlioNix 155 vs Prism 144 vs MoreLogin 148.2）

> 日期：2026-12-26 01:45  
> 方法：同一本地安全上下文页面 `http://127.0.0.1:8777/`，同一 CDP 探针（`scripts/ml_b2_probe_headful.mjs` / `ml_b3_probe.mjs`），有头 Windows 桌面；Prism 使用其内置 Chromium 144.0.7559.132 内核（`%LOCALAPPDATA%\Programs\Prism Browser\resources\kernels\current\chrome.exe`）+ 按 `launch-args.ts` 组装的参数；MlioNix 使用 155.0.8059.85-mlionix.5 内核 + 与 `deriveFingerprintFlags` 一致的参数。MoreLogin 148.2 内核无法脱离 env-kit 加密 `init.json`/superBrowser IPC 直启（见 B2 §8.2），未采集动态样本，仅保留静态证据。

## 1. 样本对照（zh-CN，Windows persona，seed 见列）

| 字段 | MlioNix 155（seed 2882600168） | Prism 144（seed 2882600168） | Prism 144（seed 123456） | 备注 |
|---|---|---|---|---|
| UA | Chrome/155.0.0.0 | Chrome/144.0.0.0 | Chrome/144.0.0.0 | 各自真实内核版本 |
| platform | Win32 | Win32 | Win32 | 一致 |
| navigator.languages | （zh-CN 样本：zh-CN…待看 JSON） | zh-CN,zh,en-US,en | zh-CN,zh,en-US,en | 均支持自定义 Accept-Language |
| hardwareConcurrency | 8 | 8 | 8 | 一致 |
| navigator.deviceMemory | 8（本次传 --fingerprint-device-memory=8 生效） | 8 | 8 | 一致 |
| screen | 1920×1080 avail 1920×1032 dpr 1 | 1920×1080 avail 1920×1032 dpr **1.3125** | 同左 | Prism 未传 force-device-scale-factor，按宿主缩放；MlioNix 显式传 `--force-device-scale-factor=1` |
| timezone | Asia/Shanghai | Asia/Shanghai | Asia/Shanghai | 一致 |
| locale | zh-CN | zh-CN | zh-CN | 一致 |
| **SpeechVoices 数量** | **22（en-US 3 + de-DE 1 + en-US 2 + en-GB 2 + es-ES/es-US/fr-FR 等；windows-en-us.pt-br 目录）** | **3（Microsoft Huihui/Kangkang/Yaoyao, zh-CN）** | **3（zh-CN）** | **Prism 按语言（zh-CN）给本地化语音清单；MlioNix 155 语音由 seed 目录决定（windows-en-us.pt-br），不随 `--fingerprint-locale` 变化** |
| WebGL UNMASKED | `Google Inc. (NVIDIA)` / `ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 …)`（seed 2882600168，zh-CN 样本） | `Google Inc. (NVIDIA)` / `ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 …)` | `ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 …)` | Prism GPU 桶随 seed 变化（4090↔5080）；MlioNix 也随 seed/平台选 GPU（见下方 seed 对比） |
| WebGPU adapter | nvidia / turing | nvidia / ada | nvidia / blackwell | 与 WebGL 桶同厂；MlioNix 155 也有 WebGPU 适配（turing 与 GTX 1650 匹配） |
| Canvas 像素哈希 | 2372692927（zh-CN 样本） | 2202720422（seed 2882600168） | 274491483（seed 123456） | 两者都随 seed 分离；MlioNix 同 seed 稳定已测 |
| Canvas 序列化回读 | blob/dataURL 解码 = getImageData（MlioNix 155 已测 ✅） | blob/dataURL 解码 = getImageData（2202720422 ✅） | 同左（待核 JSON） | Prism 一致 ✅ |
| Canvas 跨上下文 | 主/iframe/OffscreenCanvas/Worker 一致 ✅ | 主/iframe/OffscreenCanvas/Worker 一致（2202720422 ✅） | 同左 | 两者一致 ✅ |
| AudioContext 哈希 | 597574020（zh-CN 样本 seed 2882600168） | 953940739 | 953940739（同值） | MlioNix 随 seed 变化；Prism 两次不同 seed 同值 → Prism 未启用 `--fingerprint-noise` 时 Audio 可能不随 seed 变（按 Prism 文档 readback noise 是可选开关） |
| DNT | null | null | null | 未设置 |
| fonts 检测 | Arial/Times/Courier/YaHei/SimSun/Consolas true | 同左（true） | 同左 | 均为 Windows 本机字体 |

> 注：MlioNix zh-CN 样本 JSON 见 `evidence/2026-12-26/mlionix-155-headful-zhCN-sample1.json`；Prism 样本见 `prism-144-headful-securecontext-sample1.json`、`prism-144-headful-seed123456.json`。

## 2. 关键结论

1. **SpeechVoices 是 Prism 明确优于 MlioNix 155 的点**：Prism 按语言给出本地化语音清单（zh-CN → Microsoft Huihui/Kangkang/Yaoyao 3 个），而 MlioNix 155 的语音目录由 seed 选择（如 windows-en-us.pt-br），不随 `--fingerprint-locale` 变化，zh-CN 指纹下仍返回 22 个多语言语音（含 de-DE/es-ES/fr-FR/en-GB）。这修正了此前“SpeechVoices 不是缺口”的结论：**按 locale 的语音本地化确实是 MlioNix 可借鉴的 Prism 优点**；MlioNix 的 seed 分散目录是“防跨 profile 链接”，但“locale 一致性”不足。
2. **Prism 的 GPU/WebGPU 桶随 seed 变化**（RTX 4090 ↔ RTX 5080；WebGPU ada ↔ blackwell），MlioNix 155 也随 seed/平台选 GPU（GTX 1650 / UHD 770 / RTX 2080 SUPER 等）且 WebGPU 与 WebGL 同厂（turing/GTX 1650），两者在此项基本持平。
3. **Audio**：MlioNix 155 的 Audio 随 seed 变化（597574020 vs 451869603 等）；Prism 在未启用 `--fingerprint-noise` 时两个 seed 的 Audio 相同（953940739）——Prism 的噪声是可选的 readback noise 开关；MlioNix 默认开启 `--fingerprint-noise`，此项 MlioNix 反而更默认安全（但需确认噪声统计真实性）。
4. **DPR**：Prism 按宿主缩放（1.3125），MlioNix 显式 `--force-device-scale-factor=1`（指纹一致性）；MlioNix 做法更一致。
5. **Canvas**：两者都同 seed 稳定、跨上下文一致、序列化回读一致；MlioNix 155 的 `--fingerprint-noise` 已实现 Prism `034/036` 同类能力。

## 3. 对 MlioNix 的建议（更新 B3 路线图）

- **P1（重新纳入）：SpeechVoices 按指纹 locale 本地化**：在 seed 分散目录的基础上，让语音清单优先匹配 `profile.locale` 主语言（如 zh-CN → zh-CN 语音；en-US → en-US 语音），或提供 `speech.voices` 覆盖；同时保留 seed 分散以防跨 profile 链接。可参考 Prism 的“按语言模板”思路（clean-room），但注意 MlioNix 已有 `--apostate-profile` 的 `speech.voices` 字段，可评估是否在应用层注入 profile JSON 覆盖语音（无需重编内核！）——待验证 `--apostate-profile` 与 seed 组合是否可用、Windows 命令行长度限制（Prism known-gaps 提到 macOS 180 voices ~35KB 超 Windows 32K 限制；Windows zh-CN 3 voices 很小，可行）。
- **P2**：其余项（WebGPU 模板、Canvas 序列化、Audio 噪声、ClientRects/文本噪声）MlioNix 155 已具备，无需补丁。
- **MoreLogin**：仍缺动态样本（需经客户端启动），静态证据保留。

## 4. 证据文件

- `evidence/2026-12-26/mlionix-155-headful-zhCN-sample1.json`
- `evidence/2026-12-26/prism-144-headful-securecontext-sample1.json`
- `evidence/2026-12-26/prism-144-headful-seed123456.json`

## 5. SpeechVoices 修复路径评估（2026-12-26 01:50）

- `--apostate-profile`（base64 profile JSON，含 `speech.voices`）**不能与 `--fingerprint=seed` 组合**：文档明确 “an authored profile and a `--fingerprint` seed cannot be combined: an `--apostate-profile` payload describing a device suppresses the browser's composition entirely, so the seed would be silently ignored”。因此不能简单在应用层用 `--apostate-profile` 覆盖语音而保留 seed 组合身份。
- 结论：若要让 SpeechVoices 按 `--fingerprint-locale` 本地化（Prism 144 行为：zh-CN → 3 个 zh-CN 语音；MlioNix 155：zh-CN 仍为 seed 目录 windows-en-us.pt-br 的 22 个多语言语音），需要在 **aliasmode-chromium 内核**里修改 voices 选择逻辑（在 seed 目录选择时优先匹配 `--fingerprint-locale` 主语言；或新增开关如 `--fingerprint-speech-locale`），属 **内核补丁 + 重编** 项；不是应用层可解。
- 优先级：中（SpeechVoices 是 CreepJS/IPhey 的检测项之一；但 MlioNix 的 seed 分散目录并非“暴露宿主 24 个语音”，而是 persona 目录本身含多语言，风险等级低于 B2 初判）。建议列为 P1（可选），不阻塞当前 P0-A 发布。
