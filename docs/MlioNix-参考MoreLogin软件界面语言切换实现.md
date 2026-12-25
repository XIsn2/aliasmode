# MoreLogin 软件界面语言切换（10 种语言）实现逻辑与代码结构

> 参考对象：MoreLogin 2.76.0.0 桌面版（`F:\MoreLoginPlus\2.76.0.0`）  
> 目标：给 MlioNix 增加「软件界面语言切换（全部 10 种语言）」时作为实现参考  
> 证据来源：`resources\assets\home\resource\umi.js`（SHA-256 `5039AC437A1ED70DECA9464B4C2A1FAC881DB769BC532CF00DF291B0FA63D912`）、`8005.adffbf16.async.js`、`resources\assets\i18n\*\index.json`、`%APPDATA%\MoreLogin\logs\env-kit*.out`  
> 说明：下列代码为 webpack 压缩 bundle 中还原的**逻辑结构**（变量名沿用原压缩名或已注明含义），用于理解与移植，不是可直接运行的源码。

---

## 1. 支持的 10 种语言（每个国家/地区）

| # | BCP47 客户端码 | 原生显示名 | i18next 码 | dayjs 码 | antd locale | 渲染端语言包变量 | 渲染端键数 | 主进程 i18n 目录键数 |
|---|---|---|---|---|---|---|---|---|
| 1 | `zh-CN` | 简体中文 | `zh-cn` | `zh` | `zh_CN` | `$` | 9222 | 53 |
| 2 | `zh-TW` | 繁體中文 | `zh-tw` | `zh-tw` | `zh_TW` | `ee` | 9224 | 52 |
| 3 | `en-US` | English | `en` | `en` | `en_US` | `X` | 9222 | 52 |
| 4 | `ja-JP` | 日本語 | `ja` | `ja` | `ja_JP` | `ae` | 9222 | 52 |
| 5 | `tr-TR` | Türkçe | `tr` | `tr` | `tr_TR` | `te` | 9224 | 52 |
| 6 | `vi-VN` | Tiếng Việt | `vi` | `vi` | `vi_VN` | `ne` | 9222 | 52 |
| 7 | `es-LA` | Español (Latinoamérica) | `es` | `es` | `es_ES` | `re` | 9222 | 52 |
| 8 | `pt-BR` | Português (Brasil) | `pt-br` | `pt` | `pt_BR` | `ie` | 9222 | 52 |
| 9 | `ru-RU` | Русский | `ru` | `ru` | `ru_RU` | `oe` | 9222 | 52 |
| 10 | `uk-UA` | Українська | `uk` | `uk` | `uk_UA` | `Ae` | 9222 | 52 |

- **默认语言**：`en-US`（代码 `Ce = de`，导出 `k$ = "en-US"`）。
- 没有 `ko-KR`、`ar`、`de`、`fr` 等语言。
- 没有 RTL（从右到左）语言。
- 原生显示名以运行时服务端 `lang/list` 返回的 `title` 为准；上表原生名用于 MlioNix 的 `language.nativeName` 参考。

### 1.1 语言包体量

- 渲染端 10 个语言包全部内嵌在 `umi.js` 模块 **87083** 中，以 `JSON.parse('...')` 字符串形式存在，每个约 9,222 条键值对，未压缩 JSON 285KB（zh-CN）~610KB（es-LA）。
- 主进程/原生层 10 个语言包在 `resources\assets\i18n\<BCP47>\index.json`，每个约 52 条键（托盘、原生消息框、右键菜单等）。

---

## 2. 总体架构（两套语言资源 + 一条切换链路）

