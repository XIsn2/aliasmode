# MoreLogin 同步器「平铺」排列逻辑分析

> 目标：MoreLogin 2.76.0.0（`F:\MoreLoginPlus\2.75.0.0` 目录为空，实际安装/运行的是 2.76.0.0）  
> 方法：REA `analyze-javascript-application` 静态分析 + 渲染端 webpack 明文模块逐行核对  
> 范围：仅「平铺（tile）」；不含堆叠/自定义排列

## 1. 涉及文件

| 文件 | 模块 | 作用 |
|---|---|---|
| `resources\assets\home\resource\umi.js` | 16988 | `tileLayout()` / `layout()`：入口、屏 id↔索引、主屏、调度 |
| 同上 | 82577 | `pQ()`、`f()`、`h()`、`p()`：单屏/多屏平铺的尺寸、行列、坐标计算 |
| 同上 | 22607 | `jy/qn/Vi/WZ/kT`：显示器 id/索引转换、光标屏回退、屏信息映射 |
| `7175.c4106c38.async.js` | 7175 | 「窗口排列」菜单：平铺按钮入口 |
| `p__sync-page__main__index.eae0b73a.async.js` | 58444 | 单选/多选显示器组件（产出选中屏 id 数组） |

SHA-256（umi.js）：`5039AC437A1ED70DECA9464B4C2A1FAC881DB769BC532CF00DF291B0FA63D912`

## 2. 调用链

```
[窗口排列] 菜单「平铺」onClick(t) → tileLayout(T)
  T = 选中的显示器 id 数组（由模块 58444 单选/多选组件产出）
        │
        ▼
tileLayout(T, needTour, extra)                       [模块 16988]
  ├─ T 为空 → 读 LAST_ARRAY_SCREEN_IDS
  ├─ jy(T)：id 数组 → getAllScreen() 下标数组
  ├─ 含 -1 → 取鼠标所在屏 getCursorDisPlayId() → jy([cursorId])   // 整体回退
  └─ layout({ screenIndexList, type: "tile", extra })
        │
        ▼
layout(config)                                       [模块 16988]
  ├─ 单屏：取屏信息 → pQ(windows, [display], config)
  ├─ 多屏：mainScreenIndex 未定 → 鼠标所在屏下标
  │        kT(indexes, mainScreenIndex) → displays（带 main 标记）
  │        pQ(windows, displays, config) → f() 分屏 + 每屏成格
  └─ 结果逐窗（逆序）→ win32Service.setWindowPos(hwnd, position)
```

## 3. 菜单入口（模块 7175）

```js
B = [{
  tooltip: k.autoArrange ? "平铺窗口 " + k.autoArrange : "",
  label: "平铺", key: "tile",
  onClick: t => { track(...); tileLayout(t); }
}].concat( 1 === T.length ? [堆叠项] : [] )
```

- 「平铺」始终显示；`T` 为选中屏 id 数组。
- 点击后关闭菜单再 `tileLayout(T)`。
- 「堆叠」仅 `T.length === 1` 时出现，与平铺互不影响。

## 4. `tileLayout`（模块 16988）

```js
tileLayout = async (T, needTour, extra) => {
  let ids = T;
  if (!ids) ids = await dbGet(extra?.lastArrayScreenIdsKey || "LAST_ARRAY_SCREEN_IDS");
  let idx = await jy(ids);                 // id → getAllScreen() 下标；找不到 = -1
  if (idx.includes(-1)) {
    const cursorId = await win32Service.getCursorDisPlayId();
    idx = await jy([cursorId]);            // 任一失效 → 整体退回鼠标所在屏
  }
  await layout({ screenIndexList: idx, type: "tile", extra }, needTour);
}
```

## 5. `layout()` 主流程（模块 16988）

```js
layout = async (config, needTour) => {
  const { screenIndexList: c, type, extra: g } = config;
  // 取主控窗口 R 与全部运行窗口 L（略）

  if (c 为空) {
    const cursorId = await win32Service.getCursorDisPlayId();
    config.screenIndexList = [await qn(cursorId)];
    // → 单屏分支
  } else if (!STACK && c.length > 1) {
    if (config.mainScreenIndex === undefined) {
      const cursorId = await win32Service.getCursorDisPlayId();
      config.mainScreenIndex = await qn(cursorId);   // 多屏主屏默认 = 鼠标所在屏
    }
    const mainId = await Vi(config.mainScreenIndex || 0);
    const ids    = await WZ(c);                      // 下标 → id
    dbSet("LAST_ARRAY_SCREEN_IDS", JSON.stringify(ids));
    const displays = await kT(c, config.mainScreenIndex);
    await apply({ mainScreenId: mainId, displays });
  } else {
    const id = await Vi(c[0]);
    dbSet("LAST_ARRAY_SCREEN_IDS", JSON.stringify([id]));
    const displays = await bd([id], config.mainScreenIndex);
    await apply({ mainScreenId: id, displays });
  }
}
```

