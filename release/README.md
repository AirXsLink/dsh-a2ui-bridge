# DSH × AG-UI × A2UI 桥接套件（r3-fixed）

> **前置插件（缺一不可）**
>
> | 插件 | 角色 | 要求 |
> |---|---|---|
> | **`dsh-a2ui`** | 渲染 A2UI 卡片、产生 `[A2UI action]` 用户消息 | 目标 profile 必须已装；未装时 `install.cmd -WithA2UI` 从 npm 装（当前 0.4.0） |
> | **`dsh-ag-ui`** | AG-UI 网关：`/ag-ui` 路由 + `projectDelivery` | **必须是带 `projectDelivery` 的构建**（`AirXsLink/dsh-ag-ui` main，或本套件的 r3-fixed tgz）；官方 0.1.0 **没有**该方法 |
>
> 本插件（`dsh-a2ui-interceptor`）由本套件提供。三者缺一，桥接不工作。
>
> 检查目标 profile 已装了什么：
>
> ```powershell
> dsh --profile web --dump-config | Select-String '== (dsh-a2ui|dsh-ag-ui|dsh-a2ui-interceptor)'
> ```

把 DSH 会话里由 `dsh-a2ui` 产生的 `[A2UI action]` 用户消息，投影成 AG-UI thread 上的
CUSTOM 事件（`dsh:a2ui:action`），让外部 AG-UI 客户端可以只做状态同步、不再重复发起请求。

套件内容：

| 文件 | 说明 |
|---|---|
| `dsh-ag-ui-0.1.0-r3-fixed.tgz` | `dsh-ag-ui` 的修复构建，**由 `AirXsLink/dsh-ag-ui@9602957` 构建**：合法 peer 规格、0.2.2 兼容（`isRoot` / `executionMode` 降级）、新增公开方法 `projectDelivery` |
| `dsh-a2ui-interceptor-0.0.1.tgz` | Host 旁听插件：监听 `session/event`，识别 `[A2UI action]`，调用 `agUi.projectDelivery` |
| `install.ps1` / `install.cmd` | 一键安装（自动定位 `dsh.cmd`；`.cmd` 用 `-ExecutionPolicy Bypass` 包装） |
| `probe-agui-thread.mjs` | 免模型额度的端到端验证脚本 |
| `upgrade-from-f4ad991.patch` | 从上游坏提交 `f4ad991` 升级到 `9602957` 的完整 diff（含测试与文档） |
| `SHA256SUMS.txt` | 二进制产物与补丁的校验和 |

## 前置条件

- DeepSeek Harness 0.2.2 系列（peer 范围 `>=0.2.1-rc.2 <0.3.0-0`）
- Node.js `^22.19.0 || >=24.0.0`
- 目标 profile 已存在（默认 `web`）
- 目标 profile 里已配置可用的模型 provider（`DSH_AG_UI_PROVIDER` 必须对得上）
- 两个前置插件（`dsh-a2ui`、`dsh-ag-ui`）的要求见文首「前置插件」表；
  脚本会检测 profile 现状并打印 `dsh-ag-ui` 的替换提示

## 安装

```powershell
# 在套件目录里
powershell -ExecutionPolicy Bypass -File .\install.ps1
# 或指定 profile
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile web
# 目标 profile 还没有 dsh-a2ui 时，顺带从 npm 装上
powershell -ExecutionPolicy Bypass -File .\install.ps1 -WithA2UI
```

如果 PowerShell 执行策略禁止脚本（默认 Restricted），直接双击或运行 `install.cmd`，
它内部用 `-ExecutionPolicy Bypass` 调 `install.ps1`：

```cmd
install.cmd
install.cmd -Profile web
install.cmd -WithA2UI
```

脚本会先检测目标 profile 已有的 bundles：

| 检测结果 | 行为 |
|---|---|
| `dsh-a2ui` 已装 | 复用，不动它 |
| `dsh-a2ui` 未装 + `-WithA2UI` | 从 npm 安装 `dsh-a2ui` |
| `dsh-a2ui` 未装 | 明确警告「桥接能装但收不到动作」，给出安装命令 |
| `dsh-ag-ui` 已装 | 替换为 r3-fixed，并打印原因 |
| `dsh-ag-ui` 未装 | 安装 r3-fixed |
| `-SkipAgUi` | 不碰 `dsh-ag-ui`（仅当已装的是带 `projectDelivery` 的版本时才该用） |

手动安装等价于：

```powershell
dsh plugin --profile web add ".\dsh-ag-ui-0.1.0-r3-fixed.tgz"
dsh plugin --profile web add ".\dsh-a2ui-interceptor-0.0.1.tgz"
```

`dsh` 不在 PATH 时用绝对路径（Windows 桌面版）：

```
%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd
```

## 启动

三个环境变量缺一不可，否则 `ag-ui` 行保持 disabled，旁听插件也不会激活：

```cmd
set "DSH_AG_UI_PROVIDER=deepseek"
set "DSH_AG_UI_MODEL=deepseek-chat"
set "DSH_AG_UI_SHARED_SECRET=至少16字节的随机串"
"%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" --profile web web
```

PowerShell 用 `$env:NAME='...'`。

### DSH 桌面客户端（GUI 启动）

桌面版没有命令行可带 env，变量要写在**用户级环境**里，客户端进程会继承：

