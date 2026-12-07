# MlioNix AI / 开发者与隔离沙箱接口文档

> **适用版本**：MlioNix `v0.1.0-beta.75+`（本地优先桌面运行时）
> **覆盖范围**：Local HTTP API（含安全治理、限流、幂等、文档工程）、临时环境（Ephemeral）、阅后即焚（SecretBroker）、本地 Stdio MCP 四档权限控制、统一 CLI（`mlionix-cli` / `mlionix-mcp`）、Agent Skills 与桌面管理控制台。

---

## 目录

1. [架构概览与安全边界](#1-架构概览与安全边界)
2. [认证、防跨站、限流、幂等与错误规范](#2-认证防跨站限流幂等与错误规范)
3. [Local HTTP API 完整参考](#3-local-http-api-完整参考)
4. [临时环境（Ephemeral）隔离沙箱 API](#4-临时环境ephemeral隔离沙箱-api)
5. [阅后即焚（SecretBroker）API](#5-阅后即焚secretbrokerapi)
6. [本地 MCP 服务与四档权限分级](#6-本地-mcp-服务与四档权限分级)
7. [统一命令行工具 CLI 参考](#7-统一命令行工具-cli-参考)
8. [Agent Skills、安装提示词与桌面控制台](#8-agent-skills安装提示词与桌面控制台)
9. [5 分钟 Quickstart](#9-5-分钟-quickstart)
10. [常见错误排障指南](#10-常见错误排障指南)

---

## 1. 架构概览与安全边界

MlioNix 的本地 AI 与开发者体系严格遵循**“控制面与运行面分离、外部 AI 最小权限、凭证零落盘脱敏”**四项原则：

```mermaid
flowchart TB
    Client["外部脚本 / Python / Node / AI 客户端<br/>(Cursor, Claude, Codex, OpenClaw, Hermes)"]
    UI["MlioNix 桌面控制台<br/>智能体 → 面向 AI 智能体接入 / 开发者 API"]

    subgraph Guard["DevGovernance 安全治理底座"]
        Auth["Bearer Token 认证 + Origin/Host 防护"]
        RL["4 桶限流器 (read/lifecycle/mutate/high_risk)"]
        Idem["Idempotency-Key 幂等缓存 (SQLite)"]
        Policy["MCP 四档动态权限策略"]
        Audit["追加式脱敏审计 (dev_audit_events)"]
    end

    subgraph Runtime["隔离与执行引擎"]
        Main["主环境 Launcher / CDP"]
        Eph["临时环境 EphemeralManager (sess_*)<br/>关闭即毁 + 残留校验回执"]
        Sec["阅后即焚 SecretBroker (sec_*)<br/>仅 RAM Buffer 驻留，用完填零"]
        MCP["本地 Stdio MCP Host<br/>(外部受策略约束 / 内置助手全功能)"]
    end

    Client -->|HTTP 127.0.0.1:50400| Guard --> Main & Eph & Sec
    Client -->|Stdio MCP| MCP --> Policy
    UI -->|/ui/api/dev/*| Guard
```

### 核心安全边界
1. **仅绑定回环地址**：所有 API、MCP、调试端口仅绑定 `127.0.0.1` / `localhost` / `[::1]`，所有 HTTP 入口严格校验回环 `Host` 头（防御 DNS Rebinding）。
2. **防跨站与本地未授权访问（CSRF / UI Nonce）**：任何来自外部网页（如非回环 `Origin`、`Origin: null` 或 `Sec-Fetch-Site: cross-site`）的请求均会被 `403 AUTHORIZATION_DENIED` 拦截；桌面端 `/ui/api/dev/*`、`/ui/api/ephemeral*`、`/ui/api/secrets*` 额外校验桌面 WebView 注入的随机 `X-MlioNix-UI-Nonce`（或 Local API Bearer Token）。
3. **默认开启 Token 认证**：首次启动自动生成 256-bit 随机令牌 `mlnx_local_<48位hex>`（Windows 下额外设置仅当前用户可访问的 NTFS ACL）；同步器（`mlio-sync-engine.exe`）由主进程通过最小白名单环境变量注入鉴权并在构造后立即从子进程环境擦除，`BaseUrl` 严格锁定 `http://` 回环地址且禁用重定向。
4. **脱敏红线**：Bearer Token、代理密码、`wss://.../devtools/...`、Cookie 明文、TOTP 密钥与本地磁盘绝对路径绝不写入 `dev_audit_events`、`burn_audit_events`、错误响应或界面返回。
5. **硬隔离存储**：临时环境（`ephemeral_sessions` / `ephemeral_cleanup_receipts`）与即焚对象（`burn_secrets` / `burn_audit_events`）绝不混入主环境表 `profiles` 或回收站，也不触发云同步与同步器。

---

## 2. 认证、防跨站、限流、幂等与错误规范

### 2.1 Bearer Token 认证与自动发现

默认开启强认证（可在控制台 **「智能体 → 开发者 API / CLI」** 查看、复制、轮换、吊销，或显式切换为「兼容免鉴权模式」）。

支持以下两种请求头传参（推荐第一种）：

```http
Authorization: Bearer mlnx_local_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

或：

```http
X-MlioNix-Token: mlnx_local_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

- **本机自动发现路径**：MlioNix 会在本地数据目录（Windows 默认为 `%APPDATA%\com.aliasmode.plus\.mlionix-local-token`）以仅当前用户可读权限保存当前激活令牌，供本机 CLI（`mlionix-cli`）自动读取；一旦在控制台点击「立即吊销」，该文件立即删除。
- **公开只读文档白名单**：`GET /api/openapi.json`、`GET /llms.txt`、`GET /llms-full.txt` 允许同机回环直接访问（仅暴露接口契约，不包含任何令牌或用户数据）。
- **兼容免鉴权模式（`legacyCompatNoAuth`）**：默认 `false`。开启后仅放行未吊销状态下的历史无头脚本；若令牌已被吊销（`revoked: true`），即使开启兼容模式仍强制拒绝（`401`）。

### 2.2 分桶限流机制

不同成本的接口使用独立滑动时间窗（`60s`），超限后返回 HTTP `429 RATE_LIMITED` 并附带 `Retry-After: <秒>` 响应头：

| 桶名 | 适用范围 | 额度（每分钟） |
|---|---|---|
| `read` | 状态、分页、查找、详情、代理/分组/标签、只读列表 | **300 次 / 60s** |
| `lifecycle` | 浏览器与临时会话启停（`/api/env/start\|stop\|close`、`/api/v1/browser/start\|stop`、`/api/v1/ephemeral/*`、`/api/v1/sessions/*`） | **60 次 / 60s** |
| `mutate` | 创建、更新、删除、导入 Cookie、清缓存 | **30 次 / 60s** |
| `high_risk` | 明文 Cookie 导出、即焚保险箱 `/api/v1/secrets*` | **15 次 / 60s** |

### 2.3 幂等控制与回执（`Idempotency-Key`）

写操作（`/api/env/create`、`/api/env/create/quick`、`/api/env/update`、`/api/env/delete`、`/api/v1/ephemeral/profiles`、`/api/v1/sessions/*/complete`、`/api/v1/secrets*`）均支持请求头：

```http
Idempotency-Key: job-20261206-001
```

- **同 Key + 同请求路径与请求体（SHA-256 一致）**：普通写接口直接重放首次结果（`Idempotency-Replayed: true`），不重复创建；但 **`POST /api/v1/secrets/{secretId}/consume` 严格单次读取，禁止在幂等缓存中重放敏感明文**（重复消费将返回已焚毁/已消费错误）。
- **同 Key + 不同请求方法/路径/请求体**：返回 `409 CONFLICT_LOCKED`。
- **回执主动查询**：超时后请勿盲目重试，先调用 `GET /api/requests/{idempotency_key}` 确认执行状态。

### 2.4 统一响应信封与错误码体系

#### 成功响应
Control API 沿用统一信封：

```json
{
  "code": 0,
  "msg": "success",
  "data": { ... }
}
```

#### 结构化错误响应
认证失败、限流、幂等冲突、策略拒绝及新增治理/沙箱接口返回标准 HTTP 状态码及结构化 `error` 对象（客户端应同时检查 HTTP 状态码与 `code`/`error`）：

```json
{
  "code": -1,
  "msg": "Rate limit exceeded for bucket \"mutate\" (30/min)",
  "data": {},
  "error": {
    "class": "RATE_LIMITED",
    "code": "RATE_LIMITED",
    "message": "Rate limit exceeded for bucket \"mutate\" (30/min)",
    "retryable": true,
    "retry_after_ms": 12000,
    "request_id": "req_a1b2c3d4e5f6"
  }
}
```

| 错误码 (`error.code`) | 典型 HTTP 状态 | 含义与处理建议 |
|---|---|---|
| `AUTHENTICATION_FAILED` | `401` | 缺少 Token、Token 已轮换失效或已吊销 |
| `AUTHORIZATION_DENIED` | `403` | 跨站 `Origin`、非法 `Host` 或高敏接口（如 Cookie 导出）未开启授权 |
| `TOOL_DISABLED_BY_POLICY` | MCP Error | 外部 MCP 工具所属权限档未开启（如页面动作档或高风险档） |
| `INVALID_ARGUMENT` | `400` | 参数缺失或格式非法 |
| `NOT_FOUND` | `404` | 环境、会话、回执或即焚对象不存在 |
| `CONFLICT_LOCKED` | `409` | 幂等键参数冲突、运行中的环境禁止编辑、或并发锁冲突 |
| `AMBIGUOUS_MATCH` | CLI/AI | 按名称查找到多个候选环境，拒绝猜测并需人工指定 `profileId` |
| `RATE_LIMITED` | `429` | 命中限流桶，读取 `Retry-After` 等待重试 |
| `SECRET_ALREADY_CONSUMED` / `SECRET_BURNED` / `SECRET_EXPIRED` | `409` / `410` | 即焚对象已被读取消费、手动焚毁或超时/重启作废 |
| `CLEANUP_IN_PROGRESS` | `409` | 临时会话正在清理中（文件锁重试中），稍后查询回执 |

---

## 3. Local HTTP API 完整参考

默认基地址：`http://127.0.0.1:50400`

### 3.1 服务状态、文档与回执

| 方法与路径 | 限流桶 | 认证 | 说明 |
|---|---|---|---|
| `GET /api/status` | `read` | 需要 | 返回版本号 `version`、并发准入统计 `admission`、当前认证状态 `auth` 与限流桶配置 `rateLimits` |
| `GET /api/v1/status` / `GET /status` | `read` | 需要 | AdsPower 兼容健康检查（返回 `{"code":0,"msg":"success","data":{...}}`） |
| `GET /api/openapi.json` | `read` | **免鉴权（仅回环）** | 动态生成的 OpenAPI 3.1.0 规范文档（含 BearerAuth 声明与全部核心端点） |
| `GET /llms.txt` | `read` | **免鉴权（仅回环）** | 面向 AI 编程助手的精简 Markdown 索引与安全守则 |
| `GET /llms-full.txt` | `read` | **免鉴权（仅回环）** | 完整版 AI 开发者上下文文档（含限流表、Quickstart、MCP 四档分层） |
| `GET /api/requests/{idempotency_key}` | `read` | 需要 | 查询写操作历史幂等回执 |

### 3.2 主环境管理与运行控制

| 方法与路径 | 限流桶 | 说明与关键字段 |
|---|---|---|
| `POST /api/env/page` | `read` | 分页查询脱敏环境列表。入参：`page`, `pageSize`(<=200), `group`, `tag`, `keyword`。返回代理仅含 `type://host:port`，绝不含账号密码。 |
| `POST /api/env/find` | `read` | 按 `keyword`（精确优先 ID/名称/编号，否则模糊匹配名称/平台）查找环境。返回 `matches[]`、`total`、`uniqueMatch`(boolean)、`match`（唯一时有值，否则 `null`）。**AI/自动化按名操作必须检查 `uniqueMatch === true`。** |
| `POST /api/env/detail` | `read` | 按 `profileId` 获取单个脱敏详情（包含 `timezone`, `platformOs`, `hasCredentials`, `extensions`, `cookieCount`，不含明文密码）。 |
| `POST /api/env/create/quick`（别名 `/api/env/create`） | `mutate` | 快速创建持久环境。入参：`name`, `group`, `platform`, `engine` (`"chromium"\|"firefox"`), `screen`, `platformOs`, `notes`, `tags[]`, `proxy`。支持 `Idempotency-Key`。 |
| `POST /api/env/update` | `mutate` | 更新**已关闭**环境（运行中返回 `409 CONFLICT_LOCKED`）。支持更新 `name`, `group`, `platform`, `tags[]`, `notes`, `username`, `password`, `email`, `emailPassword`, `twofa`, `user_proxy_config`。支持 `Idempotency-Key`。 |
| `POST /api/env/start` | `lifecycle` | 启动指定环境（`profileId`），可选 `launchArgs[]`, `headless`。Chromium 返回 `debug_port`、`ws_endpoint`、`ws.puppeteer/cdp`；Firefox 返回 `ws.playwright` 与 `capabilities`。 |
| `POST /api/env/status` | `read` | 查询单个环境运行态（`Active` / `Inactive`、`lifecycle`、`ws`）。 |
| `POST /api/env/close`（别名 `/api/env/stop`） | `lifecycle` | 安全采集会话并优雅关闭浏览器进程。 |
| `POST /api/env/delete` | `mutate` | 彻底删除已关闭环境；**必须显式传入 `confirm: true`**，且运行中的环境会拒绝删除。支持 `Idempotency-Key`。 |
| `POST /api/env/cookies/import` | `mutate` | 向指定环境导入 Cookie（支持 JSON 数组或 Netscape 文本）；若浏览器正在运行则同步热推送。 |
| `GET /api/env/cookies/export` | `high_risk` | 导出环境 Cookie（支持 `format=json\|netscape`）。**默认禁用返回 `403`**，需在控制台开启「允许通过 Local API 导出明文 Cookie」。 |

> 同时完整兼容历史 `/api/v1/browser/start`、`stop`、`active`、`cookies`、`user/*`、`group/*` 及 `/api/v2/browser-profile/delete-cache`。

### 3.3 代理、分组与标签只读查询

- `POST /api/proxy/page`：分页查询代理库（返回 `id`, `type`, `host`, `port`, `hasAuth`, `status`, `country`, `notes`；**密码严格不返回**）。
- `POST /api/group/page`：返回所有分组及各自环境计数 `{ name, profileCount }`。
- `POST /api/tag/page`：聚合全部自定义标签并按使用频次降序返回 `{ tag, profileCount }`。

---

## 4. 临时环境（Ephemeral）隔离沙箱 API

每个临时会话分配独立 `sess_<id>` 沙箱根目录（`browser-user-data`、`downloads`、`screenshots`、`upload-staging`、`traces`、`crash-dumps`、`logs` 与 `manifest.json`），默认关闭浏览器即触发 `ResidualScanner` 核验清除，永不进入回收站与主环境列表。

| 方法与路径 | HTTP | 说明 |
|---|---|---|
| `GET /api/v1/ephemeral/profiles` | `200` | 触发一次周期巡检并返回所有临时会话记录 `sessions[]` |
| `POST /api/v1/ephemeral/profiles` | `201` | 创建并默认自动启动临时会话。入参：`name`, `task_id`, `engine` (`"chromium"\|"firefox"`), `ttl_seconds` (30–86400，默认 1800), `delete_on_stop` (默认 `true`), `auto_start` (默认 `true`), `headless`, `proxy_secret_id`, `cookie_secret_ids[]`。支持 `Idempotency-Key`。 |
| `POST /api/v1/sessions/{sessionId}/complete` | `200` | 立即停止浏览器、销毁绑定凭证、彻底删除沙箱目录并执行 `ResidualScanner` 零残留校验，返回 `CleanupReceipt`（`status: "purged" \| "cleanup_retry" \| "failed_cleanup"`、`residue_scan`、`deleted_categories`、`failed_categories`、`backing_type: "isolated_disk"`）。 |
| `GET /api/v1/sessions/{sessionId}/cleanup-receipt` | `200` | 按 `sessionId` 查询结构化清理回执。 |

> **状态机**：`CREATING → RUNNING → (STOPPED) → STOP_REQUESTED → STOPPING → PURGING → VERIFYING → PURGED`。若遇到文件句柄占用未释放，状态会诚实标记为 `CLEANUP_RETRY`（绝不虚报 `PURGED`），并由后台 Janitor（15 秒巡检 / 重启自检）自动重试直至清除。

---

## 5. 阅后即焚（SecretBroker）API

敏感原文（Cookie、Token、代理凭证、一次性导入文件）**仅驻留进程内存 `Buffer`**，SQLite 元数据表 `burn_secrets` 与审计表仅存脱敏标签与摘要。消费、手动焚毁、过期或 MlioNix 重启时立即调用 `.fill(0)` 覆写清零，重启后未消费对象自动转为 `EXPIRED`。

| 方法与路径 | HTTP | 说明 |
|---|---|---|
| `GET /api/v1/secrets` | `200` | 列出所有即焚对象的脱敏元数据（绝不含 `payload` 原文） |
| `POST /api/v1/secrets` | `201` | 录入新即焚对象。见下方请求体字段说明。支持 `Idempotency-Key`。 |
| `POST /api/v1/secrets/{secretId}/consume` | `200` | 原子锁定并消费一次敏感内容（SQLite 事务保证 `max_reads=1` 并发竞态严格只有 1 个调用成功）；若策略为 `after_read` 则响应返回瞬间同步擦除内存（同一 `Idempotency-Key` 重试亦不会二次返回明文）；`stagedFilePath` 仅限受控 `stagingRoot` 内普通文件，禁止符号链接与越界删除。 |
| `POST /api/v1/secrets/{secretId}/burn` | `200` | 幂等立即手动焚毁指定对象，清零内存并返回 `{ ok: true, secret_id, status: "BURNED", receipt_id, already_burned }`。 |

**`POST /api/v1/secrets` 核心参数**：
- `type`：`"cookie" | "login_token" | "api_token" | "proxy_credential" | "import_file"`
- `label`：展示用脱敏名称（注意：代理类型会自动脱敏为 `type://host:port`）
- `scope`：作用域域名或系统标识（可选）
- `burn_policy`：`"after_read"`（首次读取即焚）| `"after_success"`（使用/注入成功后焚毁）| `"after_close"`（关联浏览器关闭后焚毁）| `"after_expire"`（TTL 到期自动焚毁）
- `max_reads`：最大读取次数（`after_read` / 一次性对象默认 `1`）
- `expires_in_seconds`：内存存活时间（秒，默认 `600`）
- `payload`：Cookie JSON/Netscape 文本、Token 字符串、代理串 `host:port:user:pass` / 对象、或文件文本。

---

## 6. 本地 MCP 服务与四档权限分级

### 6.1 传输与运行形态
- 外部客户端通过标准 **Stdio MCP** 启动：`"<安装目录>/mlionix-mcp.exe" serve`。
- 客户端配置内均**不包含静态 Token**；MCP 宿主通过受保护的本机命名管道 / WebSocket 控制面（`AgentControlHub`）与 MlioNix 主进程通信。
- 列表返回超过 120 条时自动截断，并附带 `truncated: true` 与 `omittedCount`。

### 6.2 四档安全权限矩阵

| 权限档位 | 默认状态 | 控制策略 | 包含工具清单 |
|---|---|---|---|
| **1. 只读档** | **始终开启** | 不可关闭 | `mlionix_profiles_list`、`mlionix_profile_find`、`mlionix_profile_get`、`mlionix_browser_status`、`mlionix_groups_list`、`mlionix_tags_list`、`mlionix_proxies_list`（密码打码）、`mlionix_ephemeral_list`、`mlionix_audit_query` |
| **2. 生命周期档** | **默认开启** | 控制台开关 `lifecycle` | `mlionix_profile_create`、`mlionix_profile_update`、`mlionix_browser_open`、`mlionix_browser_select`、`mlionix_browser_close`、`browser_close`、`mlionix_ephemeral_create`、`mlionix_ephemeral_complete`、`browser_navigate`、`browser_navigate_back`、`browser_snapshot`、`browser_wait_for`、`browser_console_messages`、`browser_network_requests`、`browser_tabs` |
| **3. 页面动作档** | **默认关闭** | 控制台开关 `pageActions` | `browser_click`、`browser_type`、`browser_fill_form`、`browser_hover`、`browser_select_option`、`browser_press_key`、`browser_drag`、`browser_take_screenshot`、`browser_resize`、`browser_handle_dialog` |
| **4. 高风险档** | **默认关闭** | 控制台开关 `highRisk` | `mlionix_profile_delete`、`mlionix_profiles_replace_proxies`、`browser_evaluate`、`browser_run_code`、`browser_file_upload`、`browser_install` |

> **关键区别**：当外部 MCP 调用未授权档位工具时，`tools/list` 不会暴露该工具；即使直接调用也会立刻被拒，返回 `{ "error": { "code": "TOOL_DISABLED_BY_POLICY", ... } }` 并记入审计日志；同时 `mlionix_profile_update` 在 `highRisk` 关闭时会拒绝修改代理与账号凭证敏感字段（`proxy` / `proxyType` / `proxyFrom` / `password` / `emailPassword` / `twofa`）。MlioNix 内置「对话助手」需通过运行期随机生成的密码学能力令牌（`MLIONIX_INTERNAL_CAPABILITY`，经 `AgentControlHub` 服务端常数时间校验）鉴权，无法通过外部环境变量伪造。

### 6.3 支持一键配置或配置生成的 8 类客户端

- `cursor`（写入 `~/.cursor/mcp.json`，保留已有其他 MCP 配置）
- `claude-desktop`（写入 `%APPDATA%\Claude\claude_desktop_config.json`）
- `claude`（Claude Code CLI：`claude mcp add --scope user mlionix -- "<exe>" serve`）
- `codex`（Codex CLI：`codex mcp add mlionix -- "<exe>" serve`）
- `cline`（写入 VS Code Cline `cline_mcp_settings.json`）
- `openclaw`（OpenClaw CLI：`openclaw mcp add ...`）
- `hermes`（Hermes Agent CLI：`hermes mcp add ...`）
- `generic`（通用 Stdio JSON 片段）

---

## 7. 统一命令行工具 CLI 参考

安装包零增重：统一由 `mlionix-mcp.exe` 提供全部 CLI 能力；在控制台 **「智能体 → 开发者 API / CLI」** 点击「一键注册 `mlionix-cli` 到用户 PATH」后，即可在任意终端直接使用 `mlionix-cli ...`。

### 全局参数与约定
- `--format json|table`：默认 `json`（适合脚本与 AI Agent）；`--format table` 为人工表格视图。
- `--quiet` / `-q`：静默成功 `stdout`。
- `--verbose` / `-v`：输出自动脱敏的诊断信息到 `stderr`。
- `--port <n>`：指定 Local API 端口（默认 `50400` 或 `MLIONIX_PORT`）。
- **退出码规范**：
  - `0`：执行成功
  - `1`：业务失败、策略拒绝、`--name` 匹配到多个候选（拒绝猜测）
  - `2`：参数非法、认证失败（401/403）、或本机服务未启动无法连接

### 子命令一览

| 命令 | 说明 |
|---|---|
| `mlionix-cli doctor` | 一键体检：检测 Local API 连通性、Token 配置状态、Playwright/MCP 运行时完整性及各 AI 客户端状态 |
| `mlionix-cli status` | 查询 `/api/status` 返回运行版本、认证状态与限流桶配额 |
| `mlionix-cli env list` | 列出主环境分页数据（默认 200 条） |
| `mlionix-cli env find --keyword <kw>` | 安全查找环境，返回 `uniqueMatch` 与完整候选列表 |
| `mlionix-cli env detail --id <id>` | 查看单个环境脱敏详情 |
| `mlionix-cli env open --id <id>` / `--name <exact>` | 启动环境。**使用 `--name` 时仅当唯一匹配才执行；0 个或多个候选直接报错并返回退出码 `1`** |
| `mlionix-cli env close --id <id>` | 安全关闭指定环境 |
| `mlionix-cli env create-quick --file <json>` / `--name ...` | 从 JSON 文件或参数快速创建持久环境 |
| `mlionix-cli ephemeral list` | 列出当前与历史临时会话 |
| `mlionix-cli ephemeral create [--name ...] [--ttl 1800] [--no-start]` | 创建并启动临时沙箱环境 |
| `mlionix-cli ephemeral complete --id <sessionId>` | 停止并彻底清理指定临时沙箱 |
| `mlionix-cli group list` / `tag list` / `proxy list` | 查询分组、标签与脱敏代理列表 |
| `mlionix-cli audit tail [--limit 20]` | 查看最近脱敏开发者/MCP/CLI 审计事件 |
| `mlionix-cli agent-guide` | 输出面向 AI 编程助手的结构化调用规则与命令清单 |
| `mlionix-cli install-prompt` | 输出可复制的 AI 接入提示词 |
| `mlionix-cli agent-init --target <client\|all> [--dry-run\|--write]` | 客户端配置初始化，**默认 `--dry-run` 仅预览，显式传入 `--write` 才修改磁盘配置** |

---

## 8. Agent Skills、安装提示词与桌面控制台

打开 MlioNix 桌面端左侧导航 **「智能体」**，顶部新增三段切换标签（悬浮侧边 AI 抽屉保持纯粹对话不变）：

1. **`对话助手`**：保留原有内置 AI 聊天工作区与历史记录。
2. **`面向 AI 智能体接入`**：
   - 本地 MCP 可执行路径复制 & 8 类客户端 JSON/CLI 预览（支持一键 **Dry-Run 预览** 与 **写入配置**）；
   - 四档安全权限可视化开关卡片 + 实时「当前外部 AI 权限总览」；
   - 一键复制 **通用安装提示词（Install Prompt）**、**OpenClaw `SKILL.md`**、**Hermes Wrapper `.mjs`**；
   - 实时查看外部 MCP 调用与拦截审计记录。
3. **`开发者 API / CLI`**：
   - 查看回环地址 `http://127.0.0.1:50400`、Origin/Host 防护状态与 Bearer Token（查看/复制/轮换/吊销）；
   - 「兼容免鉴权模式」开关与「允许通过 Local API 导出 Cookie」高敏开关；
   - 4 个限流桶额度展示与 `OpenAPI 3.1 JSON` / `llms-full.txt` / `curl` / `Node.js` / `Python` 示例代码一键复制；
   - 一键注册 `mlionix-cli.cmd` 到当前用户 PATH，及按来源过滤的审计日志表。

*(注：前端控制台使用的内部 `/ui/api/dev/*` 管理路由强制限制本机回环 + 同源写校验，严禁外部进程或网页调用。)*

---

## 9. 5 分钟 Quickstart

### 9.1 Windows PowerShell / curl

```powershell
# 1) 在 MlioNix「智能体 → 开发者 API / CLI」复制 Token 并设置临时环境变量
$env:MLIONIX_LOCAL_API_TOKEN = "mlnx_local_替换为你自己的令牌"

# 2) 检查服务与限流桶
curl.exe -s -H "Authorization: Bearer $env:MLIONIX_LOCAL_API_TOKEN" http://127.0.0.1:50400/api/status

# 3) 按名查找环境（拒绝盲猜）
curl.exe -s -X POST http://127.0.0.1:50400/api/env/find `
  -H "Authorization: Bearer $env:MLIONIX_LOCAL_API_TOKEN" `
  -H "Content-Type: application/json" `
  -d '{"keyword":"Shop"}'

# 4) 创建并启动一个 TTL=15 分钟的临时沙箱（带幂等键）
curl.exe -s -X POST http://127.0.0.1:50400/api/v1/ephemeral/profiles `
  -H "Authorization: Bearer $env:MLIONIX_LOCAL_API_TOKEN" `
  -H "Idempotency-Key: smoke-eph-001" `
  -H "Content-Type: application/json" `
  -d '{"name":"QuickTest","ttl_seconds":900}'
```

### 9.2 Node.js（连接即焚凭证 + 临时环境）

```js
const BASE = "http://127.0.0.1:50400";
const headers = {
  Authorization: `Bearer ${process.env.MLIONIX_LOCAL_API_TOKEN}`,
  "Content-Type": "application/json",
};

// 1. 写入一个仅内存驻留、首次读取即焚的 Cookie 凭证
const secRes = await fetch(`${BASE}/api/v1/secrets`, {
  method: "POST",
  headers: { ...headers, "Idempotency-Key": "sec-demo-01" },
  body: JSON.stringify({
    type: "cookie",
    label: "Demo Session Cookie",
    burn_policy: "after_success",
    expires_in_seconds: 300,
    payload: [{ name: "sid", value: "demo_val", domain: ".example.com", path: "/" }],
  }),
}).then((r) => r.json());

// 2. 创建临时环境并绑定注入该 Cookie（关闭浏览器即自动销毁磁盘目录与凭证）
const ephRes = await fetch(`${BASE}/api/v1/ephemeral/profiles`, {
  method: "POST",
  headers: { ...headers, "Idempotency-Key": "eph-demo-01" },
  body: JSON.stringify({
    name: "Cookie Sandbox",
    ttl_seconds: 600,
    cookie_secret_ids: [secRes.secret_id],
  }),
}).then((r) => r.json());

console.log("已启动临时会话:", ephRes.session_id);
```

### 9.3 Python（分页列举主环境）

```python
import os
import requests

BASE = "http://127.0.0.1:50400"
HEADERS = {"Authorization": f"Bearer {os.environ['MLIONIX_LOCAL_API_TOKEN']}"}

resp = requests.post(
    f"{BASE}/api/env/page",
    json={"page": 1, "pageSize": 50},
    headers=HEADERS,
    timeout=15,
)
resp.raise_for_status()
data = resp.json()["data"]
print(f"共 {data['total']} 个环境，本页 {len(data['list'])} 个")
```

---

## 10. 常见错误排障指南

| 现象 / 错误 | 根因 | 解决步骤 |
|---|---|---|
| `401 AUTHENTICATION_FAILED` | 未携带 Bearer Token、控制台刚轮换/吊销了 Token | 前往「智能体 → 开发者 API / CLI」复制最新 Token，或暂时开启「兼容免鉴权模式」；CLI 可直接运行 `mlionix-cli doctor` 自动核验 `.mlionix-local-token` |
| `403 AUTHORIZATION_DENIED` | 浏览器页面直接向 `127.0.0.1:50400` 发起跨站请求，或调用 `/api/env/cookies/export` 未授权 | Local API 仅限同机原生进程/CLI/后端调用，不支持跨域网页调用；导出 Cookie 需在开发者页显式开启「允许导出明文 Cookie」 |
| `TOOL_DISABLED_BY_POLICY` | 外部 AI 客户端尝试调用未开启档位的工具（如 `browser_click` 或 `mlionix_profile_delete`） | 前往「智能体 → 面向 AI 智能体接入」，按需打开「页面动作档」或「高风险档」开关 |
| `mlionix-cli env open --name` 退出码 `1` | 关键词匹配到了 0 个或多个环境，CLI 拒绝猜选 | 先执行 `mlionix-cli env find --keyword <关键词>` 获取确切 `profileId`，再改用 `--id <profileId>` 启动 |
| 修改 MCP 配置后客户端不生效 | AI 客户端仅在启动或重连时加载 MCP 工具清单 | 完全重启 Cursor / Claude Desktop / Claude Code，再在客户端检查 `mlionix` MCP 服务状态 |
| 外部 AI 沙箱报错 `ECONNREFUSED` / 无法访问 `127.0.0.1` | 云端/隔离沙箱网络禁止访问用户本机回环端口 | 属于客户端沙箱网络策略限制，应由用户在本地终端执行 `mlionix-cli` 或切换至本机运行的客户端 |
