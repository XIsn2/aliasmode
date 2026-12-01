# mlio 二次开发完整交接提示词（GROK CLI 专用）

> **请直接执行以下全部代码改动，不要仅做规划。这是一个接力项目，前面的 Agent 已完成分析和图标生成，所有源码改动尚未开始。**

---

## 一、工作区基础信息

| 项目 | 值 |
|---|---|
| **代码仓库** | `E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode` |
| **Git 分支** | `feat/window-sync`，当前 commit `12e1c55`，working tree 有已生成的图标 (未 commit) |
| **Bun** | `E:\Antigravity_Acc2\Home\.bun\bin\bun.exe` |
| **Bun Baseline (sidecar 编译)** | `E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe` |
| **.NET** | `dotnet` (全局可用, 目标 `net10.0-windows`) |
| **package.json** | `name: "aliasmode"`, `version: "0.1.0-beta.75"` |
| **禁止** | `git push`；不碰 `E:\AliasMode` 原版目录 |

---

## 二、当前已完成的工作（不用再做）

以下图标资产已用 Python Pillow 从用户卡通头像 (`E:\...\brain\...\media_1795708794298_3445a74f.jpg`) 生成并覆盖到位：
- `src-tauri/icons/icon.png` (512×512) ✅
- `src-tauri/icons/icon.icns` ✅
- `src-tauri/windows/header.bmp` (150×57, 含 mlio 文字) ✅
- `src-tauri/windows/sidebar.bmp` (164×314, 含 mlio 文字) ✅
- `sync-engine/Assets/app.ico` (多尺寸) ✅
- `sync-engine/Assets/preview.png` (1024×1024) ✅
- `web/mlio-logo.png` (128×128) ✅

⚠️ **需要修复**：`src-tauri/icons/icon.ico` 只有 1125 字节（多帧未正确打包），用 Pillow 重新生成：
```python
from PIL import Image
src = Image.open(r'E:\...\media_1795708794298_3445a74f.jpg').convert('RGBA')
frames = [src.resize((s,s), Image.LANCZOS) for s in [256,128,64,48,32,24,16]]
frames[0].save('src-tauri/icons/icon.ico', format='ICO', 
  sizes=[(256,256),(128,128),(64,64),(48,48),(32,32),(24,24),(16,16)],
  append_images=frames[1:])
```

---

## 三、必须完成的 6 项需求（附精确修改定位）

### 修改1：全量品牌重塑 `AliasMode` → `mlio`

**核心原则：只改用户可见的文字/界面/标题。以下内部标识必须原样保留不改：**
- `chromiumRuntime: "aliasmode"` (SQLite 枚举值，150 个环境在用)
- `--aliasmode-window-label` (Chromium C++ 二进制硬编码参数)
- MCP 工具名 `aliasmode_profiles_list`, `aliasmode_browser_open` 等 (协议标识)
- localStorage/cookie 键名：`aliasmode.shell.theme`, `aliasmode.roster.hiddenColumns`, `aliasmode.roster.pageSize`, `aliasmode.roster.columnWidths`, `aliasmode_col_widths`, `aliasmode.batchLaunch.interval`, `aliasmode_launch_interval`, `aliasmode.shell.sidebarCollapsed`, `aliasmode.store.pending-order`, `aliasmode.support.prompt`
- Cargo 包名 `aliasmode-desktop`、sidecar 二进制名 `binaries/aliasmode-sidecar` (version.test.ts 断言依赖)
- 安全白名单 URL：所有 `aliasmode.com/*`、`nobleproxy.com/t/aliasmode`、`xreacher.com` 等 (Rust 安全白名单)
- 安装标识 `identifier` 保持当前值（不管是 `com.aliasmode.desktop` 还是 `com.aliasmode.plus`，保持原样）
- 凭据存储前缀 `AliasMode/refresh-token` 等 (`credentials.rs`)
- 环境变量 `ALIASMODE_SYNC_BINARY` (`window-sync.ts:494`)
- Firefox 可执行文件名 `aliasmode.exe` (`browser.rs`、`prepare-windows-bundle.ts`)

**以下文件需要修改（用户可见的 "AliasMode" → "mlio"）：**

#### 3.1.1 `web/index.html` (16行)
- 行9: `<title>AliasMode</title>` → `<title>mlio</title>`
- 在 `<head>` 中添加 `<link rel="icon" href="./mlio-logo.png" />`

