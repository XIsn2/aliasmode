# 开发提示词：为 MlioNix 同步器添加「单选/多选显示器」功能（按 MoreLogin 逻辑对齐）

> 用途：交给开发 MlioNix 的 AI/工程师直接执行。  
> 目标版本：MlioNix `sync-engine`（C#/.NET 10 WPF，`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode\sync-engine`）。  
> 参考实现：MoreLogin 2.76.0.0（`F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\` 下 webpack 明文 chunk）。  
> 本文档已把 MoreLogin 的原始逻辑拆解成可执行需求，**无需再次逆向 MoreLogin**；如需核对原文，见第 9 节“证据与原文位置”。

---

## 0. 一句话任务

在 MlioNix 同步器的「窗口排列」菜单中新增与 MoreLogin 一致的 **显示器选择区**：

- **单选模式**：下拉为「全部显示器」+ 各显示器（内建/外接）；选「全部显示器」= 展开为所有屏。
- **多选模式**：多选标签下拉（`maxTagCount=1`，不允许清空到 0，不搜索），只列各显示器。
- 选中结果（显示器 id 数组）决定「平铺 / 堆叠 / 自定义排列」把窗口排到哪些屏幕上；「堆叠」只在**单屏**时可用；多屏时若各屏 `scaleFactor` 不一致弹出提示（不阻止）。
- 选择、模式要持久化（重启同步器后保留）；选择变化后立即按上次排列方式重排。
- 系统只有 1 块物理屏时整个「显示器」区域隐藏（与 MoreLogin 一致）。

---

## 1. MoreLogin 行为规格（必须逐条对齐）

### 1.1 UI 结构

```
「窗口排列」菜单（Popup）
 ├─ 排列方式：平铺 / 堆叠（仅单选且只选 1 块屏时显示）/ 自定义排列
 ├─ 窗口调整：统一大小
 └─ 显示器（仅当屏幕总数 > 1 时显示）
      ├─ 模式下拉：单选 | 多选
      └─ 显示器下拉（随模式切换）
