# MoreLogin 同步器「批量输入 → 不同文本」实现分析

> 目标：MoreLogin 2.76.0.0 桌面版（`F:\MoreLoginPlus\2.76.0.0`）  
> 范围：仅「不同文本」；不含相同文本 / 随机数字  
> 证据：REA `analyze-javascript-application` 对 `umi.js` 的分析 `ev_70717a070677744ee29ecf387a7fa99791931b3605f480ff8daf415b69c432d5`（覆盖 `partial`：webpack 大包语义图不完整，但函数体原文完整，以下常量/公式均逐行对照原文）

## 1. 涉及模块（均在 `resources\assets\home\resource\umi.js`）

| 偏移 | 模块 | 作用 |
|---|---|---|
| 8,025,968 | 30566 | 批量输入对话框主组件：状态、默认值、校验、底部选项、输入按钮 |
| 8,007,085 | 19442 | 「不同文本」表格组件：表头列、单元格编辑/粘贴、列菜单、linkList、连续输入、清空/填充 |
| 8,034,366 | 5398 | `useBatchInput` Hook：持久化、`handleEnvSyncInput` 提交、按 Enter 分隔符分组调度、`differentInput` API 调用 |
| 950,130 | 5094 | 「填充文本」随机字符串弹窗 |
| ≈584,418 | API 桥 | `differentInput: e => O("/v1/sdk/sync/input_list", e)` |

> 旧版/移动端变体在 `21.9ed7298c.async.js`（字段名 `name/input`、无分隔符转换）；桌面截图对应 `umi.js` 30566 版（含第三个复选框「指定粘贴内容中的分隔符进行转换」）。

## 2. 状态模型与默认值

```js
INPUT_TYPE = { RANDOM_NUMBER:"1", DIFFERENT_TEXT:"2", SAME_TEXT:"3" }

defaultSyncInputData = {
  type: "2",                       // DIFFERENT_TEXT
  text: "", nums: [.001, .003],    // 其他页签用
  differentDatas: [],              // 每行：{ envName, defaultId, input_xxx: "..." }
  linkList: [],                    // 列间连接符：[{ value:"%_ML_TAB_%"|"%_ML_ENTER_%", enterDelay:5 }]
  needClean: true,                 // 覆盖输入框原有内容（默认勾选）
  delayInput: true,                // 输入延迟（默认勾选）
  autoSplit: false,                // 指定粘贴内容中的分隔符进行转换
  splitSeparator: "tab",           // tab | space | comma | semicolon
  splitType: "Tab",                // Tab | Enter
  splitGroupCount: 1               // 1~5
}
```

- **行数据 `differentDatas`**：每个被选中环境一行；动态列以 `input_<时间戳>` 命名，列数不固定。
- **连接符 `linkList`**：长度恒为「输入列数 − 1」，默认全为 `{value:"%_ML_TAB_%", enterDelay:5}`。
  ```js
  ML_ENTER = "%_ML_ENTER_%"   // 回车
  ML_TAB   = "%_ML_TAB_%"     // Tab（默认）
  ```
- **列数上限**：`Le = 25`，添加条件 `Ve.length < Le - 1` → 最多 24 个输入列。

## 3. 初始化与持久化（模块 30566 / 5398）

- 环境列表：订阅 store `qe`（全部容器）与 `Nx`（已选 hwnd）；取交集并按选中顺序排序，得到参与输入的环境集合。
- 加载 `getDbValues(containers)`：
  ```js
  key   = `${h.Wb}_${memberId}`            // localStorage
  saved = JSON.parse(localStorage.getItem(key))
  // 保存的 differentDatas 按索引合并到当前环境：
  //   { envName: 当前环境名, defaultId: 当前 id, ...保存的该行 }
  //   若无保存行 → 按第一行的 input_ 列名补空串
  // 缺省回填 needClean:true, delayInput:true, autoSplit:false,
  //   splitSeparator:"tab", splitType:"Tab", splitGroupCount:1
  ```