#### 3.1.2 `web/app.tsx` (6844行) — 大量修改
1. **行10**: 移除整个 `import { HeartIcon, SupportPanel, SupportPromptCard, SupporterBadge, DEFAULT_SUPPORT_CENTS, isActiveSupporter, supportBonusCents, supporterOf, tiersOf, useSupportPrompt, useSupportStatus, type SupportSource } from "./support.tsx";`
2. **行13**: 移除 `import { SynchronizerView } from "./synchronizer.tsx";`
3. **行173**: 从 `PAGE_TITLES` 中移除 `synchronizer: "Synchronizer",`，视图联合类型不再包含 `"synchronizer"`
4. **行202-213 `COLUMNS`**:
   - 将 `action` 行从最后移到 `name` 之后（即 `group` 之前），width 改为 200
   - 将 `group` 行移到最后
   - 结果顺序：`no → name → action → platform → tags → proxy → notes → group`
5. **行487-498 `PROJECT_LINKS`**: 整个常量删除
6. **行538-544 `AliasLoop` 组件**: 整个删除，替换为引用 `mlio-logo.png` 的 img：
   ```tsx
   function MlioLogo({ className }: { className?: string }) {
     return <img src="./mlio-logo.png" alt="mlio" className={className ? `mlio-logo ${className}` : "mlio-logo"} style={{ width: 32, height: 32 }} />;
   }
   ```
7. **行1362**: `useState<"profiles" | "scripts" | "settings" | "extensions" | "proxies" | "trash" | "services" | "agent" | "synchronizer">` 移除 `"synchronizer"`
8. **行1366-1370 `openWindowSync` 函数**: 改为调用后端 API 打开独立窗口：
   ```tsx
   const openWindowSync = async (ids: string[]) => {
     try { await fetch("/ui/api/sync/open-window", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) }); } catch {}
   };
   ```
9. **行1599**: 删除 `const [supportSource, setSupportSource] = useState<SupportSource | null>(null);`
10. **行2510**: 移除条件 `view === "synchronizer"` 
11. **行3917**: `<div className="onboarding-brand"><AliasLoop />AliasMode <span>by Xreacher</span></div>` → `<div className="onboarding-brand"><MlioLogo />mlio</div>`
12. **所有 `<AliasLoop />` 和 `AliasLoop` 引用** → `<MlioLogo />` / `MlioLogo`
13. **行3923**: `{t("AliasMode restarts...")}` → `{t("mlio restarts...")}`，以及行3925、3929、3931、3939、3941-3943、4009、4030、4035、4040、4048 中所有用户可见的 `AliasMode` → `mlio`
14. **行4179**: `<div className="brand"><AliasLoop />AliasMode</div>` → `<div className="brand"><MlioLogo />mlio</div>`
15. **行4226-4228**: `title={t("Buy proxies at the AliasMode price")}` → `title={t("Buy proxies at the mlio price")}`（以及 aria-label）
16. **行4235-4249 (同步器导航按钮)**: 修改 `onClick` 从 `setView("synchronizer")` → `openWindowSync([])`，同时 `className={...}` 中移除 `view === "synchronizer"` 判断
17. **行4353-4396 `.sidefoot` 中的三块内容**：
    - **完全删除** 行4353-4357：`<button ... Support AliasMode ...>` (修改3)
    - **完全删除** 行4358-4367：`<a ... Support ... aliasmode.com/support/ ...>` (修改3)
    - **完全删除** 行4371-4395：整个 `.sidecredit` div（包含 Xreacher、GitHub、TG、水印）(修改2)
    - 仅保留行4368-4370：Settings 按钮
18. **行4614**: `onSupport={() => setSupportSource("wallet")}` 相关 → 删除这个 prop
19. **行4622-4628**: 删除整个 `{supportSource && <SupportPanel ...>}` 和 `{supportPrompt.visible && ...SupportPromptCard...}`
20. **行5057-5147 `col-action` tbody 渲染**: 将此 `{columnVisible("action") && ...}` 整块从当前位置（`notes` 之后）移到 `name` 之后（`group` 之前），即移到行4957之前
21. **行5057-5147 中行内按钮顺序**: 重新排列 `.rowactions` 内部：
    - **第1位**：Open/Close 按钮（行5084-5143 的 `p.running ? ... : ... <button className="btn sm primary" ...>Open</button>`）
    - **第2位**：Edit 按钮（行5071-5075 `<button ... data-tip={t("Edit profile")} ...>`）
    - **第3位**：Cookie 按钮（行5076-5083 `<button ... data-tip={t("Add cookies")} ...>`）
    - **第4位**：2FA 按钮（行5060-5068，保持条件判断）
    - 其余按钮（Cloud 访问管理等）跟在后面
