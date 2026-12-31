# Mira ID 开放平台：实例级服务目录与短期凭据 V1（OPS-052 子集）

- 维护方：cloud-auth / Mira ID；2026-11-25。
- [接入协议 §1.1](open-platform-protocol-v1.md) 确定第一方终端共用账号服务授权。以下设备会话和 `device_id` 要求仍适用于现行端点。OMM 云端身份的验证与票据绑定待实现，不能以普通应用令牌或伪造的设备身份取票。
- 状态：OPS-050/051/052 的实例登记、应用 OAuth、实例目录和短票已实现；旧开放应用 V0 入口在本次 dev 切换中删除。生产部署与 OPS-053 联验另行判断。
- 协议语义总纲见 [应用接入协议 V1](open-platform-protocol-v1.md)，生态应用与传输协议边界见 [服务接入与传输边界](open-platform-service-boundaries.md)。[服务登记 V0](service-registry-v0.md) 为历史合同；[服务凭据 V0](service-credentials-v0.md) 中仅 Relay 传输票据与 Guanlan 独立签发仍适用；Shiyan 独立命名受众签发已退役（统一走本文实例级凭据），旧 Who You 与泛 `serviceId` 签发同样不再适用。

## 1. 边界与权威

**应用接入唯一入口**：Shiyan、Who You 及任何第三方应用都通过实例声明 `services[].resource` 与 `scopes` 接入本文模型，不得在 cloud-auth 新增写死的命名 audience 或固定 scope（Shiyan 原 `mira:cloud-shiyan` 已退役）。

OPS-052 的 canonical service identity 是：

```text
APP_ID + serviceId + resource
```

- `APP_ID` 是已登记部署实例身份，来自 `application_instances` 与已验证 manifest。
- `serviceId` 只在该实例内唯一；两个 APP_ID 可以声明相同 `serviceId` 和相同本地资源名。
- `resource` 是该实例声明的精确受保护 HTTPS URI，同时作为短期凭据的 `aud`。
- 裸 `serviceId`、`projectId`、旧 `mira:service:<serviceId>` audience 都不是实例级服务身份。

职责分工：

| 能力 | 权威 |
| --- | --- |
| 实例登记、origin、manifest、ownership | OPS-050（#208，已合并） |
| OAuth client binding、应用专属会话、登录事务内建立账号对 APP_ID 的 grant 及声明快照 | OPS-051（#211） |
| 实例级目录、服务粒度撤权、短期凭据、声明/授权修订隔离 | OPS-052（本卡） |

本卡不新建第二套 OAuth grant 权威。OPS-051 的登录事务通过
`ApplicationServiceRepository.establishLoginGrants(accountId, appId, manifestRevision)`
写入唯一 grant 台账 `application_service_grants`；本卡的目录、撤权和取票只消费这份台账。

## 2. 持久化与迁移

Migration `017_application_service_grants.sql` 建立：

```text
application_service_grants(
  account_id, app_id, service_id, project_id, resource,
  definition_json, manifest_revision, revision,
  granted_at, updated_at, revoked_at
)
PRIMARY KEY (account_id, app_id, service_id)
```

- `definition_json` 是账号获授权时的服务声明快照（scopes 已规范排序）。
- `revision` 是账号 grant 修订，撤权或重新建立时递增；它是客户端缓存失效依据。
- 声明本身没有独立 revision；使用实例 manifest 中的服务声明内容作精确指纹。
- 本迁移从 017 起，避开 OPS-051 预留的 015/016。

## 3. 目录

```http
GET /v1/application-services
Authorization: Bearer <Cloud Session>
```

成功返回 `Cache-Control: no-store`：

```json
{
  "services": [
    {
      "appId": "app-mail-a-0001",
      "projectId": "mail",
      "serviceId": "mail",
      "name": "邮件服务",
      "appName": "邮件应用",
      "appIconUrl": "https://mail-a.example/icon.png",
      "type": "mcp",
      "protocol": {
        "name": "mcp",
        "version": "2026-07-28",
        "endpoint": "https://mail-a.example/mcp"
      },
      "resource": "https://mail-a.example/mcp",
      "scopes": ["mail.read"],
      "revision": 3,
      "manifestRevision": 7,
      "capabilities": [],
      "toolGovernance": [],
      "extensions": {}
    }
  ]
}
```