```cmd
setx DSH_AG_UI_PROVIDER "deepseek-account"
setx DSH_AG_UI_MODEL "deepseek-flash"
setx DSH_AG_UI_SHARED_SECRET "<至少16字节>"
```

`setx` 只对新进程生效，**必须完全退出并重启 DSH 客户端**（托盘也要退）。
如果重启后仍不生效，可能是启动器（explorer）缓存了旧环境，注销/重开 shell 或重启电脑即可。

确认生效：对 `http://127.0.0.1:<GUI 端口>/ag-ui` 发任意 POST，

- **401** → 路由已挂载，`ag-ui` 行启用
- **404** → 三个变量没被读到，插件处于 disabled

### AG-UI 客户端接入

```
POST http://127.0.0.1:<GUI 端口>/ag-ui
Authorization: Bearer <DSH_AG_UI_SHARED_SECRET>
x-dsh-tenant-id: <tenant>
x-dsh-user-id:   <user>
Content-Type: application/json

{ "threadId": "...", "runId": "...", "messages": [], "tools": [], "context": [], "state": {} }
```

- GUI 端口**每次重启会变**，以 DSH 给出的 URL 为准（`dsh web --port <n>` 可固定）
- 首轮 `messages: []` 是 history-only run，只建 thread、不驱动模型
- 之后该 thread 的会话里出现 `[A2UI action]`，SSE 里就会出现 CUSTOM `dsh:a2ui:action`
- **注意**：在 DSH GUI 里操作自己的会话时，A2UI 点击没有网关 binding，会返回 `unknown-thread`（只记日志，不报错）

## 验证（不花模型额度）

```powershell
$env:AGUI_BASE='http://127.0.0.1:<启动时打印的端口>'
$env:DSH_AG_UI_SHARED_SECRET='<同一密钥>'
$env:A2UI_INTERCEPTOR_SELFTEST_OUT="$env:TEMP\a2ui-selftest.json"
node .\probe-agui-thread.mjs
```

通过时输出里应有 `"projections": 1` 与 `"projectionAfterRunStarted": true`。
它会创建测试会话 `probe-thread-1`（租户 `probe-tenant`），用完可删。

## 真实点击验证

正常使用 web profile，让 `dsh-a2ui` 渲染一个带 `action.event` 的按钮并点击。
成功时 AG-UI 客户端会收到 CUSTOM `dsh:a2ui:action`；失败只在日志留
`a2ui-interceptor: projection refused (...)`，不影响会话。

## 卸载

```powershell
dsh plugin --profile web remove dsh-a2ui-interceptor
dsh plugin --profile web remove dsh-ag-ui
```

## 已知限制

- 只覆盖「DSH 客户端渲染 A2UI、AG-UI 客户端旁听」的场景；`render_a2ui` 的原生 AG-UI 路径不需要本套件。
- 历史投影未实现：只投影新消息，不回溯冷回放。
- 目标 profile 需自带 `dsh-a2ui` 与可用的模型 provider，本套件不提供。
- 被投影的客户端必须遵守 `_projectedFromA2UI` 标记约定，否则会重复发起请求（服务端无法强制）。
- 旁听插件用 `link:` 方式安装时改文件重启即生效；用本套件 tarball 安装则需重新安装。

## 变更说明（相对上游 0.1.0）

1. `peerDependencies` / `devDependencies` 的无效 semver（`>=0.2.1-rc.2<0,3.0`、空字符串、`>=4.0.5<5.0.0`）统一为 `>=0.2.1-rc.2 <0.3.0-0` / `>=4.0.5 <5.0.0-0`。
2. `ownsHumanTurn` 补上 `isRoot(agent)`：按 0.2.2 的 `agent.session.header.parentSession === undefined` 判断根 Agent。
3. `executionMode` 在 0.2.2 已移除，`startsWhileParked` 降级为串行（`(_name) => false`），删除孤儿常量 `SCHEDULING_PROBE`。
4. 新增 `AgUiGateway.projectDelivery({ threadId?, sessionId?, delivery })` 与 `ThreadBinding.projectDelivery`：幂等（identity 去重/冲突）、活跃 run 即时 `emit`、无 run 时排队（上限 64）并在下一个 run 的 `RUN_STARTED` 之后补发。

## 构建来源与升级补丁

`dsh-ag-ui-0.1.0-r3-fixed.tgz` 由 `AirXsLink/dsh-ag-ui` 的 `96e102c` 构建，与仓库 `main`
源码一致（`typecheck` / `build` 均通过，包含 12 个 `projectDelivery` 测试）。
包的 `author` / `license` 保留上游归属（Cai Zongyuan / MIT），`repository` / `bugs` /
`homepage` 指向本 fork。

`upgrade-from-f4ad991.patch` 是 `f4ad991..96e102c` 的完整 diff（12 个文件，含测试与文档）。
仅当你需要从上游坏提交重建时才用它：

```bash
git clone git@github.com:AirXsLink/dsh-ag-ui.git
cd dsh-ag-ui
git checkout f4ad991
git apply upgrade-from-f4ad991.patch
git commit -m "upgrade to the 0.2.2-compatible build with projectDelivery"
```

`AirXsLink/dsh-ag-ui` 的 `main` 已包含全部修复，直接安装即可：

```bash
dsh plugin --profile web add "github:AirXsLink/dsh-ag-ui#main"
```

## 许可

MIT，见仓库根目录 `LICENSE`。
