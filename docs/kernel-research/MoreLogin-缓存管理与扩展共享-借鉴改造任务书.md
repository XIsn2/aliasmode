# MoreLogin「缓存管理 + 扩展共享设置」逆向分析与 MlioNix 改造任务书

> 版本：v1 · 2026-12-27  
> 适用对象：负责 MlioNix 应用层改造的 AI / 工程师  
> 目标仓库：MlioNix（`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`，TypeScript / Bun / Tauri）  
> 分析对象：MoreLogin 2.76.0.0（`F:\MoreLoginPlus\2.76.0.0`）  
> 证据来源（只读反查前端打包产物，**不复制其代码**）：
> - `resources\assets\home\resource\7128.037d00f8.async.js`（设置页 UI：缓存管理 + 扩展共享组件，约 56KB）
> - `resources\assets\home\resource\umi.js`（IPC 封装：`getCachePath/getLocalSetting/setBrowserDataTempSize/CleanCache/...`）
> - `resources\app.asar`（Electron 主进程/预加载：`isExtensionShareEnabled`、`prepareInstallingExtensions`、`tryGetInstallingExtensionPaths` 等，字符串级分析）
> - `%APPDATA%\MoreLogin\logs\env-kit.*.out`（env-kit 日志，用于核对行为）
>
> 本文为 clean-room 设计参考：只描述「MoreLogin 做了什么、为什么这样做、MlioNix 应如何用自己的实现复刻同样的结构」，**不得复制 MoreLogin 的 JS/asar 代码或其二进制**。

---

## 0. 任务总览（先看这里）

需要给 MlioNix 增加/修正两组设置能力，全部为**应用层 TypeScript 改动，不重编内核**：

| 模块 | 子功能 | MoreLogin 行为（要借鉴的结构） | MlioNix 现状 | 优先级 |
|---|---|---|---|---|
| **A. 缓存管理** | A1 变更缓存目录 | 检查运行中环境 → 选目录 → 确认框（新路径/备份/重启/登录态提示/打开旧目录）→ 保存设置 + 旧目录重命名 `<旧>.<时间戳>` 备份 → CloseAllBrowser → relaunch | 只改偏好 + mkdir，不备份、不重启、无确认框 | **P0（用户已反馈“点了没反应”）** |
| | A2 立即清理 | 拦截运行中 → 弹窗显示占用 MB → CloseAllBrowser → 等 500ms → CleanCache → 刷新 | `cleanAllClosedCaches` 只清已关闭环境 | P1 |
| | A3 自动清理 | 开关 + 天数（1–1000，默认 30）；未开数据同步时二次确认；只存设置，后台定时清 | 已有 `autoCleanEnabled/autoCleanDays`，基本可用 | P2（补齐确认/校验） |
| | A4 数据修复 | 识别旧目录 `Chromium_<oldId>`/`Firefox_<oldId>` → 服务端映射旧 ID→新 ID → 重命名 `chrome_<newId>`/`firefox_<newId>`（冲突加时间戳备份、先移除旧插件）→ 汇总结果 | `repairProfileDirectories()` 只修新 dataRoot 下已存在目录的 Preferences；新目录为空 → `inspected=0`，与文案不符 | **P0（语义要改，见 §4）** |
| **B. 扩展共享** | B1 主开关 | 本地设置 `extensionShareEnable`（0/1），默认关；仅 Chrome 132+ 且 `BrowserType=1` 生效 | 无此功能 | P1（可选） |
| | B2 共享安全校验 | 本地设置 `extensionShareSecureCheckEnable`（0/1）；开启后共享目录可用性校验/解压走服务端策略，启动变慢 | 无 | P2（可选） |
| | B3 共享实现 | 所有环境共用 `<公共扩展目录>/<extId>/<ver>`；启动时把共享路径拼进 `--load-extension`；带路径缓存、空闲解压、版本检查 | 扩展文件本来就全局一份（`<extensions>/<id>`），每环境 `--load-extension` 指向它；无共享开关/缓存/空闲解压 | 见 §5 |

---

# 第一部分：缓存管理（Cache Management）

## 1. 结论摘要

MoreLogin 的「缓存管理」是 **四块互相独立的能力**（不是简单“改路径+删缓存”）：

| 能力 | 前端组件（7128 chunk） | 后端执行者 | 关键设计 |
|---|---|---|---|
| **① 变更缓存目录** | `ht`（目录管理类 `lt`） | `envKit.SetBrowserDataTempFolder` + `sys.invoke("RENAME_FILENAME")` + `sys.relaunch` | **不自动搬数据**；改路径后把旧目录**重命名为 `<old>.<毫秒时间戳>` 备份**，关闭全部浏览器并自动重启客户端；未开数据同步时警告“登录态可能失效，可手动复制旧缓存到新目录”，并提供「打开旧缓存目录」 |
| **② 立即清理** | `yt`（弹窗） | `envKit.CloseAllBrowser` → 等 500ms → `envKit.CleanCache(false)` | 有环境在运行直接拦截；弹窗先显示占用 MB；确认后**先关全部浏览器再清** |
| **③ 自动清理** | `xt`（勾选 + 天数） | `setting.setCacheManagement({autoClear, autoClearDay})`，实际清理由 env-kit 后台定时做 | 只存设置不立即清；天数 1–1000 整数、默认 30；开启时若“数据同步”未开要二次确认 |
| **④ 数据修复** | `At`（按钮 + 弹窗） | `FETCH_FILENAMES_BY_PATH` → `POST /app/auth/transfer/mapping/env` → `RENAME_FILENAME_BY_PATH` / `REMOVE_PLUGIN_OF_OLD_CLIENT` | **不是修 Preferences**：只识别旧版命名目录（`Chromium_`/`Firefox_` 前缀），服务端映射旧 ID→新 ID 后重命名，冲突加时间戳备份，并移除旧插件 |