22. **行5220-5226**: 删除 `view === "synchronizer" ? ( <SynchronizerView ... /> )` 这整个分支
23. **行5403**: 删除 `setSupportSource("settings")` 相关按钮
24. **行792-795**: `AliasMode` → `mlio`（模式切换对话框文本）

#### 3.1.3 `web/api.ts`
- 行48-49: `chromiumRuntime?: "aliasmode"` — **不改**（内部类型）
- 行103,156,209,445,460,507,528-531,546: 用户可见错误提示中的 `AliasMode` → `mlio`
- 行622: 注释中 AliasMode → mlio
- 行830,868: `chromiumRuntime?: "aliasmode"` — **不改**
- 行1014: `a.download = "aliasmode-export.${format}"` → `a.download = "mlio-export.${format}"`
- 行1245: `source: "aliasmode" | "own"` — **不改**（内部枚举）
- 新增函数：
  ```ts
  export async function openSyncPopupWindow(ids?: string[]): Promise<void> {
    await fetch("/ui/api/sync/open-window", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ids ?? [] }) });
  }
  ```

#### 3.1.4 `web/agent.tsx`
- 行77-79: `aliasmode_` 前缀 — **不改**（MCP 工具名）
- 行105-118: 同上 — **不改**
- 行490: `{t("Sign in to AliasMode Cloud...")}` → `{t("Sign in to mlio Cloud...")}`
- 行492: `Sign in to AliasMode Cloud` → `Sign in to mlio Cloud`
- 行506: `AliasMode` → `mlio`
- 行631: `"AliasMode AI"` → `"mlio AI"`
- 行663: `"aliasmode"` — **不改**（settings source 枚举值）
- 行671: `{t("AliasMode AI (recommended)")}` → `{t("mlio AI (recommended)")}`

#### 3.1.5 `web/desktop-update-result.ts`
- 行37,68: `AliasMode returned an invalid update result.` — **不改**（内部错误）
- 行79-126: 所有用户可见的 `AliasMode` → `mlio`（约20处）

#### 3.1.6 `web/proxy-offer.tsx`
- 行22: `nobleproxy.com/t/aliasmode` — **不改**（URL）
- 行83,89,92,93: 用户可见文本中 `AliasMode` → `mlio`

#### 3.1.7 `web/store.tsx`
- 行59: regex URL — **不改**
- 行72,81,95,96: 用户可见错误文本 `AliasMode` → `mlio`
- 行291: localStorage key — **不改**
- 行426: 注释 `AliasMode` → `mlio`
- 行530,586: `Support AliasMode` → `Support mlio`
- 行733: 注释 AliasMode → mlio
- 行1135: `Support AliasMode` → `Support mlio`

#### 3.1.8 `web/support.tsx` (601行)
- 行9,12: URL/注释 — **不改**
- 行32: `AliasMode Telegram group` → `mlio Telegram group`
- 行90: localStorage key — **不改**
- 行209-211: 用户可见错误文本 `AliasMode` → `mlio`
- 行227: `AliasMode {tier}` → `mlio {tier}`
- 行299: `backing AliasMode` → `backing mlio`
- 行426,435,439,447,459,466,468,491,521,557: 所有用户可见文本 `AliasMode` → `mlio`

#### 3.1.9 `web/services.tsx`
- 行18-19: URL — **不改**
- 行57: `AliasMode users` → `mlio users`
- 行87: `AliasMode` → `mlio`

#### 3.1.10 `web/scripts.tsx`
- 无 AliasMode 引用需要改

#### 3.1.11 `web/locales/zh-CN.json` (~95366 字节)
- **所有用户可见的 `AliasMode` → `mlio`**（约80+处），包括但不限于：
  - 行11-12: `AliasMode 会在启动时检查更新` → `mlio 会在启动时检查更新`
  - 行16: `AliasMode 的外观` → `mlio 的外观`
  - 行475-485: 更新结果消息
  - 行512-515: 支持相关
  - 行643-676: 模式切换/引导页
  - 行707,716,735,781,818,838,887-892: 各种提示
  - **所有 `Xreacher` 相关翻译键值对可以保留（键不删，值中的文案保持）**，因为这些键可能还被 support.tsx 引用（但由于修改3会删掉入口，不会展示）
  - 新增键：`"Window Synchronizer"` → `"窗口同步器"`

