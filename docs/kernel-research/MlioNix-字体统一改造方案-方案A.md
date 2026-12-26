# MlioNix 字体统一改造方案（方案 A：系统字体栈）

> 版本：v1 · 2026-12-26  
> 适用对象：接手 MlioNix 前端改造的 AI / 工程师  
> 目标仓库：MlioNix（`E:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode`，TypeScript / Bun / Tauri）  
> 参考对象：MoreLogin 2.76.0.0 主界面字体实现（实测自 `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\umi.css` / `umi.js`）  
> 本文自包含：只需本文 + MlioNix 仓库即可开工。

---

## 0. 一句话目标

把 MlioNix 的 UI 字体从「自带 Inter（拉丁）+ 微软雅黑回退（中文）+ 550/650 字重 + 19 种零散字号」改成 **「纯系统字体栈（Windows = Segoe UI + 微软雅黑；macOS = -apple-system / PingFang SC）+ 全局等宽数字 + 收敛到 5–6 档字号」**，让中英文、数字、各页面观感统一；**不打包、不分发任何专有字体文件，零字体版权风险**。

非目标：
- ❌ 不把 Segoe UI / 微软雅黑 / 苹方 / SF 等系统字体文件复制进安装包、前端资源或 Tauri resources（这是唯一会带来版权风险的做法）。
- ❌ 不引入新的 webfont CDN（MlioNix 是 local-first 离线应用）。
- ❌ 不改内核、不重编；不动 `ui.ts` / `src-tauri/*` 的业务逻辑（只改前端 CSS，必要时极少 TSX 类名）。

---

## 1. 为什么改（现状诊断）

读自 MlioNix `web/styles.css`（约 267KB）与 `web/*.css`：

| 问题 | 现状 | 后果 |
|---|---|---|
| **中英文字体混排** | `--font: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", Roboto, Helvetica, Arial, sans-serif`；`@font-face` 打包 `web/fonts/inter-latin.woff2`（48KB）、`inter-latin-ext.woff2`（85KB） | 拉丁/数字走 Inter，中文回退微软雅黑 UI；Inter 的 x-height、字宽与雅黑差异明显，同一行像两种气质；Windows 上 Inter 偏细偏紧 |
| **字重 550/650 中文无法合成** | `body { font-synthesis: none }`；全站 `font-weight: 550` 21 处、`650` 26 处（如 `h1,h2,h3`、`.tab.active`、`.folder.active`、`.sect-title`） | Inter 是可变字体（100–900）能显示 550/650；**微软雅黑 UI 只有 Regular/Bold，`font-synthesis:none` 又禁止合成 → 中文在 550/650 下退成 400**，而同一行拉丁却是半粗 → 标题/选中项“中文偏细、英文偏粗” |
| **字号散乱** | `styles.css` 有 **19 种不同 px 字号**（8/10/10.5/11/11.5/12/12.5/13/13.5/14/14.5/15/15.5/16/20/21/22/23/28），硬编码 `font-size: Npx` **296 处**，仅 23 处用 `var(--t-*)`；token 本身 10.5/11.5/12.5/13.5/15/21 为 0.5 步进 | 每块文字差 0.5–1px，缺对齐感、层级乱 |
| **编号列字体** | `td.col-no .no-text { font-family: var(--font); font-size: 13.5px; font-weight: 400; font-variant-numeric: tabular-nums }` → 数字走 Inter | Inter 数字形态（1/4/7）与 Segoe UI 不同；旁边中文是雅黑 → 整行不协调 |
| **其他文件字体分叉** | `agent.css` 用 `ui-monospace, SFMono-Regular, Menlo, monospace`；`dev-hub.css` 混用 `var(--font)`/`ui-monospace`；`proxies.css` 用 `var(--mono)`；`--mono: var(--font)`（等宽其实是 Inter） | 侧栏、代理页、Agent 面板与主界面不是一套字体感觉 |
| **系统回退顺序** | `Segoe UI Variable Text` 在 Win10 不存在；`PingFang SC` 在 Windows 不存在（会跳过） | 回退链太长、行为不确定；应明确 Windows 用 `Segoe UI` + `Microsoft YaHei UI` |