- 只返回当前账号有效、未撤销且与实例当前声明精确匹配的 grant。
- `appName` 是已验证 manifest 顶层 `name`，必填；`name` 仍是 `services[].name`。同一 APP_ID 的多个条目共享应用名，终端插件页按 APP_ID 聚合，运行时仍按服务身份绑定。不得用 service 名或标识推测应用名。可选 `appIconUrl` 来自已验证 manifest 顶层 `iconUrl`，同一 APP_ID 的所有条目一致；没有声明则省略，终端使用通用占位。图标不是权限、身份或凭据字段；不参与 binding。
- `revision` 是账号 grant 修订；`manifestRevision` 是当前实例 manifest 修订。
- 仅新增、替换或移除顶层 `iconUrl` 时保持 manifestRevision 不变，通过原登记 API 使用所有者身份及 AppSecret 刷新，授权、会话和短票不变。其他字段变化仍必须递增 manifestRevision；任何递增均使旧 grant 失效，即使随后恢复原声明也不恢复旧 grant。不要为纯图标变更递增授权修订。
- 目录只是发现与声明信息，不是工具 schema、执行授权或业务权限。`capabilities`、`toolGovernance`、`extensions` 是 Mira 外层语义/治理提示，不替代标准 MCP `tools/list`、ToolAnnotations 或服务自身授权。
- 目录原样投影当前声明中的 `type`、`protocol`（`name` / `version` / `endpoint`）、`resource` 与 `scopes`；`type` / `protocol.name` 不要求为 `mcp`，服务端不按类型过滤、改写或补齐。非 MCP 条目与 MCP 条目使用同一 `APP_ID + serviceId + resource` 身份和同一套目录/取票规则。
- 非 MCP 类型只表示可被发现、可按其精确 `resource` 取得短期凭据，不表示 Mira 理解或代理其业务协议，也不进入 MCP client 的 discovery、`tools/list`、`tools/call` 链路。

### 3.1 手机云端智能体目录（`/v1/cloud-agents`）

```http
GET /v1/cloud-agents
Authorization: Bearer <Cloud Session>
```

响应 `Cache-Control: no-store`，格式为 `{ "agents": [ ... ] }`。条目复用 §3 的结构和排序。Cloud Session 只交给 Mira ID，服务仅接收自己的短期凭据。

**发现。** 按[开放平台协议 §5.3](open-platform-protocol-v1.md)确认手机候选。以当前账号、`appId + serviceId + resource` 读取可用授权。通用目录仍能提供普通 OAuth 服务，手机目录不列出日历、纯网页、仅桌面或 MCP 服务。选择一个入口不能证明其他实例没有授权。

**登录即用。** 此 GET 可能写入同一张 `application_service_grants` 表。仅对有独立平台依据的实例服务建立或刷新授权。依据必须约束 APP_ID、已核验来源、projectId、serviceId、精确 resource、type、protocol（含版本和入口）、targets 和完整 scopes。服务自报、持有登记权、其他账号的授权或复制旧声明均不构成依据。未经核准的新候选仅可使用当前账号已有且有效的授权。授权按账号隔离，多设备共用。

**过渡。** 存量 `http/http/1` 仅在符合已盘点的精确核准合同且明确面向手机时可进入。通用 HTTP 声明形状不足以识别智能体。待新旧客户端兼容验证完成、提供方切换并验证当前账号授权及其他服务后，再移除对应过渡项。不能用旧登记清单倒退修订号。

| 变化 | 读取目录和取票 |
| --- | --- |
| 重读相同声明 | 保持原授权及修订，不重复写入。 |
| 已核准服务仅展示信息变化且整份清单升版 | 可在读取时刷新匹配的有效授权，递增账号授权修订。原清单上的其他服务仍独立核对。 |
| 范围扩大或缩小、资源、协议、端点、适用终端或项目变化 | 不用目录刷新改写已有授权。即使新合同另获核准，原账号仍需通过正式授权流程接受变化。 |
| 用户撤销 | 保留撤销记录。后续目录读取、清单升级和免登资格变化均不恢复授权。新票返回 404，已签离线票见 §5。 |

`schemaVersion` 表示清单格式，`manifestRevision` 覆盖整份实例声明，`protocol.version` 由服务定义。取票时传原始 `resource`，将账号服务的 `revision` 原样传给 `expectedRevision`。遇 409 刷新并复核原绑定，禁止自动重放消息或工具请求。404 或明确撤销时停用旧绑定。清单升级可能令同实例未改动的 MCP 服务也返回 409，读取手机目录不会代它更新授权。