## 2. 逐功能拆解（前端行为 → 后端调用）

### 2.1 页面数据来源（进入缓存管理时）

```
getCachePath():
  localSetting = coreBrowser.setting.getLocalSetting()
  path = localSetting.cacheManagement.path
  if (!path) path = getAppData() + (win ? "\\sdk\\cache" : "/sdk/cache")
  return pathConvert(path)          // Windows 用 \，macOS/Linux 用 /
```

- 本地设置结构：`localSetting.cacheManagement = { path, autoClear, autoClearDay }`
- 自动清理初值：`autoClearDay = cacheManagement.autoClearDay || 30`，`autoClear = !!cacheManagement.autoClear`
- 是否“数据同步开启”：`configStore.isAoSync`（影响变更目录/开启自动清理时的警告）
- 立即清理弹窗额外拉 `biz.getTotalSize()`（字节）→ `Math.floor(bytes / 1048576)` MB 显示“您的个人文件夹占用 {num} MB”；`localSetting.cleaning` 表示后台正在清理 → 按钮变“正在清理中”并禁用
- 有环境在运行：`browserStore.openedBrowsers.length > 0` → 变更 / 立即清理 / 数据修复 都直接提示「存在已打开的环境，请关闭后重试」

### 2.2 变更缓存目录（核心借鉴点）

**入口**：`[变更]` 链接 → 若 `openedBrowsers.length > 0` 拦截；否则 `onChangeFilePath()`：

1. **调用原生目录选择**：`sys.openDirectory(旧路径, "cache")`（`"cache"` vs `"persistence"` 决定是缓存目录还是环境文件目录）；旧路径先去掉末尾的 `/.morelogin/cache`（或 `\.morelogin\cache`）再作为初始目录。
2. **校验新路径**：
   - 路径长度 `> 184` 字符 → 报错「选择文件失败，请重新选择」；
   - `pathConvertFn` 统一斜杠；
   - 与旧路径相同 → 提示「选择的文件夹与原缓存目录一致，无变更」，不弹确认框；
   - 否则置 `isChanged = true` → 弹确认框。
3. **确认框**「变更临时文件缓存位置」（宽 560）：
   - 文案：**「点击『确定』则变更缓存目录，将自动关闭客户端」**
   - 显示：`缓存目录将修改为：{新路径}`
   - 若 `!isAoSync`（未开数据同步）追加：**「数据同步未开启，变更后网站及插件的登录状态可能会失效，可手动复制旧缓存文件至新目录。」** + 链接 **「打开旧缓存目录」**（用系统文件管理器打开旧路径）
   - 按钮：取消 / 确定
4. **点确定 → `saveConfig()`**：
   a. `envKit.SetBrowserDataTempFolder(新路径)`；返回 `Status != 0` 抛 `StatusMsg`；
   b. **`rename(旧路径)`**：非 macOS 时调用 `sys.invoke("RENAME_FILENAME", { oldPath: 旧路径, newPath: 旧路径 + "." + Date.now() })` —— 即把**旧目录整体重命名为 `<旧路径>.<毫秒时间戳>`** 当作备份（macOS 跳过这步）；
   c. 成功 toast「修改成功」，`lastFilePath = 新路径`，重新 `getFilePath()`；
   d. 权限错误（message 含 `permission denied` / `not permitted`）→「此路径无写入权限，请选择其他路径」；其他 →「修改失败」。
5. **保存成功后（确认框的 `u()`）**：
   - `envKit.CloseAllBrowser()` 关闭全部浏览器
   - `sys.relaunch()` **自动重启客户端**

**设计要点**：
- 改目录 = **切换到一个全新空目录**；旧目录不删除，而是**时间戳重命名备份**（用户可随时回退：把 `<old>.<timestamp>` 改回去即可）。
- **不自动复制旧数据**；是否保留登录态取决于“数据同步”或用户手工复制，UI 在确认框里把风险讲清楚并给「打开旧缓存目录」入口。
- **强制重启**让新目录立即生效（缓存路径在客户端启动时读取）。
- 有环境运行时禁止变更。

### 2.3 立即清理