```
┌─────────────────────────────────────────────────────────────┐
│ 渲染进程（软件主界面：React + i18next + antd + dayjs + monaco）│
│  umi.js 模块 87083  ── 10 个语言包 ZP、码表 RT/Mn/PG/z$      │
│  umi.js 模块 81321  ── Kd/PC/i_/It：读语言、应用语言、初始化   │
│  8005 chunk 模块 90095 ── 语言切换下拉组件 + 确认弹窗          │
└───────────────────────────┬─────────────────────────────────┘
                            │ window.CoreBrowser.locale.get/set/getList
                            │ window.CoreBrowser.sys.relaunch / win.reload
┌───────────────────────────▼─────────────────────────────────┐
│ 主进程（Electron，app.asar 内字节码，未反编译到源码级）         │
│  resources\assets\i18n\<locale>\index.json ── 原生 UI 文案     │
│  CoreBrowser.locale ── 持久化客户端语言（localStorage 'lang'  │
│                         + 主进程侧语言设置）                   │
└─────────────────────────────────────────────────────────────┘
```

**要点**：

1. 软件界面语言（渲染端）是**客户端全局一份**：`localStorage['lang']` + `CoreBrowser.locale`。
2. 切换后**立即重载窗口**（`reloadWindow()`）或**重启应用**（`restartApplication()`），不是只刷新某个组件。
3. **浏览器内核的界面文案**跟随客户端语言，但已启动的内核进程不会热更新，所以弹窗提示「重启浏览器」。
4. **环境指纹语言**（`navigator.language` / `Accept-Language`）是每个环境独立配置，**不随软件界面语言变化**（见 §7）。

---

## 3. 渲染端核心模块与代码结构

### 3.1 模块 87083：语言配置中心（`umi.js` 字符偏移 ≈ 1,394,242）

**导出**：`RT`、`ZP`、`k$`、`Mn`、`PG`、`z$`、`Y$`、`Uu` 等。

#### 3.1.1 语言常量与默认值

```js
ce = "zh-CN", le = "zh-TW", ue = "tr-TR", de = "en-US", ge = "vi-VN",
fe = "es-LA", he = "pt-BR", pe = "ru-RU", Ie = "ja-JP", me = "uk-UA",
Ce = de;                    // 默认语言 en-US → 导出为 k$
```

#### 3.1.2 `RT`：受支持语言集合（identity map）

```js
RT = {
  "zh-CN": "zh-CN", "zh-TW": "zh-TW", "tr-TR": "tr-TR", "en-US": "en-US",
  "vi-VN": "vi-VN", "es-LA": "es-LA", "pt-BR": "pt-BR", "ru-RU": "ru-RU",
  "ja-JP": "ja-JP", "uk-UA": "uk-UA"
}
// 用途：判断 navigator.language / 传入值是否受支持（C.RT[n] 为真才接受）
```

#### 3.1.3 `ZP`（内部名 `Ee`）：10 个语言包总表

```js
Ee = {
  "zh-CN": $,   "zh-TW": ee,  "tr-TR": te,  "en-US": X,   "vi-VN": ne,
  "es-LA": re,  "pt-BR": ie,  "ru-RU": oe,  "ja-JP": ae,  "uk-UA": Ae
}
ke = Ee;   // 导出为 ZP（i18next locales 资源）
```

每个语言包是 `JSON.parse('...')` 的扁平字典，**键是中文源文案、值是目标语言翻译**（例如 `{"获取邮件":"取得電子郵件", ...}`），缺失键由 i18next fallback 回英文包。

#### 3.1.4 `Mn`：BCP47 → i18next 语言码

```js
Mn = function (e) {
  return ({
    "zh-CN": "zh-cn", "zh-TW": "zh-tw", "tr-TR": "tr", "en-US": "en",
    "vi-VN": "vi", "es-LA": "es", "pt-BR": "pt-br", "ru-RU": "ru",
    "ja-JP": "ja", "uk-UA": "uk"
  })[e] || "en";
}
```

#### 3.1.5 `PG`：BCP47 → dayjs 语言码