#### Mira ID 运维核准

用只读快照运行[存量盘点 SQL](https://github.com/uichat-mira/cloud-auth/blob/dev/apps/api/scripts/mobile-agent-inventory.sql)。例如在仓库根目录执行以下命令。

```sh
sqlite3 -readonly -header -csv "$SNAPSHOT" < apps/api/scripts/mobile-agent-inventory.sql
```

盘点按实例和当前声明列出核验来源、权限范围、未撤销与已撤销的记录数，不列出账号。未撤销包含可能已失效的历史授权。账本不区分授权来源，不能把盘点结果自动转换为免登名单。不要通过请求目录来盘点。上线前逐项核对存量实例，单独确认应保留免登的服务，尤其是旧 HTTP 合同。

仅由 Mira ID 部署方设置 `MIRA_AUTH_MOBILE_AGENT_APPROVALS`，值为 JSON 数组。下面的测试示例与 §5.3 的 `agentA` 一致，假定 APP_ID 为 `app-sample-a`，项目为 `sample`。

```json
[
  {
    "appId": "app-sample-a",
    "projectId": "sample",
    "service": {
      "serviceId": "inbox",
      "type": "agent",
      "protocol": { "name": "dialog", "version": "1", "endpoint": "https://a.example/api/inbox" },
      "resource": "https://a.example/api",
      "scopes": ["chat.send"],
      "targets": ["mobile"]
    }
  }
]
```

默认 `[]`。配置错误或同一实例服务重复核准会阻止启动。按协议和资源的完整地址比对，并复核登记来源。scopes 与 targets 的顺序不影响匹配。改动配置后重启进程。移除核准项停止后续自动授予和刷新，旧 HTTP 项退出手机目录。既有的账号授权仍按 §3 和 §5 管理，移除配置不能替代撤权。旧 HTTP 改为新协议时，即便保留原服务身份，旧授权仍须正式重授，不能仅靠切换配置完成迁移。

## 4. 短期凭据

```http
POST /v1/application-services/{appId}/{serviceId}/credential
Authorization: Bearer <device-bound Cloud Session>
Content-Type: application/json

{
  "resource": "https://mail-a.example/mcp",
  "expectedRevision": 3
}
```

成功返回：

```json
{
  "token": "<compact EdDSA JWS>",
  "tokenType": "Bearer",
  "appId": "app-mail-a-0001",
  "serviceId": "mail",
  "resource": "https://mail-a.example/mcp",
  "revision": 3,
  "scopes": ["mail.read"],
  "expiresAt": "2026-11-25T10:05:00.000Z"
}
```

签发边界：

- 必须是有效的 **device-bound** Cloud Session；账号、设备、session、设备撤销、账号停用均在现有 `BEGIN IMMEDIATE` 事务内复核。
- 客户端只能选择路径中具体 `appId`、`serviceId` 和 body 中精确 `resource`；不能提交账号、设备、issuer、kid、scope 或 audience。
- 必须与当前 grant 的 `appId + serviceId + resource` 和 `expectedRevision` 一致。
- 跨实例、跨账号、foreign resource、缺失/撤销 grant 统一为 `404 APPLICATION_SERVICE_NOT_FOUND`。
- 声明已变化为 `409 APPLICATION_SERVICE_DECLARATION_CHANGED`；revision 不匹配为 `409 APPLICATION_SERVICE_CHANGED`。
- 无凭据签名配置为 `503 APPLICATION_SERVICE_UNAVAILABLE`。
- 响应不包含 Cloud Session；服务凭据反向不能扩大 Cloud Session 权限。

### JWT claims

```json
{
  "iss": "mira:cloud-auth",
  "sub": "<Mira Cloud account id>",
  "device_id": "<Mira Device id>",
  "aud": "https://mail-a.example/mcp",
  "app_id": "app-mail-a-0001",
  "service_id": "mail",
  "resource": "https://mail-a.example/mcp",
  "scope": ["mail.read"],
  "iat": 1790000000,
  "nbf": 1790000000,
  "exp": 1790000300
}
```

- `aud` 必须等于 `resource`；`app_id`、`service_id`、`resource` 必须同时存在。
- 使用现有 Ed25519/EdDSA signer、JWKS、最大 600 秒 TTL 与离线验签基础设施。
- `scope` 是授权时声明快照中的规范化 scope，不得由客户端追加或扩大。
- 未知 claims 被严格拒绝。
- 验签方必须显式配置可信 issuer、APP_ID、serviceId、resource 和公钥；`verifyApplicationServiceCredential` 同时校验这四项。仅校验 `aud` 或仅校验 `serviceId` 不足以隔离同名实例。
- 该 claims 形状与 V0 canonical/裸 `mira:service:<serviceId>` claims 分离；V0 verifier 不接受实例凭据，实例 verifier 不接受 V0 裸 serviceId 凭据。

## 5. 服务粒度撤权

```http
POST /v1/application-services/{appId}/{serviceId}/revoke
Authorization: Bearer <Cloud Session>
Content-Type: application/json

{
  "resource": "https://mail-a.example/mcp",
  "expectedRevision": 3
}
```

成功返回 `{"revision":4}`。

- 只影响当前账号对该 `appId + serviceId` 的 grant；不删除实例 ownership，不影响其他账号或其他实例。
- 撤权递增 revision、写 tombstone、立即移出目录并停止新凭据签发。
- 已签发的离线凭据只能在真实 `exp` 前继续被验签；本服务不声称可瞬时撤销离线票据。
- 一次新的成功主动登录可按实例当前合法声明重新建立 grant；旧授权码不得越过撤权恢复。
- 重复撤权在当前 revision 上幂等；stale revision 返回 409。

## 6. 声明变化、失效与修订

- grant 只在 `definition_json` 与实例当前服务声明精确一致、manifestRevision 一致且实例启用时可用。
- 声明 `type`、`protocol`、`endpoint`、`resource`、`scopes` 等变化后，旧 grant 立即从目录隐藏，新凭据签发失败，直到重新登录授权当前声明。
- 不静默扩大 scope：客户端持有的旧 catalog 条目不能用于新声明；旧 ticket 只在自身 `exp` 前有效。
- 应用实例停用由 OPS-051 实现，停用原子撤销该实例的授权码、应用会话及所有服务 grant；重新启用不恢复旧授权。实例缺失或停用时目录和取票 fail closed。

## 7. 破坏性切换

Who You #92 与 Mobile #406 已合入各自 dev；不再依赖旧应用登记、裸 serviceId 目录或旧狐邮短票。Cloud Auth dev 退役：

- GET /v1/services、POST /v1/services/:serviceId/credential 与 /revoke；
- /v1/application/services 管理接口与 application-enroll/rotate/enable/disable、service-register/revoke 运维命令；
- POST /v1/service-credentials 的旧 Who You read/write/confirmation、Shiyan 命名 audience（`mira:cloud-shiyan`）及泛 `serviceId`（`mira:service:*`）请求。Relay 传输票据、Guanlan 的独立签发与 JWKS 共享保持不变；Shiyan 改用本文实例级凭据（见 [服务接入与传输边界](open-platform-service-boundaries.md)）。
- 不迁移旧 grant；历史表仅保留迁移/历史记录，不参与 V1 授权，不接受旧管理 token，不建立双栈。旧 JWT 不能用于 V1；既有离线凭据按接收端合同及真实 exp 处理。

## 8. 验证与未完成项

已实现并可执行验证：

- contracts：复合身份、catalog 条目、binding request、app claims、响应/错误 shape，以及 V0 裸 serviceId claims 不属于实例契约。
- integration（真实 SQLite + 设备 Cloud Session + HTTP + 真实 EdDSA/JWKS）：
  - 两个 APP_ID 声明同一 `serviceId` 时互不碰撞；
  - 只为已授权实例取票，跨实例/跨账号/错 resource/错 revision/撤权均拒绝；
  - 声明变化后旧 binding 失效、不静默扩 scope，旧 ticket 按真实 exp 过期；
  - 普通登录不创建 grant，V0 裸 serviceId 凭据不能被实例 verifier 接受，实例凭据也不能被 V0 verifier 接受。

联合候选已覆盖真实 SQLite/Fastify OAuth → grant → catalog/credential，普通登录及不同实例隔离、停用与旧 code 撤权。Portal「关联服务」读取当前 V1 目录，支持精确服务撤权和当前可见实例的全部授权解除。旧 V0 路由与 CLI 的负向证据见本仓 integration/contract 测试；OPS-053 继续完成实际 Mobile 消费链及跨仓验收。
