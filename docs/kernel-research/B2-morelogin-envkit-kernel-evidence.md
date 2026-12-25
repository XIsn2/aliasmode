# B2 进行中：MoreLogin env-kit / Chromium 内核静态证据

> 日期：2026-12-26  
> 状态：**部分完成（静态符号 + 字符串级）**；动态验证（Frida/CDP 行为矩阵、三方对比）待继续  
> 对象：  
> - `F:\MoreLoginPlus\2.76.0.0\resources\assets\window\envkit\env-kit.exe`（15,077,208 B，SHA-256 `9250328F3E07A85ED24CF50DDC855BB8155F2F788DAD2DFF4E8E0614EDC502B7`）  
> - `C:\Users\ZhiHao\AppData\Roaming\MoreLogin\env-kit\Core\chrome_64_148.2\chrome.dll`（281,906,992 B）  
> 工具：Python + pefile（解析 PE、Go pclntab、字符串）+ capstone（反汇编指定函数）

## 1. env-kit.exe 结构（Go 二进制）

- Go 版本：`go1.20.14`；PE x64；`.text` 约 7.4MB；未加壳。
- Go pclntab：文件偏移 `0xa7a200`，**15,531 个函数**，带完整函数名与入口地址 → 可用 `go tool nm`/自写脚本还原符号。
- 模块路径前缀 `env-kit/internal/...`（源码路径 `D:/MyProject/env-kit-neo/internal/model/container/*.pb.go`），说明 env-kit 是自研 Go 模块（env-kit-neo）。

### 1.1 关键函数（入口 RVA，ImageBase 0x140000000）

| RVA | 函数 | 作用（推断） |
|---|---|---|
| `0x5d3700` | `browsermanager.openBrowser` | 打开环境主流程；调用 `waitReady`、`ExecBrowser`、`(*_browsers).getOrSet`、`GetIdlePort`、`httpclient.SwtichProxyStategy` 等 |
| `0x5d8160` | `browsermanager.openNewBrowser` | 调用 `openBrowser` |
| `0x5cc280` | `browsermanager.advanceSetting` | **高级指纹配置写入**（仅由 `browsermanager._init` 调用）；函数体约 21.8KB 反汇编 |
| `0x60e980` | `browsermanager.ExecBrowser` | 构造并执行内核进程：调用 `os/exec.Command` → `(*Cmd).Start`；读取结构体切片作为 argv |
| `0x5d2960` / `0x5d2b80` | `ShouldImproveSpeechvoice` / `ImproveSpeechvoice` | SpeechVoices 处理（隐私/真实） |
| `0x5d1ec0` | `browsermanager.FakeLocalIp` | WebRTC 本地 IP 伪造（隐私/替换等） |
| `0x5d17a0` | `MenuConfig` / `WriteLinuxDesktopFile` / `SetShortCut` | 菜单/快捷方式/桌面文件 |
| `0x5b7000`~`0x5b79c0` | `module/canvas/storage/es`、`pure_sb`：`GetFingerprint`/`SetCanvasFingerprint`/`SetWebGlFingerprint` | Canvas/WebGL 指纹数据读写（ES 服务 / pure_sb） |
| `0x5eaf60` / `0x5eba20` | `updateLanguage` / `updateTimeZone` | 语言/时区更新（运行期） |
| `0x5e4f80` / `0x5ef200` / `0x5efce0` | `switchCheckBlock` / `fillAcceptLanguage` / `updateBlockListConfig` | 网络拦截/语言请求头/黑名单 |
| `0x5f4840` | `CleanFingerprintCache` | 清理指纹缓存 |

### 1.2 env-kit 内的 protobuf 数据模型（`protobuf/container/*.proto`）

env-kit 使用 **protobuf（`google.golang.org/protobuf`）** 定义环境配置，内嵌 `*_rawDesc` 与生成代码，字段名可读：

