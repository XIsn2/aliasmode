# B1 MoreLogin 指纹配置字段与下发链路（渲染端逆向）

> 日期：2026-12-26  
> 对象：MoreLogin 2.76.0.0 渲染端 `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\umi.js`（SHA-256 `5039AC437A1ED70DECA9464B4C2A1FAC881DB769BC532CF00DF291B0FA63D912`）  
> 范围：高级指纹配置 UI → 表单字段 → 本地结构 → 服务端 payload 的映射（env-kit/内核部分见 B2）  
> 方法：直接阅读压缩 bundle 原文（模块 ID + 字符偏移），不依赖反编译工具。

## 1. 涉及模块

| 模块 | 字符偏移（约） | 作用 |
|---|---|---|
| **81238** | 7,242,834 | 高级配置枚举 `wq`（中文标签→数值编码）、硬件并发/设备内存选项、OS/浏览器类型常量 |
| **37253** | 8,268,627 | 环境编辑页主模块（含高级配置表单、`startupParams`、`ciphers`、`portsEnable` 等） |
| 模块（含 `handleLocalData`/`handleServerData`） | ≈7,217,181 起（7217181+） | 本地结构 ↔ 服务端字段映射；`getAdvancedMetaData`、`parseStartupParams` |
| **58918** | 7,317,496 | `f4 = /^\-{1,2}(?=[^\s]+).+$/`：启动参数行校验正则；`tW` 校验非法行 |
| 模块（含 `getAdvancedMetaData` 预览） | ≈7,222,900 | 高级配置预览对象（`_e`）：os/webrtc/geo/language/.../portsEnable/fingerId/kernel_version/startupParams |

## 2. 高级配置枚举（模块 81238，`wq`）

```js
l = {   // 导出 wq
  timezone:       { matchIP:1, custom:2, local:3 },
  webrtc:         { disable:4, hidden:1, replace:2, real:3, forward:5 },
  geo:            { inquiry:1, disable:2, enable:3 },
  language:       { matchIP:1, custom:2 },
  imageResolution:{ real:1, custom:2 },
  fonts:          { real:1, custom:2 },
  ua:             { random:"random", custom:"custom" },
  webglMetaData:  { random:4, disbaleHardware:2, real:1, custom:3 },
  webgl:          { confusion:1, real:2 },
  webgpu:         { baseWebgl:1, real:2, disable:3 },
  macAddress:     { baseUa:3, custom:1, real:2 },
  deviceName:     { baseUa:3, custom:1, real:2 },
  canvas:         { confusion:1, real:2 },
  audioContext:   { confusion:1, real:2 },
  media:          { confusion:1, real:2 },
  clientRects:    { confusion:1, real:2 },
  speechVoices:   { hidden:1, real:2 },
  dnt:            { opened:1, disabled:2 },
  blueTooth:      { confusion:1, real:2 },
  battery:        { confusion:1, real:2 },
  portsEnable:    { opened:1, disabled:2 }
}
```

中文标签映射（同模块 `g`）：

```js
g = {
  timezone:      { 1:"匹配IP", 2:"自定义" },
  webrtc:        { 4:"禁用UDP", 1:"隐私", 2:"替换", 3:"真实", 5:"转发" },
  geo:           { 1:"询问", 2:"禁用", 3:"允许" },
  language:      { 1:"匹配IP", 2:"自定义" },
  imageResolution:{ 1:"真实", 2:"自定义" },
  fonts:         { 1:"真实", 2:"自定义" },
  canvas:        { 1:"噪音", 2:"真实" },
  webgl:         { 1:"噪音", 2:"真实" },
  webgpu:        { 1:"基于WebGL匹配", 2:"真实", 3:"禁用" },
  macAddress:    { 1:"自定义", 2:"真实", 3:"基于UA匹配" },
  deviceName:    { 1:"自定义", 2:"真实", 3:"基于UA匹配" },
  audioContext:  { 1:"噪音", 2:"真实" },
  media:         { 1:"噪音", 2:"真实" },
  clientRects:   { 1:"噪音", 2:"真实" },
  speechVoices:  { 1:"隐私", 2:"真实" },
  dnt:           { 1:"开启", 2:"关闭" },
  blueTooth:     { 1:"隐私", 2:"真实" },
  battery:       { 1:"隐私", 2:"真实" },
  portsEnable:   { 1:"开启", 2:"关闭" }
}
```