1. 点击 `[立即清理]`：有运行中环境 → 拦截提示；否则打开弹窗「个人缓存文件清理」。
2. 弹窗内容：
   - 标题：`您的个人文件夹占用 {num} MB，快清理一下吧`
   - 说明：`清理缓存数据文件不会影响到个人下载的文件内容，只会清理用户在浏览网页时所产生的缓存数据和本地安装的插件及其应用信息。`
   - 确认文案：`清除后的数据将无法恢复。确定要清除这些缓存数据吗？` → 按钮「立即清理」
   - 入口 tooltip 列出可清理项：浏览账号环境网页过程中缓存的图片 / 浏览器访问网页产生的缓存文件 / 其它相关页面产生的临时缓存文件
3. 确认后执行：
   ```
   CleanCache(true):
     envKit.CloseAllBrowser()
       .then(() => setTimeout(() => envKit.CleanCache(false), 500))
   ```
4. 完成后刷新 `getTotalSize()` 与 `cleaning` 状态；失败恢复按钮可点。
5. `cleaning` 为 true 时按钮显示「正在清理中」并禁用，防止并发清理。

### 2.4 自动清理

1. 勾选框「自动清理 [N] 天前的缓存数据」；天数输入 `min=1, max=1000, precision=0`，默认 30。
2. 勾选时：
   - 若 `isAoSync` 为真 → 直接保存；
   - 否则先确认：`数据同步未开启，自动清理的数据将不可找回，请谨慎操作` → 确定才保存。
3. 保存调用：`setBrowserDataTempSize({autoClear, autoClearDay})`：
   ```
   localSetting = getLocalSetting()
   cacheManagement = { ...localSetting.cacheManagement, ...patch }
   setting.setCacheManagement(cacheManagement)
   ```
   成功 toast「设置成功」，失败「设置失败」；保存后重新 `getLocalSetting()` 回填状态。
4. 天数输入变化时**立即保存**（无单独保存按钮）。
5. 实际定时清理由 env-kit 后台进程按该设置执行（前端只负责存设置）。

### 2.5 数据修复（最容易被误解的一块）

**它修的不是 Preferences，而是“旧版目录名 → 新版目录名”的迁移映射。**

1. 点击 `[数据修复]`：有运行中环境 → 拦截；Linux 下整个按钮隐藏（`isLinuxOS() ? null : <At/>`）。
2. `getCachePath()` 拿到当前缓存目录 → `sys.invoke("FETCH_FILENAMES_BY_PATH", { basePath })` 列出目录项 `Data: string[]`。
3. 过滤前缀：
   - `Chromium_<oldId>` → 去前缀得到 `oldId`，记 `x[oldId] = "Chromium_<oldId>"`
   - `Firefox_<oldId>` → 同理
   - 一个都没有 → 报错「未识别到旧版本的缓存数据」
4. **服务端映射**：`POST /app/auth/transfer/mapping/env`，body `{ oldIds: [...] }` → 返回 `{ code, map }`，`map[oldId] = newId`（新客户端里的环境 ID）。
   - `code != 0` → 直接 return（不继续）
   - `map` 为空 → 报错「没有匹配的环境」
5. 对每个有映射的 `oldId` 计算新目录名：
   ```
   newName = oldName
     .replace("Chromium", "chrome").replace("Firefox", "firefox")
     .replace(oldId, newId)
   // 即 Chromium_123 → chrome_456；Firefox_123 → firefox_456
   ```
6. 逐个执行（`Promise.allSettled`，失败不中断其他）：
   a. 旧名以 `Chromium_` 开头 → `invoke("REMOVE_PLUGIN_OF_OLD_CLIENT", { basePath, envDirName: 旧目录名 })`（移除旧客户端插件）；失败抛错；
   b. 若新目录名已存在于当前目录列表（冲突）→ `RENAME_FILENAME_BY_PATH` 把**已存在的新目录**改名为 `新目录名_YYYYMMDDHHmmss` 备份；失败抛错；
   c. `RENAME_FILENAME_BY_PATH { basePath, oldFileName: 旧目录名, newFileName: 新目录名 }`；失败抛错。
7. 汇总：
   - 有失败：弹框显示 `修复成功环境数：N（绿） / 修复失败环境数：M（红）` + 错误 tooltip + 「如需继续修复，请重启客户端后再试，或联系客服」；按钮「联系客服 / 重启」（重启调 `sys.relaunch`）。
   - 全部成功：toast `数据修复成功，请前往环境管理使用吧～`，点确认跳转 `/environment`。
8. 加载期间按钮 loading，避免重复点击。

**为什么对“改了缓存目录”没用**：MoreLogin 的修复只认 `Chromium_<id>` / `Firefox_<id>` 这种**旧客户端目录命名**，并且依赖服务端 `transfer/mapping/env` 把旧 ID 映射成新 ID；你新目录是空的、旧目录是当前版本命名，它自然什么都不做（提示“未识别到旧版本的缓存数据”）。

## 3. 优缺点

