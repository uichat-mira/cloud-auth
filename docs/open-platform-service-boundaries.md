# 生态服务接入与传输边界说明

> 状态：**现行有效（自 2026-12-25 起）**。本文取代此前 Portal 中关于 `Cloud Shiyan` / `Hosted Relay`「尚未接入」占位展示，以及 Shiyan 专用命名受众（named audience）签发的约定。
> 配套合同：[接入协议 V1](open-platform-protocol-v1.md) · [应用 OAuth V1](application-oauth-v1.md) · [实例级服务凭据 V1](open-platform-service-credentials-v1.md) · [开放平台开发指南](open-platform-developer-guide.md)

## 1. 决策摘要

1. **Portal 不再硬编码任何「尚未接入」的服务占位。**
   - 原 `/account/services` →「Mira 服务」中写死的 `Cloud Shiyan`、`Hosted Relay` 两条静态行已删除（连同 `尚未接入` 分支）。
   - 「Mira 服务」现在**只**列出在本 Portal 内拥有真实可达路由的自有管理能力（当前为 Cloud Agent · 烤派、DC 控制台）。未来新增条目必须同样具备真实页面，不得回填占位。
   - 任何第三方或生态服务（包括 Shiyan）出现在「关联服务 → 已授权应用服务」中的唯一原因，是该账号通过开放平台 V1 对该实例服务持有真实授权（`/v1/application-services` 返回），**绝不来自前端写死的名单**。
2. **清理 Shiyan 在 cloud-auth 中的专用写死逻辑，统一改走开放生态平台（开放平台 V1）。**
   - 删除 `CLOUD_SHIYAN_AUDIENCE`（`mira:cloud-shiyan`）、`SHIYAN_AUTHENTICATE_SCOPE`（`shiyan:authenticate`）、`shiyanServiceCredentialClaimsSchema` 及相关类型导出。
   - 删除 `POST /v1/service-credentials` 中 `{ "audience": "mira:cloud-shiyan" }` 请求分支，以及签发器 `scopeForRequest` 中「其它情况默认回退 `shiyan:authenticate`」的兜底分支——未知受众现在一律拒绝（400 `SERVICE_CREDENTIAL_INVALID_REQUEST`），绝不可能隐式落入某个业务的 scope。
   - 同步删除已退役的 OPS-047 / OPS-049 服务登记契约文件 `packages/contracts/src/service-registry.ts`、`trusted-application.ts`，以及残留在 `serviceCredentialAudienceSchema` / `serviceCredentialScopeSchema` / `serviceCredentialClaimsSchema` 中的 `registeredService*`（`mira:service:*`、`service:*` 泛化受众与 `cloud-shiyan`/`who-you`/`cloud-guanlan` 写死名单校验）。`serviceIdSchema` 移至 `application-instance.ts` 继续从包根导出。
3. **保留底层 Relay 传输协议，但把它与应用生态严格分开。**
   - **保留**的部分：Desktop Host 的 `relay_room` 分配（`POST /v1/hosts`、`GET /v1/hosts` 返回 `relayRoom`）、`POST /v1/service-credentials` 的 `{ audience: "mira:cloud-relay-transport", relay: { room, role } }` 票据签发，以及 `relay-admission.ts` 的房间归属、Host 在线租约、host/client 设备平台准入校验。这是 Desktop ↔ Mobile Remote V1 的底层连接通道。
   - **移除**的部分：Portal 上把 `Hosted Relay` 当成一个待接入「服务产品」展示/硬编码的入口。Relay 传输层不是应用服务市场的商品；如果未来 Hosted Relay 需要向用户提供 Web 业务管理控制台，应作为普通应用实例通过开放平台 V1 接入，而不是在 Portal 或 `service.ts` 中写死产品条目。
4. **Local / Direct / Tailscale 路径保持不变**：这三条路径不依赖本服务、Relay 票据或 Shiyan 凭据（符合 `AGENTS.md` 与仓库根 `README.md` 边界）。

## 2. 服务接入路径对照

