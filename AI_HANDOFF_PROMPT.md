# MlioNix（基于 MlioNix 架构）项目开发与维护 AI 交接提示词

> 将本文件全文直接发送给任意新的 AI 编程助手（Claude / Codex / Gemini / Cursor / Windsurf 等），即可让其无缝衔接当前代码状态、构建链路、架构约定与硬性红线，继续迭代开发与维护。

---

## 一、项目定位与核心架构

你正在接手维护 **MlioNix**（Windows 桌面端本地优先指纹浏览器管理工具，版本 `0.1.0-beta.75`，仓库目录 `e:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\mlionix`，当前主开发分支 `feat/window-sync`）。

整个软件由 **4 个协同进程/组件** 组成：

1. **Tauri 2 桌面壳（Rust）**：`src-tauri/`
   - `productName`: `MlioNix`
   - `identifier`: `com.aliasmode.plus`（**严禁修改**，用于隔离本地数据目录 `%APPDATA%\com.aliasmode.plus`）
   - 打包方式：NSIS 离线安装包（`src-tauri/windows/installer.nsi`、`installer-hooks.nsh`），内置 `mlionix-sidecar`、`resources/sync/mlio-sync-engine.exe`、`resources/firefox/`、`resources/playwright/`。
2. **后端与本地 HTTP/API Sidecar（Bun + TypeScript + SQLite）**：仓库根目录 `*.ts`
   - 入口：`cli.ts` → 编译为单文件 `src-tauri/binaries/mlionix-sidecar-x86_64-pc-windows-msvc.exe`
   - 核心模块：
     - `store.ts`：SQLite 数据存储（环境 Profile、分组、回收站、代理、`ui_preferences` 等）
     - `web.ts`：本地 Dashboard HTTP API 服务（启动时会自动调用 `store.clearAllProxyCheckStatuses()` 重置代理检测状态为未检测）
     - `launcher.ts` & `mlionix-chromium.ts`：浏览器环境启动、指纹/代理分流、定制 Chromium 155 参数注入（如 `--mlionix-toolbar-no`、`--mlionix-toolbar-tooltip`）
     - `taskbar-icon.ts`：Windows 任务栏图标编号角标（v5 矢量 SDF 数字 + Per-Monitor V2 HiDPI 渲染助手）
     - `window-sync.ts`：与 C# 多窗口同步器 Sidecar 的 JSON-RPC/stdin-stdout 桥接与花名册管理
3. **前端 Dashboard UI（React 19 + TypeScript + CSS）**：`web/`
   - 主界面：`web/app.tsx`、`web/styles.css`、`web/api.ts`、`web/locales/zh-CN.json`
   - 通过 `ui.ts` 打包内联到 `mlionix-sidecar` 中提供服务。
4. **多窗口同步引擎（C# / .NET 10 WPF + Win32 + UIA + CDP）**：`sync-engine/`
   - 工程文件：`sync-engine/MlioNixSync.csproj` → 发布为单文件 `resources/sync/mlio-sync-engine.exe`（并同步复制到 `src-tauri/resources/sync/mlio-sync-engine.exe`）
   - 核心模块：
     - `SidecarHost.cs`：`--sidecar --parent-pid <pid>` 模式宿主，接收 `window-sync.ts` 指令并管理悬浮工具栏
     - `Services/GlobalInputSyncService.cs`：低级键鼠钩子（`WH_MOUSE_LL` / `WH_KEYBOARD_LL`）、Chrome 顶部 UI / Omnibox / 网页视口 / 侧边栏 / 扩展弹窗多表面路由
     - `Services/OmniboxAutomationHelper.cs`：Windows UI Automation (`OmniboxViewViews`) 文本读写、坐标定位与 `HasKeyboardFocus` 焦点探测
     - `Services/CdpController.cs`：Chrome DevTools Protocol 连接池、视口缩放换算、鼠标/键盘/IME/页面导航与对账
     - `AuditTestRunner.cs`：端到端多窗口同步自动化验收套件
