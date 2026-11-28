# dsh-a2ui-bridge

> **前置插件（缺一不可）**
>
> | 插件 | 角色 | 要求 |
> |---|---|---|
> | **`dsh-a2ui`** | 渲染 A2UI 卡片、产生 `[A2UI action]` 用户消息 | 目标 profile 必须已装；未装时 `release\install.cmd -WithA2UI` 从 npm 装（当前 0.4.0） |
> | **`dsh-ag-ui`** | AG-UI 网关：`/ag-ui` 路由 + `projectDelivery` | **必须是带 `projectDelivery` 的构建**（`AirXsLink/dsh-ag-ui` main，或本仓库 release 里的 r3-fixed tgz）；官方 0.1.0 **没有**该方法 |
>
> 本插件（`dsh-a2ui-interceptor`）由本仓库提供。三者缺一，桥接不工作。
>
> 检查目标 profile 已装了什么：
>
> ```powershell
> dsh --profile web --dump-config | Select-String '== (dsh-a2ui|dsh-ag-ui|dsh-a2ui-interceptor)'
> ```

把 DSH 会话里的 A2UI 用户动作投影到 AG-UI thread 的 Host 侧旁听插件。

DSH 原生渲染的 A2UI 界面在点击 `action.event` 按钮时会向会话里写入一条
`[A2UI action]` 用户消息。本插件监听该会话事件，把它转成 AG-UI 的交付物，
交给 Gateway 的 `projectDelivery` 写进对应 thread，外部 AG-UI 客户端因此能
看到同一次交互，而不需要再发一次请求。

## 链路

```
dsh-a2ui 点击
  → [A2UI action] 用户消息
  → session/event 监听
  → buildDelivery（forwardedProps + 合成 log_a2ui_event 对）
  → ctx.agUi.projectDelivery({ sessionId, delivery })
  → CUSTOM dsh:a2ui:action（写进 thread 的事件流）
```

只用 `sessionId` 定位 thread：它是 Gateway 创建 thread 时的 durable 会话身份，
旁听层不猜测 `threadId`，也不伪造身份。

## 环境要求

- DSH 0.2.2 系列（peer 范围 `>=0.2.1-rc.2 <0.3.0-0`）
- 两个前置插件的要求见文首「前置插件」表：`dsh-a2ui` 必须在目标 profile 里，
  `dsh-ag-ui` 必须暴露 `projectDelivery`

## 安装

```powershell
# 从本仓库克隆后，把 bundle 目录装进目标 profile
dsh plugin --profile web add "<path-to-repo>\interceptor\host-bundle"
```

卸载：

```powershell
dsh plugin --profile web remove dsh-a2ui-interceptor
```

## 配置

启动 profile 前设置，三个都必需（缺一个 `ag-ui` 行保持 disabled，插件不会激活）：

```cmd
set "DSH_AG_UI_PROVIDER=<目标 profile 里注册的 provider id>"
set "DSH_AG_UI_MODEL=<model id>"
set "DSH_AG_UI_SHARED_SECRET=<至少 16 字节>"
```

## 验证

`release/probe-agui-thread.mjs` 用两段 `sync` run（只回放历史、不驱动模型）
建 thread，再检查投影是否在下一个 run 的 `RUN_STARTED` 之后出现：

```powershell
$env:AGUI_BASE='http://127.0.0.1:<port>'
$env:DSH_AG_UI_SHARED_SECRET='<同一密钥>'
$env:A2UI_INTERCEPTOR_SELFTEST_OUT="$env:TEMP\a2ui-selftest.json"
node .\release\probe-agui-thread.mjs
```

通过时输出 `"projections": 1` 与 `"projectionAfterRunStarted": true`。

插件内置自检模式（`A2UI_INTERCEPTOR_SELFTEST=1`）：启动后轮询网关拥有的 Agent，
推一条合成交付物并把结果写入 `A2UI_INTERCEPTOR_SELFTEST_OUT`。默认关闭。

## 在 DSH 客户端里跑

插件装进 profile 后，DSH 启动时加载；外部 AG-UI 客户端（BFF）这样接入：

```
POST http://127.0.0.1:<端口>/ag-ui
Authorization: Bearer <DSH_AG_UI_SHARED_SECRET>
x-dsh-tenant-id: <tenant>
x-dsh-user-id:   <user>
Content-Type: application/json

{ "threadId": "...", "runId": "...", "messages": [], "tools": [], "context": [], "state": {} }
```

- 端口：桌面客户端的 Web GUI 端口每次重启会变，以 DSH 给出的 URL 为准；`dsh web --port <n>` 可固定
- 无认证请求返回 **401** 说明 `/ag-ui` 已挂载；返回 404 说明三个环境变量没生效
- 客户端首轮 `messages: []` 是 history-only run，只建 thread、不驱动模型，适合先探活
- 之后该 thread 的会话里出现 `[A2UI action]` 用户消息，就会在 SSE 里收到 CUSTOM `dsh:a2ui:action`

## 测试

```powershell
# 工作区（dshUI桥接）里的 68 例回归
node --test tests/translator.test.mjs tests/interceptor.test.mjs tests/listener.test.mjs tests/real-agui-adapter.test.mjs
```

插件本体的校验：`typecheck` + `build`（fork 仓库 `pnpm typecheck && pnpm build`），
`release/dsh-ag-ui-0.1.0-r3-fixed.tgz` 即由该构建产物打包。

## 边界

- 只投影新消息，不回溯历史（冷回放未实现）。
- 被投影的客户端必须遵守 `_projectedFromA2UI` 标记，否则会重复发起请求。
- `thread` 尚不存在（客户端还没发起过 run）时返回 `unknown-thread`，插件只记日志。
- 幂等由承载消息的 `sessionId + seq` 决定；同一 identity 不同内容返回 `identity-conflict`。

## 与上游的关系

本仓库是**独立插件仓库**，不是 `CaiZongyuan/dsh-ag-ui` 的 fork，也不向其提交内容。
`projectDelivery` 的实现位于 `AirXsLink/dsh-ag-ui`（fork）。

## 离线套件（`release/`）

`release/` 里是可分发的完整套件，不依赖 GitHub 构建：

| 文件 | 说明 |
|---|---|
| `dsh-ag-ui-0.1.0-r3-fixed.tgz` | 修复版 dsh-ag-ui（由 `AirXsLink/dsh-ag-ui@96e102c` 构建） |
| `dsh-a2ui-interceptor-0.0.1.tgz` | 本插件的打包版本 |
| `install.cmd` / `install.ps1` | 一键安装（自动定位 `dsh.cmd`；`.cmd` 内部用 `-ExecutionPolicy Bypass`） |
| `probe-agui-thread.mjs` | 免模型额度的端到端验证 |
| `upgrade-from-f4ad991.patch` | 从上游坏提交 `f4ad991` 升级到 `96e102c` 的完整 diff |
| `SHA256SUMS.txt` | 上述产物的校验和 |

```cmd
release\install.cmd
```

## 许可

与依赖项目保持一致，见下游使用条款。