**优点**
1. **职责清晰**：改目录 / 立即清理 / 自动清理 / 旧数据修复 四件事互不耦合，各自有独立 UI 与后端接口。
2. **改目录有完整确认链**：检查运行中环境 → 选目录 → 校验 → 确认框（展示新路径、同步状态风险、打开旧目录）→ 重命名旧目录为时间戳备份 → 关闭浏览器 → 自动重启。用户不会“点了没反应”。
3. **非破坏性**：旧目录不删除而是改名备份；冲突目录也加时间戳备份。
4. **清理前置条件明确**：清理/变更前必须没有运行中的环境，清理前先 `CloseAllBrowser` 再等 500ms。
5. **自动清理只存设置**，由后台执行，前端不做重活；开启前有数据丢失确认。
6. **数据修复面向“跨客户端版本迁移”**：靠服务端 ID 映射 + 重命名 + 移除旧插件，适合“旧版客户端 → 新版客户端”的升级场景。

**代价/局限**
1. 改目录后**不会自动搬数据**——登录态靠数据同步或用户手工复制；对普通用户不友好（MoreLogin 用“明确警告 + 打开旧目录按钮”兜底）。
2. 数据修复强依赖**服务端映射接口**（`/app/auth/transfer/mapping/env`），离线不可用；且只认旧版 `Chromium_/Firefox_` 前缀。
3. 改目录后直接 `relaunch` 整个客户端，体验略重但保证生效。
4. 自动清理的实际执行逻辑在 env-kit（Go）里，前端只看到设置项。

## 4. MlioNix 现状对比（为什么用户觉得“没反应”）

| 环节 | MoreLogin | MlioNix 当前实现（`ui.ts` / `launcher.ts`） |
|---|---|---|
| 改目录前检查运行中环境 | ✅ 有运行中 → 拦截 | ❌ 无检查 |
| 改目录确认框 | ✅ 展示新路径 + 同步警告 + 打开旧目录 | ❌ 保存即生效，无确认框 |
| 旧目录处理 | ✅ 重命名为 `<old>.<timestamp>` 备份 | ❌ 原样不动，也不提示 |
| 改目录后重启 | ✅ CloseAllBrowser + relaunch | ❌ 不重启；仅内存 `this.dataRoot` 变了，sidecar 启动参数 `--data-root` 仍指向旧路径（重启后才会读 `cacheSettings`） |
| 立即清理 | ✅ 先关全部浏览器再清；显示占用 MB | ⚠️ `cleanAllClosedCaches` 只清已关闭环境，跳过运行中（无“关闭全部再清”） |
| 自动清理 | ✅ 存设置 + 后台定时 | ✅ 有 `autoCleanEnabled/autoCleanDays`，启动时跑 `cleanAllClosedCaches` |
| 数据修复 | ✅ 旧目录 `Chromium_<oldId>` → 服务端映射 → 重命名为 `chrome_<newId>` | ⚠️ `repairProfileDirectories()` 只修新 dataRoot 下已存在目录的 Preferences/残留状态；新目录为空 → `inspected=0`，与文案「旧版数据手工迁移」完全不匹配 |

**根因**：MlioNix 把 MoreLogin 的「改目录=切换新目录+旧目录备份+重启」简化成了“只改一个偏好 + mkdir”；又把 MoreLogin 的「数据修复=旧目录 ID 映射重命名」换成了“修 Preferences”。两边语义都被改掉，于是 UI 文案（“旧版数据手工迁移…请先数据修复”）与实际行为对不上。

## 5. MlioNix 借鉴方案（结构照搬，代码自己写）

> 原则：**只借鉴流程/结构/文案语义**，用 MlioNix 的 TypeScript/Bun/Tauri 实现；不改内核。

### 5.1 变更缓存目录（对应 MoreLogin `ht` + `lt`）

**后端（`ui.ts` 保存 `cacheSettings` 处 / `launcher.ts`）**
1. 保存前检查是否有运行中环境（`store.listLaunches()` 或等价物）：有 → 返回 409 `{ error: "存在已打开的环境，请关闭后重试" }`。
2. 校验新路径：`resolve` 后与旧路径相同 → 直接返回“无变更”；路径长度限制（MoreLogin 用 184，可按 Windows MAX_PATH 留余量）。
3. 保存：`setDataRoot(newDir)`（mkdir）+ 写 `cacheSettings`。
4. **旧目录备份**：把旧 `dataRoot` 重命名为 `<old>.<yyyyMMddHHmmss>`（MlioNix 可沿用时间戳命名；macOS 可同样执行）。失败要回滚新设置或明确报错。
5. 返回 `{ ok:true, oldDirBackup, restartRequired:true }`。
6. **重启生效**：前端收到成功 → 提示 → 调 Tauri `relaunch` 或提示用户重启。sidecar 的 `--data-root` 只是默认值，Launcher 构造函数会读 `cacheSettings` 覆盖（确认重启后生效）。

**前端（`web/app.tsx` 设置 → 缓存管理）**
1. 点「变更」：若有运行中环境 → toast 警告；否则调 `pick_folder`（已有 `handlePickCacheDir`）。
2. 选中后不直接保存，弹确认框（参考 MoreLogin 文案）：
   - 标题：变更临时文件缓存位置
   - 正文：点击「确定」将变更缓存目录，并**重启客户端**；旧目录会保留为备份（`<旧目录>.<时间戳>`）。
   - 若未开启云同步/数据同步：提示“网站及插件的登录状态可能失效，可手动复制旧缓存文件至新目录”，并提供「打开旧缓存目录」按钮（`openCacheFolder(oldDir)`）。
   - 取消 / 确定。
