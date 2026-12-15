# MlioNix Chrome 155 定制内核完整编译与清痕指南

本指南一次性解决以下 4 项内核级改造：
1. **彻底去除所有 `AliasMode` / `aliasmode` 残留痕迹**（替换为 **`MlioNix`** / **`MlioNix Chrome`**）。
2. **彻底隐藏网址栏左侧品牌字样**（去掉 `chrome://settings`、`chrome://newtab` 等内部页地址栏左侧的 `AliasMode Chromium` / `MlioNix Chrome` 胶囊文字）。
3. **浏览器界面中文 + 网页指纹纯英文/匹配 IP**（新增 `--mlionix-ui-locale=zh-CN`，零泄露双 `.pak` 隔离）。
4. **工具栏编号保留**（保留 `--mlionix-toolbar-no` 在刷新按钮右侧展示环境编号，同时升级开关前缀 `--aliasmode-window-label` → `--mlionix-window-label`、`--aliasmode-keep-alive` → `--mlionix-keep-alive`）。

---

## 一、从现有二进制审计出的全部 `AliasMode` 痕迹清单

对 `chromium-155.0.8059.85-aliasmode.5` 全目录扫描，共定位到以下 6 处残留（**除此之外均为原生 Chromium/指纹代码，无其他 AliasMode 残留**）：

| 序号 | 所在文件 | 原始残留内容 | 清理/替换目标 |
| :--- | :--- | :--- | :--- |
| 1 | `chrome.exe`、`chrome.dll`、`chrome_elf.dll`、`chrome_proxy.exe`、`chrome_wer.dll` PE 版本资源 | `CompanyName=AliasMode`、`CompanyShortName=AliasMode` | `MlioNix` |
| 2 | `locales/*.pak`（共 55 个语言包） | `IDS_PRODUCT_NAME` / `IDS_SHORT_PRODUCT_NAME` = `AliasMode Chromium` | `MlioNix Chrome` |
| 3 | `chrome.dll` 窗口标题开关 | `--aliasmode-window-label` | `--mlionix-window-label` |
| 4 | `chrome.dll` 后台保活开关 | `--aliasmode-keep-alive` | `--mlionix-keep-alive` |
| 5 | `chrome.dll` 语音清单标识 | `AliasMode Firefox voice manifest` | `MlioNix Firefox voice manifest` |
| 6 | `chrome.dll` 字体/数据路径前缀 | `aliasmode/`（CJK 字体补丁旁路路径） | `mlionix/` |

---

## 二、4 个核心补丁文件说明

仓库 `patches/` 目录已备齐全部可直接合入的补丁与一键脚本：

| 文件 | 作用 |
| :--- | :--- |
| [chromium-155-mlionix-branding.patch](./chromium-155-mlionix-branding.patch) | 修改 `chrome/app/theme/chromium/BRANDING`，把所有二进制文件属性与 55 个语言包中的 `AliasMode Chromium` 改为 `MlioNix Chrome`、`CompanyName` 改为 `MlioNix` |
| [chromium-155-mlionix-hide-omnibox-brand.patch](./chromium-155-mlionix-hide-omnibox-brand.patch) | 修改 `location_icon_view.cc`，彻底取消 `chrome://` / `chrome-untrusted://` 页面在网址栏左侧渲染品牌文字（不再显示 `MlioNix Chrome` 或 `AliasMode Chromium`） |
| [chromium-155-mlionix-toolbar-no.patch](./chromium-155-mlionix-toolbar-no.patch) | 在刷新按钮右侧渲染极简环境编号 `--mlionix-toolbar-no` |
| [chromium-155-mlionix-ui-locale.patch](./chromium-155-mlionix-ui-locale.patch) | 新增 `--mlionix-ui-locale=zh-CN`，仅让 Browser 主进程展示简体中文界面，子进程/网页指纹/验证提示/控件宽度 100% 保持 IP 匹配语言（如 `en-US`） |
| [rebrand-chromium-repo-to-mlionix.mjs](./rebrand-chromium-repo-to-mlionix.mjs) | **一键自动清痕 + 安装补丁脚本**：自动清理原内核仓库里全部剩余 `aliasmode` 字样、删除旧的 omnibox 文字胶囊补丁、写入以上 4 个新补丁并更新 `series` |

---

## 三、编译新内核的详细步骤

### 方案 A：GitHub Actions 云端编译（推荐，无需本机 100GB Chromium 源码）

1. **Fork 并克隆你的 Chromium 155 构建仓库**：
   - 将你的 Chromium 155 定制内核仓库（当前对应 `v155.0.8059.85-aliasmode.5`）克隆到本机目录，例如 `D:\mlionix-chromium-build`：
     ```powershell
     git clone https://github.com/<你的GitHub用户名>/<你的chromium构建仓库>.git D:\mlionix-chromium-build
     ```

