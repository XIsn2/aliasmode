# 方案 B：Chromium 155 网址栏左侧自定义胶囊（`--mlionix-omnibox-label`）云端编译指南

MlioNix 主程序（`launcher.ts`）现已内置传参：启动环境时会自动根据「设置 → 环境页标识显示（环境名 / 编号）」向 Chromium 155 传入：

```text
--mlionix-omnibox-label=<环境名或编号>
```

> 原版内核会安全忽略该参数（零报错、零指纹副作用）；一旦用下面步骤云端编译出新版 `chrome.dll` 替换本地运行库，所有 `https://` 网页的网址栏最左侧都会原生显示 `[图标 环境名/编号]` 胶囊并自动缩短网址输入框，**无需再次升级 MlioNix 主程序**。

---

## 一、云端编译步骤（GitHub Actions，无需本地 100GB Chromium 源码）

1. **Fork 内核仓库**
   - 打开 `https://github.com/aliasmode/aliasmode-chromium`
   - Fork 到你自己的 GitHub 账号，并切到标签 `v155.0.8059.85-aliasmode.5`（对应当前内置内核版本）。

2. **加入本仓库提供的 C++ 补丁**
   - 将 [chromium-155-mlionix-omnibox-label.patch](./chromium-155-mlionix-omnibox-label.patch) 复制到 `aliasmode-chromium` 的补丁目录（如 `patches/aliasmode/`），并在补丁列表文件（`series`）末尾追加一行：
     ```text
     aliasmode/chromium-155-mlionix-omnibox-label.patch
     ```
   - 如 `LocationIconView::GetText()` / `GetShowText()` 行号在具体 commit 略有偏移，只需确保补丁中两处逻辑位于 `LocationIconView::GetText()` 与 `LocationIconView::GetShowText()` 内（位于 `if (delegate_->IsEditingOrEmpty())` 之后即可）。

3. **触发 Windows x64 云端编译**
   - 在你 Fork 的仓库 → **Actions** 页面，手动运行 Windows x64 编译工作流（或在 tag/release workflow 中只启用 `windows-x64`）。
   - 编译完成后下载产物 `aliasmode-chromium-155.0.8059.85-windows-x64.zip`。

---

## 二、替换本地运行库并生效

1. 先关闭所有已打开的 MlioNix 浏览器窗口。
2. 解压刚编译好的 `aliasmode-chromium-155.0.8059.85-windows-x64.zip`，将其中的 `chrome.dll`（及 `chrome.exe`）覆盖到：
   ```text
   C:\Users\ZhiHao\AppData\Roaming\com.aliasmode.plus\runtimes\chromium-155.0.8059.85-aliasmode.5\
   ```
3. 如果需要让 MlioNix 校验并分发该定制内核，只需把新包的 `size`、`archiveSha256`、`executableSha256` 更新到 `aliasmode-chromium.ts` 中的 `WINDOWS_BUILD` 即可。
4. 重新打开任意环境，即可在任何 `https://` 网页的网址栏最左侧看到原生长胶囊（同时保留完整安全锁/站点设置点击菜单与零遮挡网址排版）。