3. 确定 → `saveUiPreferences({ cacheSettings })` → 若返回需重启 → 调重启（或弹“重启后生效”）。

### 5.2 立即清理（对应 MoreLogin `yt`）

1. 点「立即清理」：有运行中环境 → 提示“存在已打开的环境，请关闭后重试”（或提供“关闭全部并清理”二次确认）。
2. 弹窗：显示当前 `dataRoot` 占用大小（遍历 `dataRoot` 求和 → MB）；说明可清理内容（网页缓存图片/浏览器缓存/临时缓存）；确认文案“清除后的数据将无法恢复”。
3. 确认 → 关闭全部由 MlioNix 管理的浏览器（`stopAll`）→ 等约 500ms → 调 `cleanAllClosedCaches`（或新接口“清全部”）；清完刷新占用。
4. 清理中按钮禁用/loading，防并发。

### 5.3 自动清理（MlioNix 已有，补齐细节）

- 设置项语义对齐 MoreLogin：`{ autoCleanEnabled, autoCleanDays }`（1–1000，默认 30）。
- 开启时若未开启数据同步/云同步 → 二次确认“自动清理的数据不可找回”。
- 天数变化立即保存（MlioNix 目前是保存设置时一起存，可接受；若要对齐可即时保存）。
- 实际执行仍由 MlioNix 后台（启动时 `cleanAllClosedCaches({olderThanDays})`）完成。

### 5.4 数据修复（对应 MoreLogin `At`，需按 MlioNix 实际改语义）

MoreLogin 的修复强依赖服务端 ID 映射，MlioNix 是本地优先、没有该接口，所以二选一：

**方案 A（推荐，最贴近 MoreLogin 的结构且离线可用）：旧目录识别 + 本地映射/重命名**
1. 列出当前 `dataRoot` 下的一级目录；识别旧命名：`Chromium_<id>` / `Firefox_<id>`（MoreLogin 旧版）以及 MlioNix 早期可能的旧命名（如 `chrome_<id>` / `<id>` 带前缀等，按实际历史定）。
2. 映射规则：
   - 若 `<id>` 直接就是现有 profile id → 重命名为 MlioNix 的 `<profileId>`；
   - 若是旧服务端 id 且本地有对应关系（如导入记录/旧数据库）→ 用本地映射；
   - 无映射 → 记失败并在结果里列出。
3. 对每个待修复目录：
   - 目标目录已存在 → 先重命名为 `<目标>.<yyyyMMddHHmmss>` 备份；
   - 重命名源目录 → 目标目录；
   - 失败不中断其他（`Promise.allSettled`）。
4. 结果弹窗：成功数/失败数 + 失败原因 tooltip；全部成功提示“数据修复成功，请前往环境管理使用”。
5. 修复前要求无运行中环境；修复后建议重启（或至少重新加载列表）。

**方案 B（最小改动）：改名 + 改文案**
- 把按钮改名为「修复环境数据」，文案改为“修复已迁移到当前缓存目录的环境配置（Preferences/扩展/下载设置）”，不再暗示“迁移数据”。
- 若保留“数据修复”名字，则至少先做方案 A 的“旧目录识别 + 重命名”。

### 5.5 其他细节（可一并借鉴）

- 变更/清理/修复三处都先检查“有环境在运行” → 统一拦截文案。
- 变更成功后旧目录**重命名备份**而不是删除；冲突时同样时间戳备份。
- 清理弹窗显示占用 MB；清理中状态禁用按钮。
- Linux 下隐藏“数据修复”（MoreLogin 如此；MlioNix 可照做或保留但提示不支持）。
- 变更确认框里提供「打开旧缓存目录」入口。

---

# 第二部分：扩展共享设置（Extension Sharing）

## 6. MoreLogin 扩展共享的设计逻辑

### 6.1 它解决什么问题

同一个扩展（如 MetaMask）被装到很多环境时，如果每个环境各自保存/解压一份扩展文件、每次启动重新安装，会浪费磁盘和启动时间。MoreLogin 的「扩展共享」= **所有环境共用一份公共扩展目录**，启动时直接 `--load-extension` 指向它，省掉重复下载/解压/安装。

### 6.2 设置项与默认值

| 设置 | 本地设置 key | 值 | 说明 |
|---|---|---|---|
| 开启共享（主开关） | `extensionShareEnable` | `1`=开 / 其他=关 | 前端设置页 `Fn` 组件写 `R.Z.setClientData("extensionShareEnable", e?1:0)`；**默认关闭**（用户需手动开） |
| 共享时开启安全校验 | `extensionShareSecureCheckEnable` | `1`/`0` | 主开关关闭时自动置 0（延迟 200ms）；主开关开启且勾选后 2 秒触发一次相关刷新；tooltip：「1. 需先开启扩展共享主开关；2. 勾选后，可能会影响环境打开速度」 |

