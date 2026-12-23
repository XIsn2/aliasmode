# MlioNix 前端「四项细节标准」优化清单

> 依据：当前源码（`web/styles.css`、`web/app.tsx`、`web/theme.ts`、`web/index.html`、各页 CSS）静态审查，2026-12-23。  
> 说明：未做逐像素截图对比（桌面截图权限本轮超时），行号基于当前工作区源码，改前请以实际文件为准。

## 标准 1：数字用等宽对齐（tabular-nums）

**已达标**：环境编号列 `td.col-no .no-text`（styles.css:2288-2290）、代理列 `.proxy-cell`/`.morelogin-proxy-host`（2572、2072）、分页/状态栏/2FA/金额等共 27 处 `tabular-nums`。

| # | 优化点 | 位置 | 现状 | 建议改动 | 验收 |
|---|---|---|---|---|---|
| 1.1 | 新建环境表单的端口输入框 | `web/app.tsx:8781`（`.fld.port input`，placeholder 8080） | 仅 `width: 92px`（styles.css:2933），无等宽、无右对齐 | 新增专用类如 `.fld.port-num input` 或给该 input 加 `className="num-input"`：`font-variant-numeric: tabular-nums; text-align: right;`。**注意**：`.fld.port` 同时被 Cookie 的 Path 字段复用（app.tsx:8590），不要直接改 `.fld.port input` 的 text-align | 输入 8080/80 时数字等宽、右对齐，Path 文本不被误右对齐 |
| 1.2 | 批量修改代理的端口输入框 | `web/app.tsx:9468-9470`（`batchProxySamePort`） | 同上，无等宽 | 复用 1.1 的数字类 | 同上 |
| 1.3 | 编辑环境弹窗的代理输入框 | `web/app.tsx:9371`（`proxyEditVal`，占位 `host:port:username:password`） | 普通 `.fld input`，无 `tabular-nums`/无 mono | 加 `className="proxy-edit-input"`，CSS：`font-variant-numeric: tabular-nums; font-family: var(--mono); letter-spacing: -0.01em;`（或至少 tabular-nums） | 输入 `1.2.3.4:8080:user:pass` 时数字列等宽、易核对 |
| 1.4 | `.fld input` 基础样式 | `web/styles.css:2904-2911` | 基础输入框没有 `font-variant-numeric`，只有 `.fld.no input`（2935）单独加了 | 可全局加 `font-variant-numeric: tabular-nums;`（Inter 已内置该特性，对文本无害） | 所有表单数字字段统一等宽 |
| 1.5 | `.mono` 工具类 | `web/styles.css:275` | 只有 `font-family: var(--mono)`，无 tabular-nums | 补 `font-variant-numeric: tabular-nums;` | 所有 mono 文本数字等宽 |
| 1.6 | 编号/端口列对齐方式 | `td.col-no .no-text`、`.fld.port` | 编号列已等宽但左对齐；仅 `.fld.no` 右对齐 | 若追求“账本感”：编号列/端口右对齐；代理 IP 保持左对齐但等宽 | 视觉检查整列数字边缘对齐 |

## 标准 2：弱化非核心操作按钮

**已达标**：主按钮 `.rowactions .lifecycle-btn`（styles.css:2333-2533）已做 Liquid Glass、悬停扫光、按下缩放；单元格内联铅笔 `.cell-edit-pencil`（1844-1868）已实现“默认透明、悬停/聚焦显现”。