- 保存：状态变化后 **500ms 防抖** 写回 localStorage。
- 校验（决定「输入」按钮是否禁用）：
  ```js
  // DIFFERENT_TEXT：differentDatas 的 envName 去重集合 与 当前容器 envName 集合 比较
  // 数量不一致或存在未知 envName → disabled = true
  ```

## 4. 表格 UI 与交互（模块 19442）

### 4.1 表头列

- 第 1 列固定 `环境名`（`dataIndex:"envName"`, width 100, fixed left）。
- 后续每列由 `input_*` 键生成：标题 `文本{inputIndex}`（第 1 输入列“文本”，第 2 列“文本1”…）。
- 每个输入列表头右侧：
  - `⋯` 菜单：**清空该列** / **删除该列**（仅输入列数 > 1）/ **填充文本**；
  - 连接符图标（Tab 或 Enter）：位于第 n 与 n+1 输入列之间（`n < 输入列数`），点击选择 Tab / Enter，并显示「回车后等待 N s」输入框（`min 1, max 300, precision 2`，默认 5，失焦为空回 5）。

### 4.2 单元格编辑

- 环境名单元格：显示环境名，悬停出现「清空该行」图标（清空该行所有 `input_*`）。
- 输入列单元格：可编辑文本框；`onBlur` 保存；支持从表格粘贴。
- 键盘：Enter → 下一行同列；Tab → 同列下一列；目标值为连接符标记（`%_ML_ENTER_%`、`%_ML_TAB_%`）时不跳转。

### 4.3 列菜单动作

```js
clearCol : 该列所有行置 ""                                  // 清空该列
delCol   : 删除该列 input_ 字段 + 删除对应 linkList 项       // 删除该列
           // 删最后一列时，删的是它前面的连接符（n===last ? n-1 : n）
randomStr: 打开 5094 随机字符串弹窗，填充该列所有行，提示“填充成功” // 填充文本
```

### 4.4 右侧操作栏

- **连续输入**（+）：新增一列 `input_<时间戳>`，所有行该列为空（`Ke()`）。
- **清空全部**（⊖）：清空所有行的所有 `input_*`。
- **最大化/最小化**：切换对话框放大状态。

### 4.5 粘贴解析（`onPaste`）

粘贴内容含换行或分隔符时阻止默认粘贴，自行解析：

1. 分隔符判定：
   ```js
   autoSplit=false → delimiter="\t"，检测 /\t/
   autoSplit=true  → tab:"\t" / space:"\s" / comma:"," / semicolon:";"
   ```
2. papaparse `parse(text, {delimiter, newline:""})` 得二维数组 `data`；末尾空行（末尾换行造成）弹出。
3. `autoSplit && splitGroupCount > 1`：每行按 `splitGroupCount` 个单元格一组，组间插入空字符串列（1 列值映射到多个输入框）。
4. 从当前编辑单元格（列索引、行索引）向下/向右填充：
   - 只填当前及右侧列（`slice(0, maxCols - currentCol)`）；
   - 超出已有列数时新建 `input_<时间戳>` 列；
   - 现有列右侧旧值保留/覆盖：只写 `p + newCols` 范围；
   - 粘贴行数超过当前行 → 忽略多余行；不足则只填已有行。
5. 若 `autoSplit`：为新列批量设置连接符 —— `splitType === "Enter" ? Enter : Tab`（`linkList` 填充 `Te` 或 `Pe`）。

## 5. 提交逻辑（模块 30566 → 5398）

点击「输入」→ `Le()`：

```js
if (isPaused) { sid = await getState(JH); await sdk.resume({sid}); setState(h$, false); }
handleEnvSyncInput({ data: oe, activeKey: "2" });   // → 5398 的 D()
```

`handleEnvSyncInput` 的 DIFFERENT_TEXT 分支：

```js
setState(mk, B0.DIFF_TEXT_ORDER)   // 记录当前输入类型
k(data)                            // 进入不同文本专用调度
```

### 5.1 按 Enter 分隔符分组（`k`）