- 前端读取：`localSetting.extensionShareEnable === 1`、`localSetting.extensionShareSecureCheckEnable === 1`（主进程 `isExtensionShareEnabled()` / `isExtensionShareSecureCheckEnabled()` 同款判断）。
- 前端文案（i18n）：
  - 标题「扩展共享设置」；说明「1. 开启扩展共享后，多个环境中的相同扩展将无需重复加载安装，可提升多环境运行速度」「2. 仅支持Chrome{version}及以上内核版本」
  - 子项「开启共享」「共享时开启安全校验」。

### 6.3 版本门槛与适用范围

```
checkBrowserMeetExtensionShare(major) = major >= 132   // 仅 Chromium（BrowserType === 1）
prepareInstallingExtensions(env, t):
  if (!(env.BrowserType === 1 && env.Version && major >= 132) || !isExtensionShareEnabled()) return;
  paths = await tryGetInstallingExtensionPaths(env)
  if (paths.length) t.ExecArgs = appendExecArgs(t.ExecArgs, "--load-extension", paths.join(","))
```

- 只对 **Chromium 内核 ≥ 132** 生效；低于 132、Firefox、或主开关关闭 → 完全走原逻辑，不注入共享 `--load-extension`。
- 安全校验开关不影响“是否共享”，只影响共享目录的可用性检查/解压流程（见 6.5）。

### 6.4 共享目录与启动注入流程

1. **公共扩展目录**：`<teamBasePath>/<扩展ID>/<版本>`（如 `extension_env/<extId>/<version>`；Windows 实际路径在 `%APPDATA%\MoreLogin\extension_env\<extId>\<ver>`，实测有 MetaMask `nkbihfbe...` 多版本目录）。
2. **查找可用共享扩展**：`tryGetInstallingExtensionPaths(env)`：
   - 从 `envData` 里筛出 `type === "extension"` 且 `extType !== "env"` 的条目；
   - 计算 `extId@版本` 的缓存 key → 命中 `sharedExtensionPathMap` 直接返回路径（避免重复探测）；
   - 否则拼 `<teamBasePath>/<id>/<版本>` → `sandboxExtension.checkAvailable(path, extSourceId, presetVersion, secureCheckEnable, secureCheckStrategy, name)`：
     - `Available` → 直接返回路径并写缓存；
     - `NotMeetVersion`（目录存在但版本低）→ 触发 `tryGetPublicExtension` 尝试更新后返回；
     - `NotAvailable` → 走下载/解压流程；
   - 过滤空值后返回路径数组。
3. **启动注入**：`prepareInstallingExtensions` 把返回的共享路径数组拼成 `--load-extension=<p1>,<p2>,...` 追加到该环境的 `ExecArgs`（`appendExecArgs`）。
4. **下载/解压**：开启共享时，`.crx` 走 `extractCrx`（目标目录是共享目录 `<teamBase>/<id>`），`.zip` 走 `extract`（目标 `<teamBase>/<id>/<ver>` 或公共扩展目录）；支持 `extractWhenIdleTime` 空闲时解压（10 秒后启动，避免抢启动资源），`getPromiseByCache` 防同一扩展并发重复解压；超时默认 3s（安全校验开启时 ×2）。
5. **元数据**：解压后写 `metadata`（`PLUGIN_METADATA_FILENAME`）用于 `checkAvailable` 判断版本/完整性；共享目录里已有 `manifest.json` 且可用时直接复用。

### 6.5 安全校验（可选）

- `isExtensionShareSecureCheckEnabled()` 为真时：
  - `checkAvailable` / `extractCrx` / `extract` 传入 `secureCheckEnable=true` 与服务端下发的策略 `getEnvExtensionSecureStrategy()`（`PreloadAllDictKeys.EnvExtensionSecureStrategy`，登录后预加载）；
  - 共享文件校验耗时增加（超时 ×2），所以提示“可能影响环境打开速度”；
  - 目的：共享目录是全局的，若被篡改会影响所有环境，故提供可选完整性/来源校验。

### 6.6 其他相关点

- 扩展下载完成后若开启共享：`setExtension` 返回 `.crx`/`.zip` 路径 → 立即 `extractCrx`/`extract` 到共享目录（`extractWhenIdleTime` 可延迟到空闲）。
- `isExtensionSharedMode` 等查询接口（`IsExtensionSharedMode(browserCoreVersion)`）返回 `{ result: checkBrowserMeetExtensionShare(version) && isExtensionShareEnabled() }`，供前端显示/判断。
- 共享扩展文件来自公共扩展目录（`getTeamBasePath()`），与“环境私有扩展（`extType === "env"`）”区分：私有的不走共享。

## 7. MlioNix 现状（是否默认共享）

**结论分两层：**

