# MlioNix 同步器（MoreLogin 对齐版）代码逻辑精简总结

> 2026-12-23 · 适用于当前 `sync-engine` 源码（v2-hybrid 修复版，哈希前缀 `7FC59EA601040145`）

## 一、分层结构

| 层 | 主要文件 | 职责 |
|---|---|---|
| UI/入口 | `MainWindow.xaml(.cs)`、`FloatingBarWindow`、`SettingsDialog`、`BatchInputDialog` | 环境列表、热键、布局、悬浮条、设置、批量输入对话框 |
| 进程通信 | `SidecarHost.cs` | 接收 MlioNix 主程序的 JSON-Lines 命令：`start/stop/pause/resume/updateConfig/updateRoster/batchInput/tabs/layout/floatingBar`；也支持独立窗口 `--api-url` 启动 |
| 同步核心 | `GlobalInputSyncService.cs` | 在主控窗口装 `WH_MOUSE_LL` + `WH_KEYBOARD_LL` 全局钩子，按主控鼠标位置判定表面，把事件分发给所有从控 |
| CDP 执行 | `Services/CdpController.cs` | 每从控一条 WebSocket；`Input.dispatchMouseEvent/insertText/dispatchKeyEvent`；OOPIF 子 session、焦点仿真、DOM 命中、滚轮校准 |
| Win32 执行 | `Services/Win32InputBackend.cs` | `PostMessageW` 投递 `WM_MOUSEMOVE`/`WM_LBUTTON*`/`WM_MOUSEWHEEL`/`WM_CHAR`/`WM_KEYDOWN` 等 |
| 窗口/布局 | `WindowTracker.cs`、`LayoutEngine.cs` | 枚举 `Chrome_RenderWidgetHostHWND` 计算各表面屏幕矩形；宫格/主从/自定义排布 |
| 配置 | `Models/ProfileItem.cs` 的 `SyncConfig` | `InputMode`（Cdp/Hybrid/Win32）、滚轮合并/校准、点击延迟、键鼠开关等 |

## 二、一次输入事件的同步流程

```
主控硬件事件
  → WH_MOUSE_LL / WH_KEYBOARD_LL 钩子
  → 按坐标判定表面：主页面视口 / 右侧栏 / 扩展弹窗 / Chrome UI（Omnibox、标签栏）
  → 换算 CSS 坐标 + 归一化坐标
  → DispatchToSlaves（每从控独立有序通道，可选串行/并行随机延迟）
  → 按 InputMode 选择后端：CDP Input.* 或 Win32 窗口消息
  → 从控执行
  → 滚轮后可选校准：180ms 后读主控滚动位置，把从控 scrollTo 对齐
```

## 三、三种输入后端模式

| 模式 | 主页面 | 扩展弹窗/侧边栏/Omnibox |
|---|---|---|
| **Cdp**（原版 v0 行为） | CDP | CDP |
| **Hybrid**（默认） | Win32 窗口消息 | CDP |
| **Win32**（完整 MoreLogin 对齐） | Win32 | Win32 |

- 设置对话框改 `InputMode`：运行中共享同一 `SyncConfig`，**热生效**，不换二进制。
- `switch-sync-engine.ps1 -Version v0-original-cdp / v1-win32-full / v2-hybrid`：换二进制 + 写 `InputMode`，强杀引擎后重启生效。

## 四、关键机制

- **文本输入**：CDP 走整串 `Input.insertText`（支持 OOPIF 子 session 路由、`chrome-extension://` 钱包多词助记词 `ClipboardEvent('paste')` 特例、CDP 精确 `clearFirst`）；Win32 走逐字符 `WM_CHAR`（`clearFirst` 为 Ctrl+A+Delete）。
- **焦点/OOPIF**：主控与从控 `DOM.focus` 对账；`Emulation.setFocusEmulationEnabled`；输入/点击前定位活动子 session。
- **剪贴板**：共享系统剪贴板；Ctrl+V 转发；Ctrl+C/X 可抑制（`SuppressCtrlCX`）。
- **特殊表面**：扩展弹窗/通知窗、OKX Wallet 侧边栏（`ses.html` OOPIF）、Omnibox、原生右键菜单、下拉选择等各有分支处理。
- **滚轮（2026-12-23 修复后）**：主页面滚轮一律走 CDP `Input.dispatchMouseEvent(mouseWheel)`，所有从控收到同一绝对 CSS 像素增量，解决 Win32 档位换算导致的从控速度不一、部分标签页不滚动。
- **批量输入（2026-12-23 修复后）**：文本与 Tab/Enter 强制走 CDP（`preferCdp:true`），恢复 OOPIF、助记词 paste、整串 insertText、精确清空；普通主页面打字仍走 Win32，遇到扩展页/OOPIF/`clearFirst`/换行/emoji 自动回退 CDP（`ShouldUseCdpText`）。
- **滚轮合并/滚动穿透组合**：Win32 后端仍保留 20ms 合并、`WS_EX_TRANSPARENT|WS_EX_LAYERED` 穿透组合，但主页面滚轮改走 CDP 后这两项对主页面不再生效。

## 五、核心文件速查

- `sync-engine/SidecarHost.cs` — 命令入口、配置合并、批量输入编排
- `sync-engine/Services/GlobalInputSyncService.cs` — 钩子、表面判定、分发、校准调度
- `sync-engine/Services/CdpController.cs` — 连接管理、CDP 输入、OOPIF/扩展页特例、滚轮校准
- `sync-engine/Services/Win32InputBackend.cs` — 窗口消息输入、滚轮合并、特殊键
- `sync-engine/Native/Win32.cs` — P/Invoke、`WheelDeltaToCssPixels`
- `sync-engine/Models/ProfileItem.cs` — `SyncConfig`、`SyncInputModes`
- `sync-engine/WindowTracker.cs` / `LayoutEngine.cs` — 窗口几何与布局
