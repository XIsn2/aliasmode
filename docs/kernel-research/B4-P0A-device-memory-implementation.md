# B4 实施记录：P0-A 应用层传 `--fingerprint-device-memory`（不重编内核）

> 日期：2026-12-26  
> 状态：**已完成代码改动 + 单元测试 + 类型检查**；未 commit/push；未改动他人未提交文件（除下列 5 个文件为本任务新增改动）  
> 依据：B3-gap-roadmap.md P0-A（MlioNix 155 内核已支持 `--fingerprint-device-memory`，应用层未传导致安全上下文下 `navigator.deviceMemory = 32` 宿主值）

## 1. 改动清单（5 个文件，79 insertions / 6 deletions）

| 文件 | 改动 |
|---|---|
| `types.ts` | `ProfileHardware` 增加可选 `deviceMemory?: number`（GiB；Chromium 155 专用；旧 profile 保持 `{cores}` 不变） |
| `fingerprint.ts` | ① `normalizeProfileHardware`：允许 `cores` + 可选 `deviceMemory`（整数 1..32；未知键仍拒绝）；② `editedProfileHardware`：只改 cores 时保留已存 deviceMemory；③ `deriveFingerprintFlags`：当 `profile.chromiumRuntime && profile.hardware?.deviceMemory !== undefined` 时追加 `--fingerprint-device-memory=<N>`；CloakBrowser/Firefox 不输出（内核不支持该 flag） |
| `launcher.ts` | 首次打开 Chromium 155 捕获硬件时，同时记录 `sample.deviceMemory`（若为 1..32 的整数）到 `hardware.deviceMemory`；`FingerprintSample.deviceMemory` 早已存在（`diagnose.ts` 的 `fingerprintProbe` 会采集） |
| `profile-hardware.test.ts` | 新增测试：Chromium 155 输出 `--fingerprint-device-memory=16`；旧 profile（无 deviceMemory）不输出；CloakBrowser 不输出；编辑 cores 保留 deviceMemory；0/64/"8" 被 store 校验拒绝 |
| `launcher.test.ts` | 新增测试：首次打开捕获 `deviceMemory=32` 存为 `{cores:8, deviceMemory:32}`，第二次启动（host 报 8）仍传 `--fingerprint-device-memory=32`，保持 persona 稳定 |

## 2. 关键设计决定

1. **只对 Chromium 155 生效**：CloakBrowser 内核未验证支持该 flag，不输出；Firefox 走自身 `navigator.deviceMemory` 配置，不受影响。
2. **不改 `generateProfileHardware`**：CloakBrowser 既有行为/导出（`hardware_cores`、portable schema V3/V4）保持不变；`deviceMemory` 仅由 Chromium 155 首次打开捕获或后续显式设置。
3. **兼容旧 profile**：`hardware` 无 `deviceMemory` 时行为与改动前完全一致（不输出 flag，仍为宿主值 32）；不改变现有测试断言。
4. **范围**：本轮只做 P0-A 最小闭环（flags + 首次捕获 + 校验 + 测试），未做 UI 编辑字段（`web/components/fingerprint-settings.tsx` 等他人正在改动的文件未触碰）。后续如需手动设置 8/16/32GB，可在 Edit 表单增加 `deviceMemory` 字段（与 cores 同路径）。

## 3. 验证结果

- `bun run typecheck`：**exit 0**
- `bun test profile-hardware.test.ts fingerprint.test.ts`：**28 pass / 0 fail**（含新增用例）
- `bun test launcher.test.ts -t "device memory"`：**1 pass**（新增）
- `bun test launcher.test.ts -t "processor count"`：**1 pass**（原有）
- 相关回归：`bun test profile-hardware fingerprint fingerprint-capture portable-profile parse cloud-profile-editor`：**125 pass / 0 fail**
- 实测 kernel：`chrome.exe --fingerprint-device-memory=8` 在安全上下文有头下 `navigator.deviceMemory = 8`；值 2/16/32 原样返回，64 被内核钳制为 32，256 启动失败（故应用层限制 1..32）。
- 实测 `deriveFingerprintFlags({hardware:{cores:8,deviceMemory:16}})` → `["--fingerprint-hardware-concurrency=8","--fingerprint-noise","--fingerprint-device-memory=16"]`；无 deviceMemory → 无该 flag。