#### 3.1.12 `web/locales/en-US.json` (71字节)
- 检查是否有 AliasMode — 目前只有 71 字节（大概是空 override），保持不变

#### 3.1.13 `web/locales/ru-RU.json` (~86298字节)
- 同 zh-CN，所有用户可见 `AliasMode` → `mlio`

#### 3.1.14 `src-tauri/tauri.conf.json`
- 行3: `"productName": "AliasMode"` → `"productName": "mlio"`
- 行5: **`"identifier": "com.aliasmode.desktop"`** — 看是否已是 `com.aliasmode.plus`，**不管是哪个都保持原样不改**（影响数据目录定位，改了会丢150个环境）
- 行17: `"publisher": "AliasMode"` → `"publisher": "mlio"`
- 行18: `"copyright": "Copyright © 2026 Xreacher"` → `"copyright": "Copyright © 2026 mlio"`

#### 3.1.15 `src-tauri/src/lib.rs`
- 行255: `.title(...)` — 仅用于 Cloakpit import 对话框，**不改**
- 白名单 URL（行33-42, 66-105, 378+）— **全部不改**
- 用户可见错误字符串: `"packaged AliasMode Firefox metadata is not approved"` → `"packaged mlio Firefox metadata is not approved"` (browser.rs:113)
- 注释中的 AliasMode → mlio (仅注释，非必须)

#### 3.1.16 `src-tauri/Cargo.toml`
- 行3: `name = "aliasmode-desktop"` — **不改**（version.test.ts 依赖）
- 行4: `description = "AliasMode Windows desktop shell"` → `description = "mlio Windows desktop shell"`

#### 3.1.17 `web.ts`
- 行104: `"AliasMode Firefox"` / `"AliasMode Chromium"` → `"mlio Firefox"` / `"mlio Chromium"`
- 行150: 内部错误 — **不改**
- 行240,279: 日志前缀 `[aliasmode]` — **不改**
- 行306,315: 二进制名 `aliasmode-mcp` — **不改**
- 行433: 日志输出 `AliasMode Local API` → `mlio Local API`

#### 3.1.18 Sync Engine C# 品牌重塑
- **`sync-engine/AliasModeSync.csproj`**:
  - `<AssemblyName>aliasmode-sync-engine</AssemblyName>` → `<AssemblyName>mlio-sync-engine</AssemblyName>`
  - `<Product>AliasMode 多窗口同步器</Product>` → `<Product>mlio 多窗口同步器</Product>`
- **`sync-engine/MainWindow.xaml`**:
  - 行4: `Title="AliasMode 同步器"` → `Title="mlio 同步器"`
  - 行26: `Text="AliasMode 同步器"` → `Text="mlio 同步器"`
  - 行33: ToolTip `刷新本地 AliasMode 环境列表` → `刷新本地 mlio 环境列表`
  - 行41: 注释 `AliasMode` → `mlio`
- **`sync-engine/FloatingBarWindow.xaml`**:
  - 行4: `Title="AliasMode 控制栏"` → `Title="mlio 控制栏"`
- **`sync-engine/App.xaml.cs`**:
  - 行46: Mutex 名 `AliasModeSynchronizerPro_SingleInstance` — **不改**（系统级互斥锁，改了会导致多实例并发）
  - 行49-50: MessageBox 文本 `AliasMode 同步器` → `mlio 同步器`
  - 行78: `AliasModeClient` 类名 — **不改**（内部类名）
  - 行144: Chrome 路径字符串 — **不改**（硬编码测试路径）
- **`sync-engine/MainWindow.xaml.cs`**:
  - 行153: `"● 未连接 AliasMode"` → `"● 未连接 mlio"`
  - 行154: `"请先启动本地 AliasMode 客户端"` → `"请先启动本地 mlio 客户端"`
  - 行332: `"AliasMode 同步器"` → `"mlio 同步器"`
