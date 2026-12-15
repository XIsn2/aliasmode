# Chromium 155 浏览器界面语言解耦（`--mlionix-ui-locale`）编译与验收指南

MlioNix 主程序（`launcher.ts`）现已全链路打通「**浏览器界面语言与网页指纹语言彻底分离**」功能：

- 全球指纹语言参数（`--fingerprint-locale=<IP匹配语言>`，例如 `en-US`）保持原有逻辑，按代理出口 IP / 手动配置自动下发；
- 新增「设置 → 浏览器界面语言」（默认固定 **`简体中文 (zh-CN)`**，也可切换为繁体中文、跟随指纹语言等），每次启动有头环境时，若界面语言与指纹语言不同，主程序会自动向 Chromium 传入：
  ```text
  --mlionix-ui-locale=zh-CN
  ```
  并在启动前将 `Default/Preferences` 中的 `intl.accept_languages` / `intl.selected_languages` 对齐为指纹语言（如 `en-US,en`）。

> 旧版未合入补丁的 Chromium 内核会安全忽略未知 `--mlionix-*` 参数（零报错、零副作用）；合入本补丁编译后即可实现 **100% 零指纹泄露的中文界面**。

---

## 一、双 `.pak` 零泄露架构设计

补丁文件：[chromium-155-mlionix-ui-locale.patch](./chromium-155-mlionix-ui-locale.patch)

| 进程 / 模块 | 语言数据源 | 实际效果 |
| :--- | :--- | :--- |
| **Browser 主进程**（`--type` 为空） | UI 字符串：`locales/zh-CN.pak` | 标签栏（新标签页）、右键菜单、三点菜单、书签、下载、`chrome://settings` 全部原生显示简体中文 |
| **Browser 进程 Web 偏好默认值** | 回落读取 `fingerprint_locale_resources_data_`（如 `en-US.pak`）+ MlioNix 写入 `intl.accept_languages` | 杜绝 `zh-CN.pak` 中的 `IDS_DEFAULT_ENCODING=GBK`、`IDS_ACCEPT_LANGUAGES=zh-CN` 与中文字体默认偏好污染新环境 |
| **Application Locale / ICU / 环境变量** | `LoadLocaleResources()` 返回值严格保持 `app_locale`（如 `en-US`） | `GetApplicationLocale()`、`LC_ALL/LANG`、传给子进程的 `--lang` 全部保持 `en-US` |
| **Renderer / Worker / Utility 子进程** | 跳过 `--mlionix-ui-locale`，直接加载 `locales/en-US.pak` | `navigator.language`、`Intl.*`、WebWorker、`input.validationMessage`、`<input type="submit/date">` 与纯英文内核 **100% 一致** |

---

## 二、编译自定义 Chromium 155 内核

### 方式 A：GitHub Actions 云端编译（推荐）