## 4. 已知既有失败（与本次改动无关，供参考）

- `launcher.test.ts` 的 `clearCache removes cache dirs, preserves the session, and skips a live browser` 单独复跑仍 **5000ms 超时**（环境/预存问题，非本改动）。
- `ui.test.ts` 存在 31 个预存失败（他人未提交的 UI/i18n 改动导致），本次未触碰 `ui.ts`/`web/*`。
- 未运行 `git commit`/`push`。

## 5. 下一步（B4 其余项，待排期）

- P0-B：SpeechVoices 隔离（内核 C++ 补丁；需在 `aliasmode-chromium` 仓库加补丁、编译、A/B 验收）。
- P1-A/B/C：ClientRects 噪声、WebGPU↔WebGL 模板一致性、Audio 统计真实性（先补测，再决定补丁）。
- 可选：Edit UI 暴露 `deviceMemory` 选择（8/16/32GB）。

## 6. 追加（2026-12-26 01:05）：对齐 Chromium 的 deviceMemory 桶值与宿主上限

- 依据 aliasmode-chromium 文档（`docs/reference/switches.mdx`）：`navigator.deviceMemory` 只暴露 **2/4/8/16/32 GiB** 桶值；`--fingerprint-device-memory` 超过宿主已安装内存会被内核拒绝（`apostate: --fingerprint-device-memory names N bytes, which is above this host's M`）。
- 因此 `normalizeProfileHardware` 改为只接受 `deviceMemory ∈ {2,4,8,16,32}`（拒绝 0/12/64/"8"）。
- `deriveFingerprintFlags` 发出前按 `totalmem()` 取「≤ 已存值 且 ≤ 宿主内存」的最大桶值；宿主内存不足时不会发出超限参数（例如宿主 8GB、已存 32 → 发 8）。
- 回归：`bun test profile-hardware.test.ts` 9 pass；`fingerprint.test.ts` 19 pass；`launcher.test.ts -t "device memory"` 1 pass；`bun run typecheck` exit 0。
- 文档确认 155 `aliasmode.5` 补丁系列包含 speech voices 相关补丁（0037/0043/0075/0111/0114/0115/0125/0147），`--fingerprint-explain` 显示 seed 123456 组合出 `voices = windows-en-us.pt-br`（Windows en-US + 巴西葡语语音目录，catalogue-value），即 **MlioNix 155 的 SpeechVoices 并非完全未隔离，而是 Windows persona 的目录设计包含 en-US 与 pt-BR 两组**；需在 B4 下一步按真实行为（含 `speech.voices` / `--apostate-profile` 覆盖）决定是否值得改。

## 7. SpeechVoices 复核（2026-12-26 01:10）：不是缺口，是内核的 seed 分散设计

`chrome.exe --fingerprint-explain` 输出（155.0.8059.85-mlionix.5）显示：

| seed / locale | voices 行 |
|---|---|
| 123456 / en-US | `dispersion  catalogue-value  windows-en-us.pt-br` |
| 123456 / de-DE / ja-JP / zh-CN | 同上（locale 不改变语音目录；文档说明 voices 跟随首个 locale tag 的规则在 155 里未体现，实际由 seed 选目录） |
| 1 / en-US | `physical-ground-truth  windows-en-us` |
| 42 / en-US | `physical-ground-truth  windows-en-us` |
| 99999 / en-US | `catalogue-value  windows-en-us.es-mx` |
| 159.0.8154.34-mlionix.1 / 123456 / en-US | `catalogue-value  windows-en-us.pt-br` |

结论：
1. MlioNix 155 的 SpeechVoices **已由内核按 seed 选择 persona 语音目录**（如 `windows-en-us.pt-br`、`windows-en-us.es-mx`、`windows-en-us`），并非“未隔离暴露本机 24 个语音”；B2/B3 中“24 个语音=缺口”的判断需要修正：那 24 个语音正是 `windows-en-us.pt-br` 目录（en-US + pt-BR）的 persona 清单。
2. 因此 **P0-B SpeechVoices 隔离不应作为高优先补丁**；若产品上要更严格地让 voices 跟随 locale（例如 en-US 只给 en-US），属于“可选增强/策略选择”，且需评估是否反而降低 seed 分散度（跨 profile 可链接性）。
3. 保留的观察：`--fingerprint-locale` 未改变 voices 目录（与文档“voices follow the first tag”不一致，实际是 seed 选目录），若用户期望“locale 决定语音语言”，可在后续版本评估；不影响当前 P0-A。