```

- 屏幕文案：
  - `internal == true` → `内建显示器（宽x高）`
  - 否则 → `外接显示器（宽x高）`
  - 宽高取 `getAllScreen()` 返回的 `width` / `height`（逻辑分辨率，非 realWidth/realHeight）。
- **单选模式下拉**：
  - 第一项固定为 `全部显示器`（内部哨兵值 `-2`，常量 `sT`）；
  - 其后为每个显示器一项（value = 显示器 `id`）；
  - 下拉 `value` 显示规则：内部已选数组长度 > 1 时显示「全部显示器」，否则显示唯一 id；空则空。
- **多选模式下拉**：
  - AntD `Select mode="multiple"`；
  - `placeholder="选择显示器"`；`maxTagCount=1`（多个已选折叠显示）；`allowClear=false`；`showSearch=false`；
  - 选项只有各显示器（**没有「全部显示器」项**）；
  - 已选只有 1 个时隐藏删除图标（不允许删到 0 个）；
  - 下拉 open 状态受控（模式切换时自动关闭/展开）。
- 组件整体可 `disabled`（MlioNix 可在同步运行中禁用选择，或允许选择后立即重排——建议与 MoreLogin 一致：运行中也允许，选择后立即重排）。

### 1.2 内部状态模型

- `selectMode: "single" | "multiple"`，默认 `"single"`。
- `selectedScreenIds: string[]`（或 int[]，按 MlioNix 屏幕 id 类型）——**无论单选还是多选，内部始终是数组**。
- `screenList: DisplayInfo[]`，来自 `getAllScreen()`，字段至少包含：
  - `id`（唯一标识）、`width`、`height`（逻辑宽高）、`internal`（是否内建）、`current`（当前屏）、`scaleFactor`、`depthPerComponent`，以及工作区信息 `rectWorkAreaX/Y`、`rectWorkAreaRealWidth/Height`（MlioNix 用 `System.Windows.Forms.Screen` 或 Win32 `EnumDisplayMonitors/GetMonitorInfo` 获取等价字段即可）。

### 1.3 初始化 / 默认值 / 持久化

挂载时（打开同步器窗口或打开自定义排列对话框时）：

1. `screenList = getAllScreen()`。
2. 读取持久化：
   - `LAST_ARRAY_SCREEN_IDS`：上次选中的屏幕 id 数组；
   - `LAST_ARRAY_SCREEN_SELECT_MODE`：`"single"` | `"multiple"`。
3. 计算默认屏幕 `defaultScreen`：**所有外接屏（`!internal`）中的第一个；若无外接屏则内建屏中的第一个**（即按“外接优先”排序后的第一个）。
4. 若上次保存的 id 数组为空，或其中任一 id 在当前 `screenList` 中已不存在（显示器拔掉/变更），则重置为 `[defaultScreen.id]` 并写回 `LAST_ARRAY_SCREEN_IDS`。
5. `selectedScreenIds = saved ?? [defaultScreen.id]`；`selectMode = savedMode || "single"`。
6. 模式变更**立即持久化** `LAST_ARRAY_SCREEN_SELECT_MODE`（MoreLogin 在 `onModeChange` 里直接写 db）。
7. 选择变化持久化 `LAST_ARRAY_SCREEN_IDS`；注意 MoreLogin 主页面存数组、自定义排列对话框存 `JSON.stringify(数组)`，MlioNix 请统一存 JSON 数组字符串并在读取时兼容两种格式。

### 1.4 模式切换规则

切换模式时：

- 先 `onModeChange(newMode)` 并关闭下拉。
- **切到单选**：若当前选中数 > 1，则收敛为 `[selected[0] ?? screenList[0].id]`（保留第一个已选，否则第一块屏）。
- **切到多选**：若当前值是「全部显示器」哨兵（数组首项为 `-2` 或内部标记为 all），展开为所有屏幕 id 的数组。
- 单选模式选择某一项：`onScreenChange([value])`（始终上报数组）。
- 多选模式变更：`onScreenChange(newArray)` 并关闭下拉。

### 1.5 选择变化后的处理（核心）

`onScreenChange(raw)`：

1. 规范化 `n = Array.isArray(raw) ? raw : [raw]`。
2. 若 `n.length > 1` 或 `n[0] === -2`（全部显示器）：
   - 计算实际屏幕集合 `o`：若 `n[0] === -2` 则 `o = screenList`；否则 `o = screenList.filter(s => n.includes(s.id))`；
   - 检查 `o` 中所有屏幕的 `scaleFactor` 是否一致；**不一致时弹出提示**（非阻断）：
     - 标题：`提示`
     - 内容：`屏幕缩放比例不一致，部分操作无法同步，建议统一全部屏幕的缩放比例`
   - 将 `-2` 展开：`n = o.map(s => s.id)`。
3. 保存 `selectedScreenIds = n` 并持久化 `LAST_ARRAY_SCREEN_IDS`。
4. 把 id 数组转成屏幕索引数组（按 `screenList` 顺序 `findIndex(id)`）；**若任一为 -1（屏幕找不到），回退到鼠标所在屏幕**（`GetCursorPos` → `MonitorFromPoint` → 对应屏）。
5. **立即按上次排列方式重新排列**（MoreLogin `lastMethodLayout` 逻辑）：
   - 读取上次布局配置（方法/自定义参数）；若没有配置，或“所选屏数 > 1 且上次是堆叠”，则按 **平铺** 重排；
   - 否则按上次配置重排（其中 `screenIndexList` 替换为新的所选屏索引）。
6. 关闭「窗口排列」菜单。

### 1.6 排列动作如何使用所选显示器

| 菜单项 | 传给布局的参数 | 行为 |
|---|---|---|
| 平铺 | 选中屏 id 数组 | 解析为索引（含 -1→光标屏回退），`type=tile`，把窗口排到所选屏 |
| 堆叠 | 仅 `selected.length === 1` 时显示；传单个 id | `type=stack`，只支持单屏；多屏时不允许/自动退回平铺 |
| 自定义排列 | 打开自定义排列对话框 | 对话框内复用**同一个显示器选择组件**（同样仅当屏数 > 1 显示）；点「应用」时保存模式+id 数组，再按所选屏执行自定义布局 |
| 统一大小 | 不依赖选屏 | 以主控窗口客户区尺寸为基准统一所有窗口大小（按所在屏 scaleFactor 换算） |

### 1.7 多屏布局分配规则（MoreLogin 布局引擎）

- 多屏且非堆叠时：
  1. 确定主屏：`mainScreenIndex`（若有）→ 否则鼠标所在屏 → 否则第一块选中屏；
  2. 屏幕顺序：`[主屏, ...其余选中屏]`；
  3. 窗口顺序（已按排序规则排好）**按连续切片平均分给各屏**：`每屏 floor(N/屏数)`，余数依次多给前面的屏；
  4. 用各屏单屏布局算出的**最小单元尺寸/间距**作为统一窗口尺寸与间距；
  5. 每块屏内再按 `tile`（自动行列/4 窗 2×2 特例）、`custom`（每行窗口数）、`custom2`（每行窗口数 + 起始 X/Y + 宽高 + 间距 + 自适应/溢出开关）布局；
  6. 坐标：`screen.rectWorkAreaX/Y` 为基准，按 `scaleFactor`、`depthPerComponent` 换算物理像素后 `SetWindowPos`。
- 堆叠（stack）多屏直接抛错/不允许。
- 单屏布局：平铺按可用工作区扣边距（左右 15px、上下 10px）与间距（15/10px）、最小窗宽 500、最小窗高 200；窗口数=4 且空间足够时走 2×2。
- 上次布局配置缓存键包含成员/窗口数/各屏 `realWidth*realHeight`；MlioNix 可简化为“持久化上次布局类型 + 自定义参数”即可，但行为（换屏后仍按上次方式重排）要对齐。

---

## 2. MlioNix 现状（改造前必须了解）

| 位置 | 现状 |
|---|---|
| `sync-engine/Services/LayoutEngine.cs` | 纯静态布局引擎：`TileUniform`、`TileFullScreen`、`TileMasterDriven`、`TileCustomAdvanced`、`TileAvoidingRegion`、`CascadeStack`、`TileMasterLeftSlavesRight`、`UnifySizeToMaster` 等；**全部基于 `GetPrimaryWorkingArea()`（`Screen.PrimaryScreen.WorkingArea`）单屏**，没有多屏参数 |
| `sync-engine/Models/ProfileItem.cs` | `SyncConfig` 有 `AutoTileOnStart`（Uniform/FullScreen/Cascade/MasterLeft/Custom/AvoidRegion 等）、`CustomLayout*` 参数；**没有显示器选择相关字段** |
| `sync-engine/MainWindow.xaml.cs` | `ApplyPersistedLayoutMode()`（743 行）按 `AutoTileOnStart` 调布局；`ApplyUniformTile/ApplyCascadeStack/...` 为菜单动作；`OpenSettingsDialog` |
| `sync-engine/SidecarHost.cs` | `ApplyAutoTileMode()`（1475 行）在 `start` 时按 `AutoTileOnStart` 布局；`HandleLayoutCommandAsync` 等命令 |
| `sync-engine/FloatingBarWindow.xaml(.cs)` | 悬浮条「窗口排列」菜单：平铺-智能 / 平铺-满屏 / 堆叠 / 自定义排列 / 统一大小；尚无「显示器」区域 |
| `sync-engine/Native/Win32.cs` | 已有 `SetWindowPos` 等 P/Invoke；可用 `System.Windows.Forms.Screen.AllScreens`（项目已 `UseWindowsForms=true`）或自行加 `EnumDisplayMonitors/GetMonitorInfo` |

> 注意：MlioNix 当前是 WPF（不是 AntD/React），UI 用 WPF 控件实现即可；布局参数/持久化用 `SyncConfig`（`settings.json`，`%APPDATA%\MlioNixSync\settings.json`）+ `SidecarHost` 的配置合并/状态输出。

---

## 3. 实现任务清单

### 3.1 数据模型与屏幕枚举（新建 `DisplayInfo` + `DisplayService`）

- 新建 `Models/DisplayInfo.cs`（或放在 `Services/DisplayService.cs`）：
  ```csharp
  public sealed record DisplayInfo(
      string Id,              // 稳定唯一 id：如设备名 + 索引，或 Win32 DISPLAY_DEVICE.DeviceName（\\.\DISPLAY1）
      string DeviceName,
      int X, int Y,           // 物理工作区左上角
      int Width, int Height,  // 逻辑宽高（用于文案“宽x高”）
      int RealWidth, int RealHeight, // 物理像素
      double ScaleFactor,     // DPI 缩放（如 1.0 / 1.25 / 1.5）
      bool IsInternal,        // 是否内建屏
      bool IsPrimary,         // 是否主屏/当前屏
      int DepthPerComponent   // 可简化为 0
  );
  ```
- 新建 `DisplayService`：
  - `GetAllDisplays()`：枚举所有显示器（建议 Win32 `EnumDisplayMonitors` + `GetMonitorInfo` + `GetDpiForMonitor`；内建判断可参考 `MonitorFromWindow(GetDesktopWindow())`/`DISPLAY_DEVICE.DeviceString` 含 "Internal"/"eDP"/"Laptop" 等，或与 MlioNix 启动参数指纹屏对照；拿不到可靠内建标志时可全按外接处理并留 TODO）。
  - `GetCursorDisplayId()`：`GetCursorPos` → `MonitorFromPoint` → 对应 `DisplayInfo.Id`。
  - `GetDisplayById(id)` / `GetDisplayRect(display)`（物理像素工作区，供布局用）。
  - 保持稳定顺序：**外接屏在前、内建屏在后**（用于默认选择和下拉顺序；默认选第一块外接屏）。

### 3.2 `SyncConfig` 新字段（持久化到 settings.json）

```csharp
public string DisplaySelectMode { get; set; } = "single";      // "single" | "multiple"
public List<string> SelectedDisplayIds { get; set; } = new();   // 已选屏 id 数组
public string MainDisplayId { get; set; } = "";                // 可选：多屏主屏
```

- `DisplaySelectMode` 只允许 `single`/`multiple`，其他值回退 `single`。
- 读取时若 `SelectedDisplayIds` 为空或含已不存在的 id → 重置为 `[第一块外接屏 id]`（无外接则第一块内建屏）并写回。
- `SidecarHost` 配置合并（`MergePartialConfig` 附近）与状态快照（`BuildStateSnapshot`）要带上新字段，并兼容旧配置（缺省 = single + 默认外接屏）。
- `window-sync.ts` 的 `SyncConfig` 接口/默认值/校验/序列化同步加字段（保持 TS 与 C# 配置一致）。

### 3.3 显示器选择控件（WPF 自定义 `UserControl`，建议 `DisplaySelector.xaml(.cs)`）

- 结构：`[模式下拉：单选/多选] [显示器下拉]`，与 MoreLogin 的 `doubleSelectContainer` 一致。
- 单选下拉项：`全部显示器`（哨兵 `-2`）+ 各显示器（`内建显示器（WxH）` / `外接显示器（WxH）`）。
- 多选：多标签（折叠为 1 个 tag + `+N`），不可清空到 0，不可搜索，无「全部显示器」项。
- 控件暴露：
  ```csharp
  DisplaySelectMode Mode { get; set; }
  IReadOnlyList<string> SelectedDisplayIds { get; set; }
  IReadOnlyList<DisplayInfo> Displays { get; set; }
  event EventHandler? SelectionChanged;   // 内部已完成 -2 展开 / 多→单收敛 / 持久化由父层做
  ```
- 仅当 `Displays.Count > 1` 时由父菜单显示该控件（或控件自身 `Visibility` 绑定）。
- 复用：悬浮条「窗口排列」菜单 + 自定义排列对话框 +（可选）设置窗口。

### 3.4 菜单/对话框接入

1. `FloatingBarWindow.xaml` 的 `PopupLayout`（窗口排列）：
   - 在「窗口调整」下方新增 `显示器` 分组（仅多屏时可见），放入 `DisplaySelector`；
   - 「堆叠」按钮仅当 `SelectedDisplayIds.Count == 1` 时可见（或禁用）。
2. 自定义排列对话框（`MainWindow`/`FloatingBar` 现有自定义排列弹窗/`CustomLayoutDialog` 若已有则复用）：同样嵌入 `DisplaySelector`（仅多屏时显示）；点「应用」时先保存模式 + id 数组，再调用自定义布局。
3. 若 MlioNix 还有「设置」窗口：可在其中放同一控件，或只放在排列菜单（与 MoreLogin 一致：主要在排列菜单 + 自定义排列对话框）。
4. 所有排列动作（平铺/堆叠/自定义/统一大小/启动时自动平铺 `ApplyAutoTileMode`/`ApplyPersistedLayoutMode`）读取 `Config.SelectedDisplayIds` 与 `Config.DisplaySelectMode`。

### 3.5 选择变化处理（对齐 1.5）

- 新写 `LayoutCoordinator.OnDisplaySelectionChanged(rawIds, mode)`（放 `MainWindow` 或新 `Services/DisplayLayoutCoordinator.cs`）：
  - 规范化 + `-2` 展开 + `scaleFactor` 一致性检查（弹 `MessageBox`/现有通知机制，文案同 MoreLogin）；
  - 持久化到 `Config` 并 `SaveToDisk()`；
  - 调 `ApplyLastLayoutMethod()`：若上次布局不存在或（多屏 && 上次是堆叠）→ 平铺；否则按上次布局类型+自定义参数重排到新选屏。
- 需要记录“上次布局方法”：可在 `SyncConfig` 加 `LastLayoutMethod`（`tile/stack/custom/custom2`）+ 复用现有 `CustomLayout*` 参数；或直接以 `AutoTileOnStart` 为上次方法。建议新增显式字段，避免与启动自动平铺混淆。

### 3.6 布局引擎改造（`LayoutEngine.cs`）

- 新增重载/参数：所有布局方法接受 `IReadOnlyList<DisplayInfo> targetDisplays`（或 `screenIndexList` + `GetAllDisplays` 解析）。
  - 最小改造：新增 `DisplayLayoutEngine`（或 `LayoutEngine` 内新增方法组）：
    - `TileAcrossDisplays(profiles, config, displays, method, customOption...)`
    - 单屏路径复用现有 `TileUniform/TileMasterDriven/TileCustomAdvanced` 逻辑，但把 `GetPrimaryWorkingArea()` 换成传入 display 的物理工作区（注意：现有方法用逻辑/物理混合坐标，需按 `ScaleFactor` 统一到物理像素再 `SetWindowPos`）。
- 多屏分配（对齐 1.7）：
  - 主屏选择：`Config.MainDisplayId`（若有且在选中屏中）→ 否则鼠标所在屏（若在选中屏中）→ 否则 `SelectedDisplayIds[0]`；
  - 屏幕顺序 `[main, ...others]`；窗口按 `OrderForLayout` 排好后连续切片分屏；
  - 每屏独立计算格子/自定义位置，再偏移 `display.X/Y`；窗口尺寸取各屏单屏计算的最小宽高/间距（统一单元尺寸）；
  - `CascadeStack`（堆叠）：多屏时抛 `InvalidOperationException` 或返回错误；调用方在 UI 层已隐藏按钮，兜底自动转 `TileUniform`。
- `UnifySizeToMaster` 不依赖选屏，保持现状（按各窗口所在屏 scaleFactor 换算，若现有实现用主屏 DPI 需修正）。
- `ApplyAutoTileMode` / `ApplyPersistedLayoutMode`：调用新多屏布局入口（传入 `Config.SelectedDisplayIds` 解析出的 displays；`FullScreen/AvoidRegion/MasterLeft/Cascade` 等旧模式如何映射到多屏需明确：建议 `Uniform/Custom` 支持多屏；`FullScreen/MasterLeft/AvoidRegion/Cascade` 仅单屏或按“主屏”处理，多屏时退回 Uniform/或文档说明）。

### 3.7 默认值与初始化时机

- 同步器启动（`MainWindow` 加载）时枚举屏幕；若 `SelectedDisplayIds` 为空/失效 → 重置为 `[第一块外接屏]` 并保存。
- 悬浮条菜单每次打开时刷新 `Displays` 列表（热插拔显示器后能更新；若选中 id 消失，重置默认并提示/重排）。
- 单屏环境：不显示显示器选择区，行为与现在完全一致（回归重点）。

---

## 4. 验收标准（逐条可测）

| # | 场景 | 期望 |
|---|---|---|
| 1 | 单显示器环境打开「窗口排列」 | 不显示「显示器」区域，行为与改造前一致 |
| 2 | 双外接 + 1 内建屏首次打开 | 默认 `单选` + 选中第一块外接屏（文案 `外接显示器（WxH）`） |
| 3 | 单选下拉 | 第一项 `全部显示器`，其后每块屏一项（内建/外接文案正确，宽高为逻辑分辨率） |
| 4 | 单选选「全部显示器」 | 内部数组展开为全部屏 id；下拉显示「全部显示器」；窗口平铺到所有屏 |
| 5 | 多选模式 | 无「全部显示器」项；多标签折叠为 1 个 + 计数；只剩 1 个时不能删除到 0；不可搜索 |
| 6 | 多选 → 单选 | 若原选多块，自动收敛为第一个已选屏（或屏幕列表第一个）；触发重排 |
| 7 | 单选（全部）→ 多选 | 自动展开为全部屏 id 数组，不出现非法 -2 |
| 8 | 选多屏且 scaleFactor 不一致 | 弹出提示（标题/文案同 MoreLogin），但选择仍生效 |
| 9 | 选屏后 | 立即按上次排列方式重排到新屏；若上次是堆叠且选了多屏 → 自动退回平铺 |
| 10 | 选屏为多块时 | 「堆叠」菜单项隐藏（或禁用） |
| 11 | 持久化 | 重启同步器后模式与所选屏保留；保存的屏 id 不存在时自动回退默认外接屏 |
| 12 | 自定义排列对话框 | 多屏时同样显示显示器选择区，点「应用」后按所选屏执行自定义布局并保存模式/ids |
| 13 | 多屏平铺 | 窗口按连续切片平均分配到各屏，主屏优先；坐标/尺寸在每块屏物理工作区内正确（含不同 scaleFactor、负坐标副屏） |
| 14 | 旧配置迁移 | 旧 settings.json 无新字段 → 默认单选 + 第一块外接屏，不崩溃 |
| 15 | 回归 | 现有 `--selftest`、`--audit` Core-12、`dotnet build` 0 警告 0 错误；单屏布局与现有行为一致 |

---

## 5. 代码参考（MoreLogin 原始实现，供逐行核对）

### 5.1 显示器选择组件（模块 58444，`p__sync-page__main__index.eae0b73a.async.js` 开头）

```js
// 常量
g = { SINGLE:"single", MULTIPLE:"multiple" }
// 组件 props：selectMode, onModeChange, selectScreen, onScreenChange, screenList, disabled, onSingleScreenSelect
j = Array.isArray(i) ? i : [i];
x = e => onScreenChange([e]);                 // 单选：总是数组
Z = e => { onScreenChange(e); setOpen(false); } // 多选
// 模式下拉 onChange:
onModeChange(e); setOpen(false);
if (e === SINGLE) { if (j.length > 1) x(j[0] || screenList[0]?.id); }
else { if (j[0] === sT) Z(screenList.map(e => e.id)); }
// 单选下拉:
value = j.length > 1 ? sT : (j[0] || "");
onChange = x;
// options: 全部显示器(value=sT=-2) + 每屏(id, 文案 internal ? 内建显示器（WxH）: 外接显示器（WxH）)
// 多选下拉:
mode="multiple" placeholder="选择显示器" value=j onChange=Z maxTagCount=1 allowClear=false showSearch=false
open=内部状态; removeIcon = j.length===1 ? null : undefined;
options = screenList.map(e => ({label: 文案, value:e.id, title:文案}))
```

### 5.2 排列菜单（模块 7175，`7175.c4106c38.async.js`）

```js
// Z = screenList.length > 1 → 才显示「显示器」分组与控件
// 菜单项：平铺(tileLayout(T))、堆叠(仅 T.length===1，stackLayout(T[0]))、自定义排列(打开对话框)、统一大小(manualAdjustment)
// onModeChange: e => { setSelectMode(e); dbSet(LAST_ARRAY_SCREEN_SELECT_MODE, e); }