- **`sync-engine/SidecarHost.cs`**:
  - 行91: 注释 `AliasMode` → `mlio`
  - 行223: 窗口名 `AliasModeSyncSidecarHotkeySink` — **不改**（内部窗口类名）
- C# namespace `AliasModeSync` — **全部不改**（内部命名空间，改了需要改全部 .cs/.xaml 文件几十处且无用户可见影响）

#### 3.1.19 `window-sync.ts` — 二进制路径
- 行494-497: 所有 `aliasmode-sync-engine.exe` → `mlio-sync-engine.exe`（4处候选路径）
- 行1272: 错误提示中 `aliasmode-sync-engine.exe` → `mlio-sync-engine.exe`
- 环境变量 `ALIASMODE_SYNC_BINARY` (行494) — **不改**

---

### 修改2：移除左下角开发者信息

在 `web/app.tsx` 中：
- 删除行4371-4395（整个 `.sidecredit` div，包含 Xreacher 署名、GitHub/TG 图标、AliasMode 水印文字）
- 删除行487-498（`PROJECT_LINKS` 常量，不再有引用方）
- 删除行3917 中的 `<span>by Xreacher</span>`

在 `web/styles.css` 中：
- 删除 `.sidecredit`, `.watermark`, `.projectlinks`, `.projectlink`, `.brandmark`, `.footer-mark` 相关 CSS 规则

---

### 修改3：移除"支持 AliasMode"和"支持"按钮

在 `web/app.tsx` 的 `.sidefoot` 区域：
- 删除行4353-4357：`Support AliasMode` 按钮（HeartIcon 那个）
- 删除行4358-4367：`Support` 外链按钮（`aliasmode.com/support/`）
- 删除行4622-4628：`SupportPanel` 和 `SupportPromptCard` 渲染
- 删除行1599：`supportSource` state
- 删除行4614 `onSupport` prop 和行5403 相关按钮
- 整个 `import ... from "./support.tsx"` 行可以精简（如果 SupporterBadge 在 store.tsx 中还有引用，保留那个 import，否则全删）
- **注意**：`web/support.tsx` 文件本身**不要删除**，因为 `web/store.tsx` 中的 wallet 页面可能还引用了 `SupporterBadge` 或相关类型

---

### 修改4：表格列顺序与行内按钮顺序

#### 列顺序
在 `web/app.tsx` 的 `COLUMNS` 数组（行202-213）：
```tsx
// 修改前：no, name, group, platform, tags, proxy, notes, action
// 修改后：
const COLUMNS = [
  { key: "no", label: "No.", sort: true, width: 96 },
  { key: "name", label: "Name", sort: true, width: 220 },
  { key: "action", label: "Action", sort: false, width: 200 },
  { key: "platform", label: "Platform", sort: true, width: 128 },
  { key: "tags", label: "Tags", sort: false, width: 140 },
  { key: "proxy", label: "Proxy", sort: true, width: 160 },
  { key: "notes", label: "Notes", sort: true, width: 150 },
  { key: "group", label: "Group", sort: true, width: 120 },
] as const;
```

在 `<tbody>` 中（行4866起），把各 `{columnVisible("xxx") && <td>...}` 的 JSX 块也按此顺序重排。

#### 取消 action 列右侧固定

在 `web/styles.css` 中：
- **行1049-1063**：删除或注释掉 `th.col-action, td.col-action` 的 `position: sticky; right: 0; z-index: 1; text-align: right;` 以及相关 hover/selected 背景色规则和 `::before` 阴影
- **行4116**: `columnHead` 函数中 action 列的 resize handle 被跳过 (`column.key !== "action"`)，改为也允许 resize
- **行1064**: `.rowactions` 的 `justify-content: flex-end` → `justify-content: flex-start`

#### 行内按钮重排

在 `<span className="rowactions">` 内（行5059-5145），重新排列子元素：
1. **打开/关闭** 按钮块 (`p.running ? <>...Close...</> : ...Open...`) — 移到最前
2. **编辑环境** (`Edit profile` iconbtn) — 第2位
3. **添加 Cookie** (`Add cookies` iconbtn) — 第3位
4. 2FA/Cloud access/Bring to front/Fingerprint — 保持在后面

---

### 修改5：清除缓存功能（新增）