- `protobuf/container/configuration.proto` → `Configuration` / `BrowserConfig`：`is_audio_finger_printing_enable`、`is_canvas_finger_printing_enable`、`is_clientrects_finger_printing_enable`、`is_font_finger_printing_enable`、`is_webgl_finger_printing_enable`、`canvas_fingerprint_mask`、`webgl_fingerprint_mask`、`audio_fingerprint_mask`、`font_fingerprint_mask`、`webgl_vendor`、`webgl_renderer`、`is_skip_cpu_canvas_mask`、`webgpu_parameter`、`battery`、`bluetooth_adapter`、`cipherSuiteBlacklist` 等。
- `protobuf/container/canvas_fingerprint.proto` → `CanvasFingerprint { id, details: [{ id, url, length, width, hash, hash_length, type, drew_text, is_import, create_time, data }] }`
- `protobuf/setting/canvas_fingerprint_configuration.proto` → `CanvasFingerprintConfiguration { id, key, value, disabled, last_modify_time, desc }`、`GlobalCanvasFingerprintConfiguration { is_open, max_width, max_length, hash_length, similarity, is_open_collection, need_hash }`
- 其他：`web_gpu.proto`、`webgl_renderer.proto`、`resolution.proto`、`font_list.proto`、`language_list.proto`、`speech_voices.proto`、`media_device.proto`、`cookie.proto`、`profile.proto`、`mobile_device.proto`、`useragent_version.proto`、`container.proto`、`container_reqresp.proto`。

**`container.AdvancedSetting` 的 getter 全表（env-kit 实际消费的高级配置字段）**：

```text
GetUaVersion / GetUa / GetTimeZone / GetWebRtc / GetGeoLocation / GetLanguage /
GetResolution / GetFont / GetCanvas / GetWebglImage / GetWebglMetadata / GetAudioContext /
GetMediaDevice / GetClientRects / GetSpeechVoise / GetHardwareConcurrency / GetMemeryDevice /
GetDoNotTrack / GetBluetooth / GetBattery / GetPortScanProtection / GetIsHardwareAcceleration /
GetOs / GetVendor / GetMixtureKey / GetMobileDevice / GetUaPlatformVersion / GetOsVersion /
GetMinUaVersion / GetMaxUaVersion / GetWebGpu / GetDeviceName / GetMacAddress / GetCiphers
```

子结构 getter（节选）：

- `AdvancedSetting_TimeZone { switcher, value }`
- `AdvancedSetting_WebRtc { switcher, fake_ip, local_ip, webrtc_stun_servers }`
- `AdvancedSetting_GeoLocation { switcher, base_on_ip, latitude, longitude, accuracy }`
- `AdvancedSetting_Language { switcher, value, lang }`
- `AdvancedSetting_Resolution { switcher, value, screen_height, screen_width, avail_height, avail_width, phy_height, phy_width, id, ratio }`
- `AdvancedSetting_Font { switcher, value, default_value }`
- `AdvancedSetting_Canvas { switcher }`、`WebglImage { switcher }`、`WebglMetadata { switcher, provider, render }`、`AudioContext { switcher }`
- `AdvancedSetting_MediaDevice { switcher, audio_input, video_input, audio_output, communications, default }`
- `AdvancedSetting_ClientRects { switcher }`、`SpeechVoice { switcher, list }`
- `AdvancedSetting_Bluetooth { switcher, value }`、`Battery { switcher }`
- `AdvancedSetting_PortScanProtection { switcher, value }`、`WebGpu { switcher, value }`
- `AdvancedSetting_DeviceName { switcher, value }`、`MacAddress { switcher, value }`
- `AdvancedSetting_Ciphers { switcher, value }`

> 这些与 B1 渲染端提取的字段完全对应，**证明 env-kit 的 protobuf 模型就是高级配置的服务端/本地权威结构**。

### 1.3 env-kit 中出现的自定义内核开关（字符串）

- `--is_clientrects_finger_printing_enable`
- `--disable-webgl`
- `--cipher-suite-blacklist=%s`
- `--disable-features`、`--enable-features`、`--store_data_path=`、`--user-data-dir=%s`、`--remote-debugging-port`、`--AppleLanguages=%s`
- `--disable-features--store_data_path`（拼接格式串）
- `--do-not-de-elevate`（Chromium 已有）