A = async t => {                                   // onScreenChange
  let n = Array.isArray(t) ? t : [t];
  if (n.length > 1 || n[0] === sT) {
    const o = n[0] === sT ? screenList : screenList.filter(e => n.includes(e.id));
    const same = o.every(e => e.scaleFactor === o[0].scaleFactor);
    if (!same) showNotification("提示", "屏幕缩放比例不一致，部分操作无法同步，建议统一全部屏幕的缩放比例");
    n = o.map(e => e.id);
  }
  setSelectScreen(n);
  const idx = await screenIdsToIndexes(n);         // 找不到 → -1
  lastMethodLayout(idx);                           // 立即按上次布局重排
  setArrayPopOpen(false);
}
```

### 5.3 显示器工具（模块 22607，`umi.js`）

```js
sT = -2
jy(ids) = ids.map(id => allScreens.findIndex(e => e.id === id))  // 找不到 -1
Vi(index) = index===undefined ? getCursorDisPlayId() : allScreens[index||0].id
qn(id) = allScreens.findIndex(e => e.id === id)
WZ(indexes) = indexes.map(i => allScreens[i].id)
kT(screenIndexList, mainScreenIndex):
  allScreens = getAllScreen();
  if (!list?.length) return allScreens.filter(e=>e.current).map(→ {id,width:rectWorkAreaRealWidth,height:rectWorkAreaRealHeight,scaleFactor,depthPerComponent,baseX:rectWorkAreaX,baseY:rectWorkAreaY,current});
  return list.map(i => { s=allScreens[i]; return {id:s.id,width:s.rectWorkAreaRealWidth,height:s.rectWorkAreaRealHeight,
           scaleFactor:s.scaleFactor,depthPerComponent:s.depthPerComponent,baseX:s.rectWorkAreaX,baseY:s.rectWorkAreaY,
           current:s.current, main:i===mainScreenIndex} })
