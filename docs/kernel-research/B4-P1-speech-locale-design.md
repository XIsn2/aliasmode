# B4 P1 设计：SpeechVoices 按指纹 locale 本地化（内核补丁，待构建）

> 日期：2026-12-26 02:05  
> 状态：**设计 + 可行性验证完成，未修改内核源码、未重编**（本机无 Chromium 源码检出，编译需数小时+约 70GB；本轮只读研究与文档）  
> 触发：B4 三方矩阵实测（Prism 144 zh-CN → 3 个 zh-CN 语音；MlioNix 155 zh-CN → 22 个多语言语音，windows-en-us.pt-br 目录，不随 `--fingerprint-locale` 变化）

## 1. 问题定位（源码级）

- 语音数据：`aliasmode-chromium/resources/profiles/dispersion/voices.json`（`schema: apostate/dispersion/1`，`axis: voices`，`conditioned_on: [platform, os_release, languages]`，21 个 option_sets）。
- **Windows 的 voices option_sets 只有 `languages: en-US` 和 `en-GB`（以及空串）三种键**；没有任何 `zh-CN` / `de-DE` / `ja-JP` 等 locale 键。
  - 每个 option 的 `value.speech.voices` 是 Windows 参考机上装有的语音列表（`windows-en-us` = 22 个：3 个 OneCore en-US + 19 个 network voices，其中 network voices 含 zh-CN/de-DE/ja-JP 等 Google 网络语音，`local_service:false`）。
  - 因此 `--fingerprint-locale=zh-CN` 时，compositor 把 `languages` 投影到 `ProjectLanguages()`（`0081-apostate-profile-compositor.patch` 约 211–227 行）：找不到 `zh-CN` 键 → 返回空串 → 落到 `languages:""` 的 option_set（其 options 与 en-US 相同，含多语言网络语音）→ seed 抽到 `windows-en-us.pt-br` 等。**这就是实测 22 个多语言语音的原因。**