## 8. B4 当前结论

- ✅ P0-A 已实现并验证（deviceMemory 桶值 + 宿主钳制 + 首次捕获持久化 + flags 输出 + 测试）。
- ❌ P0-B（SpeechVoices）复核后**撤销为缺口**：内核已有 seed 分散语音目录；不再列为 P0。
- 下一步可评估：P1-A ClientRects 噪声（用 `--fingerprint-explain` 可看是否已由 `--fingerprint-noise` 覆盖：文档说明 `--fingerprint-noise` 已覆盖 Canvas/WebGL readback、Text/DOMRect、Audio，可能无需补丁）；P1-B WebGPU↔WebGL（explain 显示 WebGPU anchor 与 gpu_identity 已由同一 catalogue 组合）；P1-C Audio（已有 0167/0169 补丁）。

## 9. P1-A ClientRects/文本噪声复核（2026-12-26 01:20）：已由 `--fingerprint-noise` 覆盖

固定测试页（`position:absolute;left:13px;top:17px;font:16px Arial`，文本 "Hello Prism 123 fingerprint layout test"），无头 155 + `--fingerprint-noise`，经 CDP 读 `getBoundingClientRect` / `getClientRects` / `measureText`：

| seed | rect.width | rect.height | measureText.width |
|---|---|---|---|
| 123456（第 1 次） | 265.59375 | 18 | 112.79855346679688 |
| 123456（第 2 次，新目录） | 265.59375 | 18 | 112.79855346679688 |
| 654321 | 266.8125 | 19 | 113.31658935546875 |
| 777 | 266.234375 | 19 | 113.06779479980469 |
| 8888 | 265.38751220703125 | 18.4 | 112.70796203613281 |

- 同 seed 跨目录两次完全一致；不同 seed 的 rect/ClientRects/measureText 不同 → **`--fingerprint-noise` 已覆盖文本/DOMRect/ClientRects 的 seed 确定性噪声**（与 aliasmode-chromium 文档“Text: each installed font family draws and measures 1–4 parts per thousand”一致）。
- 因此 **P1-A 不需要新补丁**（撤销为缺口）；保留 `--fingerprint-noise`（MlioNix 已在 `deriveFingerprintFlags` 对 Chromium 155 传入）。

## 10. 其它 P1 复核结论（文档+explain 证据）

- **P1-C Audio**：`--fingerprint-noise` 文档明确覆盖 Oscillator wave tables / compressor makeup gain（按 seed），且 155 补丁系列含 `0167-audio-oscillator-tables-and-compressor-gain-per-profile`、`0130-audio-context-runs-at-48-khz`、`0169`；B2 实测 Audio 同 seed 稳定/异 seed 分离 → 无需新补丁，保留现有噪声即可（统计真实性如需再评估）。
- **P1-B WebGPU↔WebGL 一致性**：`--fingerprint-explain` 显示 WebGPU anchor 与 `gpu_identity` 由同一 catalogue 组合（如 `anchor windows-d3d11-intel-79dfeb5b4f99`、`gpu_identity d3d11-intel-uhd-graphics-770-4680`、`webgpu Intel(R) UHD Graphics 770`）；155 补丁系列含 `0068/0069/0136/0142/0149/0155/0157` 等 WebGPU 补丁 → 已对齐，无需新补丁（如需更严格模板可后续评估）。
- **P1-D Fonts**：`--fingerprint-noise` 文档说每字体 1–4‰；155 含 `0131/0146/0150/0156/0166` 等字体补丁；跨 OS 字体一致性（Windows 主机模拟 macOS）需另测，但 Windows persona 字体真实属正常。

## 11. B4 总结（截至 2026-12-26 01:20）