```

### 5.4 布局引擎（模块 16988 + 82577，`umi.js`）

```js
// 入口
tileLayout(T, needTour, extra):        // T = 选中屏 id 数组
  idx = await jy(T); if (idx.includes(-1)) idx = await jy([getCursorDisPlayId()]);
  layout({ screenIndexList: idx, type: "tile", extra })
stackLayout(t):                         // t = 单个屏 id
  idx = await qn(t); if (idx===-1) idx = await qn(getCursorDisPlayId());
  layout({ screenIndexList:[idx], type:"stack", extra })
customLayout(T, option):                // T = id 数组
  idx = await jy(T); if (idx.includes(-1)) idx = await jy([getCursorDisPlayId()]);
  layout({ screenIndexList: idx, type:"custom", option, extra })
custom2Layout(T, option2):              // 同上，type:"custom2"
lastMethodLayout(idx, needTour, extra):
  cfg = await readCache();              // 上次布局配置（type/screenIndexList/mainScreenIndex/option）
  multi = idx?.length > 1;
  if (!cfg || (multi && cfg.type === "stack")) { ids = await WZ(idx||[]); tileLayout(ids, ...) }
  else { cfg.extra=extra; cfg.screenIndexList=idx; layout(cfg, ...) }

// layout(config):
  if (type === "stack" && displays.length > 1) throw "Stack layout is not supported with multiple displays";
  if (displays.length > 1) return distributeAcrossDisplays(...);  // f()
  else 单屏 pQ(windows, [display], config)