```js
Qe = function (e) {          // 基础映射（无 zh-TW / tr-TR）
  return ({ "zh-CN":"zh", "en-US":"en", "vi-VN":"vi", "es-LA":"es",
            "pt-BR":"pt", "ru-RU":"ru", "ja-JP":"ja", "uk-UA":"uk" })[e] || "en";
}
be = { "zh-TW":"zh-tw", "tr-TR":"tr" };   // 特例覆盖
PG = function (e) { return be[e] ?? Qe(e); }
```

#### 3.1.6 `z$`：BCP47 → antd locale 对象 + Modal 文案合并

```js
z$ = function (e) {
  var antdLocale = {
    "zh-CN": zhCN, "zh-TW": zhTW, "tr-TR": trTR, "en-US": enUS, "vi-VN": viVN,
    "es-LA": esLA, "pt-BR": ptBR, "ru-RU": ruRU, "ja-JP": jaJP, "uk-UA": ukUA
  }[e] || enUS;
  var pack = Ee[e] || Ee["en-US"];
  var modal = antdLocale.Modal || enUS.Modal || { okText:"OK", cancelText:"Cancel", justOkText:"OK" };
  return {
    ...antdLocale,
    Modal: {
      ...modal,
      okText:       pack["确定"]   || modal.okText,
      cancelText:   pack["取消"]   || modal.cancelText,
      justOkText:   pack["我知道了"] || modal.justOkText
    }
  };
}
```

> `Y$`/`Uu` 分别是 `"zh-CN"`/`"zh-TW"` 常量；模块 81321 的 `B()` 用 `[Y$, Uu].includes(当前语言)` 判断是否中文（例如列表序号显示「序号」还是「No.」）。

---

### 3.2 模块 81321：语言工具层（`umi.js` 字符偏移 ≈ 6,379,679）

**导出**：`Kd`(当前语言)、`i_`(应用语言)、`PC`(从主进程读当前语言)、`It`(取语言列表)、`xs`(缓存读)、`B`(是否中文)、`$H`(翻译函数)、`Px`(`"lang"` 常量)。

```js
// 常量
E = "lang"            // localStorage key（导出 Px）

// Kd：读当前语言（同步、渲染端）
w = function () {
  var t = localStorage.getItem(E);
  if (t) return t;
  var n = navigator && navigator.language;
  return C.RT[n] ? n : C.k$;          // 支持则用系统语言，否则 en-US
}

// i_：应用语言到各渲染子系统
k = function (e) {
  monaco.locale(C.Mn(e));              // Monaco 编辑器语言
  i18next.options.currentLocale = e;   // i18next 当前语言
  localStorage.setItem(E, e);          // 持久化（渲染端）
}

// 模块加载时立即初始化 i18next，并套用一次语言
i18next.init({ currentLocale: w(), locales: C.ZP }).then(function () { k(w()); });
```

**从主进程读取已保存语言（异步）**：

```js
// xs（v）：CoreBrowser.locale.get()，带内存缓存
v = async function () {
  if (i) return i;
  i = await window.CoreBrowser?.locale?.get();
  return i;
}

// PC（b）：取当前语言 = 主进程保存值 → navigator.language → 默认 en-US
b = async function () {
  const n = await v();
  window.coreLocale = n;
  const r = n?.Data?.locale;
  if (r) return r;
  const i = navigator?.language;
  if (C.RT[i]) return i;
  return C.k$;
}

// It（y）：取可选语言列表
y = async function () {
  return window.CoreBrowser?.locale?.getList();
}
```

---

### 3.3 模块 44818：应用服务层（桥接主进程）

```js
// 设置客户端语言：先写 store，再通知主进程
setClientLanguage: function (e) {
  systemStore?.setClientLanguage(e, true);
  CoreBrowser?.locale?.set(e);
}

// 重启整个应用（立即重启）
restartApplication: function () {
  return CoreBrowser?.sys?.relaunch();
}

// 重载当前窗口（只刷新界面）
reloadWindow: function () {
  return CoreBrowser?.win?.reload();
}
```