1. **扩展文件层面：MlioNix 本来就是共享一份文件的**
   - `extensions.ts`：上传/安装的扩展统一解压到**全局 `<extensions root>/<扩展id>/`**（`installExtension` → `dest = resolve(root, id)`），不是每环境复制一份。
   - `launcher.ts:1998` `resolveExtensionsForLaunch(profile)` → `store.resolveProfileExtensions(profile)` 返回该环境被分配的扩展 `loadDir`（都指向上述全局目录）→ `args.push("--load-extension=" + extDirs.join(","))`。
   - 因此多环境引用同一份扩展文件，磁盘上天然共享。

2. **MoreLogin 那种“扩展共享加速机制”：MlioNix 没有实现，也没有这个设置项**
   - 全仓库搜 `extensionShare / extension_share / 扩展共享 / 共享扩展`：无任何实现；没有版本门槛、共享目录映射缓存、空闲解压、安全校验策略、设置项。
   - `persistent-extensions.ts`（注释 “MoreLogin-style”）做过“用 NTFS junction/symlink 把 `<profile>/Default/Extensions/<id>/<ver>_0` 链到共享解压目录 + 写 Secure Preferences”的实验，但 `launcher.ts` 现在只保留 `cleanupManagedPersistentExtensions(userDataDir)`（启动前清理历史 junction），**已回退为直接 `--load-extension`**，未启用。

**对比表**

| | MoreLogin 扩展共享（开启时） | MlioNix 现状 |
|---|---|---|
| 扩展文件 | 公共目录 `<teamBase>/<id>/<ver>` 一份 | 全局 `<extensions>/<id>` 一份（也共享磁盘） |
| 每环境加载 | `--load-extension=共享路径...` | `--load-extension=全局路径...` |
| 额外加速 | 共享解压、`sharedExtensionPathMap` 缓存、空闲时解压、避免每环境重复解压 | 无（无解压缓存/空闲任务；每环境直接指向全局目录） |
| 版本门槛 | 132+ | 无 |
| 安全校验 | 可选策略校验 | 无 |
| 设置项 | 有（默认关） | 无 |

**回答“MlioNix 的是默认共享的状态吗？”**：MlioNix 的扩展**文件**本来就全局一份、多环境共用路径（这一点比 MoreLogin 默认状态更直接）；但 MoreLogin 那个完整的“扩展共享设置”功能（132+ 门槛、公共扩展目录映射缓存、空闲解压、可选安全校验）MlioNix **没有**；MoreLogin 自己默认也是关闭的，它是可选的性能优化。

## 8. MlioNix 借鉴方案（结构照搬，代码自己写）

> 如果决定做，建议按“最小可用”起步；MlioNix 当前直接 `--load-extension` 全局目录，本身没有“每环境重复解压”的步骤，所以加速收益有限，主要价值是**开关可控 + 与 MoreLogin 对齐的设置语义 + 可选安全校验**。

### 8.1 设置项（`settings-presets.ts` / `ui.ts` / `web/app.tsx`）

- 新增本地设置：
  ```ts
  interface ExtensionShareSettings {
    enabled: boolean;          // 默认 false（与 MoreLogin 一致）
    secureCheck: boolean;      // 默认 false；仅 enabled 时可编辑
  }
  ```
- UI（设置 → 本地设置/扩展共享设置）：标题「扩展共享设置」，说明文案（参考 MoreLogin，用 MlioNix 自己的措辞）：
  - 「1. 开启扩展共享后，多个环境中的相同扩展将无需重复加载安装，可提升多环境运行速度」
  - 「2. 仅支持 Chrome 132 及以上内核版本」
  - 主开关「开启共享」；子项「共享时开启安全校验」（主开关关闭时禁用并自动置 false；tooltip「1. 需先开启扩展共享主开关；2. 勾选后，可能会影响环境打开速度」）。
- 保存：写入 `ui_preferences`（或现有设置存储）；主进程/launcher 启动时读取。

### 8.2 后端（`launcher.ts` / `extensions.ts`）

1. **版本门槛**：`extensionShareEnabled && profile.chromiumRuntime && chromiumMajor >= 132`（MlioNix 的 MlioNix Chromium 155/159 满足；CloakBrowser 若版本 <132 不共享）。
2. **共享目录**：复用现有全局 `<extensions root>/<id>` 作为共享解压目录（不新增 `extension_env` 结构，除非要做多版本并存；若做多版本，可 `<extensions root>/<id>/<version>`）。
3. **启动注入**：现有 `resolveExtensionsForLaunch` 已经返回全局 `loadDir` 并拼 `--load-extension`；开启共享时保持此行为即可（**关闭共享时**退回什么？MlioNix 当前没有“每环境独立解压”的实现；可选项：关闭共享 = 走旧行为 `--load-extension` 全局目录，或未来做 per-profile 复制/junction。**不要为了开关而引入每环境复制**，成本高）。
4. **空闲解压 / 路径缓存**（可选，收益有限）：若未来扩展安装改为异步/大包，可加 `pendingExtract` 队列（setTimeout 10s）与 `Map<extId@version, path>` 缓存；当前同步解压可省略。
5. **安全校验**（可选，P2）：若实现，需定义 MlioNix 自己的校验策略（如校验共享目录 manifest 与安装时记录的 SHA-256/CRX3 签名是否一致）；开启后启动会多一次文件校验，UI 提示可能变慢。
6. **持久扩展（可选，不建议现在做）**：`persistent-extensions.ts` 的 junction + Secure Preferences 方案能让 Chromium 把扩展当“已安装”而非每次 `--load-extension`（避免 `onInstalled` 每次重放），但需要写 Chromium `Secure Preferences` 的 HMAC，且 MlioNix 已回退；如要做需完整回归。