**硬件并发/设备内存选项**（同模块 `u`、`d`）：

```js
deviceMemory: [{label:"真实内存",value:"0"},{label:"2GB",value:"2"},{label:"4GB",value:"4"},
               {label:"6GB",value:"6"},{label:"8GB",value:"8"}]
hardwareConcurrency: [{label:"真实并发数",value:"0"}, 2,4,6,...,32]   // 2 的倍数 ≤32
```

**OS/浏览器常量**：`f={windows:"1",ios:"4",android:"3",mac:"2",macos:"2",darwin:"2",linux:"5"}`；`h={firefox:"2",chrome:"1"}`；`p={1:"Windows",2:"macOS",3:"Android",4:"iOS",5:"Linux"}`。

## 3. 表单字段 → 本地结构 → 服务端 payload（`handleLocalData`，≈7,228,500–7,232,300）

前端高级配置本地结构（`advancedForm` 字段，来自 `handleServerData` 返回）：

```js
{
  timezone: { type, data },                       // type: 1 matchIP / 2 custom
  webrtc: <数值 1..5>,                             // 直接存 switcher 数值
  geo: { type, data: { matchIP, latitude, longitude, accuracy } },
  language: { type, data: [locale...] },          // 自定义为数组，服务端 join(",")
  imageResolution: { type, data: "<id>" },
  fonts: { type, data: [font...], defaultData: [font...] },
  webglMetaData: { type, data: { vendor, renderer } },
  webgl: <数值 1|2>, webgpu: <数值 1|2|3>,
  canvas: <数值 1|2>, audioContext: <数值 1|2>, media: { switcher },
  clientRects: <数值 1|2>, speechVoices: <数值 1|2>,
  deviceName: { type, data }, macAddress: { type, data },
  startupParams: "<多行文本>",                       // 提交前 parseStartupParams → 数组
  hardwareConcurrency: <数值>, deviceMemory: <数值>,
  dnt: <数值 1|2>, blueTooth: <数值 1|2>, battery: <数值 1|2>,
  portsEnable: { type, data: "<白名单端口>" },
  ciphers: { switcher: 1|2, value: "<TLS 字符串>" }   // 1=默认 2=自定义
}
```

服务端字段（`handleLocalData` 返回的 payload）：

```js
{
  mixture_key: fingerId,
  ua_version, os_version, ua, vendor, kernel_version, mobile_device,
  time_zone: { switcher: +(type), value: data || null },          // 1 匹配IP / 2 自定义 / 3 本地
  web_rtc: { switcher: +webrtc },                                 // 1 隐私/2 替换/3 真实/4 禁用UDP/5 转发
  geo_location: { switcher: +type, base_on_ip: Boolean(data.matchIP),
                  longitude, latitude, accuracy },
  language: { switcher: +type, value: data.join(",") || null },
  resolution: { switcher: +type, id: data },
  font: { switcher: +type, value: data.join(","), default_value: defaultData.join(",") },
  canvas: <数值>, webgl_image: <数值>, webgl_metadata: { switcher, provider: data.vendor, render: data.renderer },
  web_gpu: { switcher: +webgpu },                                 // 1 基于WebGL匹配/2 真实/3 禁用
  device_name: { switcher: +type, value: data },
  mac_address: { switcher: +type, value: data },
  exe_args: startupParams,
  speech_voise: { switcher: +speechVoices },                      // 注意拼写 speech_voise
  audio_context: { switcher: +audioContext },
  media_device: { ...media },
  client_rects: { switcher: +clientRects },
  hardware_concurrency: +hardwareConcurrency,
  memery_device: +deviceMemory,                                   // 注意拼写 memery_device
  port_scan_protection: { switcher: +type, value: data || "" },
  battery: { switcher: +battery },
  bluetooth: { switcher: +blueTooth },
  do_not_track: +dnt,                                             // 1 开启 / 2 关闭
  ciphers: <原样透传>                                             // { switcher, value }
}
```

**字段拼写陷阱（逆向/对齐时注意）**：`speech_voise`、`memery_device`、`webgl_image`、`webgl_metadata`、`web_rtc`、`geo_location`、`port_scan_protection`、`exe_args` 均为服务端真实字段名（原代码如此）。

## 4. 启动参数（`startupParams`）