| 类别 | 示例 | 在 Portal 的出现位置 | 凭据获取方式 | 凭据受众与 scope | cloud-auth 是否写死产品信息 |
| --- | --- | --- | --- | --- | --- |
| 开放生态应用服务 | **Shiyan（迁移后）**、Who You、第三方 MCP / HTTP 服务、未来 Relay 的 Web 业务管理端 | 「关联服务 → 已授权应用服务」卡片网格（数据来自 `GET /v1/application-services`） | 用户 OAuth 登录实例建立授权后，已登记终端调用 `POST /v1/application-services/:appId/:serviceId/credential` | `aud` = 实例声明的 `resource` URI；`scope` = 声明并经授权的服务 scope 集合；带 `app_id`、`service_id`、`resource`、`revision` 语义 | **否**。不预置 appId、serviceId、audience 或 scope |
| 独立传输 / 内部基础设施协议 | Hosted Relay 传输通道、Guanlan 内部服务 | 不作为「已授权应用服务」或「Mira 服务」占位展示 | `POST /v1/service-credentials`（仅 `mira:cloud-relay-transport`、`mira:cloud-guanlan`） | Relay：`relay:transport` + `relay:{room, role}`；Guanlan：`guanlan.read`（可显式申请 `guanlan.write`） | 是，属于显式保留的底层传输/内部协议，不属于应用市场 |
| Mira 原生终端登录与设备 | Mira Desktop、Mira Mobile | 左侧导航「设备与授权」 | 原生 OAuth 授权码 + PKCE 换取绑定设备的 Cloud Session | Cloud Session；不因此自动获得任何第三方业务权限 | 仅原生固定 client_id（`oauth.ts`），与开放应用隔离 |
| Portal 自有管理能力 | Cloud Agent · 烤派、DC 控制台 | 「Mira 服务」两行真实链接（`/account/services/cloud-agent`、`/account/services/dc`） | 复用当前登录的 Cloud Session 调各自控制接口，权限由各自服务校验 | 无独立服务票据 | 仅保留有真实路由的两项 |

## 3. Shiyan 接入开放生态平台的迁移指引

Shiyan 不再通过写死 `mira:cloud-shiyan` 获得票据，而是作为一个普通开放应用实例接入。以下流程全部基于本仓库已实现的 V1 接口。

### 3.1 Shiyan 服务端需要做什么

1. **提供实例自描述文档**
   在 Shiyan 部署的 HTTPS Origin 下暴露 `GET /.well-known/mira-application`，内容满足 `applicationManifestSchema`（详见 [接入协议 V1](open-platform-protocol-v1.md)）：
   - `schemaVersion: "1"`、`appId`（实例级稳定 ID）、`projectId`、`name`、`homeUrl`、`manifestRevision`；
   - `oauth.clientId`、`oauth.redirectUris`（精确 HTTPS 回调，不允许通配或 query）；
   - `registrationVerification.endpoint`（用于 Mira ID 验证该实例确实持有登记时的 `AppSecret`）；
   - `services: [...]`：声明 Shiyan 要开放的服务。例如：

   ```json
   {
     "serviceId": "workbench",
     "name": "Shiyan 实验工作台",
     "description": "创建与查询 Shiyan 云端实验任务",
     "type": "mcp",
     "protocol": { "name": "mcp", "version": "1.0.0", "endpoint": "https://shiyan.example.com/mcp" },
     "resource": "https://shiyan.example.com/services/workbench",
     "scopes": ["shiyan.workbench.read", "shiyan.workbench.run"],
     "targets": ["mobile", "desktop"]
   }
   ```

   - `serviceId` 使用小写命名（匹配 `^[a-z][a-z0-9-]{0,63}$`），由 Shiyan 自己命名，cloud-auth 不写死。
   - `resource` 是该服务受保护资源的精确 HTTPS URI，将成为离线票据的 `aud`。
   - `scopes` 用有业务语义的 scope（如上例），取代过去单一的 `shiyan:authenticate`；Mira ID 原样保存并按授权签发，不解释其业务含义。

2. **支持实例登记验证**
   用户在 Portal「我的应用」提交 `origin` + `appId` + `appSecret`（`POST /v1/account/applications`）时，Mira ID 会读取 `/.well-known/mira-application` 并调用 `registrationVerification.endpoint` 验证 AppSecret（登记流程详见开发指南）。登记关系属于「应用管理关系」，**不等于**任何用户已授权使用该服务。

3. **完成应用 OAuth 登录以建立用户授权**
   Shiyan 使用 OAuth 授权码 + PKCE S256 公开客户端流程（详见 [应用 OAuth V1](application-oauth-v1.md)）：
   - 引导浏览器访问 `GET /v1/oauth/authorize`（`response_type=code`、`client_id`、`redirect_uri`、`state`、`code_challenge`、`code_challenge_method=S256`）；
   - 用户在 Mira ID 确认授权（页面上展示 Shiyan 实例名称、域名和声明的服务 scope）；
   - Shiyan 服务端调用 `POST /v1/oauth/token`（`grant_type=authorization_code`）兑换 `access_token`。
   - 一次成功兑换会在同一 SQLite 事务内写入 `application_service_grants` 服务授权台账。此后该账号在「关联服务 → 已授权应用服务」中即可看到 Shiyan 的服务卡片。