// 多屏分配 f(windows, displays, config):
  mainId = displays.find(d=>d.main)?.id ?? displays.find(d=>d.current)?.id ?? displays[0].id;
  order = [mainId, ...displays.filter(d=>d.id!==mainId).map(d=>d.id)];
  // 连续切片：base=floor(N/order.length), rem=N%order.length，前面的屏多分 1 个
  // 每屏按单屏 pQ 算尺寸；统一取所有屏里最小的 width/height/gapX/gapY 作为单元尺寸
  // 每个窗口：position = { baseX:d.baseX, baseY:d.baseY, x, y, width, height, scaleFactor:d.scaleFactor,
  //                       depthPerComponent:d.depthPerComponent, displayId:d.id, gapX, gapY }
// 单屏 pQ 要点：
  STACK: 仅单屏；窗口逐个水平偏移 STACK_GAP_X=80 叠放（负间距），宽度=可用宽-(N-1)*80，最小 500
  TILE: 可用工作区扣 MARGIN_X=15,MARGIN_Y=10；间距 GAP_X=15,GAP_Y=10；MIN_WIDTH=500,MIN_HEIGHT=200；
        4 窗且空间足够 → 2×2 特例；否则按列数/行数均分
  CUSTOM: 按 option.rowNum（每行窗口数）与 width/height 计算（空间不足时自动缩间距/尺寸）
  CUSTOM2: 按 option2（windowsPerRow/startX/startY/windowWidth/windowHeight/gapX/gapY/adaptive/overflow 标志）