**MoreLogin 的做法（对照）**：
- `body { font-size:14px; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica Neue,Arial,Noto Sans,sans-serif,"Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji"; font-variant:tabular-nums; font-feature-settings:"tnum","tnum" }`
- **不打包任何英文字体**；安装包里唯一字体 `OswaldMedium.ttf` 只用于 canvas 画环境头像（256×256 画布、`92px`/图标模式 `96px`、`letterSpacing -0.02em`），不参与正文/表格。
- 环境列表 `No.`/`uniqueId` 列是纯文本，继承 `.ant-table` 的 **14px、400 常规、Segoe UI（拉丁）+ 微软雅黑（中文）、tabular-nums 等宽数字、颜色 #020617**。
- `input/button/select/textarea { font-family: inherit; font-size: inherit }`。
- 主界面字号/字重收敛：字重 400×119 / 500×71 / 600×68 / 700×63（少量 650/750/800 只在促销页）；字号以 14px 为主、12/13px 辅助。

---

## 2. 方案 A：改成纯系统字体栈（核心改动）

### 2.1 `--font` 变量（`web/styles.css` 约 :176）

**改前**：
```css
--font: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI",
  "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", Roboto, Helvetica, Arial, sans-serif;
--mono: var(--font);
```

**改后（推荐）**：
```css
/* System-only stack: no bundled webfonts. Latin = Segoe UI / -apple-system;
   CJK falls back to Microsoft YaHei UI / PingFang SC, both OS-provided. */
--font: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei",
  "PingFang SC", "Hiragino Sans GB", Roboto, "Helvetica Neue", Helvetica, Arial, sans-serif,
  "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
--mono: ui-monospace, "SF Mono", SFMono-Regular, "Cascadia Mono", Consolas, "Liberation Mono",
  Menlo, "DejaVu Sans Mono", monospace;
```

说明：
- Windows：`-apple-system`/`BlinkMacSystemFont` 不识别 → 跳过；`Segoe UI` 命中拉丁/数字；中文不在 Segoe UI 里 → 命中 `Microsoft YaHei UI`（Win11）或 `Microsoft YaHei`（Win10）。
- macOS：`-apple-system` 命中 SF Pro（拉丁）+ PingFang SC（中文）。
- Linux：前面都不在 → `Roboto`/系统默认；如需 Linux 一致，见 §2.6。
- `--mono` 改成真正的等宽（原先是 `var(--font)`，名不副实）；如不想动等宽，可保留 `--mono: var(--font)`，但建议顺手改掉（`agent.css` 已经在用 `ui-monospace`）。
- 不再需要 `Segoe UI Variable Text`（Win10 无此字体，回退行为不确定）。

### 2.2 删除 `@font-face` 与字体文件（`web/styles.css` :11–32）

- 删除两段 `@font-face { font-family: "Inter"; ... src: url("./fonts/inter-latin.woff2") ... }` 和 `inter-latin-ext.woff2` 的 `@font-face`（含其上方“Inter is bundled…”整段注释）。
- 删除文件：`web/fonts/inter-latin.woff2`、`web/fonts/inter-latin-ext.woff2`、`web/fonts/Inter-LICENSE.txt`（不再分发 Inter，OFL 的许可保留义务随之消失）。
- 删除 `body` 里依赖 Inter 的注释/声明：`font-optical-sizing: auto`（对雅黑无意义，可留可删，建议删）、`text-rendering: optimizeLegibility`（Windows 上可能让雅黑笔画变怪，建议删或改 `auto`）。
- **保留** `font-feature-settings: "liga" 1, "calt" 1;`（连字对中文无影响、对拉丁仍有益）；如需数字等宽见 §2.4。

### 2.3 字重：解决 550/650 中文不合成

两条路，任选或叠加：