```js
hwnds      = await getState(hT)          // 参与同步的窗口句柄
containers = await getState(Nx)          // 容器列表
diffDatas  = data.differentDatas
linkList   = data.linkList

inputKeys  = Object.keys(diffDatas[0]).filter(k => k.includes("input"))
enterSeps  = linkList.filter(x => x.value === ML_ENTER)      // f
enterPos   = enterSeps.map(x => 其索引+1)                      // h
groups     = splitAt(inputKeys, enterPos)                    // c()
```

`c(e,t)`：`t.push(e.length)`，按切点 `t[i]` 把键数组切成多段。  
即：**Enter 连接符把列切成多个阶段**；默认全是 Tab 时只有 1 组（全部列一次发送）。

```js
groups.forEach((keys, n) => {
  delay = (enterSeps[n-1]?.enterDelay || 0) * 1000;   // 第 1 组无延迟；后续组按前一个 Enter 的等待秒数
  setTimeout(() => w({
     ids: hwnds, data, keys,
     differentDatas: diffDatas,
     addLastEnter: n !== groups.length - 1,            // 非最后一组末尾追加 "\n"
     notAutoClick: n !== 0,                            // 非第一组 main_win_not_click=true
     containers
  }), delay);
});
```

- 第一组立即执行；完成后（`handleInputDone` → `S()`）再执行下一组，形成**串行**的“输入 → 回车 → 等待 → 下一组输入”。
- 最后组 `addLastEnter=false`，不额外追加换行。

### 5.2 组装 `text_list` 并调用 API（`w`）

```js
settings = await getDbValues(h.It)                       // 设置
interval = data.delayInput ? toMs(settings.delay_range_before_input) : [0,0]
           // toMs: 每个值 Math.floor(1000 * 秒)；先保证 min<=max
sid      = await getState(JH) || ""

textList = ids.map(hwnd => {
   c   = containers.find(c => c.hwnd === hwnd)
   env = c?.envName || ""
   d   = differentDatas.find(x => x.envName === env)
   arr = keys.map(k => d?.[k])                         // 本组各列值
   if (addLastEnter) arr[arr.length-1] += "\n"         // 本组最后一个值追加换行 → 触发 Enter
   return arr
})

sdk.differentInput({
   sid,
   text_list: textList,                                // 每窗口一个字符串数组（本组各列）
   hwnds: ids.map(Number),
   input_interval: interval,                           // [minMs, maxMs]
   clear_before_input: !!data.needClean,               // “覆盖输入框原有内容”
   main_win_not_click: notAutoClick                    // 非第一组不点击主控窗口
})
```

API：`POST /v1/sdk/sync/input_list`。

- **Tab 连接**（默认）：不切组，整行所有列一次放入 `text_list`，由 SDK 在从控依次输入并在列间按 Tab 切换。
- **Enter 连接**：切组 + 延时 + 组末追加 `\n`，实现“填完一阶段按回车进入下一阶段/下一个输入框”。
- **输入延迟**：勾选时 `input_interval` 为设置中的 `delay_range_before_input`（秒→毫秒）；不勾选 `[0,0]`。
- **覆盖输入框原有内容**：`clear_before_input = needClean`（默认 true）。
- **失败**：`Promise.allSettled` 收集拒绝，仅 `console.error` 记录；完成后重置 store 标志。

## 6. 流程总结

1. 表格：每环境一行、动态 `input_*` 多列；默认列间 Tab，可改 Enter 并设“回车后等待”秒数；支持从 Excel/TSV 粘贴、自动分隔符转换（Tab/空格/逗号/分号 → 拆列，可选每 N 列一组，新列连接符按 Tab/Enter 设置）。
2. 校验通过后点「输入」：取选中窗口 → 按 Enter 连接符把输入列切成若干组 → 每组组装 `text_list`（每窗口本组各列值，非末组末尾加 `\n`）→ 按 `enterDelay` 秒数串行调用 `/v1/sdk/sync/input_list`。
3. 参数：`input_interval` 来自「输入延迟」+ 设置中的随机延迟区间；`clear_before_input` 来自「覆盖输入框原有内容」；首组 `main_win_not_click=false`，后续组 `true`。
4. 状态与表格内容按 memberId 存 localStorage（500ms 防抖），重启后按环境名合并恢复。