> 说明：env-kit 里能直接看到的 `--fingerprint*` 类开关很少；结合 §2，**MoreLogin 的内核指纹配置主通道是加密的 `init.json`（由 env-kit 解密后加载），而不是命令行参数**。`--is_clientrects_finger_printing_enable`、`--disable-webgl`、`--cipher-suite-blacklist` 等是少量命令行补充。

## 2. MoreLogin Chromium 148.2 `chrome.dll` 的指纹内核证据

`chrome.dll` 中存在**成体系的 `superBrowser` 自定义代码路径**（源码路径字符串 `..\..\third_party\superBrowser\src\service\super_ipc.cpp`、`sbipc_mojo_impl.cpp`），以及一个**集中式 JSON 指纹配置模型**（字符串表连续排列，约 0xf52713a 起）：

### 2.1 内核配置字段（从 `chrome.dll` 字符串表还原）

```text
disable-features | sub-token | store_data_path | sub-helper | work-helper |
is_canvas_finger_printing_enable | is_webgl_finger_printing_enable |
is_audio_finger_printing_enable | is_font_finger_printing_enable |
is_watermark_with_machine_id | is_watermark_with_window_name | environment_key | geoposition |
webrtc_media_labels | audio_input_labels | video_input_labels | audio_output_labels |
default_text | communications_text | webrtc_fake_ip | webrtc_local_ip | webrtc_stun_servers |
webgpu_parameter | cdp_enable | cdp_token | webgl_renderer | webgl_vendor |
is_enumerate_devices_enable | webrtc_media_devices | is_garble_dom_event_trusted |
is_webrtc_enable | webrtc_policy | deviceMemory | battery | chargingTime | dischargingTime |
bluetoothAdapter | is_clientrects_finger_printing_enable | canvas_fingerprint_skip_hosts |
webgl_fingerprint_skip_hosts | is_skip_cpu_canvas_mask | webdriver | webgl_parameter | mimeTypes |
web_password_control | extension_white_list | domain_check_list | is_open_new_window |
font_list | full_font_list | hasScreen | availWidth | availHeight | colorDepth | pixelDepth | isExtended |
canvas_fingerprint_keep_consistent_setting | square_side_length | hanming_distance |
check_url | skip_cpu_renderering | webgl_fingerprint_keep_consistent_setting |
canvas_fingerprint_info | url_regex | need_hash | url_data | drew_text | is_cpu |
webgl_fingerprint_info | GoogleSpeechSynthesis | PlatformSpeechSynthesisList |
user_agent_data | uaFullVersion | Desktop | profile-directory | time_zone | browser_window_name |
init.json | init_path | force_path | cmd_line | ...
```

### 2.2 关键结论（静态证据）