2. **运行一键清痕与补丁注入脚本**：
   In `e:\Antigravity_Acc2\Home\.gemini\antigravity\scratch\aliasmode` 目录执行（可先加 `--dry-run` 预览改动）：
   ```powershell
   bun patches/rebrand-chromium-repo-to-mlionix.mjs D:\mlionix-chromium-build --dry-run
   bun patches/rebrand-chromium-repo-to-mlionix.mjs D:\mlionix-chromium-build
   ```
   脚本会自动完成：
   - 替换原仓库所有 `.patch` / 源码 / workflow 中的 `AliasMode Chromium` → `MlioNix Chrome`、`aliasmode-window-label` → `mlionix-window-label`、`aliasmode-keep-alive` → `mlionix-keep-alive`、`AliasMode` → `MlioNix`、`aliasmode/` → `mlionix/`；
   - 自动删除如果存在过的旧 `chromium-155-mlionix-omnibox-label.patch`；
   - 自动复制以上 4 个 `chromium-155-mlionix-*.patch` 并注册到 `series` 补丁序列末尾；
   - 最后自动复查整个仓库是否还有非 URL 的 `aliasmode` 残留并打印报告。

   > **重要人工复核点**（如原仓库已有历史 `BRANDING` 补丁）：
   > 如果脚本报告里看到原仓库原本就已经有一个修改 `chrome/app/theme/chromium/BRANDING` 的补丁（在前面已被脚本替换成 `MlioNix Chrome`），**两者改同一个文件可能冲突**。此时保留其中一份即可（建议在 `series` 中只保留 `chromium-155-mlionix-branding.patch`，或直接确认原补丁已经改成 `MlioNix Chrome` 后把重复那条从 `series` 去掉）。

3. **提交并触发 GitHub Actions 编译（Windows x64）**：
   ```powershell
   cd D:\mlionix-chromium-build
   git add -A
   git commit -m "rebrand: MlioNix Chrome 155, hide omnibox brand chip, zero-leak zh-CN UI locale"
   git push
   ```
   - 打开 GitHub 仓库的 **Actions** 页面，运行 Windows x64 编译 workflow。
   - 等待编译完成，下载生成的压缩包（如 `mlionix-chrome-155.0.8059.85-windows-x64.zip`）。

### 方案 B：已有 Chromium 155 本地源码树编译

```bash
# 1. 对你现有的定制补丁先跑一遍 clear/rebrand 脚本或手动替换 aliasmode -> mlionix
# 2. 按顺序合入这 4 个补丁：
git apply patches/chromium-155-mlionix-branding.patch
git apply patches/chromium-155-mlionix-hide-omnibox-brand.patch
git apply patches/chromium-155-mlionix-toolbar-no.patch
git apply patches/chromium-155-mlionix-ui-locale.patch
# 3. 增量编译：
autoninja -C out/Release chrome chrome_elf chrome_proxy chrome_wer
```

---

## 四、编译后联调、清痕复检与正式集成

### 1. 本机快速联调（无需改 MlioNix 代码即可先实测）

解压下载的新内核到例如 `D:\mlionix-custom-chromium\`，运行 PowerShell 设置临时环境变量启动 MlioNix：

```powershell
(Get-FileHash "D:\mlionix-custom-chromium\chrome.exe" -Algorithm SHA256).Hash.ToLower()
$env:MLIONIX_CUSTOM_CHROMIUM_BIN = "D:\mlionix-custom-chromium\chrome.exe"
$env:MLIONIX_CUSTOM_CHROMIUM_SHA256 = "<上面输出的64位小写sha256>"
```

### 2. 一键扫描新内核确保零 `AliasMode` 残留

```powershell
bun -e '
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
const root = "D:\\mlionix-custom-chromium";
const walk = (d: string): string[] => readdirSync(d).flatMap(n => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
for (const f of walk(root)) {
  const b = readFileSync(f);
  if (/aliasmode/i.test(b.toString("latin1")) || /aliasmode/i.test(b.toString("utf16le"))) {
    console.log("HIT:", relative(root, f));
  }
}
console.log("SCAN DONE");
'
```
预期输出：只有 `SCAN DONE`，没有任何 `HIT:`。

### 3. 界面与反检测 4 项肉眼/自动化必检
1. 打开 `chrome://settings/`：
   - 左侧设置栏与全部菜单为**简体中文**（不再是英文 `Settings`）；
   - 地址栏左侧为干净图标，**无 `AliasMode Chromium` / `MlioNix Chrome` 字样**；
   - 刷新按钮右侧仍正确显示环境编号（如 `5`）。
2. 文件属性右键查看 `chrome.exe` / `chrome.dll` →「详细信息」：公司名称为 `MlioNix`，产品名称为 `MlioNix Chrome`。
3. 访问任意检测站或执行探针：`Accept-Language`、`navigator.language`、`Intl.*`、`input.validationMessage === "Please fill out this field."` 全部与 IP 匹配语言（如 `en-US`）100% 一致。

### 4. 正式合入 MlioNix 安装包自动下载源
当你把编译好的新内核 zip 上传到新的 GitHub Release 后，只需把新包 URL、`size`、`archiveSha256`、`executableSha256` 告诉我们（或更新 [mlionix-chromium.ts](../mlionix-chromium.ts) 的 `WINDOWS_BUILD`），即可让所有新装用户自动拉取这版纯正的 **MlioNix Chrome 155**。