主进程/Store 侧 `setClientLanguage(t, force)`（`umi.js` 内 dataStore 类）：

```js
setClientLanguage(t, n = false) {
  this.language = t;
  if (RT[t] && (getCurrentLanguage() !== RT[t] || n)) {
    applyLanguage(t);      // 即 81321 的 i_()：monaco + i18next + localStorage
  }
}
```

---

### 3.4 语言切换 UI 组件（`8005.adffbf16.async.js` 模块 90095，字符偏移 ≈ 6,381）

**职责**：渲染语言下拉、点击选项后弹确认框、执行切换 + 重启/刷新。

```jsx
const systemStore = useStore("systemStore");
const [current, setCurrent] = useState(undefined);
const list = systemStore.languageList;          // [{ value: "zh-CN", title: "简体中文" }, ...]

useEffect(() => { getCurrentLanguage().then(setCurrent); }, []);   // f.PC() → 当前语言

const onSelect = async (lang) => {
  Modal.confirm({
    title: t("提示"),
    content: (
      <>
        <CloseIcon onClick={() => Modal.destroyAll()} />
        {t("切换语言后，浏览器部分文案需要重启浏览器才会生效，是否立即重启浏览器？")}
      </>
    ),
    width: 520,
    okText: t("立即重启"),
    cancelText: t("稍后重启"),
    onOk: async () => {
      await appService.setClientLanguage(lang);
      await appService.restartApplication();        // CoreBrowser.sys.relaunch()
    },
    onCancel: async () => {
      await appService.setClientLanguage(lang);
      setTimeout(() => appService.reloadWindow(), 200);   // CoreBrowser.win.reload()
    }
  });
};

// 渲染：当前语言不显示在可选列表里
list.map(item => item.value === current ? null : (
  <div key={item.value} onClick={() => onSelect(item.value)}>{item.title}</div>
));
```

**入口位置**：`#/software-settings`（「软件设置」页），顶栏「设置」按钮跳转到该路由（`8005` chunk 中另有 `open({url:"index.html#/software-settings", folder:"home"})` 的打开逻辑）。

**可选语言列表来源**：

- 服务端接口：`POST /api/es/c/base/lang/list`（`dataStore.getLanguageList`，请求缓存到 `languageList`，渲染层映射为 `{ value, title }`）。
- 客户端桥：`CoreBrowser.locale.getList()`（81321 的 `It`）。
- 切换组件使用 `systemStore.languageList` 展示；实际可选语言以服务端返回为准。

---

## 4. 运行时序

### 4.1 启动时语言初始化

```
应用启动
  ├─ 渲染端模块加载：i18next.init({ currentLocale: w(), locales: ZP }).then(() => k(w()))
  │     w() = localStorage['lang'] → navigator.language（若在 RT 中）→ "en-US"
  │     k() = monaco.locale(Mn(lang)) + i18next.currentLocale = lang + localStorage['lang'] = lang
  └─ 应用 boot：getClientLanguage()（CoreBrowser.locale.get()）
        ├─ 主进程有保存值 → setClientLanguage(saved) 覆盖为保存值
        └─ 没有 → 保留上面根据系统语言/默认 en-US 的结果
```

### 4.2 用户切换语言

```
点击语言选项（8005/90095）
  → Modal.confirm 提示（提示文案见 3.4）
     ├─ 「立即重启」 onOk：
     │      setClientLanguage(lang)
     │        ├─ systemStore.setClientLanguage(lang, true)
     │        ├─ CoreBrowser.locale.set(lang)      // 写主进程持久化
     │        └─ 81321 i_(lang)：monaco.locale(Mn(lang))
     │                          i18next.options.currentLocale = lang
     │                          localStorage.setItem('lang', lang)
     │      restartApplication() → CoreBrowser.sys.relaunch()   // 整个应用重启
     └─ 「稍后重启」 onCancel：
            setClientLanguage(lang)（同上，界面立即切到新语言）
            setTimeout(200ms) → reloadWindow() → CoreBrowser.win.reload()
```

