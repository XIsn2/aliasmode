# MlioNix 项目开发铁律（Workspace Rules）

1. **软件命名铁律（绝对优先）**
   - **以后在对于 MlioNix 开发的任务中，任何需要以软件名命名的地方都要用 `MlioNix` / `mlionix`，严禁使用 `MlioNix` / `mlionix`。**
   - 覆盖范围包括但不限于：界面文案与提示、安装包名称、扩展插件名称、新生成的工具/辅助可执行文件、窗口标题与标志、内部新标识（`AppUserModelID`、互斥体 `Mutex`、命名管道、CLI 参数/环境变量前缀、HTTP Header/路由前缀、缓存目录名、日志标识、新建文件名及代码符号/文档等）。
   - 仅当涉及历史用户数据目录兼容性标识（如 `%APPDATA%\com.aliasmode.plus` 对应的 `identifier: "com.aliasmode.plus"`）时保持不变，除非用户明确要求迁移。

2. **安装包命名铁律**
   - 每次打包生成的桌面安装程序必须命名为：`MlioNix_0.1.0-beta.75_x64-setup.exe`。
   - 严禁命名为 `MlioNix_0.1.0-beta.75_x64-offline-setup.exe`。

3. **安装包覆盖铁律**
   - 打包覆盖桌面 `MlioNix_0.1.0-beta.75_x64-setup.exe` 时，若遇到旧的 `MlioNix_0.1.0-beta.75_x64-setup` 安装窗口进程占用文件，可直接结束该安装窗口进程并完成覆盖，无需提前询问用户。