5. **定制版 Chromium 155 运行时**：
   - 版本：`155.0.8059.85`（运行时目录：`%APPDATA%\com.aliasmode.plus\runtimes\chromium-155.0.8059.85-mlionix.5\chrome.exe`）
   - 源码补丁与构建文档：`patches/chromium-155-mlionix-toolbar-no.patch`、`patches/MLIONIX_TOOLBAR_NO_BUILD_GUIDE.md`（原生工具栏环境编号徽章补丁）。

---

## 二、绝对不可触碰的红线（Hard Constraints）

1. **严禁修改 `F:\MlioNix` 或 `com.mlionix.desktop`**；始终保留 `identifier: "com.aliasmode.plus"`。
2. **严禁执行 `git push`**（除非用户明确要求）；提交本地存档前先确认需求。
3. **严禁强杀正在运行的用户进程** `mlionix.exe`、`mlionix-sidecar.exe`（也不要关闭用户的真实浏览器环境）。
4. **严禁直接运行 `bun run desktop:prepare`**（该脚本会清空并重下 Firefox/Playwright 资源，耗时且可能破坏离线依赖）；增量打包请严格按第四节命令分步执行。
5. **同步引擎铁律**：
   - **禁止**对被控窗口调用 UIA `AutomationElement.SetFocus()` 或 `SetForegroundWindow()`（会抢走主控窗口前台焦点）。
   - **禁止**在 `WH_KEYBOARD_LL` / `WH_MOUSE_LL` 钩子线程同步调用 UIA COM 或 WPF `Clipboard`（会触发 `RPC_E_CANTCALLOUT_ININPUTSYNCCALL` 或卡死全局输入）；必须放到 `Task.Run` 后台线程执行。
   - **禁止**修改 C# 内部命名空间 `MlioNixSync`、单实例互斥锁 `MlioNixSynchronizerPro_SingleInstance` 和内部隐藏窗口名 `MlioNixSyncSidecarHotkeySink`。
6. **软件命名铁律**：以后在对于 **MlioNix** 开发的任务中，**任何需要以软件名命名的地方都要用 `MlioNix` / `mlionix`（严禁使用 `MlioNix` / `mlionix`）**，涵盖界面文案、安装包、扩展名、新建可执行文件/标识、窗口标题、`AppUserModelID`/互斥体/管道、CLI 参数、新文件名与文档等；仅 `%APPDATA%\com.aliasmode.plus` 等涉及历史用户数据目录兼容的既有标识在未要求迁移前保持兼容，所有安装包固定命名为 `MlioNix_0.1.0-beta.75_x64-setup.exe`。

---

## 三、近期已完成迭代与当前工作树状态

最近已完成的功能（部分改动在当前工作树未提交，接手后请先 `git status` 查看）：
- **设置模块升级**（已提交 `399971c`）：IP 查询渠道切换、环境文件保存位置、缓存管理、启动页/网页翻译/热媒体资源控制、暗色主题透明 Logo、ScrollSpy 设置导航与草稿保护。
- **定制 Chromium 155 编译替换**：完成 Chromium `155.0.8059.85` 工具栏环境编号原生补丁（`--mlionix-toolbar-no` / `--mlionix-toolbar-tooltip`）并部署。
- **任务栏图标编号优化（`taskbar-icon.ts`）**：升级至 v5 矢量 SDF 清晰字体与 Per-Monitor V2 HiDPI 渲染，编号尺寸微调更协调。
- **分页持久化（`store.ts` / `web.ts` / `web/app.tsx`）**：默认每页从 `50/页` 改为 `100/页`，并持久化 `pageSize` 到 SQLite `ui_preferences` 表，重启自动记忆。
- **批量操作栏 UI 优化（`web/app.tsx` / `web/styles.css`）**：
  - 修复 `+ 新建分组？` 末尾多余问号；
  - “移动到…”改为与相邻按钮一致的自定义动画下拉菜单；
  - 修复单选/多选环境时“将 N 个移至回收站”按钮与上方“运行脚本”按钮右对齐一致。
