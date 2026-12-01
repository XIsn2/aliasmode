# 方案 2：Chromium 155 浏览器工具栏环境编号显示（`--mlionix-toolbar-no`）编译与部署指南

MlioNix 主程序（`launcher.ts`）现已打通完整数据传递：每次启动非无头 Chromium 环境时，都会自动向浏览器进程传入当前环境对应的编号与悬停提示：

```text
--mlionix-toolbar-no=<环境编号>
--mlionix-toolbar-tooltip=<环境名称 (#编号 · 环境ID)>
```

- 每个环境窗口是独立的浏览器进程（独立 `--user-data-dir` 与独立命令行参数），同时打开多个窗口时各自显示独立编号，互不串号。
- 原版预编译内核会安全忽略未知 `--mlionix-*` 参数（零报错、零指纹副作用）；应用下方补丁编译出新版内核后即刻在**刷新按钮（↻）右侧与网址栏（Omnibox）左侧之间**原生渲染极简纯文字编号。

---

## 一、补丁设计细节

补丁文件：[chromium-155-mlionix-toolbar-no.patch](./chromium-155-mlionix-toolbar-no.patch)

| 设计项 | 实现方式 |
| :--- | :--- |
| **精确位置** | 在 `ToolbarView::Init()` 中，紧随 `reload_` 添加 `mlionix_toolbar_no_label_` 到 `container_view_`（`location_bar_` 之前） |
| **极简原生风格** | 纯 `views::Label` 文字，透明背景（`SK_ColorTRANSPARENT`）、无边框、无胶囊底色 |
| **字体与深浅色** | 系统无衬线字体 ~13px Medium；使用 `kColorToolbarButtonIcon` Token，浅色模式下与刷新图标同为深灰，深色模式下自动切换浅灰 |
| **自适应防截断** | `SetElideBehavior(gfx::NO_ELIDE)` + `FlexSpecification(kPreferred, kPreferred)` + 左右各 `7px` 留白；1 位数（`0`）到 6 位数（`106440`）由 Chromium 原生 `FlexLayout` 自动推开并缩短网址栏，绝不截断、不遮挡 |
| **悬停 Tooltip** | 读取 `--mlionix-toolbar-tooltip`，鼠标悬停展示完整环境名称、编号与环境 ID |

---

## 二、编译自定义 Chromium 155 内核

### 方式 A：GitHub Actions 云端编译（推荐，无需本地 100GB 磁盘）

1. **Fork 内核仓库**
   - 打开 `https://github.com/aliasmode/aliasmode-chromium`
   - Fork 到你的 GitHub 账号，并切到标签 `v155.0.8059.85-aliasmode.5`（对应当前内置内核版本）。
2. **合入补丁**
   - 将 [chromium-155-mlionix-toolbar-no.patch](./chromium-155-mlionix-toolbar-no.patch) 复制到内核仓库的补丁目录（如 `patches/aliasmode/`），并在补丁清单（`series`）末尾追加一行：
     ```text
     aliasmode/chromium-155-mlionix-toolbar-no.patch
     ```
   - 若上游 `toolbar_view.cc` 的上下文行号略有偏移，确认两点即可：
     1. 头文件声明：`raw_ptr<views::Label> mlionix_toolbar_no_label_ = nullptr;` 放在 `reload_` 下方；
     2. 初始化代码：紧跟 `reload_ = container_view_->AddChildView(std::move(reload));` 之后、`home_` / `location_bar_` 之前插入。
3. **触发 Windows x64 构建**
   - 在 Fork 仓库的 **Actions** 页面运行 Windows x64 编译 workflow，构建完成后下载 `aliasmode-chromium-155.0.8059.85-windows-x64.zip`。

### 方式 B：本地编译（已有 Chromium 源码树）

```bash
git apply /path/to/patches/chromium-155-mlionix-toolbar-no.patch
autoninja -C out/Release chrome
```

---

## 三、在 MlioNix 中加载与验收

### 1. 快速本地联调（不改代码、不触发重新下载）

将编译出的内核解压到任意本地目录（例如 `D:\mlionix-custom-chromium\`），先计算 `chrome.exe` 的 SHA-256：

```powershell
(Get-FileHash "D:\mlionix-custom-chromium\chrome.exe" -Algorithm SHA256).Hash.ToLower()
```

设置环境变量后启动 MlioNix 即可直接加载你的定制内核（同时保持完整的 SHA-256 完整性校验）：

```powershell
$env:MLIONIX_CUSTOM_CHROMIUM_BIN = "D:\mlionix-custom-chromium\chrome.exe"
$env:MLIONIX_CUSTOM_CHROMIUM_SHA256 = "<上面输出的64位小写sha256>"
```

### 2. 正式内置分发

当你确认验收通过、准备打包给所有用户分发时：
1. 将编译好的 `aliasmode-chromium-155.0.8059.85-windows-x64.zip` 上传至你的 Release / 对象存储。
2. 更新 `aliasmode-chromium.ts` 中 `WINDOWS_BUILD` 的：
   - `url`（新压缩包下载地址）
   - `size`（压缩包字节数）
   - `archiveSha256`（压缩包 SHA-256）
   - `executableSha256`（`chrome.exe` SHA-256）
3. 重新编译 sidecar 并打包安装包即可。

---

## 四、验收测试清单

编译完成后请逐项验证：

1. **多位数自适应**：分别将 3 个环境的自定义编号设置为 `0`（1 位数）、`108`（3 位数）、`10644`（5 位数），逐个打开确认编号紧邻刷新按钮右侧、无截断、不遮挡网址栏左端图标。
2. **多窗口并发隔离**：同时打开 2 个以上不同编号的环境窗口，确认每个窗口左上角显示各自对应的编号，悬停时 Tooltip 展示对应环境名称与 ID，互不串号。
3. **缩放与主题适配**：拖拽改变窗口宽度、最大化/还原、在 Windows 125% / 150% 高 DPI 显示器下查看清晰度与垂直居中对齐，并切换浅色/深色系统主题确认文字颜色自动适配。