| # | 优化点 | 位置 | 现状 | 建议改动 | 验收 |
|---|---|---|---|---|---|
| 2.1 | 行内次级按钮默认全显 | `web/app.tsx:6848-6905`（编辑/robot/clearCache/twofa/access/raise）；`web/styles.css:2324-2326` 仅设置 `.rowactions .iconbtn` 尺寸 | `.iconbtn` 默认 `color: var(--muted)` 常显；一行最多 6 个图标按钮 | 仿 `.cell-edit-pencil`：`.rowactions .iconbtn { opacity: 0; pointer-events: none; transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out), color 160ms var(--ease), background-color 160ms var(--ease); }`；`.profile-table tbody tr:hover .rowactions .iconbtn, tr:focus-within .rowactions .iconbtn { opacity: 1; pointer-events: auto; }`；保留 `:focus-visible` 可聚焦显现 | 静止时每行只突出「启动/关闭」；悬停或键盘聚焦该行时次级按钮淡入可见 |
| 2.2 | 次级按钮灰色偏实 | `.iconbtn` 基础 `color: var(--muted)`（styles.css:356 附近） | 默认就较深 | 三级灰阶：默认 `var(--faint)` → 行 hover `var(--muted)` → 单按钮 hover `var(--ink)` + `var(--accent-soft)` 背景 | 静止时图标“极浅灰”，悬停清晰 |
| 2.3 | 按钮数量多 | 同上 JSX | 静态就有 4–5 个图标按钮并列 | 把低频操作（Cookie Robot、清缓存、云权限）收进「更多」溢出菜单（`…` 图标），行内只保留「启动/关闭」+「编辑」+「更多」；2FA 可做成状态徽标 | 每行默认最多 1 主按钮 + 1 编辑 + 1 更多 |
| 2.4 | 隐藏后需保留可发现性 | `showRowActionTip` 浮动 tooltip（styles.css:472-520）；JSX 中已有 onMouseEnter/onFocus 提示 | 已具备 | 保留并确保隐藏按钮仍可 hover/focus 触发 tooltip；`aria-label` 保留 | 鼠标悬停/键盘聚焦仍能看到按钮名称 |
| 2.5 | 运行中「置前」按钮 | `p.running` 时 `run-extra`（app.tsx:6896 附近） | 额外出现 | 纳入 2.1 的 hover 显现组；或合并进主按钮旁的小图标 | 运行中行不显拥挤 |

## 标准 3：统一圆角与 1px 描边

**已达标**：圆角令牌 `--r-xs 6 / --r-sm 8 / --r-md 10 / --r-lg 14 / --r-xl 18 / --r-pill 999`（styles.css:114-119）；138 处走令牌；154 处 `1px solid`；弹窗 18px、卡片 14px、按钮/输入 8–10px 基本递增。

| # | 优化点 | 位置 | 现状 | 建议改动 | 验收 |
|---|---|---|---|---|---|
| 3.1 | 硬编码圆角绕过令牌 | `web/styles.css` 中 90 处 `border-radius: <数字>px`（如 `.rowactions .lifecycle-btn` 10px @2339、`.mlio-logo` 6px @680、767 10px、779 7px、872 5px、2184 10px、3216 20px 等） | 令牌外还有 4/5/7/12/20px 游离值 | 建立映射并替换：4/5/6px→`--r-xs`(6)、7/8px→`--r-sm`(8)、10px→`--r-md`(10)、14px→`--r-lg`、18–20px→`--r-xl`；启动按钮 10px 改用 `var(--r-md)` 或登记为特例 | `grep border-radius: [0-9]` 显著减少，全部走令牌或显式特例 |
| 3.2 | 弹窗圆角层级与示例不符 | `.modal { border-radius: var(--r-xl) }` = 18px（styles.css:2866） | 标准举例“按钮 6 / 卡片 10 / 弹窗 12”；现状弹窗 18 比卡片 14 大很多 | 二选一：① 调整令牌为 `xs 6 / sm 8 / md 10 / lg 12 / xl 14` 并同步弹窗到 12–14px；② 保留现状但在设计规范文档写清“大弹窗 18 / 卡片 14”。**关键：要么统一要么写进规范** | 弹窗/卡片/按钮/胶囊层级清晰且与规范一致 |
| 3.3 | 描边不是极低透明度 | `--line: #dde6f4; --line-soft: #ebf1fa; --line-strong: #c8d6eb`（styles.css:59-61；各主题块也有各自 hex，如 dark 3370-3372）；全文件仅 28 处 rgba 描边 vs 154 处实色 1px | 实色 hex 跨主题易“发灰/发脏”，达不到极低透明度质感 | 改为基于前景色的低透明度：`--line: color-mix(in srgb, var(--ink) 10%, transparent); --line-soft: color-mix(in srgb, var(--ink) 6%, transparent); --line-strong: color-mix(in srgb, var(--ink) 16%, transparent);`（项目已用 color-mix，兼容）；各主题块同步替换 | 浅/深主题描边自动适配且更轻 |
| 3.4 | 描边宽度不统一 | `.lifecycle-btn { border-width: 1.25px }`（styles.css:2336）vs 其余 1px | 主按钮刻意加粗，可接受 | 保留特例即可；排查其他 1.5/2px 边框统一为 1px | 除主按钮特例外全部 1px |
| 3.5 | 描边+阴影叠加偏重 | `.btn` 同时 `border: 1px solid` + `box-shadow: var(--sh-ctl)`（styles.css:287-290） | 叠加可能显“重” | 描边改低透明度后复核 `--sh-ctl`，必要时减轻阴影 | 按钮/卡片观感轻盈统一 |

