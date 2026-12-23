# MlioNix 同步器版本说明（2026-12-23 更新：A + 少量 B 混合版）

## 三个版本/模式

同一份 v2-hybrid 引擎内置三种输入后端模式，可在同步器设置对话框切换，或改 `%APPDATA%\MlioNixSync\settings.json` 的 `InputMode`：

| InputMode | 说明 |
|---|---|
| `Cdp` | 原版 MlioNix：所有表面（主页面/扩展弹窗/侧边栏/Omnibox）走 CDP Input.* |
| `Hybrid`（默认） | **A + 少量 B**：主页面/普通输入走 Win32 窗口消息（20ms 滚轮合并、横向滚轮 `WM_MOUSEHWHEEL`、可选滚动穿透组合、可配置 180ms 滚动校准）；扩展弹窗/侧边栏/Omnibox 保留原 CDP 路径 |
| `Win32` | 上一版完整 MoreLogin 对齐：所有表面走 Win32 窗口消息 |

## 二进制级回滚（versions/）

`E:\MlioNix\sync\versions\` 保存三个可执行文件：

- `mlio-sync-engine.v0-original-cdp.exe`：MoreLogin 改造前的原版（2026-12-22 17:59 构建，CDP-only）
- `mlio-sync-engine.v1-win32-full.exe`：完整 Win32 版（2026-12-22 20:57 构建）
- `mlio-sync-engine.v2-hybrid-A-plus-B.exe`：A + 少量 B 混合版（2026-12-23 03:58 构建，当前部署）

切换脚本：`E:\MlioNix\sync\switch-sync-engine.ps1 -Version v0-original-cdp | v1-win32-full | v2-hybrid`
脚本会停止运行中的引擎、备份当前 exe、复制所选版本并同步更新 settings.json 的 InputMode。

## 新增配置（Hybrid 版）

- `InputMode`: "Cdp" | "Hybrid" | "Win32"（默认 Hybrid）
- `EnableWheelMerge`（默认 true）、`WheelMergeTimeoutMs`（默认 20）
- `SuppressCtrlCX`（默认 true）
- `EnableScrollCombination`（默认 true，仅串行滚动生效）
- `EnableWheelCalibration`（默认 true）、`WheelCalibrationDelayMs`（默认 180，范围 30–2000）、`WheelCalibrationTolerancePx`（默认 2.0，范围 0–200）
- 旧版 `UseWin32Input` 布尔仍兼容：true→Win32，false→Cdp

## 实现要点（Hybrid）

- `Win32InputBackend` 每个入口用 `_config.IsWin32InputFor(surface.Kind)` 判定：Hybrid 仅 `MainTab` 走 Win32，其余返回 false 由 `CdpController` 回退 CDP。
- 主页面鼠标/滚轮/键盘/文本/粘贴：Win32 窗口消息（PostMessageW）；扩展弹窗/侧边栏：CDP `Input.dispatchMouseEvent` / `Input.insertText` / `Input.dispatchKeyEvent` / `Input.dispatchKeyEvent(commands: paste)`。
- 滚轮校准：`SchedulePostWheelScrollCalibration` 由硬编码 180ms/2px 改为读取配置，可关闭或调延迟/容差。
- 设置对话框：“输入后端模式”单选（Cdp / Hybrid / Win32）+ “滚轮后校准从窗口滚动位置”复选框 + 延迟/容差输入框。

## 验证

- `dotnet build -c Release` 0 警告 0 错误；`--selftest` 退出 0（bin 与 publish 均通过）
- `bun test morelogin-win32-config.test.ts window-sync.test.ts phase3b-sync-ui.test.ts`：17 pass / 0 fail
- 上一轮真实 Chromium harness 验证了 Win32 主路径（WM_CHAR 中文、滚轮合并、横滚、点击、Ctrl+C 抑制、Ctrl+V 共享剪贴板、Ctrl+A）。

## 修复（2026-12-23 11:25）

- 滚轮：主页面/弹窗/侧栏的 mouseWheel 一律走 CDP Input.dispatchMouseEvent（绝对 CSS 像素），不再走 Win32 WM_MOUSEWHEEL；解决 Win32/Hybrid 下从控滚动速度不统一、部分标签页不滚动的问题（根因：WM 档位由各从控按自身窗口/缩放/滚动策略换算，且 20ms 合并+每从控异步导致动画节奏不同；HitTestChild 还可能命中同进程其它 HWND）。
- 批量输入：SendBatchTextToProfileAsync / SendBatchSpecialKeyToProfileAsync 增加 preferCdp:true，文本与 Tab/Enter 一律走 CDP Input.insertText/Input.dispatchKeyEvent（原版路径），恢复 OOPIF 子 session 路由、chrome-extension:// 多词助记词 paste 特例、整串 insertText 与 CDP clearFirst。
- 普通主页面输入仍走 Win32 WM_CHAR；但 chrome-extension:// 页面、含 iframe/OOPIF 的页面、clearFirst、含代理对/换行/Tab 的文本自动回退 CDP（ShouldUseCdpText）。
- 重建 v1-win32-full 与 v2-hybrid 两个版本（同一份修复后二进制，由 settings.json InputMode 决定模式），哈希 7FC59EA601040145；v0-original-cdp 保持原样。