**路线 1（最小改动，推荐先做）**：`body` 的 `font-synthesis: none` 改为：
```css
font-synthesis: weight style small-caps; /* 或直接删掉 font-synthesis: none; */
```
这样微软雅黑 UI 在 550/650 时会被浏览器合成粗体，中文与拉丁字重观感接近（合成粗体略“糊”，但比“中文变细”好）。注意：Windows ClearType 下合成粗体可接受；若要更干净，走路线 2。

**路线 2（更彻底，建议最终做）**：把全站 `font-weight: 550` → `500`、`650` → `600`（或 `700` 用于标题）；`styles.css` 里 21 处 550、26 处 650 全部替换，其他 CSS 同理（`agent.css` 等）。这样中文命中雅黑真实字重（Regular/Bold 之间只有 400/700，500/600 仍可能被合成或取 700——Windows GDI 下 500/600 通常映射到雅黑 Regular 或 Bold，观感可接受；若要求严格一致，中文标题直接用 700、正文 400、次要 500）。
- 同时 `h1,h2,h3 { font-weight: 650; letter-spacing: -0.02em; }` → `font-weight: 700`（或 600）；`letter-spacing: -0.02em` 对中文会收紧，可改为 `0` 或仅拉丁生效（`h1,h2,h3` 保留 `-0.01em` 即可）。

> 建议：**路线 2 为主 + 保留 `font-synthesis: auto` 兜底**（即既改字重档位、也不禁止合成）。

### 2.4 数字：全局等宽、跟随正文

- `body` 增加：`font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1, "liga" 1, "calt" 1;`（MoreLogin 同款）。Segoe UI 支持 `tnum`；雅黑的中文数字不受影响。
- `td.col-no .no-text` 保留 `font-variant-numeric: tabular-nums;`，`font-family: var(--font)` 现在指向系统栈 → 数字/字母走 Segoe UI，与中文一致。
- `--mono` 已改真等宽，代码块/API/日志用 `var(--mono)` 的地方自动统一。

### 2.5 字号收敛到 6 档（`web/styles.css` :181–186）

**改前 token**：
```css
--t-2xs: 10.5px;  --t-xs: 11.5px;  --t-sm: 12.5px;  --t-base: 13.5px;  --t-md: 15px;  --t-lg: 21px;
```

**建议改后（更接近 MoreLogin 的 14px 基准）**：
```css
--t-2xs: 11px;    /* eyebrow labels, tag pills */
--t-xs: 12px;     /* chips, badges, captions */
--t-sm: 13px;     /* controls, secondary rows */
--t-base: 14px;   /* body, table cells */
--t-md: 16px;     /* dialog titles */
--t-lg: 22px;     /* page title */
```

然后把 `styles.css` 里 296 处硬编码 `font-size: Npx` 收敛映射：

| 原值 | 映射到 |
|---|---|
| 8px / 10px / 10.5px / 11px | `--t-2xs`（11px）或 `--t-xs`（12px），极小徽标保留 10px 例外需注释说明 |
| 11.5px / 12px | `--t-xs`（12px） |
| 12.5px / 13px | `--t-sm`（13px） |
| 13.5px / 14px | `--t-base`（14px） |
| 14.5px / 15px / 15.5px / 16px | `--t-md`（16px）或 `--t-base`，标题/弹窗用 16px |
| 20px / 21px / 22px / 23px / 28px | `--t-lg`（22px）或按页面标题保留（大数字统计卡可保留 28px 作为 `--t-xl` 新增 token） |

> 不必一次改完 296 处：先改 `body`、`.profile-table`、`.name-cell`、`.no-text`、侧栏/菜单、按钮、输入框、弹窗标题这些高频区域；其余按页面逐步替换。硬编码与 token 混用时优先统一到 token。

### 2.6 非 Windows 平台（可选）