1. **内核读取加密的 `init.json`**：字符串 `Decrypt init.json path failed!`、`Load init.json file failed!`、`Decrypt init file path failed!`、`Init file no found!`、`Parse init.json file failde!` → 内核启动时解密并解析 `init.json`，其中包含上述全部指纹字段。**这是 env-kit `advanceSetting` 的最终输出目标（待动态确认写入时机/路径）。**
2. **逐站点 Canvas 校准在核心里**：`canvas_fingerprint_info { url_regex, need_hash, url_data, drew_text, is_cpu }`、`canvas_fingerprint_keep_consistent_setting { square_side_length, hanming_distance, check_url, skip_cpu_renderering }`、`webgl_fingerprint_info`、`canvas_fingerprint_skip_hosts`、`webgl_fingerprint_skip_hosts` → 与之前日志中的 `RealFpItems`（`code`/`fp_type`/`hanming_distance`/`need_hash`/`url_regex`/`drew_text`/`Paint(CPU|GPU)`）完全对应。说明 MoreLogin 的 Canvas/WebGL 不是简单随机噪声，而是**按种子 + 站点 URL 匹配 + 汉明距离约束 + 是否 hash 的校准数据**，在 C++ 内核中执行。
3. **WebRTC 多种模式是内核级**：`webrtc_fake_ip`、`webrtc_local_ip`、`webrtc_stun_servers`、`webrtc_policy`、`is_webrtc_enable`、`webrtc_media_labels`、`webrtc_media_devices` → 支持隐私/替换/转发/禁用 UDP 等模式（对应 `wq.webrtc` 1..5）。
4. **WebGPU/WebGL 元数据/媒体设备/Speech/蓝牙/电池/DNT/字体/屏幕/设备内存/WebGL 参数** 等均在同一个配置模型里，由内核原生处理。
5. **通信机制**：`super_ipc.cpp`、`sbipc_mojo_impl.cpp`、`InitSbipcBrowser`、`InitSbipcRendererHost`、`InitSbipcNetworkHost`、`GetInitJson`、`SendIPCDataToClient`、`SyncDataToChild`、`SyncDataToClient`、`SetProxyInfo` → 内核内有自定义 Mojo IPC 服务，与客户端/env-kit 双向通信（心跳、指纹事件 `AddCanvasFingerprint`/`AddWebGLFingerprint`、配置下发 `GetInitJson`）。
6. **版本标识**：`chromium_morelogin_win_x64_202608061703_148.1.4.45`（定制构建标识）。
7. **扩展/注入**：存在 `js_code_arr`、`load_started_run`、`global_code_index`、`specific_list`、`full_matching`、`code_index`、`load_end_run`、`ExtensionApiCount` 等字段 → 内核还支持按站点/匹配规则注入 JS 代码片段（用于补丁无法覆盖的场景），需动态确认高级配置哪些走此路径。

## 3. 与 B1 渲染端字段的对应关系（已打通）

| 渲染端字段（B1） | env-kit protobuf（B2） | 内核 init.json 字段（B2） |
|---|---|---|
| `canvas: 1 噪音/2 真实` | `AdvancedSetting.Canvas.switcher`、`Configuration.is_canvas_finger_printing_enable`、`CanvasFingerprintMask` | `is_canvas_finger_printing_enable`、`canvas_fingerprint_info`、`canvas_fingerprint_keep_consistent_setting`、`canvas_fingerprint_skip_hosts`、`is_skip_cpu_canvas_mask` |
| `webgl: 1/2` | `WebglImage.switcher`、`WebglFingerprintMask` | `is_webgl_finger_printing_enable`、`webgl_fingerprint_info`、`webgl_fingerprint_skip_hosts` |
| `webglMetaData`（真实/关闭硬件加速/自定义/随机） | `WebglMetadata { switcher, provider, render }` | `webgl_vendor`、`webgl_renderer`、`webgl_parameter` |
| `webgpu`（基于WebGL匹配/真实/禁用） | `AdvancedSetting.WebGpu { switcher, value }` | `webgpu_parameter` |
| `audioContext` | `AdvancedSetting.AudioContext.switcher`、`AudioFingerprintMask` | `is_audio_finger_printing_enable` |
| `media` | `MediaDevice { switcher, audio_input, video_input, audio_output, communications, default }` | `is_enumerate_devices_enable`、`webrtc_media_devices`、`webrtc_media_labels`、`audio_input_labels` 等 |
| `clientRects` | `AdvancedSetting.ClientRects.switcher` | `is_clientrects_finger_printing_enable` |
| `speechVoices`（隐私/真实） | `SpeechVoice { switcher, list }` | `GoogleSpeechSynthesis`、`PlatformSpeechSynthesisList` |
| `fonts`（真实/自定义） | `Font { switcher, value, default_value }` | `font_list`、`full_font_list`、`is_font_finger_printing_enable` |
| `imageResolution` | `Resolution { switcher, value, screen_*, avail_*, phy_*, ratio, id }` | `hasScreen`、`availWidth`、`availHeight`、`colorDepth`、`pixelDepth`、`isExtended`、`w`/`h`/`aw`/`ah`/`cd`（`[parseCommonJson] AFTER defaults`） |
| `webrtc`（1..5） | `WebRtc { switcher, fake_ip, local_ip, webrtc_stun_servers }` | `webrtc_fake_ip`、`webrtc_local_ip`、`webrtc_stun_servers`、`webrtc_policy`、`is_webrtc_enable` |
| `geo` | `GeoLocation { switcher, base_on_ip, latitude, longitude, accuracy }` | `geoposition` |
| `timezone` / `language` | `TimeZone { switcher, value }` / `Language { switcher, value, lang }` | `time_zone`、`language`（内核字段名待动态确认） |
| `hardwareConcurrency` / `deviceMemory` | `HardwareConcurrency` / `MemeryDevice` | `deviceMemory` |
| `deviceName` / `macAddress` | `DeviceName` / `MacAddress` | `environment_key`、`browser_window_name`（关联待确认） |
| `dnt` / `blueTooth` / `battery` | `DoNotTrack` / `Bluetooth { switcher, value }` / `Battery { switcher }` | `bluetoothAdapter`、`battery`、`chargingTime`、`dischargingTime` |
| `portsEnable` | `PortScanProtection { switcher, value }` | 待确认（可能在 `black_white_list`/`exception_list`/`black_list`/`white_list` 或 IPC 拦截层） |
| `ciphers` | `Ciphers { switcher, value }` | `--cipher-suite-blacklist=%s`（env-kit 拼命令行）、`cipherSuiteBlacklist` |
| `startupParams` | `exe_args`（env-kit 字符串里未直接见 `exe_args`，可能经 `cmd_line`/其他字段合并） | `cmd_line` |

