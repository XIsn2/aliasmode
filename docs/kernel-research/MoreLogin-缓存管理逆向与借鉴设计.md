# MoreLogin「缓存管理」逆向分析与 MlioNix 借鉴设计

> 日期：2026-12-27  
> 分析对象：MoreLogin 2.76.0.0 主界面（Electron 渲染层）  
> 证据来源（只读反查前端打包产物，不复制其代码）：
> - `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\7128.037d00f8.async.js`（缓存管理 UI 组件所在 chunk，约 56KB）
> - `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\umi.js`（IPC 封装 `getCachePath/getLocalSetting/setCacheManagement/CleanCache/...`，模块 5011 / 97712 / 47866 / 28139）
> - 后端行为由前端调用的 `window.CoreBrowser.envKit.*` / `setting.*` / `biz.*` 推断（env-kit 为 Go 进程，二进制未反编译；本文只借鉴**结构与流程**，不搬代码）
>
> 说明：本文为 clean-room 设计参考，只描述「MoreLogin 做了什么、为什么这样做、MlioNix 应如何用自己的实现复刻同样的结构」。

---

## 1. 一句话结论

MoreLogin 的「缓存管理」不是简单的“改路径+删缓存”，而是 **四块互相独立的能力**：

| 能力 | 前端组件 | 后端执行者 | 关键设计 |
|---|---|---|---|
| **① 变更缓存目录** | `ht`（文件夹选择管理类 `lt`） | `envKit.SetBrowserDataTempFolder` + `sys.invoke("RENAME_FILENAME")` + `sys.relaunch` | **不自动搬数据**；改路径后把旧目录**重命名为 `<old>.<timestamp>` 备份**，关闭全部浏览器并自动重启客户端；未开数据同步时明确警告“登录态可能失效，可手动复制旧缓存到新目录”，并提供「打开旧缓存目录」按钮 |
| **② 立即清理** | `yt`（弹窗） | `envKit.CloseAllBrowser` → 等 500ms → `envKit.CleanCache(false)` | 有环境在运行直接拦截；弹窗先显示占用 MB；确认后**先关全部浏览器再清**；清的是缓存图片/浏览器缓存/临时缓存 |
| **③ 自动清理** | `xt`（勾选框 + 天数输入） | `setting.setCacheManagement({autoClear, autoClearDay})`，实际清理由 env-kit 后台定时做 | 只存设置不立即清；天数 1–1000 整数、默认 30；开启时若“数据同步”未开要二次确认（清掉不可找回） |
| **④ 数据修复** | `At`（按钮 + 弹窗） | `sys.invoke("FETCH_FILENAMES_BY_PATH")` → `POST /app/auth/transfer/mapping/env` → `invoke("RENAME_FILENAME_BY_PATH")` / `REMOVE_PLUGIN_OF_OLD_CLIENT` | **它不是修 Preferences**，而是：把用户**手工复制进来的旧版目录**（`Chromium_<旧ID>` / `Firefox_<旧ID>`）通过服务端把旧环境 ID 映射成新 ID，再重命名成 `chrome_<新ID>` / `firefox_<新ID>`，冲突加时间戳备份，并移除旧插件 |

> 这也解释了为什么 MoreLogin 的「数据修复」对“改目录”没反应：它**只识别旧版命名的目录**（`Chromium_` / `Firefox_` 前缀），普通新目录一个都不会碰。

---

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

**入口**：`[变更]` 链接 → 若 `openedBrowsers.length > 0` 拦截；否则走 `onChangeFilePath()`：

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
   （封装里 `CleanCache(false)` 才是直接 `envKit.CleanCache(true)`；UI 走的是“先关全部浏览器，等 500ms 再清”）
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

---

## 3. MoreLogin 这套设计的优缺点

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

---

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

---

## 5. MlioNix 借鉴方案（结构照搬，代码自己写）

> 原则：**只借鉴流程/结构/文案语义**，用 MlioNix 的 TypeScript/Bun/Tauri 实现；不改内核。

### 5.1 变更缓存目录（对应 MoreLogin `ht` + `lt`）