- macOS：`-apple-system` 自动给 SF Pro + PingFang SC，无需额外。
- Linux：无 Segoe UI/雅黑；若需一致，可在 `--font` 末尾加 `"Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Micro Hei"`，并在 Tauri resources 里**只打包开源字体**（Noto = SIL OFL 1.1，附 `OFL.txt`；或 Source Han Sans = SIL OFL 1.1）。**不得**把 Windows/macOS 系统字体文件打包。

---

## 3. 全仓库改动清单（逐文件）

| 文件 | 改动 | 说明 |
|---|---|---|
| `web/styles.css` | ① 删 `@font-face` ×2 与上方注释；② `--font` 改系统栈；③ `--mono` 改真等宽；④ 删 `font-optical-sizing:auto`、`text-rendering:optimizeLegibility`；⑤ `font-synthesis: none` → `auto`（或删）；⑥ `body` 加 `font-variant-numeric: tabular-nums; font-feature-settings:"tnum" 1,"liga" 1,"calt" 1`；⑦ `--t-*` 6 档；⑧ `h1,h2,h3` 650→700、`letter-spacing` 收敛；⑨ 全站 550/650 → 500/600（或 700）；⑩ 硬编码字号逐步换 `var(--t-*)` | 主要工作量 |
| `web/fonts/inter-latin.woff2`、`inter-latin-ext.woff2`、`Inter-LICENSE.txt` | **删除**（不再分发） | 删后全仓库 `grep -i inter` 确认无残留引用 |
| `web/agent.css` | `ui-monospace, SFMono-Regular, Menlo, monospace` 等统一改用 `var(--mono)`；字重 550/650 同改 | 8 处 font-family |
| `web/dev-hub.css` | `ui-monospace` → `var(--mono)`；`var(--font)` 保持 | 4 处 |
| `web/proxies.css` | `var(--mono)` 自动变真等宽；检查 22px/40px 大数字保留 | 1 处 |
| `web/rpa.css` | `var(--font)` 保持 | — |
| `web/pages/sync/sync-console.css` | `ui-monospace…` → `var(--mono)` | 1 处 |
| 其他 `web/*.css`（`extensions.css`、`support.css` 等） | 仅继承 `--font`/`--mono` 即可；若有硬编码字体名/字号按 §2.5 收敛 | 逐个 grep |
| TSX（`web/app.tsx`、`web/components/*.tsx`） | 仅当有内联 `style={{ fontFamily/fontSize }}` 硬编码时改为 `var(--font)` / token；**不改业务逻辑** | 先 grep `fontFamily`/`fontSize` |
| `web/fonts/` 目录 | 删空后移除（或保留空目录无意义） | — |
| 文档（可选） | README/设计文档里“Inter is bundled”描述同步更新 | — |

**不要动**：`src-tauri/*`、`ui.ts`、`web/api.ts` 等后端/接口文件（这些文件当前有他人未提交改动，且与字体无关）；不 commit/push；改前 `git status` / `git diff` 确认。

---

## 4. 版权合规要点（必须遵守）

| 规则 | 说明 |
|---|---|
| ✅ **只写字体名、不打包字体文件** | `font-family: "Segoe UI", "Microsoft YaHei UI", "PingFang SC", ...` 只是让浏览器使用用户系统里已安装的字体；不复制、不分发、不嵌入字体文件，无版权风险（与任何网页写 `font-family: Arial` 同理） |
| ✅ **开源字体可打包但需附许可** | Roboto（Apache-2.0）、Noto Sans/Noto Sans CJK（SIL OFL 1.1）、Inter（SIL OFL 1.1）、Oswald 官方版（SIL OFL 1.1）：允许随软件分发/嵌入，需保留版权声明与许可文本（`OFL.txt`/`LICENSE`）；OFL 还禁止单独出售字体本身 |
| ❌ **禁止打包专有系统字体** | 不得把 `segoeui.ttf`/`segoeui*`、`msyh.ttc`/`msyhbd.ttc`、`PingFang.ttc`、`SF-Pro*` 等复制进 `web/fonts`、Tauri resources、安装包或 CDN；这些字体只随 Windows/macOS 授权，不允许单独再分发 |
| ❌ **不要直接拷 MoreLogin 安装包里的字体文件** | `OswaldMedium.ttf` 虽源自开源 Oswald，但没必要从他人安装包提取；若要用，去 Google Fonts/官方仓库下载 OFL 版并附 `OFL.txt` |
| ✅ **删除 Inter 后** | 不再涉及 OFL 保留许可义务（`Inter-LICENSE.txt` 一并删）；若选择保留 Inter，则保留 `Inter-LICENSE.txt` 即可，本身也无风险 |
| ⚠️ **别为了“跨平台一致”打包系统字体** | 这是唯一真正会引入版权风险的“顺手”操作；跨平台统一请用开源 Noto/Source Han（附 OFL） |
| ℹ️ **商标/商品名** | 字体名（Segoe UI、Microsoft YaHei、PingFang SC）用于 `font-family` 回退是描述性使用，不构成商标侵权；不要用这些名字做产品名/Logo |