### 4.3 持久化

| 层 | 位置 | 说明 |
|---|---|---|
| 渲染端 | `localStorage['lang']` | 模块 81321 写入/读取；热重载后立即生效 |
| 主进程 | `CoreBrowser.locale.set/get` | 跨重启保存；实际存储文件在 app.asar 字节码中（未反编译到源码级），日志/配置中未见明文 |
| 运行态 | `systemStore.language` | `setClientLanguage` 时同步更新 |

---

## 5. 与「浏览器内核语言 / 环境指纹语言」的关系（重要）

| 项 | 是否跟随软件界面语言 | 说明 |
|---|---|---|
| 软件主界面（React/i18next/antd/dayjs/monaco） | ✅ 立即跟随 | `setClientLanguage` 后 `i18next.currentLocale` 立即变；「稍后重启」只 reload 窗口 |
| 浏览器内核界面文案（内核菜单、右键、设置页、内置提示） | ✅ 跟随，但需重启内核/应用 | 弹窗原文「浏览器部分文案需要重启浏览器才会生效」；env-kit 日志 `UiLang: 'zh-CN'` 由客户端下发 |
| 环境指纹语言 `navigator.language` / `Accept-Language` | ❌ 独立，每个环境单独配置 | env-kit 日志：`->update env container_id: ... locale:"en-US" languages:"en-US,en"`；环境编辑页「语言/时区/UA」属于指纹项 |
| 目标网页内容语言 | ❌ 与客户端语言无关 | 由网站自身 + 环境指纹语言决定 |

**结论**：MoreLogin 是「客户端 UI 语言全局一份 + 环境指纹语言每环境独立」的分离设计；切换界面语言不会改任何环境的指纹语言，避免误伤防关联隔离。

---

## 6. 主进程/原生层 i18n（`resources\assets\i18n\<locale>\index.json`）

10 个目录与上表 BCP47 一一对应，每个约 52 个键。示例（zh-CN）：

```json
{
  "MessageBox.Title": "提示",
  "MessageBox.Content": "关闭后程序不会退出，而是最小化到系统托盘区，可以快速唤醒~ ",
  "APP.open": "打开 MoreLogin",
  "APP.edit": "编辑",
  "APP.copy": "复制",
  "APP.paste": "粘贴",
  "APP.exit": "退出",
  "ScheduledPlanQuit.Title": "退出 MoreLogin？",
  "ScheduledPlanQuit.Message": "本机上已开启的本地定时任务将会中断，且在 MoreLogin 关闭期间，已安排的任务不会运行。",
  "ExitWarn.Title": "提示",
  "ExitWarn.Ok": "确定",
  "ExitWarn.Cancel": "取消",
  "UploadWarn.Title": "上传地址非本环境目录",
  "DownloadWarn.Title": "保存地址非本环境目录",
  "WebUiSettingWarning.Title": "【MoreLogin】提示",
  "编辑": "编辑", "复制": "复制", "粘贴": "粘贴", "删除": "删除",
  "全选": "全选", "刷新": "刷新", "帮助": "帮助", "帮助中心": "帮助中心",
  "撤销": "撤销", "重做": "重做", "剪切": "剪切", "视图": "视图",
  "重置缩放": "重置缩放", "放大": "放大", "缩小": "缩小", "全屏切换": "全屏切换",
  "退出": "退出", "关闭": "关闭", "隐藏": "隐藏"
}
```

用途：Electron 原生对话框（消息框、退出确认、上传/下载警告）、托盘/应用菜单、右键上下文菜单（编辑/复制/粘贴…）等**非 React 渲染的界面**。

---

## 7. 给 MlioNix 的移植对照（基于 MlioNix 现有实现）

> MlioNix 已有较完整的 i18n 基础设施，不需要照搬 MoreLogin 的 i18next/antd/dayjs 栈，只需补齐「10 种语言资源 + 切换 UX + 原生层文案」。