## 标准 4：顺滑无闪烁的深浅主题与微过渡

**已达标**：启动/关闭按钮加载态 `.lifecycle-glyph`↔`.lifecycle-spinner` 形变（styles.css:2508-2530）、失败抖动（2533-2550）；侧边栏折叠过渡（568）；弹窗/浮层进出场；主题切换 `.theme-animating` 300ms 白名单 120ms 交叉淡化（6626-6651）；全局 reduced-motion（6586）。

| # | 优化点 | 位置 | 现状 | 建议改动 | 验收 |
|---|---|---|---|---|---|
| 4.1 | 全局粗蓝焦点框仍在 | `web/styles.css:258`：`:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`；`.btn/.iconbtn/.lifecycle-btn` 无自己的 `:focus-visible` 覆盖；另 11 处局部硬编码 `outline: 2px solid var(--accent)`（agent.css 1、proxies.css 4、services.css 1、styles.css 3、support.css 2） | 键盘聚焦出现 2px 实心品牌蓝 + 2px 偏移，叠在已有蓝色描边的启动按钮上更突兀 | 改为柔和焦点环：`.btn:focus-visible, .iconbtn:focus-visible, .lifecycle-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px color-mix(in srgb, var(--accent) 55%, transparent); }`；或全局 `outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px;`；危险按钮用 `--ring-danger` 或 `color-mix(danger 55%)`；输入框已用 `border-color: accent + var(--ring)` 可对齐 | 键盘 Tab 聚焦时出现柔和环而非生硬粗蓝框；可见且不破坏圆角 |
| 4.2 | 首屏深色主题可能白闪（FOUC） | `web/index.html` 无内联主题脚本；`web/app.tsx:1633-1640` 在 React `useEffect` 才写 `document.documentElement.dataset.theme/colorScheme`；CSS `:root` 默认浅色（styles.css:42），默认主题却是 `linear-dark`（theme.ts） | 深色主题用户启动瞬间先渲染浅色 `:root`，JS 执行后才切深色 → 首屏白闪；`.theme-animating` 只处理切换不处理首次加载 | 在 `index.html <head>` 加同步内联脚本：读取 `localStorage["mlionix.shell.theme"]`/cookie，`system` 用 `matchMedia('(prefers-color-scheme: dark)')` 解析，立即设置 `dataset.theme` 与 `dataset.colorScheme`；首帧不做 transition；确保 CSP 允许该内联脚本（Tauri 默认允许） | 深色主题冷启动首帧即深色，无白闪 |
| 4.3 | 主题过渡只覆盖白名单元素 | `styles.css:6626-6651` 选择器仅 body/.app/.main/.sidebar/.workspace/.modal/.modal-backdrop/.popover/.toolbar/.notice/.settings-card/.btn/.iconbtn/.input/.select/.tab/.segmented/.agent-panel/.filterbar/.profile-table/.store-panel/.rpa-card | `.chip/.badge/.status-chip/.proxy-cell/.name-cell .sub/.folder/.navitem/.card/.emptystate` 及表格单元格文字色等未列入，切换时局部硬切 | 令牌驱动：`:root { --theme-transition: background-color 120ms var(--ease-out), border-color 120ms var(--ease-out), color 120ms var(--ease-out); }`，在 `html.theme-animating :where(...)` 扩展白名单到所有消费 `var(--surface/--ink/--line)` 的容器；或改用 **View Transitions API**（Chromium 159 已支持）：`document.startViewTransition(() => applyTheme())` 做整页交叉淡化 | 切换主题时页面无局部硬切/闪变；200+ 行不掉帧 |
| 4.4 | 面板展开缺少“阻尼” | `.sidebar { transition: flex-basis var(--motion-slow) var(--ease-out), width var(--motion-slow) var(--ease-out); }`（styles.css:568）；`--ease-out: cubic-bezier(0.16,1,0.3,1)` 是快出慢停，非回弹；`--ease-spring: cubic-bezier(0.22,1,0.36,1)` 也是缓出非过冲 | 侧边栏/面板展开“干脆停住”，无轻微过冲阻尼 | 给侧边栏宽度/面板高度/抽屉用真弹簧曲线（如 `cubic-bezier(0.34, 1.56, 0.64, 1)` 或 `linear()` 生成 spring），260–320ms；主按钮保留现 `--ease-spring`；避免全局滥用回弹 | 侧栏/面板展开有轻微阻尼回弹，不抖动 |
| 4.5 | 做 hover 显现时需补过渡 | 若按 2.1 隐藏 `.rowactions .iconbtn` | 当前无透明度过渡 | 加 `transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out)`，可配 `translateX(4px)→0` 滑入 | 次级按钮淡入淡出无跳变 |
| 4.6 | 原生 `<details>` 无展开动画 | `styles.css:6664-6670` 注释明确：Chromium 159 下原生 details 的纯 CSS 展开动画全部无效 | 设置/帮助类折叠直接瞬间开合 | 若这些 `<details>` 用于主要面板，换受控 `<div>` + `grid-template-rows` 过渡或 `@starting-style`；若仅次要说明可保留 | 主要折叠面板展开有平滑过渡 |
| 4.7 | 主题动画计时器与 CSS 时长不统一 | `app.tsx:1632` 300ms 移除 `.theme-animating`，CSS 过渡 120ms；快速连续切换主题会反复加 class | 目前无大碍，但未来加长过渡会尾帧硬切；`prefers-reduced-motion` 下仍会加 class（虽全局 0.01ms 兜底） | 用同一常量（如 180ms 过渡 + 260ms 窗口）；reduced-motion 下跳过 `markThemeAnimating` | 计时一致，减少无效 class 切换 |