`kT()` 映射 `getAllScreen()` 到布局字段：

```js
kT(indexes, mainScreenIndex) = indexes.map(i => {
  const s = allScreens[i];
  return {
    id: s.id,
    width:  s.rectWorkAreaRealWidth,    // 物理工作区宽
    height: s.rectWorkAreaRealHeight,   // 物理工作区高
    scaleFactor: s.scaleFactor,
    depthPerComponent: s.depthPerComponent,
    baseX: s.rectWorkAreaX,             // 工作区原点（物理像素，可为负）
    baseY: s.rectWorkAreaY,
    current: s.current,
    main: i === mainScreenIndex
  };
})
```

最终坐标换算（每个窗口）：

```js
x = baseX + x * scaleFactor - depth * computedComponentDepth
y = baseY + y * scaleFactor
width  = width  * scaleFactor + 2 * depth * computedComponentDepth
height = height * scaleFactor + depth * computedComponentDepth
// computedComponentDepth = depthPerComponent * scaleFactor（补偿 Chromium 窗口阴影边框）
```

## 6. 平铺算法 `pQ()`（模块 82577）

### 6.1 常量

```js
MARGIN_X = 15, MARGIN_Y = 10,               // 屏幕左右/上下边距
GAP_X = 15, GAP_Y = 10,                     // 窗口间距
MIN_WIDTH = 500, MIN_HEIGHT = mac ? 375 : 200,
ABSOLUTE_MIN_WIDTH = 50, ABSOLUTE_MIN_HEIGHT = 50,
GRID_2X2_THRESHOLD = 4,                     // 4 窗 2×2 特例
TWO_ROW_BALANCE_THRESHOLD = 2,
STACK_GAP_X = 80                            // 堆叠用，平铺无关
```

### 6.2 单屏 TILE：`p(windows, display, availW, availH, MIN_W, MIN_H)`

```js
availW = display.width  - 2 * MARGIN_X;     // 物理像素
availH = display.height - 2 * MARGIN_Y;

a = windows.length; A = GAP_X; s = GAP_Y;

// ① 4 窗且空间足够 → 固定 2×2
if (availW > 2*MIN_W + A && availH > 2*MIN_H + s && a === 4) {
    win_w = max(MIN_W, floor((availW - A) / 2));
    win_h = max(MIN_H, floor((availH - s) / 2));
    return { win_width: win_w, win_height: win_h, gapX: A, gapY: s, colNum: 2 };
    // 位置：x = MARGIN_X + (idx%2)*(win_w+A)
    //       y = MARGIN_Y + floor(idx/2)*(win_h+s)
}

// ② 单行能放下（按最小窗宽排一行也不超宽）→ 一行铺满
if ((MIN_W + A) * a - A < availW) {
    return {
        win_width:  max(MIN_W, floor((availW - A*(a-1)) / a)),  // 平分宽度
        win_height: availH,                                    // 高度占满
        gapX: A, gapY: s, colNum: a
    };
}

// ③ 一般情况
cols = floor((availW + A) / (MIN_W + A));   // 按最小窗宽求最大列数
rows = ceil(a / cols);
// 两行均衡：正好 2 行且余量够 → 列数改为 ceil(a/2)
if (rows === 2 && 2*cols - a >= TWO_ROW_BALANCE_THRESHOLD) cols = ceil(a / 2);

win_w = max(MIN_W, floor((availW - A*(cols-1)) / cols));
win_h = max(MIN_H, floor((availH - s*(rows-1)) / rows));
gapX  = A;
gapY  = floor((availH - win_h*rows) / (rows - 1));  // ★ 纵向余量均摊到行间距，末行贴底
colNum = cols;
```

最终定位（单屏/多屏共用）：

```js
unitWidth  = max(win_w, MIN_W);
unitHeight = max(win_h, MIN_H);
for i in windows:
  row = floor(i / colNum); col = i % colNum;
  x = (startX ?? MARGIN_X) + col * (unitWidth  + gapX);
  y = (startY ?? MARGIN_Y) + row * (unitHeight + gapY);
  position = { baseX, baseY, x, y, width: unitWidth, height: unitHeight,
               scaleFactor, depthPerComponent, displayId, gapX, gapY }
```

### 6.3 多屏：`f(windows, displays, config)`