---

## 5. 验收标准

### 5.1 功能/视觉
| # | 用例 | 期望 |
|---|---|---|
| 1 | Windows 11 打开主界面（环境列表） | 拉丁/数字 = Segoe UI，中文 = 微软雅黑 UI；整行观感一致；无回退到 Inter/其他字体 |
| 2 | 环境编号列 `No.`（`td.col-no .no-text`） | 14px、400 字重、Segoe UI 数字、等宽对齐（tabular-nums）；与名称/代理列同一字体体系 |
| 3 | 标题/选中项（`h1,h2,h3`、`.tab.active`、`.folder.active`、`.sect-title`） | 中文与拉丁字重一致（不再“中文细、英文粗”）；无 550/650 导致的回退异常 |
| 4 | 环境名、备注、代理、标签、按钮、输入框、下拉、弹窗标题 | 全部走 `--font` 系统栈；无任何元素命中已删除的 Inter |
| 5 | Agent 面板 / 代理页 / Dev Hub / RPA / 同步控制台 | 字体与主界面同一体系；代码块/日志为真等宽（`--mono`） |
| 6 | macOS | 拉丁/数字 = SF Pro，中文 = PingFang SC；与 Windows 观感相近 |
| 7 | 字号抽查（正文/表格/辅助文字/标题/大数字） | 落在 6 档 token 内（11/12/13/14/16/22，大数字可保留 28 单独 token），无 10.5/12.5/13.5 等半像素散值 |
| 8 | 深色主题 | 字体栈/字号同浅色一致，颜色 token 不变 |

### 5.2 版权/资源
- `web/fonts/` 下无 `.woff2/.ttf/.otf` 字体文件；`grep -ri "inter" web/` 无 `@font-face`/`fonts/` 引用残留。
- 安装包/Tauri resources 中无 `segoe*`、`msyh*`、`PingFang*`、`SF-*` 等专有字体文件。
- 若打包了 Noto/Source Han，目录内有对应 `OFL.txt` 许可文本。
- `grep -rn "font-family" web/` 结果只有 `var(--font)`、`var(--mono)`、`inherit`、以及 `@font-face` 已删除后的空。

### 5.3 回归
- `bun run typecheck` exit 0。
- 前端构建（`bun run build` 或仓库现有脚本）成功；如项目有 CSS 快照/视觉测试，按新字体栈更新预期。
- 主界面、环境列表、编辑弹窗、代理页、Agent 面板手工过一遍无布局溢出/换行异常（换字体后字宽会变，重点看窄列如 `No.` 列 `width:76`、`col-no .no-text min-width:2.2em`、按钮文字、标签）。
- 普通启动参数/内核行为不受影响（本次不改 TS 逻辑）。