- 输入：多行文本（`TextArea maxLength=2000`），每行一个 Chromium 原生启动参数，示例占位 `--disable-notifications`、`--blink-settings=imagesEnabled=false`。
- 校验（模块 58918）：
  ```js
  f4 = /^\-{1,2}(?=[^\s]+).+$/;          // 单行必须 - 或 -- 开头
  tW(e) = e.split("\n").some(line => line.trim() && !f4.test(line.trim()))  // 任一非法行 → 校验失败
  ```
- 提交解析（`parseStartupParams`，≈7,220,000）：
  ```js
  if (!e) return [];
  const t = [];
  e.split("\n").forEach(line => { if (ge.f4.test(line.trim())) t.push(line.trim()); });
  return uniqBy(t, line => line.split("=")[0]);   // 同名前缀只保留最后一条（Lodash uniqBy）
  ```
- 结果写入服务端字段 `exe_args: [...]`。
- 结合之前 env-kit 日志：`exec args` 里只有 env-kit 自己的参数（`--remote-debugging-port`、`--disable-default-apps` 等），**没有** `--fingerprint-*`；说明指纹配置走 `advanced_setting`/其他字段由 env-kit 读取后处理，而不是拼在 `exe_args` 里；`exe_args` 是用户自定义附加参数。

## 5. 高级配置预览对象（≈7,222,900，`_e`）

```js
_e = {
  os, coreValue: vendor, core: "Chrome[版本]"/"Firefox[版本]", version, ua,
  timezone, webrtc, geo, language, imageResolution, fonts, canvas, webgl, webgpu,
  deviceName, macAddress, harwareAcceleration, webglMetaData, audioContext, media,
  clientRects, speechVoices, harwareConcurrency, deviceMemory, dnt, blueTooth,
  battery, portsEnable, fingerId, kernel_version, startupParams
}
```

> 与截图「环境概述」一致：`Canvas: 噪音(OraRcRozl7a8K8dD)` 等显示由 `concatFingerId(噪音, fingerId)` 拼接（≈7,218,382）。

## 6. 与之前日志证据的对应

| 日志字段（env-kit `OpenBrowser`） | 对应前端字段 |
|---|---|
| `RealFpItems`（`code`/`fp_type`/`hanming_distance`/`need_hash`/`platform`/`url_regex`/`drew_text`/`Paint(CPU|GPU)`） | 未在高级配置表单直接出现；是**逐站点 Canvas 校准数据**，由服务端下发（`t14`），前端仅透传到 `OpenBrowser`，需 B2 在 env-kit/服务端继续追 |
| `UiLang` | 客户端界面语言（见语言文档） |
| `SyncData`（Cookies/LoginData/LocalStorage/IndexedDB…） | 环境同步配置 |
| `Custom`/`EnvDetail`/`EnvironmentCornerMark` 等 | 环境其他配置（非高级指纹） |
| `exec args`（env-kit 日志） | 只有 env-kit 参数，不含 `exe_args` 用户参数与指纹参数；`exe_args` 合并位置待 B2 env-kit 确认 |

## 7. 结论（B1 渲染端部分）

1. 高级配置 **全部字段、枚举编码、中文标签、服务端字段名、拼写陷阱**已从明文 bundle 提取（见 §2–§3）。
2. `startupParams` 是**用户附加参数**：校验 `-`/`--` 开头、去重（按 `=` 前名）、写入 `exe_args`；不是指纹配置的主通道。
3. `ciphers`（禁用 TLS）与 `portsEnable`（端口扫描保护）以 `{switcher, value}` 透传；`portsEnable.value` 为逗号分隔白名单端口。
4. `RealFpItems` 是逐站点校准数据，不在高级表单中直接编辑，需在 B2 追 env-kit 与服务端来源。
5. **下一步（B2 前半）**：反编译 env-kit.exe，确认 `advanced_setting`（`web_rtc`/`canvas`/`webgl_image`/`web_gpu`/`audio_context`/`client_rects`/`speech_voise`/`media_device`/`font`/`resolution`/`port_scan_protection`/`ciphers`/`do_not_track`/`bluetooth`/`battery`/`hostname`/`mac_address`）在 env-kit 中如何转成内核配置（命令行/Preferences/IPC/扩展），以及 `RealFpItems` 的下载与匹配逻辑。