#### 后端：`launcher.ts` 新增 `clearProfileData` 方法
在已有的 `clearCache` 方法 (行4352) 附近新增：
```ts
async clearProfileData(profileId: string, types: {
  localStorage?: boolean; indexedDB?: boolean; extensions?: boolean;
  extensionData?: boolean; cookie?: boolean;
}): Promise<{ cleared: boolean }> {
  const dirs: string[] = [];
  if (types.localStorage) dirs.push("Default/Local Storage");
  if (types.indexedDB) dirs.push("Default/IndexedDB");
  if (types.extensions) dirs.push("Default/Extensions");
  if (types.extensionData) dirs.push("Default/Extension State", "Default/Extension Rules");
  if (types.cookie) dirs.push("Default/Network/Cookies", "Default/Network/Cookies-journal");
  if (dirs.length === 0) return { cleared: false };
  return this.clearCacheDirs(profileId, dirs, "clearProfileData");
}
```

#### 后端：`ui.ts` 新增路由
在 `handleUiRequest` 函数中（约行3178附近）新增：
```ts
// POST /ui/api/profiles/clear-cache
if (method === "POST" && path === "/ui/api/profiles/clear-cache") {
  const body = await request.json() as { ids: string[]; types: Record<string, boolean> };
  const results: Record<string, boolean> = {};
  for (const id of body.ids) {
    const r = await launcher.clearProfileData(id, body.types);
    results[id] = r.cleared;
  }
  return Response.json({ ok: true, results });
}
```

#### 前端：新建 `web/clear-cache-modal.tsx`
创建 MoreLogin 风格的清除缓存弹窗组件，包含：
- 位置勾选（此电脑 ✅ / 云端 — 因为我们是本地模式为主所以云端默认不可用）
- 类型勾选（LocalStorage / IndexedDB / 扩展程序 / 扩展数据 / Cookie）
- 受影响环境预览表格（环境编号 / 所属平台 / 分组 / 代理信息）
- 取消/确定 按钮

#### 前端接入
- 在 `web/app.tsx` 行内操作 `.rowactions` 中第4位新增清除缓存图标按钮
- 在工具栏多选操作区 (`filterbar` 或批量操作条) 新增批量清除缓存按钮
- 在 `web/api.ts` 新增 `clearProfilesCache` 函数

---

### 修改6：窗口同步改为独立弹窗

#### 后端：`ui.ts` 新增路由
```ts
// POST /ui/api/sync/open-window
if (method === "POST" && path === "/ui/api/sync/open-window") {
  const body = await request.json() as { ids?: string[] };
  const sync = getOrCreateSyncController(store, options.sync);
  await sync.openStandaloneWindow(body.ids);
  return Response.json({ ok: true });
}
```