---

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| 换字体后字宽变化导致表格列/按钮溢出 | 重点回归窄列（`No.`、状态芯片、标签、按钮）；必要时微调 `min-width`/`padding`，**不要**为了塞下文字又改回小字号 |
| 550/650 改 500/600/700 后标题层级变弱/变强 | 统一规则：正文 400、次要 500、强调 600、标题 700；逐页目检 |
| Windows 10 无 `Microsoft YaHei UI` | 栈里已含 `Microsoft YaHei` 兜底（Win10 有） |
| Windows 7/旧版无 Segoe UI 变量字重 | 非目标平台；`Segoe UI` 基础版仍可用 |
| 删除 Inter 后某些只写 `"Inter"` 的内联样式失效 | `grep -rn '"Inter"\|fontFamily.*Inter\|Inter,' web/` 全量替换为 `var(--font)` |
| `text-rendering: optimizeLegibility` 去掉后观感变化 | 属于预期（Windows 上该值常让雅黑变怪），目检确认 |
| 改动触及他人未提交文件 | 本次只应改 `web/styles.css`、`web/*.css`、删 `web/fonts/*`；若 `web/app.tsx` 等有他人改动，先 `git diff` 确认后再决定是否触碰内联样式；不 commit/push |

---

## 7. 工作分解与顺序

| 阶段 | 内容 | 预估 |
|---|---|---|
| P1 | `styles.css`：删 `@font-face`/字体文件、`--font` 系统栈、`--mono` 真等宽、`font-synthesis`、tabular-nums、`--t-*` 6 档、`h1..h3` 字重 | 0.5 天 |
| P2 | 全站 550/650 → 500/600/700；高频区域硬编码字号 → token（body/table/name-cell/no-text/按钮/输入框/弹窗/侧栏） | 0.5–1 天 |
| P3 | `agent.css`/`dev-hub.css`/`proxies.css`/`sync-console.css` 等字体/等宽收拢；TSX 内联样式排查 | 0.5 天 |
| 验收 | 第 5 节用例 + 构建 + 目检 | 0.5 天 |

**合计约 2 天；纯前端 CSS/资源改动，不重编内核，不涉及后端。**

---

## 8. 关键参考（MoreLogin 实测，仅作对照）

| 项 | MoreLogin 值 | 位置 |
|---|---|---|
| 全局 body 字体 | `-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica Neue,Arial,Noto Sans,sans-serif,"Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji"`；14px；`font-variant:tabular-nums`；`font-feature-settings:"tnum","tnum"` | `umi.css` body 规则 |
| 表格 | `.ant-table { font-size:14px; color:#020617; font-variant:tabular-nums; font-feature-settings:"tnum","tnum" }`；单元格继承 14px/400 | `umi.css` |
| 环境列表 `No.` 列 | `dataIndex:"uniqueId"` 纯文本、无 render → 继承表格 14px/400/Segoe UI+雅黑/tnum | `umi.js` 列定义 |
| 环境头像（方形图标）编号 | canvas 256×256、`92px OswaldMedium`（图标模式 2 为 96px）、`letterSpacing -0.02em`、白色字居中、`toDataURL` 生成 ico/png | `umi.js` 图标生成函数 |
| 唯一打包字体 | `font/OswaldMedium.ttf`（只用于头像 canvas） | `assets/home/font/` |
| 输入控件 | `input,button,select,optgroup,textarea { font-family:inherit; font-size:inherit }` | `umi.css` |
| 字重分布 | 400×119、500×71、600×68、700×63（少量 650/750/800 仅活动页） | `umi.css` |

---

## 9. 给执行 AI 的交付要求

1. 只改前端样式与字体资源（`web/styles.css`、`web/*.css`、删 `web/fonts/*`），**不改内核、不改后端/接口逻辑**；不 commit/push。
2. 不打包、不复制任何专有系统字体文件；如加开源字体，附许可文本。
3. 完成后输出：改动文件清单、`grep` 检查结果（无 Inter 残留、无系统字体文件）、`bun run typecheck` 与前端构建结果、主界面/Agent/代理页/编辑弹窗的目检结论（Windows 11 + macOS 若可）。
4. 已知取舍：Linux 无系统字体时回退到 Roboto/默认，如需一致另加 Noto CJK（OFL，随包附许可）。