## 4. 待继续（B2 后半）

1. **动态验证**：用 `strings`/capstone 继续追 `advanceSetting` → 写 `init.json` 的具体代码路径（找 `init.json`、`Decrypt`、加密算法、写入位置），并确认 env-kit 的 `ExecBrowser` 如何把 `init.json` 路径传给内核（`init_path`/`force_path`/`cmd_line`）。
2. **三方行为矩阵**：按 B0 §7 对 MlioNix 155、MoreLogin 148.2、Prism 144 跑同 seed/跨上下文/重启/第三方检测，产出差异矩阵。
3. **MlioNix 155 内核仓库**：获取 `aliasmode/aliasmode-chromium` 或对 `chrome.dll` 做 strings/diff，确认现有补丁与缺口（本机 `runtimes` 已有 155.0.8059.85-mlionix.5 与 .6，可直接行为测试）。
4. 产出《B2 三方指纹差异矩阵》《B3 补丁路线图》。

## 5. 对 MlioNix 的启示（初步，待 B3 排序）

- MoreLogin 的做法是「**一个集中式加密 `init.json` 配置模型 + 内核 superBrowser 模块解析 + 逐站点校准数据（Canvas/WebGL）+ 自定义 Mojo IPC**」，而不是散落的命令行开关；其配置表达能力（逐站点、汉明距离、跳过 host、CPU/GPU 渲染分支）比单纯 `--fingerprint-noise` 强得多。
- Prism 的做法是「**少量命令行开关（`--fingerprint-render-identity=v3` 等）+ 27 个公开补丁 + kernel-lock**」，更透明、可复现、易审计。
- MlioNix 若要对齐，优先级仍是 B3 中「渲染身份跨上下文一致 / Canvas 序列化与读回 / WebGL/WebGPU 校准真实性 / Audio 真实性 / 原生 locale+TTS」；**逐站点校准（MoreLogin 式）成本高、维护重，应作为可选高级项评估**，不建议首期照搬。

## 6. 追加动态线索（2026-12-26 00:24）