**后端（`ui.ts` 保存 `cacheSettings` 处 / `launcher.ts`）**
1. 保存前检查是否有运行中环境（`store.listLaunches()` 或等价物）：有 → 返回 409 `{ error: "存在已打开的环境，请关闭后重试" }`。
2. 校验新路径：`resolve` 后与旧路径相同 → 直接返回“无变更”；路径长度限制（MoreLogin 用 184，可按 Windows MAX_PATH 留余量）。
3. 保存：`setDataRoot(newDir)`（mkdir）+ 写 `cacheSettings`。
4. **旧目录备份**：把旧 `dataRoot` 重命名为 `<old>.<yyyyMMddHHmmss>`（MlioNix 可沿用时间戳命名；macOS 可同样执行，MoreLogin 仅因 macOS 路径策略跳过，不是硬限制）。失败要回滚新设置或明确报错。
5. 返回 `{ ok:true, oldDirBackup, restartRequired:true }`。
6. **重启生效**：前端收到成功 → 提示 → 调 Tauri `relaunch` 或提示用户重启（MlioNix 是 Tauri 壳 + sidecar；最稳妥是调用现有“重启应用”能力，或关闭 sidecar 后由壳重新拉起）。若不重启，至少把 sidecar 的 `--data-root` 约定改为“启动时读 `cacheSettings`”（现在构造函数会读，但命令行 `--data-root` 只是默认值——确认 sidecar 重启后生效即可）。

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

## 6. 验收标准（MlioNix 改造后）

| # | 用例 | 期望 |
|---|---|---|
| 1 | 有环境运行时点「变更」 | 提示“存在已打开的环境，请关闭后重试”，不弹目录选择 |
| 2 | 选新目录并确定 | 弹出确认框（新路径 + 备份/重启/登录态提示 + 打开旧目录）；取消则无任何改动 |
| 3 | 确认变更 | 新目录生效；旧目录被重命名为 `<旧目录>.<时间戳>` 备份；客户端重启（或明确提示重启生效） |
| 4 | 变更后打开旧环境 | 新目录为空时环境按新资料启动；若用户手工复制旧目录内容到新目录则登录态保留（与 MoreLogin 行为一致） |
| 5 | 立即清理（有运行中环境） | 拦截提示；无运行中 → 弹窗显示占用 MB → 确认后清理并刷新 |
| 6 | 自动清理开启（未开数据同步） | 二次确认后保存 `{autoClear, autoClearDay}`；天数 1–1000 校验 |
| 7 | 数据修复（方案 A） | 新目录下放入 `Chromium_<旧ID>` 目录 → 识别、映射/重命名为 `<profileId>`（或对应新 ID）；冲突目录加时间戳备份；结果弹窗显示成功/失败数 |
| 8 | 数据修复（无旧目录） | 提示“未识别到旧版本的缓存数据”，不再出现“检查 0 个目录”的无声结果 |
| 9 | 回归 | 原有 `bun test`（ui/launcher）通过；`cacheSettings` 读写兼容旧值 |

---

## 7. 证据索引（MoreLogin 2.76.0.0 前端产物）

| 内容 | 位置 |
|---|---|
| 缓存管理 UI 组件（`xt` 自动清理、`yt` 立即清理、`At` 数据修复、`ht` 变更目录确认框） | `7128.037d00f8.async.js` |
| `getCachePath` / `getHomePath` / `CleanCache` / `setBrowserDataTempSize` / `getLocalSetting` 等 IPC 封装 | `umi.js`（约 534KB 起） |
| 目录选择管理类 `lt`（`getFilePath` / `saveConfig` / `rename` / `onChangeFilePath`） | `7128.037d00f8.async.js`（约 17000 字符起） |
| `POST /app/auth/transfer/mapping/env`（旧 ID → 新 ID 映射） | `umi.js` 模块 47866 `Gy` |
| `GetBrowserDataTempFolder` / `SetBrowserDataTempFolder` 等 action 名 | `umi.js`（模块 5011 枚举） |
| 旧版目录命名 `Chromium_<id>` / `Firefox_<id>`、新命名 `chrome_<id>` / `firefox_<id>` | `7128.037d00f8.async.js` 数据修复逻辑 |