### 7.1 MlioNix 现状（改造前）

| 模块 | 现状 |
|---|---|
| `web/i18n.tsx` | `I18nProvider` + `useTranslation`；`translate(tables, lang, source, values)`：当前语言 → `en-US` → 源文案；`format()` 支持 `{name}` 与 `{{name}}`；`readLanguage()`：localStorage `mlionix.shell.language` → `navigator.languages` → `en-US`；`detectLanguage()` 精确匹配后按主语言匹配；`setLanguage()` 更新 state/localStorage/`document.documentElement.lang`，并 fire-and-forget `saveShellLanguage(lang)`；挂载时 `fetchShellLanguage()` 水合；`availableLanguages()`、`languageNativeName(lang)` 读语言包 `language.nativeName` |
| `web/locales/` | `zh-CN.json`、`en-US.json`、`ru-RU.json` 共 **3 种**；`registry.ts` 由 `scripts/generate-locale-registry.mjs` 自动生成 |
| `scripts/generate-locale-registry.mjs` | `bun run i18n:locales` 重生成 `registry.ts`；`--check` 校验同步 + en-US 覆盖所有 zh-CN 键 |
| `web/api.ts` / `ui.ts` | `fetchShellLanguage()`/`saveShellLanguage()` → `GET/POST /ui/api/shell-language`；`ui.ts` `readShellLanguage/writeShellLanguage` 持久化（`SHELL_LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Za-z]{2,8})?$/`） |
| `web/app.tsx` | 设置页「语言」下拉（约 7393 行）遍历 `availableLanguages()`、显示 `languageNativeName(lang)`；修改后 `setLanguage(settingsDraft.language)`（约 2908 行） |
| 内核界面语言 | `browserUiLocaleSettings` + `--mlionix-ui-locale`（`launcher.ts` 约 7292 `buildUiLocaleSwitches`、5150 `resolveBrowserUiLocaleSettings`；补丁见 `patches/chromium-155-mlionix-ui-locale.patch` 与 `patches/MLIONIX_UI_LOCALE_BUILD_GUIDE.md`），已与指纹语言解耦 |
| 托盘原生菜单 | `src-tauri/src/lib.rs` 约 1242/1244 行硬编码中文 `"显示主界面"` / `"退出 MlioNix"` |

### 7.2 需要新增的 7 种语言（补齐到 10 种）

在现有 `zh-CN`、`en-US`、`ru-RU` 基础上新增：

| 新增 BCP47 | `language.nativeName` 建议值 |
|---|---|
| `zh-TW` | `繁體中文` |
| `ja-JP` | `日本語` |
| `tr-TR` | `Türkçe` |
| `vi-VN` | `Tiếng Việt` |
| `es-LA` | `Español (Latinoamérica)` |
| `pt-BR` | `Português (Brasil)` |
| `uk-UA` | `Українська` |

### 7.3 落地步骤（可直接照做）

1. **加语言包**：`web/locales/` 下新建 `zh-TW.json`、`ja-JP.json`、`tr-TR.json`、`vi-VN.json`、`es-LA.json`、`pt-BR.json`、`uk-UA.json`，以 `en-US.json` 为模板保留全部键（缺键会回退英文），并设置 `"language.nativeName"`（见 7.2）。  
   - 不要直接复制 MoreLogin 的语言 JSON：MoreLogin 是「中文源文案作键」的 9222 键字典，MlioNix 是命名空间键（如 `language.label`），键集不同；只能作为译文/术语参考，需按 MlioNix 键表重新翻译校对。