### 8.3 验收

| # | 用例 | 期望 |
|---|---|---|
| 1 | 默认设置 | `enabled=false`，与 MoreLogin 默认一致；环境启动行为与现在完全相同（回归） |
| 2 | 开启共享 + Chromium 155/159 环境 | 启动参数仍 `--load-extension=<全局扩展路径>`（行为不变）；日志/设置显示共享开启 |
| 3 | 开启共享 + 低于 132 的内核（如 CloakBrowser/旧内核） | 不启用共享（不注入/保持原行为），与 MoreLogin 版本门槛一致 |
| 4 | 关闭共享 | 行为退回当前默认；不产生每环境复制/额外目录 |
| 5 | 安全校验开关 | 主开关关闭时禁用且自动 false；开启后启动多一次校验（可观测日志/耗时）；失败有明确错误 |
| 6 | 多环境同扩展 | 磁盘只有一份扩展文件；各环境都能加载扩展且功能正常 |

---

## 9. 给执行 AI 的交付要求

1. **只改 MlioNix 应用层**（`ui.ts`、`launcher.ts`、`extensions.ts`、`settings-presets.ts`、`web/app.tsx` 等），**不改内核、不重编**；不复制 MoreLogin 的 JS/asar/二进制。
2. **先修 P0**：缓存目录变更（确认框 + 旧目录时间戳备份 + 重启）与数据修复语义（§5.4 方案 A 或 B）——这是用户已反馈“点了没反应”的根因。
3. **扩展共享**按 §8 最小实现（设置项 + 版本门槛 + 保持现有全局共享加载；安全校验/空闲解压可后置）。
4. 不 commit/push；不覆盖他人未提交改动（改前 `git status` / `git diff`；工作区 `ui.ts`/`web/app.tsx`/`web/api.ts`/`src-tauri/*` 等有他人改动）。
5. 补测试：
   - `ui.ts`：保存 `cacheSettings` 时运行中环境返回 409；旧目录被重命名为 `<old>.<timestamp>`；新路径写入偏好。
   - `launcher.ts`：`repairProfileDirectories` 新语义（方案 A：旧命名识别/重命名/冲突备份/失败汇总）。
   - `launcher.test.ts`：`buildArgs` 在扩展共享开/关、版本门槛（<132 不共享）下参数正确。
6. 输出：改动文件清单、测试结果（`bun run typecheck` + 相关 `bun test`）、实测（Windows：改目录→确认→重启→旧目录备份存在；有运行中环境被拦截；数据修复识别旧目录）。
7. 已知取舍：MlioNix 扩展文件本来就是全局一份，扩展共享开关主要提供语义/门槛/可选校验，性能收益有限；缓存目录变更**不自动搬数据**（与 MoreLogin 一致：旧目录备份 + 提示用户手工复制/数据同步），如需自动迁移另开需求。

---

## 10. 证据索引（MoreLogin 2.76.0.0）

| 内容 | 位置 |
|---|---|
| 缓存管理 UI（`xt` 自动清理、`yt` 立即清理、`At` 数据修复、`ht` 变更目录确认框） | `resources\assets\home\resource\7128.037d00f8.async.js` |
| 扩展共享设置 UI（`Fn`：开启共享 / 共享时开启安全校验） | 同上 `7128.037d00f8.async.js`（约 22K 字符处） |
| `getCachePath/getHomePath/CleanCache/setBrowserDataTempSize/getLocalSetting` 等 IPC 封装 | `umi.js`（约 534KB 起） |
| `POST /app/auth/transfer/mapping/env`（旧 ID→新 ID 映射） | `umi.js` 模块 47866 `Gy` |
| 目录管理类 `lt`（`getFilePath/saveConfig/rename/onChangeFilePath`） | `7128.037d00f8.async.js`（约 17K 字符起） |
| 扩展共享主进程逻辑（`isExtensionShareEnabled`、`checkBrowserMeetExtensionShare`、`prepareInstallingExtensions`、`tryGetInstallingExtensionPaths`、`getEnvExtensionSecureStrategy`、`sharedExtensionPathMap`） | `resources\app.asar`（字符串级；搜索 `extensionShareEnable` / `isExtensionShareEnabled`） |
| 扩展共享目录实际路径（`extension_env\<extId>\<ver>`） | `%APPDATA%\MoreLogin\extension_env\`（实测 MetaMask `nkbihfbeogaeaoehlefnkodbefgpgknn` 多版本） |
| MoreLogin 默认设置/日志 | `%APPDATA%\MoreLogin\logs\env-kit.*.out`、`config\app-config.json`（加密） |