#### 后端：`window-sync.ts` 新增 `openStandaloneWindow` 方法
```ts
async openStandaloneWindow(selectedIds?: string[]): Promise<void> {
  const binaryPath = this.resolveBinaryPath();
  if (!binaryPath) throw new WindowSyncError("Synchronizer engine binary (mlio-sync-engine.exe) is not installed", 503);
  
  const args = ["--api-url", `http://127.0.0.1:${this.store.port ?? 50400}`];
  if (selectedIds?.length) args.push("--select", selectedIds.join(","));
  args.push("--parent-pid", String(process.pid));
  
  // Try to wake existing instance via named pipe first
  const pipeName = "\\\\.\\pipe\\mlio-sync-standalone";
  // ... named pipe wakeup attempt, then spawn if no existing instance
  spawn(binaryPath, args, { detached: true, stdio: "ignore" }).unref();
}
```

#### 前端：删除 `web/synchronizer.tsx`
```bash
git rm web/synchronizer.tsx
```

#### 前端 `web/app.tsx`：
- 移除 `import { SynchronizerView } from "./synchronizer.tsx"`
- 移除 view 类型中的 `"synchronizer"`
- 移除 `PAGE_TITLES` 中的 `synchronizer`
- 同步器导航按钮的 `onClick` 改为 `() => openWindowSync([])`
- 删除 `<SynchronizerView ... />` 渲染分支

#### Sync Engine 改造（`sync-engine/App.xaml.cs`）：
- 新增 `--api-url <url>` 参数解析
- 新增 `--parent-pid <pid>` 参数 → 启动后台线程监控父进程，退出时自动关闭
- 新增 `--select <id1,id2,...>` 参数 → 启动时预选指定环境
- 单实例改为命名管道唤醒（替代阻塞的 MessageBox）：收到管道消息后置顶已有窗口

---

## 四、测试修改

#### `dashboard-ui.test.ts` (1223行)
需要大量更新：
- 行12: `import ... from "./web/synchronizer.tsx"` → 删除
- 行729: view union 断言中移除 `"synchronizer"`
- 行1122-1183: 整个 Synchronizer 相关测试 → 要么删除，要么改为验证独立弹窗 API 存在
- 任何 `expect(app).toContain('AliasMode')` 的用户可见文本断言 → 改为 `mlio`
- 列顺序相关断言 → 更新

#### 其他测试文件
- `web/desktop-update-result.test.ts`: `AliasMode` → `mlio`（行57,80,103+）
- `web/api.test.ts`: 行44 `<title>AliasMode</title>` → `<title>mlio</title>`，行96 `aliasmode-export.xlsx` → `mlio-export.xlsx`
- `web/agent.test.ts`: `aliasmode_` 前缀 — **不改**
- `web/theme.test.ts`: `aliasmode.shell.theme` — **不改**
- `window-sync.test.ts`: 行280 tempDir 名 — **不改**（临时目录名无关紧要）
- `version.test.ts`: **不改**（此文件验证 Cargo.toml 包名等必须保持 `aliasmode-desktop`）
- `launcher.test.ts`: clearCache 相关测试 — **不改**

---

## 五、CSS 修改汇总 (`web/styles.css`, 2955行)

1. 删除 `.sidecredit`, `.watermark`, `.projectlinks`, `.projectlink`, `.brandmark`, `.footer-mark` 相关规则
2. 修改 `th.col-action, td.col-action` 相关的 sticky 规则 → 改为普通列样式
3. `.rowactions` 的 `justify-content: flex-end` → `flex-start`
4. 新增 `.mlio-logo` 样式（width: 32px; height: 32px; border-radius: 6px;）
5. 修改 `.alias-loop` 相关 CSS → 改为 `.mlio-logo` 或删除
6. 新增 `.clear-cache-modal` 样式（如果创建了新的弹窗组件）

---

## 六、编译与打包

```powershell
cd E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode

# 1. 修复 icon.ico
python -c "... (见第二节修复脚本)"

# 2. 编译 sync engine
cd sync-engine
dotnet publish -c Release -r win-x64 --self-contained -o ../resources/sync
# 确认输出：resources/sync/mlio-sync-engine.exe
cd ..

# 3. TypeScript 类型检查
& "$env:USERPROFILE\.bun\bin\bun.exe" run typecheck

# 4. 运行测试
& "$env:USERPROFILE\.bun\bin\bun.exe" test

# 5. 零 AliasMode 残留审计（用户可见文本）
# 在 web/ 中搜索 AliasMode（排除 chromiumRuntime, aliasmode_, aliasmode.shell, aliasmode.roster, aliasmode.com, aliasmode-mcp, aliasmode-export 等内部标识后应为 0）

# 6. 编译 sidecar
& "E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" build --compile --target=bun-windows-x64-baseline cli.ts --outfile src-tauri\binaries\aliasmode-sidecar-x86_64-pc-windows-msvc.exe

# 7. 准备 bundle
& "$env:USERPROFILE\.bun\bin\bun.exe" run desktop:prepare

# 8. 编译 Tauri NSIS 安装包
& "$env:USERPROFILE\.bun\bin\bun.exe" run desktop:build:nsis

# 9. 复制安装包到桌面
Copy-Item src-tauri\target\release\bundle\nsis\*.exe C:\Users\ZhiHao\Desktop\mlio_0.1.0-beta.75_x64-offline-setup.exe
```

---

## 七、验证清单

- [ ] `web/index.html` 标题为 mlio
- [ ] 主界面左上角显示卡通头像 + "mlio"
- [ ] 引导页显示 "mlio"，无 "by Xreacher"
- [ ] 左下角仅有 "设置" 按钮，无支持/水印/开发者信息
- [ ] 表格列顺序：编号→名称→操作→平台→标签→代理→备注→分组
- [ ] 操作按钮顺序：打开→编辑→Cookie
- [ ] action 列不再右侧固定吸附
- [ ] 点击"窗口同步"弹出独立小窗口
- [ ] 安装程序图标为卡通头像
- [ ] 窗口标题为 "mlio"
- [ ] 150 个环境数据完好
- [ ] 全量测试通过
- [ ] 安装包生成到桌面