2. **生成注册表**：`bun run i18n:locales` → 自动重写 `web/locales/registry.ts`（静态 import，供 `bun build --compile` 使用）；`bun run i18n:locales:check` 校验同步及 en-US 覆盖 zh-CN 键。
3. **语言列表 UI 自动生效**：`availableLanguages()` 来自 `catalogs` 键，`app.tsx` 设置页下拉会自动出现新语言；`languageNativeName()` 读各语言包的 `language.nativeName`。
4. **系统语言自动检测**：`detectLanguage()` 已做精确匹配 + 主语言回退；新增语言后，系统语言为 `ja-JP`/`tr-TR` 等会自动匹配。`es-LA` 这类非标准 BCP47 区域码需与系统语言精确匹配（如 `es-LA`）；系统若给 `es-MX` 会回退 `es-LA`（主语言 `es` 匹配）——`detectLanguage` 现有逻辑已覆盖。
5. **持久化与校验**：`/ui/api/shell-language` 的 `SHELL_LANGUAGE_PATTERN` 已接受 `zh-TW`、`es-LA`、`pt-BR` 等格式；无需改协议。仅需确认 `writeShellLanguage` 存的值属于当前 `availableLanguages()`（可在 `setLanguage` 已有 `isKnownLanguage` 检查基础上，服务端也可加白名单）。
6. **内核界面文案**：MlioNix 已有独立 `browserUiLocaleSettings`（`--mlionix-ui-locale`）。若要让内核菜单/设置页文案跟随新的软件语言，把可选值扩展到同一组 BCP47 并同步选择；**绝不修改 `profile.locale` 指纹语言**。若仍沿用「内核 UI 文案默认简体中文」，可在切换软件语言时提示用户「内核界面文案需重启/另行设置」。
7. **原生托盘/菜单**：`src-tauri/src/lib.rs` 的托盘菜单目前硬编码中文；如需跟随界面语言，新增 Tauri 命令（如 `set_tray_language(lang)`）按语言重建 `MenuItem` 文案（至少 en-US/zh-CN/zh-TW/ja-JP/ru-RU 等 10 种），或接受「托盘保持中文」的降级方案并在文档注明。
8. **测试**：在 `web/i18n.test.ts` 增加新语言检测/翻译用例；跑 `bun test`、`bun run typecheck`、`bun run i18n:locales:check`；手工在设置页逐个切换 10 种语言，确认即时生效、重启后仍保持（`/ui/api/shell-language` 水合）、缺键回退英文。

### 7.4 与 MoreLogin 的差异对照

| 能力 | MoreLogin | MlioNix 现状/改造建议 |
|---|---|---|
| 语言数量 | 10 种（含 zh-TW、tr-TR、vi-VN、es-LA、pt-BR、ja-JP、uk-UA） | 现有 3 种，补 7 种即可对齐 |
| 资源组织 | 渲染端内嵌 10 个 JSON.parse 字符串（umi.js 87083）；主进程 10 个 index.json（52 键） | `web/locales/<bcp47>.json` + 自动生成 registry；主进程/Tauri 文案需另处理 |
| i18n 框架 | i18next + antd + dayjs + monaco 多子系统各自 locale | 自研 `translate()`（当前语言→en-US→源文案，支持 `{name}`/`{{name}}`）；无需引入 i18next |
| 持久化 | `localStorage['lang']` + `CoreBrowser.locale`（主进程） | `localStorage['mlionix.shell.language']` + `/ui/api/shell-language`（服务端 JSON 持久化）——已满足跨重启 |
| 切换 UX | 下拉选择 → 确认弹窗「立即重启 / 稍后重启」；立即重启 = `relaunch()`，稍后 = `reload()` | 设置页下拉即时切换（`setLanguage` 立即更新 React state），无确认弹窗；如内核 UI 语言联动可加「立即重启/稍后」提示 |
| 内核文案 | 跟随客户端语言，需重启内核生效 | `--mlionix-ui-locale` 独立开关，已与指纹语言分离（更优，保持） |
| 指纹语言 | 每环境独立（env-kit 下发 locale/languages） | `profile.locale` 独立，保持不动 |
| 原生层 | 10 个 i18n/index.json | Tauri 托盘菜单硬编码中文，可选改造 |