1. 打开你 Fork 的 `aliasmode/aliasmode-chromium` 仓库（标签 `v155.0.8059.85-aliasmode.5`）。
2. 将 [chromium-155-mlionix-ui-locale.patch](./chromium-155-mlionix-ui-locale.patch)（建议同时搭配 [chromium-155-mlionix-branding.patch](./chromium-155-mlionix-branding.patch)、[chromium-155-mlionix-hide-omnibox-brand.patch](./chromium-155-mlionix-hide-omnibox-brand.patch) 与 [chromium-155-mlionix-toolbar-no.patch](./chromium-155-mlionix-toolbar-no.patch)）复制到补丁目录（如 `patches/mlionix/`），并在 `series` 文件末尾追加。也可以直接使用全量攻略 [MLIONIX_CHROMIUM_155_BUILD_GUIDE.md](./MLIONIX_CHROMIUM_155_BUILD_GUIDE.md) 中的一键清痕脚本 [rebrand-chromium-repo-to-mlionix.mjs](./rebrand-chromium-repo-to-mlionix.mjs)。
3. 如果具体 commit 的上下文行号略有偏移，确认补丁中的 3 处逻辑即可：
   - `ui/base/resource/resource_bundle.h`：声明 `GetFingerprintLocalizedString(int resource_id) const` 与 `std::unique_ptr<ResourceHandle> fingerprint_locale_resources_data_;`。
   - `ui/base/resource/resource_bundle.cc`：仅在 `!cmd->HasSwitch("type") && cmd->HasSwitch("mlionix-ui-locale")` 时加载 `ui_pack` 到 `locale_resources_data_`，同时将原指纹 `.pak` 存入 `fingerprint_locale_resources_data_`，且 `LoadLocaleResources()` 仍然 `return app_locale;`。
   - `chrome/browser/ui/prefs/prefs_tab_helper.cc`：`RegisterFontFamilyMap` 与 `prefs::kDefaultCharset`（`IDS_DEFAULT_ENCODING`）改调 `ui::ResourceBundle::GetSharedInstance().GetFingerprintLocalizedString(...)`。
   > **注意**：`ResourceBundle::LoadDataPackFromLocalePath` 辅助函数名若在上游源码中写法不同（例如使用 `base::FilePath` 直接构建 `DataPack` 并 `LoadFromPath`），请沿用当前 `resource_bundle.cc` 中原有的 `DataPack` 加载调用方式，将同一 `DataPack` 加载逻辑分别加载 `locale_file_path` 与 `ui_pak_path`。
4. 触发 Actions Windows x64 构建并下载压缩包。

---

## 三、本地加载调试与正式分发

### 1. 本地快速联调（免改仓库配置、带 SHA-256 校验）

```powershell
(Get-FileHash "D:\mlionix-custom-chromium\chrome.exe" -Algorithm SHA256).Hash.ToLower()
$env:MLIONIX_CUSTOM_CHROMIUM_BIN = "D:\mlionix-custom-chromium\chrome.exe"
$env:MLIONIX_CUSTOM_CHROMIUM_SHA256 = "<上面输出的64位小写sha256>"
```

### 2. 正式分发更新

将新包上传至你的 Release 后，更新 [mlionix-chromium.ts](../mlionix-chromium.ts) 中 `WINDOWS_BUILD` 的 `url`、`size`、`archiveSha256`、`executableSha256`，重新编译安装程序即可。

---

## 四、8 项防泄露验收清单

编译并加载新版内核后（配置 `--fingerprint=12345 --fingerprint-locale=en-US --mlionix-ui-locale=zh-CN`），逐项核对以下指标 **必须全部通过**：

1. **浏览器 UI 中文**：新建标签页标题为「新标签页」、菜单为中文、`chrome://settings/` 页面标题为「设置」。
2. **HTTP 请求头**：所有页面与 `fetch()` 请求头 `Accept-Language` 为 `en-US,en;q=0.9`（无 `zh`）。
3. **JS 主线程**：`navigator.language === "en-US"`，`navigator.languages` 为 `["en-US", "en"]`。
4. **Intl API**：`Intl.DateTimeFormat().resolvedOptions().locale === "en-US"`，`NumberFormat` / `Collator` / `toLocaleString()` 均为美式英文格式。
5. **WebWorker / ServiceWorker**：Worker 内 `self.navigator.language` 与 `Intl` 均为 `en-US`。
6. **原生控件与表单校验提示（关键防泄露项）**：
   - 必填 `<input required>` 的 `validationMessage === "Please fill out this field."`（**绝不能是** `"请填写此字段。"`）
   - `<input type="submit">` 宽度约为 `58px`（英文 `"Submit"`，而非中文 `"提交"` 的 `43px`）
   - `<input type="date">` 为英文 `mm/dd/yyyy` 布局
7. **默认编码与网页字体**：`document.characterSet` 与默认字体不受 `zh-CN.pak` 影响。
8. **指纹检测站复测**：打开 BrowserScan / Pixelscan / CreepJS，语言与代理 IP 地区 100% 一致，无语言冲突告警。