// 最终 setWindowPos(hwnd, {x: baseX + x*scaleFactor - depth*computedComponentDepth,
//                           y: baseY + y*scaleFactor, width: width*scaleFactor + 2*depth*computedComponentDepth,
//                           height: height*scaleFactor + depth*computedComponentDepth})
```

### 5.5 自定义排列对话框（`4957.dd713820.async.js`）

- 复用同一组件：
  ```js
  <DisplaySelect selectMode={en} onModeChange={ln} selectScreen={tn} onScreenChange={rn} screenList={Ln} />
  // 仅 fn = Ln.length > 1 时渲染「显示器」行
  ```
- 初始化：`getAllScreen()` → 读 `LAST_ARRAY_SCREEN_IDS` / `LAST_ARRAY_SCREEN_SELECT_MODE` → 外接优先默认 → 无效重置。
- 「应用」时：
  ```js
  dbSet(LAST_ARRAY_SCREEN_SELECT_MODE, en);
  dbSet(LAST_ARRAY_SCREEN_IDS, JSON.stringify(tn));
  if (advanced) custom2Layout(l, {...}); else customLayout(l, {rowNum,...});
  // l 在多屏/全部时先做 scaleFactor 检查并展开 -2 → 全部屏 id
  ```

### 5.6 持久化键（模块 22289，`umi.js`）

```js
LAST_ARRAY_SCREEN_IDS            = "LAST_ARRAY_SCREEN_IDS"
LAST_ARRAY_SCREEN_SELECT_MODE    = "LAST_ARRAY_SCREEN_SELECT_MODE"
// 另有 LAST_SCREEN_NUMBER、LAST_ARRAY_SCREEN_IDS_LITTLEM 等小助手键，本需求不需要
```

---

## 6. 实现约束与注意点

1. **MlioNix 是 WPF/.NET**：不需要照搬 AntD；用 WPF `ComboBox`/自定义 `ToggleButton + Popup` 实现等价交互即可，但**文案、选项、默认值、模式切换规则、持久化、缩放提示、选后重排**必须一致。
2. **不要破坏现有单屏行为**：单屏环境下不显示显示器区域，所有布局调用保持原路径。
3. **坐标/DPI**：MlioNix 现有 `LayoutEngine` 用 `Screen.PrimaryScreen.WorkingArea` 与物理像素混用；多屏改造需明确统一到物理像素（Win32 `SetWindowPos` 用物理像素），逻辑宽高仅用于文案与 `ScaleFactor` 换算；负坐标副屏（主屏左侧/上方）必须正确。
4. **显示器 id 稳定性**：Win32 `DISPLAY_DEVICE.DeviceName`（`\\.\DISPLAY1`）通常稳定；不要用易变的数组下标做持久化 id（下标仅用于布局计算）。
5. **热插拔**：菜单打开时刷新屏列表；若已保存 id 消失则回退默认外接屏并保存；若当前屏数变 1，隐藏选择区。
6. **并发/线程**：WPF UI 操作在 Dispatcher；布局调用可在后台但 `SetWindowPos` 与 `Config.SaveToDisk` 注意线程安全（沿用现有 `MainWindow` 模式）。
7. **已有修复不要回退**：当前 `sync-engine` 已包含滚轮始终 CDP、批量输入 preferCdp 等修复（提交 `75b0ea6` 及之后），本次只加显示器选择/多屏布局，不动输入路径。
8. **不要提交 git**：工作区可能有其他并行改动，改动前先看 `git status`/`git diff`；完成后只报告改动文件与测试结果，除非用户明确要求否则不 commit/push。
9. **构建与验证**：
   ```powershell
   cd E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode\sync-engine
   dotnet build -c Release
   dotnet publish -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o <临时目录>
   # 自检
   <发布 exe> --selftest
   # 现有审计（单屏回归）
   <发布 exe> --audit round_display
   # 配置相关 TS 测试
   cd ..; bun test morelogin-win32-config.test.ts window-sync.test.ts
   ```
   建议新增 `AuditTestRunner` 用例（或独立 harness）：枚举 ≥2 屏时默认外接屏、单选/多选切换、全部显示器展开、scaleFactor 提示、堆叠仅单屏、选屏后重排、持久化重启。无多屏环境可用 `LayoutEngine` 纯函数单元测试覆盖多屏分配算法（构造假 DisplayInfo）。

---

## 7. 交付物清单

- [ ] `Models/DisplayInfo.cs` + `Services/DisplayService.cs`（枚举、id↔index、光标屏、工作区/DPI）
- [ ] `DisplaySelector.xaml(.cs)`（单选/多选控件，文案/规则对齐）
- [ ] `SyncConfig` 新字段（`DisplaySelectMode` / `SelectedDisplayIds` / 可选 `MainDisplayId` / `LastLayoutMethod`）+ `SidecarHost` 配置合并与状态输出 + `window-sync.ts` 类型/默认值/校验
- [ ] `LayoutEngine` 多屏布局（或新 `DisplayLayoutEngine`）+ 堆叠多屏保护
- [ ] `FloatingBarWindow`「窗口排列」菜单接入显示器区（仅多屏显示）、堆叠按钮按选中屏数显隐
- [ ] 自定义排列对话框接入同一控件
- [ ] 选择变化 → 缩放提示 → 持久化 → `ApplyLastLayoutMethod` 立即重排
- [ ] 启动/菜单刷新时屏列表刷新与无效 id 回退
- [ ] 自检/审计/TS 测试通过；更新 `docs/` 说明（可选）

---

## 8. 明确不做的事

- 不逆向/不修改 MoreLogin 本体；只参考其渲染端逻辑。
- 不改 MlioNix 的输入同步（滚轮/批量输入/粘贴）逻辑。
- 不引入 AntD/React 依赖；不要求像素级复刻 MoreLogin 样式，只要求功能与交互规则一致。
- 不支持“多屏 + 堆叠”（与 MoreLogin 一致直接不允许）。

---

## 9. 证据与原文位置（核对用）

| 内容 | 位置 |
|---|---|
| 显示器选择组件（模式/单选/多选） | `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\p__sync-page__main__index.eae0b73a.async.js` 开头模块 `58444` |
| 主页面状态/默认值/缓存键 `$t()` | 同上，偏移约 8600–11300（`Te/He/Ye/ke/_e`、`$t`） |
| 排列菜单与 `onScreenChange` | `...\7175.c4106c38.async.js` 模块 `7175` |
| 自定义排列对话框 | `...\4957.dd713820.async.js` 模块 `81479`（约偏移 11350–13000） |
| 显示器工具（sT/jy/qn/kT/WZ/ah/lt/lastMethodLayout 缓存） | `...\umi.js` 模块 `22607` |
| 布局引擎（lastMethodLayout/layout/tileLayout/stackLayout/customLayout/custom2Layout/manualAdjustment） | `...\umi.js` 模块 `16988` |
| 布局计算（pQ/f/h/p、多屏分配、2×2、CUSTOM/CUSTOM2） | `...\umi.js` 模块 `82577` |
| 缓存键（`LAST_ARRAY_SCREEN_IDS`/`LAST_ARRAY_SCREEN_SELECT_MODE`） | `...\umi.js` 模块 `22289` |
| 布局类型枚举（STACK/TILE/CUSTOM/CUSTOM2） | `...\umi.js` 模块 `97197` |
| 持久化读取/写入 `db.getItem/db.setItem` | `...\umi.js` 模块 `32737` |
| 主进程（`getAllScreen`/`ARRANGE_WINDOWS`/`setWindowPos` 字段） | `resources\app.asar` 内 `packages/main/dist/index.jsc`（V8 字节码，仅字段名可读）；预加载桥 `packages/preload/dist/index.cjs` |
| REA 证据 | `inspect-artifact` 摘要 `ev_85bdcbde414a7e024ebdc781e8d274e37b1ae6aaad3024867421ce1402e713c7`，父 `ev_22026c74872fd5cc89f1a726ba50264185daef974f5fee42ac7d1d40c8c0c61b`；完整 bundle `C:\Users\ZhiHao\.cache\rea\evidence\be968367e2b5398998983320ce01ddb665e52ea8f1b54cac3b7e4486c0e9cb89.json` |

> 注：MoreLogin 2.76.0.0 的渲染代码是 webpack 压缩后的明文（变量名为单字母）；上文第 5 节代码为**语义等价整理**，变量名与原文一一对应（`sT=-2`、`jy`=id→index、`WZ`=index→id、`kT`=构造带 main 标志的 displays、`pQ`=单屏/多屏布局计算、`lastMethodLayout`=按上次方式重排）。主进程为字节码，无法给出源码级细节；屏幕枚举字段以渲染端消费的字段为准。