---

## 8. 验收清单

- [ ] 设置页语言下拉出现全部 10 种语言，原生名正确（简体中文/繁體中文/English/日本語/Türkçe/Tiếng Việt/Español (Latinoamérica)/Português (Brasil)/Русский/Українська）。
- [ ] 切换任一语言后主界面立即更新（无需整页刷新，或按所选 UX 重载）。
- [ ] 重启 MlioNix 后语言保持（`/ui/api/shell-language` 水合生效）。
- [ ] 缺翻译键回退 `en-US`，不出现空白或键名。
- [ ] 切换界面语言后，各环境 `navigator.language`/`Accept-Language` 与 `profile.locale` **完全不变**（指纹隔离回归）。
- [ ] `bun run i18n:locales:check`、`bun test`、`bun run typecheck` 全部通过。
- [ ] （若做内核文案联动）重启内核后内核菜单/设置页文案为新语言，且指纹检测页与改造前一致。
- [ ] （若做托盘本地化）托盘菜单随语言变化，重启后保持。

---

## 9. 参考文件索引

| 内容 | 位置 |
|---|---|
| 渲染端语言配置（RT/ZP/Mn/PG/z$/k$） | `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\umi.js` 模块 87083（字符偏移 ≈1,394,242） |
| 渲染端语言工具（Kd/i_/PC/It） | 同上 模块 81321（≈6,379,679） |
| 应用服务桥接（setClientLanguage/restartApplication/reloadWindow） | 同上 模块 44818（≈511,646） |
| 语言切换组件 + 确认弹窗 | `F:\MoreLoginPlus\2.76.0.0\resources\assets\home\resource\8005.adffbf16.async.js` 模块 90095（≈6,381） |
| 主进程/原生层 10 个语言包 | `F:\MoreLoginPlus\2.76.0.0\resources\assets\i18n\<zh-CN|zh-TW|en-US|ja-JP|tr-TR|vi-VN|es-LA|pt-BR|ru-RU|uk-UA>\index.json` |
| 环境指纹语言下发（与 UI 语言分离证据） | `%APPDATA%\MoreLogin\logs\env-kit.2026-12-23.out`：`->update env ... locale:"en-US" languages:"en-US,en"` |
| MlioNix 现有 i18n 实现 | `web/i18n.tsx`、`web/locales/*.json`、`web/locales/registry.ts`、`scripts/generate-locale-registry.mjs` |
| MlioNix 语言持久化接口 | `web/api.ts`（fetchShellLanguage/saveShellLanguage）、`ui.ts`（readShellLanguage/writeShellLanguage、`/ui/api/shell-language`） |
| MlioNix 设置页语言下拉 | `web/app.tsx` 约 7393–7400 行（`availableLanguages()` / `languageNativeName()` / `setLanguage` 约 2908 行） |
| MlioNix 内核界面语言（独立开关） | `launcher.ts` 约 7292 `buildUiLocaleSwitches`、5150 `resolveBrowserUiLocaleSettings`；`patches/chromium-155-mlionix-ui-locale.patch`、`patches/MLIONIX_UI_LOCALE_BUILD_GUIDE.md` |
| MlioNix 托盘硬编码中文 | `src-tauri/src/lib.rs` 约 1242/1244 行 |

---

## 10. 限制说明

- MoreLogin 主进程为 Electron `app.asar` 内 V8 字节码，`CoreBrowser.locale` 的主进程实现与持久化文件未反编译到源码级；本文对主进程侧只确认了 `get/set/getList/relaunch/reload` 桥接契约与 `i18n/*/index.json` 文件结构。
- 模块偏移为对 `umi.js` 的字符偏移（非行号），随版本可能变化；以模块 ID 为准。
- 还原代码中的压缩变量名（`$`/`ee`/`te`/`X`/…、`ce/le/ue/…`、`w/k/b/v/y`）与原文一致，移植时按语义重命名。