- 数据生成：`scripts/generate-dispersion-tables.py` 把 `resources/profiles/dispersion/*.json` 编译为 C++ 表（输出注释 “Produced by scripts/generate-dispersion-tables.py from resources/profiles/dispersion/*.json and corpus/anchors/*.json”），嵌入 `chrome.dll`。
- **验证**：把 155 运行时复制到临时目录，修改副本 `resources/profiles/dispersion/voices.json`（新增 `zh-CN` option_set）后运行 `--fingerprint-explain`，`voices` 仍输出 `windows-en-us`；再**删除副本的 voices.json** 后仍输出 `windows-en-us` → 证明运行时**不读磁盘 voices.json**，数据已编译进二进制，**必须改源码/数据并重编**（不能只替换资源文件）。

## 2. 两条实现路线（均需重编内核）

### 路线 A（推荐）：数据驱动 —— 增加 locale 专属 voices option_sets

- 在 `resources/profiles/dispersion/voices.json` 为 `windows` 平台增加 `languages: zh-CN / de-DE / ja-JP / fr-FR / es-ES / ru-RU / tr-TR / uk-UA / vi-VN / pt-BR / es-MX` 等 option_sets（按 `os_release` windows-11 / windows-10-22h2 / windows-11-22h2 各一组），每个 option 的 `value.speech.voices` 为该语言 Windows 参考机的真实语音清单（例如 zh-CN：Microsoft Huihui/Kangkang/Yaoyao，`local_service:true`，default Huihui；可参考 Prism 144 实测的 zh-CN 3 语音命名，但数据需自行按 Windows 真实语言包测量/整理，clean-room）。
- 再跑 `scripts/generate-dispersion-tables.py` 重新生成表 → 重编 `chrome.dll`。
- 优点：不改 C++ 逻辑，compositor 的 `ProjectLanguages()` 已有按 `languages` 键精确匹配机制；`--fingerprint-locale=zh-CN` 会直接命中新 option_set。
- 注意：
  - `catalogue.json` 的 `catalogue_id` / `browser_build` / 表校验可能需要同步（`generate-dispersion-tables.py --data-root … --out-cc … --out-h …`，见脚本头部说明）。
  - 不要删掉 `languages:""` 的兜底 option_set（未测量 locale 仍回落）。
  - 需确认 `--fingerprint-locale` 为列表（`zh-CN,zh`）时 `ProjectLanguages` 取首个 tag（文档说取第一个 tag；`0111/0148` 补丁处理了列表投影）。

### 路线 B（代码）：运行时按 locale 过滤/映射 seed 目录的语音

- 在 compositor 或 profile 生成处：拿到 seed 抽出的 `speech.voices` 后，按 `--fingerprint-locale` 主语言过滤（只保留 `lang` 主语言匹配的语音）或替换为该语言的模板清单。
- 优点：不必为每个 locale 预先建 option_set；缺点：需改 C++ 组合逻辑与测试（`0082-apostate-compositor-tests.patch` 有 voices 轴测试），风险高于路线 A。
- 也可作为“兜底”：若 locale 没有对应 option_set，过滤掉其他语言的 network voices（至少不出现多语言混杂），但会减少语音数（可能触发“0 语音”异常，需保留至少 1 个）。

### 不建议：`--apostate-profile` 覆盖

- `--apostate-profile`（含 `speech.voices`）会**完全抑制 seed 组合**（文档明确：authored profile 与 `--fingerprint` 不能组合），会丢失 seed 的 GPU/屏幕/字体等组合身份，不可用。

## 3. 验收标准（重编后）

| 用例 | 期望 |
|---|---|
| `--fingerprint-locale=zh-CN`，Windows persona | `speechSynthesis.getVoices()` 仅 zh-CN 语音（如 Huihui/Kangkang/Yaoyao），数量 ≥1 且与 persona 一致；不出现 de-DE/es-ES/fr-FR 等无关语言 |
| `--fingerprint-locale=en-US` | en-US 语音为主（保留现有 windows-en-us* 目录，含 network voices 的行为不变） |
| `--fingerprint-locale=ja-JP / de-DE / …` | 对应语言本地语音清单（按新增 option_sets） |
| 未指定 locale / 未测量 locale | 回落到现有 `languages:""` 行为（不变） |
| 同 seed 两次启动 | 语音清单/顺序完全一致（确定性） |
| 不同 seed | 在同 locale option_set 内仍可按 seed 分散（若该 option_set 有多个 options）；若只有 1 个 option 则同 locale 下相同（可接受，或为每 locale 提供多个候选） |
| 跨上下文 | 主文档/iframe/Worker 的 `getVoices()` 一致 |
| 回归 | 现有 `--fingerprint-noise`/Canvas/WebGL/Audio/WebGPU 测试、第三方检测不下降 |

## 4. 构建流程（参考 aliasmode-chromium）

- 仓库：`https://github.com/aliasmode/aliasmode-chromium`（补丁/脚本/数据）；构建：`scripts/bootstrap.sh` → `fetch-sources.sh` → `apply-patches.sh` → `configure.sh` → `build.sh` → `package-artifact.sh`；Windows 需 VS 2022 C++ 工具链 + 约 70GB 磁盘 + 数小时。
- 本机：VS 2022 存在、磁盘可用（C 58.8GB / D 233GB / E 291GB / F 246GB），但**未检出 Chromium 源码**，本轮未启动构建；建议走 GitHub Actions（仓库 `.github/workflows`）或专用构建机。
- 改动落点：`patches/` 新增补丁（如 `0149-speech-voices-follow-locale.patch` 或直接在 voices.json 数据 + 重新生成表，视路线 A/B）；更新 `build/MANIFEST.lock`、发布 SHA-256；MlioNix 端更新 `mlionix-chromium.ts` 的 release URL / archiveSha256 / executableSha256。

## 5. 当前结论

- P1 SpeechVoices 本地化：**确认为可借鉴的 Prism 优点，需内核重编**；推荐路线 A（voices.json 数据 + 重新生成表），风险低、符合现有 compositor 设计。
- 本轮只完成设计/可行性验证（含“数据内嵌、磁盘文件不生效”的实验证据），未修改内核源码、未构建。
- 若用户批准进入构建：下一步在 `aliasmode-chromium` 仓库新增 locale voices option_sets（从 zh-CN 开始，按 Windows 真实语音清单），生成表、CI 构建 Windows x64、用 B4 探针验收 `zh-CN → 3 个语音`。