- env-kit 字符串中确认有：`init args`、`init.json`、`init_path`、`write init.json, %w`、`build init.json - %w`、`write init.json`、`update init setting` → **env-kit 负责构建并写入 `init.json`**（含加密/失败日志），内核 `chrome.dll` 负责解密加载（见 §2.2）。这闭合了「渲染端高级配置 → env-kit protobuf/JSON → init.json → 内核 superBrowser 解析」的链路。
- env-kit 的 `ExecBrowser` 通过 `os/exec.Command` 启动内核；`openBrowser` → `ExecBrowser`；`advanceSetting` 仅由 `browsermanager._init` 调用（启动初始化时写配置）。
- 运行中的环境 03（id `1786745080043728896`）的 `envCache` 仅有图标文件，未在常见目录找到明文 `init.json`（可能写入临时目录并在启动后删除，或加密后写入别处）；**需在下次启动环境时实时监控文件创建**（如 Process Monitor / 文件系统过滤）确认 `init.json` 的实际路径、加密算法与生命周期。
- 本机 `chrome_64_148.2` 内核目录位于 `%APPDATA%\MoreLogin\env-kit\Core\`（15 个版本目录：129.1/130.0/131.0/133.3/138.3/140.1/142.3/144.0/146.1/148.2/150.1/152.2/154.1/157.0/159.0），而环境 profile 数据在 `F:\.MoreLogin\cache\chrome_<envId>`；`chrome.dll` 中 `chromium_morelogin_win_x64_202608061703_148.1.4.45` 为构建标识。

## 7. MlioNix 155 行为矩阵首轮实测（2026-12-26 00:30，无头，独立临时 profile）

命令：`chrome.exe --headless=new --remote-debugging-port=94xx --user-data-dir=<temp> --fingerprint=<seed> --fingerprint-screen-width=1920 --fingerprint-screen-height=1080 --fingerprint-platform=windows --fingerprint-timezone=America/Los_Angeles --fingerprint-locale=en-US --fingerprint-hardware-concurrency=8 --fingerprint-noise about:blank`，经 CDP `Runtime.evaluate` 采集。证据：`evidence/2026-12-26/*.json`。

| 样本 | seed | canvasPixelHash | canvasDataUrlHash（长度:尾部） | audioHash | WebGL UNMASKED_RENDERER |
|---|---|---|---|---|---|
| sample1 | 123456 | 1565314531 | 3946:…ASUVORK5CYII= | 451869603 | ANGLE (Intel, Intel(R) UHD Graphics 770 …) |
| same-seed-freshdir | 123456 | 1565314531 | 3946:…ASUVORK5CYII= | 451869603 | 同上 |
| diff-seed | 654321 | 2181046928 | 4010:…ABJRU5ErkJggg== | 1912413285 | ANGLE (NVIDIA, NVIDIA GeForce RTX 2080 SUPER …) |

**结论（MlioNix 155 已具备，基线）**：

1. **同 seed 跨目录稳定**：新临时 profile 目录同 seed → Canvas/DataURL/Audio/WebGL renderer 完全一致。
2. **不同 seed 分离**：Canvas/Audio 哈希不同，且 WebGL UNMASKED_RENDERER 从 Intel UHD 770 切到 NVIDIA RTX 2080 SUPER → `--fingerprint-noise` + seed 已驱动 GPU 桶选择与 Canvas/Audio 噪声。
3. **基础字段**：UA `Chrome/155.0.0.0`、platform Win32、languages `["en-US","en"]`、hardwareConcurrency 8、screen 1920×1080/avail 1032、timezone America/Los_Angeles、locale en-US、webdriver false；`navigator.deviceMemory` 未定义（headless 下）；`navigator.doNotTrack` null；WebGPU adapter 为 null（无头环境无 GPU 适配器）；SpeechVoices 0（无头）；DOMRect 为真实测量；字体检测 4 项均为 true（真实本机字体）。
4. **待补测**：有头（headful）下 WebGPU adapter、SpeechVoices、deviceMemory、字体清单；跨上下文（iframe/Worker/OffscreenCanvas/AudioWorklet）一致性；Canvas 序列化（toBlob）vs getImageData；`toDataURL` 与像素哈希一致性；更多 seed 的 GPU 桶分布；重启稳定性（同 profile 二次启动）；以及 MoreLogin 148.2 / Prism 144 同矩阵对比。

> 注意：无头模式与有头模式的 GPU/WebGPU/voices 结果可能不同，对比须同模式。

## 8. MlioNix 155 有头实测（2026-12-26 00:45）与 MoreLogin 内核直启限制

### 8.1 MlioNix 155 有头样本（seed 123456，临时 profile，端口 9447）

证据：`evidence/2026-12-26/mlionix-155-headful-sample1.json`

| 字段 | 结果 |
|---|---|
| Canvas 像素哈希（getImageData） | 1565314531 |
| Canvas `toBlob` 哈希 | 957715826（独立哈希，仅证明 toBlob 可读） |
| 同源 iframe Canvas 哈希 | 1565314531（与主文档一致 ✅） |
| OffscreenCanvas（主线程）哈希 | 1565314531（一致 ✅） |
| Dedicated Worker（OffscreenCanvas）哈希 | 1565314531（一致 ✅） |
| WebGL | vendor `WebKit`、renderer `WebKit WebGL`；UNMASKED `Google Inc. (Intel)` / `ANGLE (Intel, Intel(R) UHD Graphics 770 …)` |
| WebGPU adapter | `null`（`navigator.gpu` 存在但 `requestAdapter()` 返回 null；待查是运行环境/标志还是内核能力） |
| AudioContext 哈希 | 451869603 |
| SpeechVoices | **24 个**（Microsoft David/Mark/Zira、Google US English、Google UK English…）——**有头下暴露本机全部语音清单，未按指纹 locale 过滤** |
| deviceMemory | **undefined**（`navigator.deviceMemory` 未定义） |
| doNotTrack | null |
| DOMRect | [1171,18,8,162]（真实测量） |
| 字体 | Arial/Times New Roman/Courier New/Microsoft YaHei/SimSun/Consolas 均 true（真实本机字体） |
| plugins | 5 |

**结论（MlioNix 155 现状）**：
1. ✅ Canvas 在主文档 / iframe / OffscreenCanvas / Worker 之间**已经一致**（同 seed 同一哈希）——这是好消息，`--fingerprint-noise` 在 155 上已跨上下文稳定。
2. ⚠️ **SpeechVoices 未隔离**：24 个语音含本机所有语言（pt-BR、de-DE、en-GB 等），与指纹 locale `en-US` 不一致，容易被语音清单指纹识别 → 对应 Prism 的 `030/031/035/029` 补丁要补。
3. ⚠️ **deviceMemory 未定义**（真实环境通常有值 8）→ 可检测异常，需补 `navigator.deviceMemory`。
4. ⚠️ **WebGPU adapter 为 null**：需确认是有头环境/驱动问题还是内核未启用 WebGPU；Prism 有 `032-webgpu-template-identity`，MlioNix 需确认是否支持 WebGPU 及与 WebGL 元数据一致。
5. ⚠️ 字体清单为本机真实字体（有头），未按指纹 OS 模拟（Windows 真实字体在 Windows 上合理；但若指纹是 macOS 时需字体包一致性——Linux/macOS 已有 Firefox 字体包机制，Chromium 需确认）。
6. Canvas `toBlob` 哈希与 `getImageData` 哈希不同是正常（不同编码），但**未验证 toBlob 是否与 getImageData 同源**——Prism 的 `034-canvas-serialization-identity` 正是处理序列化与读回一致性，需专门测（例如比较 PNG 解码回像素）。
7. `toDataURL` 与 `getImageData` 同 seed 一致（无头样本），有头需再比一次。

### 8.2 MoreLogin 148.2 内核无法脱离 env-kit 直启

- 直接运行 `%APPDATA%\MoreLogin\env-kit\Core\chrome_64_148.2\morelogin.exe --headless=new --user-data-dir=<temp> --remote-debugging-port=9448/9449 about:blank`：进程**立即退出**，仅生成 `Crashpad` 目录，无 CDP 端口、无日志输出。
- 原因：MoreLogin 内核启动依赖 env-kit 生成的**加密 `init.json`** 与 superBrowser IPC（`init_path`/`force_path`、`user_token`/`browser_token`/`app_token`、`environment_key`、`cmd_line` 等），缺少时拒绝启动。
- 因此对 MoreLogin 148.2 做行为矩阵必须**通过 MoreLogin 客户端启动一个环境**（会产生 init.json 并带 token），再对该环境的 `--remote-debugging-port` 做 CDP 探测；不能在测试脚本里裸启内核。
- 备选：用 `Process Monitor`/文件系统监控在 MoreLogin 启动环境时抓 `init.json` 的写入路径与内容（加密），或对 `browsercryptoutil.SpecialKeyEncryptIgnoreError` 做分析（`WriteToKernel` 调用 `ToJSONBytes` → `SpecialKeyEncryptIgnoreError` → `KernelIpc`）。
- 本轮未启动 MoreLogin 环境（避免干扰用户会话/需要账号交互），**MoreLogin 行为矩阵顺延到下一轮**；已有静态证据（B2 §2–§7）足以支撑 B3 路线图主体。

## 9. B2 阶段结论（供 B3 输入）

| 维度 | MlioNix 155（实测） | MoreLogin 148.2（静态） | Prism 144（公开补丁） |
|---|---|---|---|
| Canvas 跨上下文一致 | ✅ 主文档/iframe/OffscreenCanvas/Worker 同哈希 | 内核级逐站点校准（`canvas_fingerprint_info`/`hanming_distance`/`skip_hosts`） | 020/021/023/034/036/037/042 系列补丁 |
| Canvas 序列化 vs 读回 | 待验证（toBlob 仅取哈希） | 待动态验证 | 034/036 专门处理 |
| WebGL 元数据/快照 | ✅ 有 UNMASKED renderer（seed 驱动 GPU 桶） | `webgl_renderer`/`webgl_vendor`/`webgl_parameter`/`webgl_fingerprint_info` | 033/038 快照与校准真实性 |
| WebGPU | ⚠️ adapter null，待查 | `webgpu_parameter`、`webgpuutil.ShouldBlockWebGpu`、内核字符串 | 032 模板身份 |
| SpeechVoices | ⚠️ 暴露本机 24 个语音（含 pt-BR/de-DE/en-GB） | `GoogleSpeechSynthesis`/`PlatformSpeechSynthesisList`、`ImproveSpeechvoice` | 030/031/035/029 原生 TTS/locale 面 |
| AudioContext | ✅ seed 稳定/分离 | `is_audio_finger_printing_enable`/`audioFingerprintMask` | 043 噪声陷阱真实性 |
| deviceMemory | ⚠️ undefined | `deviceMemory` 字段、`memery_device` | 硬件模板（8GB 等） |
| Fonts | 真实本机字体 | `font_list`/`full_font_list` | 039 原生字体清单真实性 |
| WebRTC | 有 `--fingerprint-webrtc-ip`（未在本轮测泄漏） | 内核 `webrtc_fake_ip`/`local_ip`/`stun_servers`/`policy` 全模式 | 019 代理地理定位 |
| 客户端界面语言/指纹语言分离 | ✅ 已有 `--mlionix-ui-locale` | `UiLang` 与 env locale 分离 | 有独立 UI 语言 |

**B3 优先候选（待三方矩阵补齐后定稿）**：
1. SpeechVoices 按指纹 locale/语言过滤 + 原生 TTS 语音清单（高收益、低风险）。
2. `navigator.deviceMemory` 指纹值（简单、明显异常）。
3. WebGPU adapter 可用性与模板一致性（需先确认 MlioNix 155 WebGPU 为何 null）。
4. Canvas 序列化（toBlob/toDataURL）与 getImageData 同源一致性（先测后改）。
5. Audio 噪声统计真实性（先测后改）。
6. WebGL/WebGPU 校准面真实性（参照 Prism 038/032 思路，clean-room 实现）。