## 优先级与验收路线

| 优先级 | 条目 | 预计工作量 | 收益 |
|---|---|---|---|
| **P0** | 4.2 首屏主题内联脚本 | 0.5 天（<20 行） | 深色用户启动不白闪，直接提升“高级感” |
| **P0** | 2.1 + 2.2 + 2.4 次级按钮 hover 显现/灰阶/提示 | 1 天 | 直接命中标准 2，列表瞬间清爽 |
| **P0** | 4.1 柔和焦点环（含 11 处局部覆盖） | 1 天 | 直接命中标准 4“去掉生硬粗蓝框” |
| **P1** | 1.1–1.5 端口/代理输入/基础输入等宽数字 | 0.5–1 天 | 标准 1 从 75%→95% |
| **P1** | 3.1 + 3.2 圆角归并令牌与层级规范 | 1 天 | 标准 3 统一质感 |
| **P1** | 3.3 线色令牌改低透明度 color-mix（各主题块同步） | 0.5–1 天 | 跨主题描边更轻更自然 |
| **P2** | 4.3 主题过渡令牌驱动/View Transitions | 1–2 天 | 主题切换完全无硬切 |
| **P2** | 4.4 真弹簧曲线、4.6 details 受控折叠、4.7 计时统一 | 1–2 天 | 微过渡更细腻 |
| **P2** | 2.3 低频按钮收进「更多」菜单 | 1–2 天 | 行内更精简（需改 JSX 结构 + tooltip 逻辑） |

## 回归注意

- `dashboard-ui.test.ts` 中有样式字符串断言：如 `.mlio-logo { … border-radius: 6px; … }`（第 24 行）、`.rowactions { display: inline-flex; … }`（851）、`<span className="rowactions">`（843）、`.rowactions .lifecycle-btn.is-idle` 深色规则（970/972）等；改动 CSS/JSX 后需同步更新断言。
- 改 `.fld.port input` 右对齐时注意 Cookie Path 字段复用同一类（app.tsx:8590），建议新增数字专用类而非改 `.fld.port` 全局。
- 改线色为 `color-mix(... transparent)` 时，需检查所有主题块（light/dark/linear-dark/midnight/soft-dark/…）中的 `--line/--line-soft/--line-strong` 覆盖值并同步，避免部分主题仍用旧实色。
- 4.1 焦点环改 `box-shadow` 时注意与 `.lifecycle-btn` 自身 `box-shadow`（多层内阴影+外阴影）叠加冲突：建议用 `outline` + `outline-color: color-mix(...)` 或额外包裹层，避免覆盖按钮现有高光。
- 2.1 隐藏按钮后需保证 `:focus-visible` 仍可见（键盘可达性），并保留现有 `aria-label` 与 tooltip。