```js
mainId = displays.find(d=>d.main)?.id
      ?? displays.find(d=>d.current)?.id
      ?? displays[0].id;
order = [mainId, ...displays.filter(d=>d.id!==mainId).map(d=>d.id)];

// 连续切片分配：base = floor(N / 屏数), rem = N % 屏数；前面的屏（主屏优先）各多 1 个
for i, screenId in order:
   count = base + (i < rem ? 1 : 0);
   map[screenId] = windows.slice(offset, offset + count);
   offset += count;

// 统一单元尺寸：每块有窗口的屏单独用「该屏 + 全部窗口」算一次单屏 pQ，
// 取所有屏里最小的 width / height / gapX / gapY 作为全局单元尺寸
unit = { width: min(...), height: min(...), gapX: min(...), gapY: min(...) };

for each screenId in map:
   w = unit.width; h = unit.height; gapX = unit.gapX; gapY = unit.gapY;
   cols = floor((screen.width - MARGIN_X - MARGIN_X + gapX) / (w + gapX));
   rows = ceil(windowsOnScreen.length / cols);
   for j in windowsOnScreen:
      row = floor(j / cols); col = j % cols;
      x = MARGIN_X + col * (w + gapX);
      y = MARGIN_Y + row * (h + gapY);
      position = { baseX: screen.baseX, baseY: screen.baseY, x, y,
                   width: w, height: h, scaleFactor: screen.scaleFactor,
                   depthPerComponent: screen.depthPerComponent,
                   displayId: screen.id, gapX, gapY };
```

要点：

- 多屏时**每屏独立成格**，不是把整个桌面当一张画布。
- 窗口按「主屏优先」顺序连续切块分屏，余数分给前面的屏；各屏窗口数可不同。
- 所有屏共用同一套最小单元尺寸/间距；每屏按自身工作区宽度重新算列数。
- 主屏默认取**鼠标所在屏**（`layout()` 中 `mainScreenIndex` 未指定时）。

## 7. 相关行为

| 行为 | 说明 |
|---|---|
| 选屏后重排 | 改变所选屏时 `onScreenChange` → `lastMethodLayout(索引)`；上次为平铺则立即按新屏重排；上次为堆叠且多屏则退回平铺 |
| 持久化 | 布局时写 `LAST_ARRAY_SCREEN_IDS`；下次默认读回；id 失效整体回退鼠标屏 |
| 堆叠 | 仅单选 1 块屏可用；多屏 `layout()` 直接报错不支持 |
| 返回结构 | 每项 `{ hwnd, windowsStack, position: { baseX, baseY, x, y, width, height, gapX, gapY, scaleFactor, depthPerComponent, displayId } }` |
| 堆叠收尾 | `windowsStack` 为真时 `showWindow` 所有窗口；平铺不涉及 |

## 8. 与 MlioNix 现状对照（仅参考，本次未改代码）

| 点 | MoreLogin 平铺 | MlioNix `LayoutEngine.TileUniform` 现状 |
|---|---|---|
| 屏幕 | 多屏，每屏独立成格 | 仅 `Screen.PrimaryScreen.WorkingArea` |
| 边距/间距 | 固定 MARGIN 15/10、GAP 15/10 | `gapPx` 可配置，默认 0 |
| 最小窗 | MIN 500×200 | 自算（`ComputeBestGrid`） |
| 4 窗特例 | 条件满足固定 2×2 | 无专门特例 |
| 单行铺满 | 一行平分宽度、占满高度 | 需核对 `ComputeBestGrid` |
| 两行均衡 | `cols = ceil(N/2)`，条件 `2*cols-N>=2` | 无 |
| 纵向间距 | 余量均摊进 `gapY`，末行贴底 | 固定 `gapYPx` |
| 多屏分配 | 主屏优先连续切片；统一取各屏最小单元尺寸 | 不支持 |
| 主屏 | 鼠标所在屏（多屏且未指定） | 主屏概念仅用于 Master 窗口 |

## 9. 证据与限制

| 项 | 值 |
|---|---|
| REA 命令 | `npx -y rea-agents@7.1.0 analyze-javascript-application <dir> --detail summary --evidence_output … --max-heap-mb 4096 --max-semantic-nodes 500000 --analysis-timeout-ms 300000` |
| REA 证据（umi.js 单文件） | `ev_70717a070677744ee29ecf387a7fa99791931b3605f480ff8daf415b69c432d5` |
| REA 证据（4 文件目录） | `ev_6e08a34e07da4ae66c2057fe4ca943af7d39ac07081f1f13272cbfa1f7627d17`（首次 1 GB 堆下 umi.js 超限，记录 `partial`；随后单独 4 GB 堆重跑 umi.js 完成解析） |
| 覆盖限制 | webpack 巨型 bundle 语义图覆盖为 `partial`（REA 未执行 bundle）；模块函数体原文完整，本报告公式逐行对照原文（16988 / 82577 / 7175） |
| 未覆盖 | 主进程 `.jsc` 为 V8 字节码，无法给源码级 `getAllScreen`/`setWindowPos`；仅能从渲染端消费字段确认契约（`rectWorkAreaRealWidth/Height/X/Y、scaleFactor、depthPerComponent、current、internal`） |
| 原文偏移 | `umi.js`：模块 `16988` ≈ 7,993,029；`82577` ≈ 8,156,090；`22607` ≈ 8,164,130 |
