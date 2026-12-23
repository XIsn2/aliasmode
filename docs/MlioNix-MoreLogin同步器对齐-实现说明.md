# MlioNix 同步器 MoreLogin 对齐实现说明（2026-12-22）

## 目标
将 MlioNix 同步器的用户输入注入通道由 CDP Input.* 改为 MoreLogin zx-sync-sdk 的 Win32 窗口消息方案，同时保留 MlioNix 的布局/热键/UI/标签页/Omnibox 等能力。

## 新增/修改
- `sync-engine/Services/Win32InputBackend.cs`（新增）：Win32 窗口消息输入后端
  - 鼠标：WM_MOUSEMOVE / WM_LBUTTONDOWN/UP / WM_RBUTTONDOWN/UP / WM_MBUTTONDOWN/UP（PostMessageW）
  - 滚轮：WM_MOUSEWHEEL / WM_MOUSEHWHEEL；20ms 合并（同向累加，反向或 20ms 超时 flush，`EnableWheelMerge` / `WheelMergeTimeoutMs`）
  - 滚动穿透组合：串行滚动时临时给其他同步窗口设置 WS_EX_TRANSPARENT|WS_EX_LAYERED，结束恢复（`EnableScrollCombination`）
  - 键盘：WM_CHAR（Unicode，中文/emoji 正确）、WM_KEYDOWN/UP、Ctrl 组合键（AttachThreadInput + SetKeyboardState + SendMessageTimeout）
  - 剪贴板模型：共享 Windows 剪贴板；Ctrl+V 转发给从窗口；Ctrl+C / Ctrl+X 禁止分发（`SuppressCtrlCX`）
  - 清空输入：Ctrl+A + Delete 窗口消息
- `sync-engine/Native/Win32.cs`：新增 `PostMessageW`（Unicode，避免 WM_CHAR 被 ANSI 截断：0x4E2D→0x2D）、`WM_MOUSEHWHEEL` 常量
- `sync-engine/Services/CdpController.cs`：新增 `Win32Backend` 属性与 `OwnerHwnd`；所有输入派发（鼠标/滚轮/键盘/文本/粘贴/清空/下拉选择）优先走 Win32 后端，无法解析窗口时回退 CDP
- `sync-engine/Services/GlobalInputSyncService.cs`：构造时创建后端；横向滚轮接入（主页面/侧边栏/弹窗）；DispatchToSlaves 更新滚动穿透 peer 列表
- `sync-engine/Models/ProfileItem.cs`：SyncConfig 新增 UseWin32Input(默认 true)、EnableWheelMerge、WheelMergeTimeoutMs(20)、SuppressCtrlCX、EnableScrollCombination
- `sync-engine/SidecarHost.cs`：wire/merge/build 新配置字段
- `sync-engine/SettingsDialog.xaml(.cs)`：新增“MoreLogin 对齐输入后端（Win32 窗口消息）”开关
- `window-sync.ts`：SyncConfig 接口/默认值/解析/校验新增字段
- `morelogin-win32-config.test.ts`（新增）：配置默认值/校验/持久化测试

## 验证
- dotnet build / publish（win-x64 单文件）通过；`--selftest` 退出 0
- bun test window-sync.test.ts morelogin-win32-config.test.ts：15 pass
- 真实 Chromium 159 harness：WM_CHAR 中文正确、4 次快速滚轮合并为 1 个 wheel 事件、横向滚轮 scrollLeft=100、WM_LBUTTONDOWN/UP 触发 click、Ctrl+C 不分发、Ctrl+V 粘贴共享剪贴板、Ctrl+A 全选
- 已部署到 `E:\MlioNix\sync\mlio-sync-engine.exe`（旧版备份 `mlio-sync-engine.before-morelogin-win32.exe`）

## 配置/回滚
- 默认启用 Win32 后端。设置对话框可关闭，或 %APPDATA%\MlioNixSync\settings.json 中 `"UseWin32Input": false`
- 回滚：关闭 MlioNix 后，用 `mlio-sync-engine.before-morelogin-win32.exe` 覆盖 `mlio-sync-engine.exe`