- **代理列启动状态重置（`web.ts`）**：每次启动软件时清空代理检测缓存状态，统一显示为默认“未检测”状态。
- **同步器地址栏粘贴+回车修复（`sync-engine/Services/GlobalInputSyncService.cs` & `OmniboxAutomationHelper.cs`）**：
  - 新增后台线程 UIA `IsOmniboxFocused`（`HasKeyboardFocus`）判定，防止 `_chromeUiMode` 状态漂移导致粘贴或回车误发给网页；
  - 统一 `_pendingOmniboxPasteTask` 消除快速 `Ctrl+V` + `Enter` 竞态；
  - 所有地址栏回车统一执行“原生 `VK_RETURN` + `ReconcileOmniboxNavigationAfterPasteAsync`（12×350ms CDP 对账）”双保险。

---

## 四、本地完整编译、测试与打包命令（Windows PowerShell）

工作目录：`e:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\mlionix`

### 1. 工具链环境变量（编译 Rust/Tauri 或 Bun Sidecar 前先执行）
```powershell
$msvcBase = "E:\Antigravity_Acc2\Home\.msvc\VC\Tools\MSVC\14.44.35207"
$xwin = "E:\Antigravity_Acc2\Home\.xwin"
$env:PATH = "E:\Antigravity_Acc2\Home\.bun\bin;E:\Antigravity_Acc2\Home\.cargo\bin;$msvcBase\bin\Hostx64\x64;$xwin\sdk\bin\x64;$env:PATH"
$env:CARGO_HOME = "E:\Antigravity_Acc2\Home\.cargo"
$env:RUSTUP_HOME = "E:\Antigravity_Acc2\Home\.rustup"
$env:LOCALAPPDATA = "E:\Antigravity_Acc2\Home\AppData\Local"
$env:LIB = "$msvcBase\lib\x64;$xwin\crt\lib\x64;$xwin\sdk\lib\ucrt\x64;$xwin\sdk\lib\um\x64"
$env:INCLUDE = "$msvcBase\include;$xwin\crt\include;$xwin\sdk\include\ucrt;$xwin\sdk\include\um;$xwin\sdk\include\shared"
```

### 2. 类型检查与单元测试
```powershell
E:\Antigravity_Acc2\Home\.bun\bin\bun.exe run typecheck
E:\Antigravity_Acc2\Home\.bun\bin\bun.exe test
# 或定向运行：
E:\Antigravity_Acc2\Home\.bun\bin\bun.exe test window-sync.test.ts
```
> 注：`web/locales/zh-CN.json` 在 `bun build` 时存在历史重复键警告（`"Proxy info"`、`"Operating system"`），属无害存量，勿随意改动无关翻译键。

### 3. 修改了 `sync-engine/` 后：编译并同步 `.NET 10` 同步引擎
```powershell
dotnet publish sync-engine\MlioNixSync.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o resources\sync
Copy-Item -Force resources\sync\mlio-sync-engine.exe src-tauri\resources\sync\mlio-sync-engine.exe
```

### 4. 修改了后端/前端 TS（`*.ts` / `web/*`）后：编译 Sidecar
```powershell
& "E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" build --compile --target=bun-windows-x64-baseline --define=MLIONIX_COMPILED=true --external=playwright-core --external=chromium-bidi --external=electron sidecar-entry.ts --outfile src-tauri\binaries\mlionix-sidecar-x86_64-pc-windows-msvc.exe
```

### 5. 打包桌面 NSIS 离线安装包并输出到桌面
```powershell
bunx tauri build --bundles nsis --no-sign
$src = Get-ChildItem "src-tauri\target\release\bundle\nsis\*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item -Force $src.FullName "C:\Users\ZhiHao\Desktop\MlioNix_0.1.0-beta.75_x64-setup.exe"
```

---

## 五、协作与交付规范

1. **先查再改**：修改前先用检索/读取确认真实代码与运行路径，不靠猜测下结论。
2. **闭环交付**：任何代码改动完成后，必须按需重编对应产物（`mlio-sync-engine.exe` / `mlionix-sidecar`）、跑通 `typecheck` 与相关 `bun test`，并重新生成桌面安装包 `C:\Users\ZhiHao\Desktop\MlioNix_0.1.0-beta.75_x64-setup.exe`。
3. **如实汇报**：明确告知改了哪些文件、跑了哪些验证、安装包体积与时间戳；若仍有未解决的边界现象（如特定输入法/剪贴板工具场景），直接说明原因并给出下一步诊断手段。