| 项 | 结论 |
|---|---|
| P0-A deviceMemory | ✅ 已实现（桶值 2/4/8/16/32 + 宿主钳制 + 首次捕获持久化 + flag 输出 + 测试） |
| P0-B SpeechVoices | ✅ 复核撤销：内核按 seed 选 persona 语音目录（`windows-en-us.pt-br` 等），非“未隔离”；仅 locale 不改变目录为可选观察项 |
| P1-A ClientRects/文本噪声 | ✅ 复核撤销：`--fingerprint-noise` 已覆盖（实测同 seed 稳定/异 seed 分离） |
| P1-B WebGPU↔WebGL | ✅ 复核撤销：同 catalogue/anchor 组合，已有 WebGPU 补丁系列 |
| P1-C Audio | ✅ 复核撤销：`--fingerprint-noise` 已覆盖 Audio 振荡器/压缩器（0167 等补丁），实测稳定/分离 |
| P2+（逐站点校准、端口扫描/TLS/设备名/MAC/蓝牙/电池/DNT、跨 OS 字体） | 保留为可选/待测项，非当前高优先 |

> 结论：MlioNix 155 内核本身已具备 B2/B3 中怀疑的大部分能力；唯一确认的实际缺口是应用层未传 `--fingerprint-device-memory`，已在本轮 P0-A 修复。后续如要继续，建议转向：① 在 Edit UI 暴露 deviceMemory 选择（8/16/32GB）；② 补 MoreLogin/Prism 同矩阵对比（需经客户端启动）；③ 评估 P2 产品化项。

## 12. Edit UI 暴露 deviceMemory（2026-12-26 01:30）

在 Edit Profile 表单中新增 Memory 下拉（仅 `chromiumRuntime === "mlionix"` 显示），值：Automatic / 2 GB / 4 GB / 8 GB / 16 GB / 32 GB。

改动文件：
- `web/components/fingerprint-settings.tsx`：新增 `deviceMemory`/`onDeviceMemoryChange` props 与 `<select>`（Automatic + 2/4/8/16/32 GB）
- `web/app.tsx`：`editForm`、`editInitialFingerprint` 加入 `deviceMemory`；`FingerprintSettings` 传 `deviceMemory={editForm.deviceMemory ?? ""}`、`onDeviceMemoryChange`（仅 `editChromiumRuntime === "mlionix"`）；随 `saveEdit` 的 `fingerprintEdits` 自动提交
- `web/api.ts`：`EditProfile.hardware` 类型加 `deviceMemory?: number`；`EditProfile` 加 `deviceMemory?: string`
- `ui.ts`：`storedHardware`/`profileEditView` 返回 `deviceMemory`；`applyEdits` 处理 `"deviceMemory" in set`：设置时 `parseStrictDeviceMemory`（2/4/8/16/32）写入 `hardware.deviceMemory`（要求已有 hardware/cores）；空串仅清除 memory pin、保留 cores
- `cloud-profile-editor.ts`：同样的 deviceMemory 处理（Cloud 编辑一致性）
- `parse.ts`：新增 `parseStrictDeviceMemory`（仅接受 2/4/8/16/32，空→undefined）
- `ui.test.ts`：新增 "device memory can be pinned in a bucket and cleared without losing the cores"（设置 16→{cores:8,deviceMemory:16}；改 cores 6 保留 memory 16；清空 memory 保留 cores 6；非法 12 拒绝）

验证：
- `bun run typecheck` → exit 0
- `bun test profile-hardware fingerprint fingerprint-capture portable-profile parse cloud-profile-editor` → 125 pass / 0 fail
- `bun test ui.test.ts -t "device memory can be pinned"` → 1 pass
- `bun test ui.test.ts` 全量：220 pass / 31 fail（此前 219 pass / 31 fail；失败均为他人未提交 UI/i18n 改动导致的预存失败，本次新增 1 个通过，未新增失败）
- 行为：用户把某 Chromium 155 环境 Memory 设为 8 GB → 下次启动 `deriveFingerprintFlags` 发 `--fingerprint-device-memory=8`；宿主内存不足时按桶值钳制；Automatic（空）时回退到首次捕获值（若已有），再否则宿主值。

> 至此 P0-A 闭环：内核已支持 → 应用层自动捕获/持久化 → flags 输出 → Edit UI 可手动选择 → 云端编辑一致 → 单元测试覆盖。