4. **Shiyan 自身业务验签与业务授权**
   - Shiyan 通过 `GET /.well-known/jwks.json` 获取并缓存 Cloud Auth 的 Ed25519 公钥（注意处理 `kid` 轮换）。
   - 收到 Mira 终端携带的 `Authorization: Bearer <instance-service-jwt>` 时，离线校验：
     - 签名、`iss`（必须为部署方显式配置的可信 issuer，通常是 `mira:cloud-auth`）、`exp` / `nbf`；
     - `aud` **精确等于** Shiyan 自身声明的 `resource`（不是裸 `serviceId` 或 `mira:cloud-shiyan`）；
     - `app_id`、`service_id`、`resource` 与当前被请求的服务声明一致；
     - 所需业务 scope 是否包含在票据 `scope` 数组中（例如执行实验需要 `shiyan.workbench.run`，只读查询只需 `shiyan.workbench.read`）。
   - 仓库内参考实现为 `apps/api/src/service-credentials/verifier.ts` 的 `verifyApplicationServiceCredential`（它同时校验 issuer、appId、serviceId、resource 和公钥，详见 [实例级服务凭据 V1](open-platform-service-credentials-v1.md#4-短期凭据)）。
   - **业务资源权限仍归 Shiyan 自己裁决**：票据只携带身份（`sub` 账号、`device_id` 设备）、实例身份和声明 scope，不代表 Shiyan 内部项目/配额/组织等业务授权；离线票据在 `exp` 前自然有效，撤权不宣称瞬时撤销离线票据（最大 TTL 600 秒）。

### 3.2 Mira 终端如何消费 Shiyan 服务

终端使用**绑定设备的 Cloud Session**（原生 OAuth 兑换获得，非纯网页无设备会话）：

1. `GET /v1/application-services`（Bearer 为设备 Cloud Session）→ 返回该账号已授权的 `services` 目录，每项包含 `appId`、`serviceId`、`resource`、`scopes`、`revision`、`protocol`、`appName` 等。Shiyan 的服务只有在用户真正 OAuth 登录过对应实例后才会出现在这里。
2. `POST /v1/application-services/:appId/:serviceId/credential`，请求体严格为：

   ```json
   { "resource": "https://shiyan.example.com/services/workbench", "expectedRevision": 1 }
   ```

3. 成功返回 `applicationServiceCredentialSchema`（`token`、`tokenType: "Bearer"`、`appId`、`serviceId`、`resource`、`revision`、`scopes`、`expiresAt`），直接把 `token` 作为 Bearer 发给 Shiyan 对应 `resource` 即可。
4. 撤权与变更遵循 V1 规则：用户可在「关联服务」详情弹窗中撤销单个服务或解除整个应用授权；声明 `manifestRevision` 或服务定义变化后旧 grant 自动隐藏，必须重新登录授权。终端必须处理 401/403/409 并重新读取目录，不能重放旧凭据越权。

### 3.3 破坏性变更与错误码对照

| 旧行为 | 现状（2026-12-25 起） |
| --- | --- |
| `POST /v1/service-credentials` body `{ "audience": "mira:cloud-shiyan" }` | **400** `SERVICE_CREDENTIAL_INVALID_REQUEST`（即使持有有效设备 Cloud Session） |
| `POST /v1/service-credentials` body `{ "audience": "mira:service:..." }` 或其它 Who You 命名 audience | **400** `SERVICE_CREDENTIAL_INVALID_REQUEST` |
| `serviceCredentialClaimsSchema` / `verifyServiceCredential` 接受 `aud = "mira:cloud-shiyan"` | **拒绝**（`safeParse` 失败；`verifyServiceCredential` 返回 `INVALID_CLAIMS`） |
| 从契约包导入 `CLOUD_SHIYAN_AUDIENCE`、`SHIYAN_AUTHENTICATE_SCOPE`、`shiyanServiceCredentialClaimsSchema`、`shiyanVerifier`（测试辅助）、`serviceDefinitionSchema`、`applicationEnrollmentSchema`、`registeredServiceClaimsSchema` | **编译/导出不存在**（已删除）；测试辅助 `shiyanVerifier` 同步移除 |
| 未命中 Relay / Guanlan 分支的请求落入 `scopeForRequest` 默认分支拿到 `shiyan:authenticate` | 代码上已不可能：穷举后抛 400（`never` 分支编译期兜底），无默认业务 scope |
| Portal `/account/services` 显示 `Cloud Shiyan`、`Hosted Relay`「尚未接入」行 | 不再渲染；Portal 测试断言其不存在 |

## 4. Relay 的边界：传输协议 ≠ 应用市场服务

本次清理把「Relay 产品占位」和「Relay 传输协议」明确拆开：

- **为什么 Relay 传输协议不进开放平台 V1 应用目录？**
  - Relay 票据不是访问某个业务 API 的资源凭据，而是 Remote V1 信令通道的**传输准入票**。它必须绑定 `room` 与 `role`，且 `role` 合法性取决于「当前会话绑定的设备是不是该 Host 房间的拥有者桌面端 / 同账号手机端」，以及 Host 的在线租约。
  - [接入协议 V1](open-platform-protocol-v1.md) 明确「Local/Direct/Tailscale、Host Grant、Relay 边界不变」；`packages/contracts/src/host-grant.ts` 明确 `relay:transport` 是传输准入决定，**永远不是** Host 工具调用权限。
  - 如果把这套逻辑强行塞进普通应用的 `serviceId` 凭据模型，既丢失设备平台与房间归属约束，也会破坏正在运行的 Desktop / Mobile 客户端。
- **保留清单（未改动）**：
  - 数据库表列 `desktop_hosts.relay_room`（无需新迁移，也不删列）；
  - `/v1/hosts` 返回的 `relayRoom` 字段与房间生成 `createRelayRoom()`；
  - `POST /v1/service-credentials` 的 `mira:cloud-relay-transport` 分支、`relay-admission.ts`、`signer.ts` / `verifier.ts` 的 Relay context 校验；
  - Guanlan 独立请求分支及 GLN-012 空间就绪闸门。
- **Portal 呈现**：「Mira 服务」不再为 Hosted Relay 或 Guanlan 写死「尚未接入」卡片。普通用户看到的是「设备与授权」（管理 Host 与手机授权）和「已授权应用服务」（真正的应用授权）。未来如果 Hosted Relay 提供独立管理站点，按普通开放应用实例接入。

## 5. 本地开发与部署注意

- **签名密钥可选但 fail-closed**：未在环境变量（或本地 `.env`）配置 `MIRA_AUTH_SERVICE_CREDENTIAL_ACTIVE_KID` 与 `MIRA_AUTH_SERVICE_CREDENTIAL_ACTIVE_PRIVATE_KEY` 时，`POST /v1/service-credentials`、`POST /v1/application-services/:appId/:serviceId/credential` 和 `GET /.well-known/jwks.json` 在会话校验后返回 `503`（本地未配置密钥时 JWKS 直接 503）。这不影响账号登录、`/health`、`/ready` 以及前端页面/弹窗交互。要联调真实票据签发，请在本地 `.env` 生成一对 Ed25519 密钥（格式参考 `apps/api/src/config.ts` 的 `readServiceCredentialConfig`），切勿把私钥提交进 Git。
- **无数据库 schema 迁移**：本次清理只涉及契约、签发分支和前端展示，不新增或修改任何 `.sql` migration。历史 `service_registrations` 等旧表保留原样但不参与任何 V1 授权。
- **生产与 dev 的差异**：上述 Shiyan 命名受众退役与 Portal 占位移除基于当前 `dev` 分支代码；生产环境切换仍需按部署流程（`docs/deployment.md`）与跨仓库消费者迁移（Shiyan 服务端验签切换、终端改用 V1 目录）同步推进，生产未切换前不要对仍依赖旧票据的客户端做突然下线。

## 6. 验证口径

在 Node ≥ 24、`NODE_ENV=test` 下执行：

```bash
pnpm run typecheck
pnpm run test:unit
pnpm run test:contract
pnpm run test:integration
```

其中本次新增的负向回归覆盖包括：
- 契约/单测：`serviceCredentialRequestSchema`、`serviceCredentialClaimsSchema` 拒绝 Shiyan 与泛化 `service:*`；签发器拒绝以 Shiyan 受众构造 claims；验签器拒绝 `mira:cloud-shiyan` 伪造票据。
- 集成测试：携带合法设备会话 POST `/v1/service-credentials` 传 `mira:cloud-shiyan` 返回 400 且不含 token；Relay 传输票据的归属/角色/离线准入矩阵测试保持通过。
- Web 单测与集成测试：`Mira 服务` 只包含 Cloud Agent 与 DC 两个可达链接，断言 `Cloud Shiyan`、`Hosted Relay`、`尚未接入` 在页面中均不存在。
