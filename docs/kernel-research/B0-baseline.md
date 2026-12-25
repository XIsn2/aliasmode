# B0 指纹内核基线报告（冻结快照）

> 日期：2026-12-26  
> 仓库：`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`  
> 分支：`fix/omnibox-paste-enter`（工作区有他人未提交改动：web/locales 新增 7 语言、ui.ts/web.ts/app.tsx 等；**本批次只新增 `docs/kernel-research/`，未改动任何现有文件**）  
> 本报告是 B0「基线与治理」的冻结记录，后续 B1–B6 均以此为对照。

## 1. 冻结版本

| 项 | 值 |
|---|---|
| Git commit | `8099e7c1ecde3a99e95a83e46f34db6727afc419`（2026-12-24 10:23:11 +0000，`refactor(rebrand): remove remaining AliasMode traces…`） |
| 分支 | `fix/omnibox-paste-enter` |
| MlioNix 版本 | `package.json`：`0.1.0-beta.75` |
| 包管理/运行时 | Bun 1.4.5；Tauri 2（`mlionix.exe` + `mlionix-sidecar.exe` + `mlionix-taskbar-helper-v6.exe`） |
| 本机已安装内核 | `%APPDATA%\com.mlionix\runtimes\`：`chromium-155.0.8059.85-mlionix.5`、`chromium-155.0.8059.85-mlionix.6`、`chromium-159.0.8154.34-mlionix.1` |
| 内置内核（`chromium-kernels.ts`） | `BUILTIN_VERSION = 155.0.8059.85`，`BUILTIN_RELEASE = mlionix.5`；可选版本通过 manifest 获取（多版本管理，镜像 MoreLogin UX） |
| 运行中的环境 | profile `67`（159.0.8154.34-mlionix.1，CDP 端口 9334）——基线探测时注意不要干扰用户正在使用的环境 |

## 2. 内核二进制 SHA-256（本机实测）

| 运行时目录 | chrome.exe SHA-256 | 大小 |
|---|---|---|
| `chromium-155.0.8059.85-mlionix.5` | `0EF4DE1BEF7C12534031318E07AC89FA7942916A3ABC89057985AAFEFBCA619F` | 4,495,872 B |
| `chromium-155.0.8059.85-mlionix.6` | `89199F2C9743B0F7ABA08D1986C1126699B0A8ACFA23ED86FBFED8ACBEF153B2` | 4,495,872 B |
| `chromium-159.0.8154.34-mlionix.1` | `13D79BCE9C3147B35A8A3E5DDA84A11951C196FBD5CFC86C00A6328D60117344` | 4,111,872 B |

`mlionix-chromium.ts` 声明的发布哈希（用于下载校验）：

| 平台 | archiveSha256 | executableSha256 |
|---|---|---|
| Windows x64 (`OWN_RELEASE=aliasmode.5`) | `52ab2c6a616813bd95f5473fd73c492b7ee333ae4f0e57c4a366da956b2a7b8c` | `0ef4de1bef7c12534031318e07ac89fa7942916a3abc89057985aafefbca619f` |
| macOS arm64 | `5723d95c1d13e5efa6eba581ff799472cb9f4042a6a46961f43ba7eac7f78084` | `cb03f4622ea0dbbcb4fc0a5b8a2a3d63ed2e59f427230d4dcb6d494fdabf1744` |
| Linux x64 | `86e6c4304161ece6628ceb79eb6c9e5f57a148f5bec211753b8b4399319220d0` | `a49eb6c62fe794d9cf32d14ddfd59731a96074af02e5563da7b7fc800ffce2f1` |

> 注：`.5` 与 `.6` 的 chrome.exe 哈希不同但大小相同——说明本机存在两个 155 构建（`.6` 可能是后续热修/私有构建）；B2 需确认 `mlionix.6` 来源与差异，避免基线混淆。**后续基线探测统一用 `mlionix.5`（内置、代码声明一致）。**

## 3. MlioNix 现有 Chromium 启动参数（`fingerprint.ts::deriveFingerprintFlags` + `launcher.ts`）

固定/条件传入（Windows，`profile.chromiumRuntime=true`）：

```text
--remote-debugging-port=<port>
--remote-debugging-address=127.0.0.1
--user-data-dir=<profileDataPath>
--window-size=<winW>,<winH>  --window-position=<x>,<y>
--no-first-run  --no-default-browser-check
--disable-background-mode
--disk-cache-size=20971520                 # 20MB 上限（保留的原有优点）
--fingerprint=<seed>
--fingerprint-screen-width=<w>
--fingerprint-screen-height=<h>
--fingerprint-platform=<windows|macos|linux>
--fingerprint-timezone=<IANA>
--fingerprint-locale=<locale>
--fingerprint-hardware-concurrency=<cores> # 仅当 profile.hardware 存在；≤ 本机核数
--fingerprint-noise                          # 155 自有内核：canvas/WebGL 图像按 seed 稳定噪声
--force-webrtc-ip-handling-policy=<policy>
--fingerprint-webrtc-ip=<exit ip>            # 有代理且支持时
--ignore-gpu-blocklist
--force-device-scale-factor=<scale>
--disable-features=...                       # 见 launcher.ts 1900+（同站 cookie、TabHoverCards 等）
--load-extension=<已分配扩展 + 内置 helper>    # 不加载 MoreLogin 式检测扩展
[--mlionix-ui-locale=<locale>]                # 仅当 browserUiLocaleSettings 与指纹 locale 不同
[--disable-renderer-backgrounding]            # 仅 headless/keepAlive/preserveBackgroundPriority/forwardedArgs
[--disable-background-networking / --disable-sync / --js-flags=--max-old-space-size=512 …] # 仅自动化运行时（AUTOMATION_RUNTIME_LAUNCH_ARGS）
```

**结论（已知能力）**：MlioNix 走「seed + `--fingerprint-*` 参数」路线，内核为自有 Chromium 155（基于 fingerprint-chromium 系），已有 Canvas/WebGL 噪声（`--fingerprint-noise`）、屏幕/平台/时区/locale/CPU 核数/WebRTC IP/UA-CH 版本一致等；**未在公开应用层代码中见到** Prism 式的逐字段 C++ 补丁（render-identity v3/v4、原生 locale 面、TTS、WebGPU 模板、Canvas 序列化/读回、Audio 噪声真实性、DOMRect/字体校准等）——是否在内核仓库已有，需 B2 用二进制/行为矩阵确认（`aliasmode-chromium` 仓库未在本地，仅应用层补丁可见）。

## 4. 现有应用层补丁（`patches/`，仅应用/UI，不含指纹内核）

| 文件 | 用途 |
|---|---|
| `chromium-155-mlionix-branding.patch` | 品牌化 |
| `chromium-155-mlionix-hide-omnibox-brand.patch` / `-omnibox-label.patch` | 地址栏品牌隐藏/标签 |
| `chromium-155-mlionix-toolbar-no.patch` | 窗口任务栏编号 |
| `chromium-155-mlionix-ui-locale.patch` | `--mlionix-ui-locale`：浏览器 UI 语言与网页指纹语言分离（双 `.pak` 零泄露，详见 `patches/MLIONIX_UI_LOCALE_BUILD_GUIDE.md`） |
| `fingerprint-generator@2.1.88.patch`、`header-generator@2.1.88.patch` | 生成器补丁 |
| `playwright-core@1.58.2.patch` | 自动化补丁 |

> 说明：本仓库 `patches/` 不包含指纹内核 C++ 补丁源码；内核补丁在 `aliasmode/aliasmode-chromium` 仓库（`OWN_RELEASE=aliasmode.5`），B2 需取得该仓库或对二进制做 diff。

## 5. 近期已完成的工程能力（基线中已存在，勿重复计为 Prism 独有）

| 能力 | 证据 |
|---|---|
| 阶段耗时埋点（`LifecycleTimingRecorder`、`getLifecycleTimingSummary`） | `launcher.ts` 1158–1349 行；commit `58d8da8` |
| 有界并发启动/关闭池（`AsyncSemaphore`：start 4 / close 5） | `launcher.ts` 1308–1309、2345、4312 行 |
| 同步器空闲退出、临时工作区懒加载 | commit `58d8da8`（`window-sync.ts`、`web.ts`） |
| 多内核版本管理（`chromium-kernels.ts`，镜像 MoreLogin UX） | `BUILTIN_VERSION=155.0.8059.85`，manifest 获取 |
| 界面语言 10 种（工作区已新增 7 个语言包，未提交） | `web/locales/`：zh-CN/zh-TW/en-US/ja-JP/tr-TR/vi-VN/es-LA/pt-BR/ru-RU/uk-UA |
| 已有应用能力：同步器（平铺/堆叠/批量输入）、本地 API、MCP、计划任务、云同步（可选）、Firefox 引擎 | 根目录 TS 约 109k 行、103 个测试文件、`sync-engine/` 24 文件 |

## 6. 待 B1–B2 验证的差距假设（仅假设，不作为结论）

1. MlioNix 155 内核是否已包含 render-identity 跨上下文一致性（Window/iframe/Worker/SW/OffscreenCanvas/AudioWorklet）——`--fingerprint-noise` 只说明 Canvas/WebGL 有噪声，不证明跨上下文/序列化一致。
2. 是否支持 Canvas 序列化（toDataURL/toBlob）与 getImageData 一致、种子分散不撞图。
3. WebGPU/WebGL 模板身份与校准面真实性、Audio 噪声统计真实性。
4. 原生 locale 面（SpeechVoices/语音清单/TTS）是否被过滤或异常。
5. DOMRect/字体清单/屏幕尺寸一致性。
6. MoreLogin 逐站点校准（`RealFpItems`：`hanming_distance`/`need_hash`/`Paint(CPU|GPU)`）是否值得借鉴（维护成本高）。

## 7. 基线测试矩阵（B0 交付物，B2 执行）

固定本地测试页 + Playwright/CDP 探针，对每个内核（MlioNix 155、MoreLogin 148.2、Prism 144）采集以下字段，输出 JSON 证据到 `docs/kernel-research/evidence/<日期>/<引擎>/`（脱敏，不含 Cookie/Token/密码）：

| 维度 | 采集项 |
|---|---|
| 基础身份 | UA、UA-CH（brands/fullVersionList/platform）、`navigator.platform`、`hardwareConcurrency`、`deviceMemory`、`webdriver` |
| 语言/时区 | `navigator.language(s)`、`Intl.DateTimeFormat().resolvedOptions()`、`Accept-Language` 请求头、`Intl` 数字/日期格式 |
| 屏幕/窗口 | `screen.width/height/avail*`、`devicePixelRatio`、`outerWidth/Height`、`innerWidth/Height`、媒体查询 |
| Canvas | `getImageData` 哈希、`toDataURL` 哈希、`toBlob` 哈希、多次读取稳定、与 `getImageData` 一致性、Worker/OffscreenCanvas 哈希 |
| WebGL | `getParameter(VENDOR/RENDERER/VERSION/UNMASKED_*)`、扩展列表、`readPixels` 哈希、WebGL2、OffscreenCanvas WebGL |
| WebGPU | `requestAdapter()` 的 vendor/architecture/device/description、`limits`、`features` |
| Audio | `OfflineAudioContext` 指纹哈希、统计特征（均值/方差）、AudioWorklet 一致 |
| DOMRect/字体 | `getClientRects/getBoundingClientRect` 采样、`document.fonts` 可用清单、canvas 测字宽 |
| Speech/媒体 | `speechSynthesis.getVoices()` 清单与语言、`enumerateDevices()` deviceId/groupId/label |
| 网络 | WebRTC ICE 候选（是否泄漏真实 IP）、DNT/GPC、TLS（可另测） |
| 跨上下文 | Window、同源 iframe、Dedicated Worker、SharedWorker、Service Worker、OffscreenCanvas、AudioWorklet 同 seed 一致、不同 seed 分离、重启稳定 |

**Gate 0**：同一环境重复跑矩阵结果稳定（同 seed 哈希一致），可作后续对比基准；所有证据落盘到 `docs/kernel-research/evidence/`。

## 8. 规则（B0 产出）

- **Clean-room**：只记录行为/协议/字段与独立实现；不复制 Prism MITNC 代码/补丁文件，不复制 MoreLogin 反编译代码；参考仅限思路与行为证据。
- **每个新补丁独立开关**（默认关 → A/B → 灰度）；可回滚。
- **不破坏原有优点**：本地 profile 直启、无启动期云端同步、不注入检测扩展、`--disk-cache-size=20MB`、Tauri 轻量、Firefox 引擎、免费同步器/API/MCP、Apache-2.0 开源。
- **不 commit/push**（除非用户明确要求）；工作区已有他人改动，本批次只新增 `docs/kernel-research/`。
- 探测不干扰用户正在运行的环境（profile 67，端口 9334）；基线探测使用独立临时数据目录与临时 CDP 端口。

## 9. 下一步（进入 B1）

1. 渲染端逆向：`umi.js` + env-modify/env-setting chunk，提取高级指纹配置全部字段/枚举/默认值/`OpenBrowser` payload（含 `RealFpItems` 结构）。
2. env-kit（Go）反编译：`OpenBrowser` → profile/Preferences/命令行/IPC/扩展 的处理链。
3. 同步准备 B2：获取 `aliasmode-chromium` 155 仓库或对 `chrome.dll` 做 strings/diff；按第 7 节矩阵对三款引擎采样。
