# Mira ID 开放应用 OAuth V1

OPS-051 / OPS-052 联合候选的登录合同；生产接入须等待真实消费端切换及 OPS-053 验收。

> [接入协议 §1.1](open-platform-protocol-v1.md) 已确定 OMM 的第一方云端终端定位。本文继续定义普通应用登录。应用 Access Token 和 `offline_access` 均不能充当第一方终端身份，不能扩大本实例目录。云端终端合同待实现。

## 客户端身份

应用登记由 OPS-050 管理。OAuth client_id 是已验证实例 manifest 中唯一绑定的客户端标识，允许同源 HTTPS URL（不触发额外网络发现）或合法不透明标识，不使用未登记的动态 client_id。回调必须与已登记 HTTPS URI 精确匹配，不允许 query、fragment、通配。原生 mira-desktop、mira-mobile 与已退休 who-you-web 保留字不得被实例抢占。

V1 使用 OAuth 授权码 + PKCE S256 的公开客户端模式，不要求独立 confidential-client secret，也不接受 client_secret 或登记 AppSecret。应用必须在自己的可信服务端管理 verifier/state，严格验证回调 state，通过受信 Mira ID HTTPS origin 兑换。此合同不是 OIDC，不签发 ID token。

## 登录

1. 浏览器 GET /v1/oauth/authorize，字段 response_type=code、client_id、redirect_uri、state、code_challenge、code_challenge_method=S256。
2. Mira ID 展示应用名称、验证域名、将关联的服务及 scope。未登录时通过密码/CSRF 表单主动确认并建立浏览器 SSO 会话；已登录时显示当前账号并要求独立授权确认，不重复输入密码。声明 revision 在授权确认及兑换时均复核。浏览器退出不等于撤销既有应用授权；浏览器身份、应用会话与原生 Cloud Session 独立。
3. 成功签发授权码后，声明接受 text/html 的浏览器获得统一品牌结果页，自动返回并提供指向精确已验证 callback 的手动返回；非 HTML 调用保留原 HTTP 303。仅将 code/state 交给该 callback，不把授权码签发描述为应用登录完成。未验证的 callback 不会被渲染为可跳转地址；机器 API 错误合同不变。应用服务端提交 POST /v1/oauth/token，标准 application/x-www-form-urlencoded 或严格 JSON，仅包含 grant_type=authorization_code、client_id、redirect_uri、code、code_verifier。不得提交 installation_id、platform、client_secret 或额外字段。
4. 响应 applicationOAuthTokenResponseSchema：access_token（独立 opaque mas_v1 token）、token_type=Bearer、expires_in（最长 3600 秒）、expiresAt（ISO）、issuer=mira:cloud-auth、subject（Mira 账号 ID）、audience（精确 client_id）、appId（APP_ID）。凭据仅保存 digest，不生成原生设备或 Cloud Session。应用须同时验证 issuer、audience、appId、expiry，不得将其它应用的凭据当作自己的身份。

一次成功兑换在 SQLite 同一 writer transaction 内校验并消费一次性 code、调用 ApplicationServiceRepository.establishLoginGrants、创建应用会话。任一写入失败全部回滚。服务授权只有 application_service_grants 一份台账；普通 Mira ID 登录、其它应用登录、会话查询、续期不授予服务。会话是身份凭据，不替代邮件等业务资源的实际授权。

## 持续授权（OPS-062）

已登记的公开客户端可以在授权请求中附加 `scope=offline_access`，明确申请独立于浏览器登录的长期应用授权。MID 在密码授权页和已有浏览器身份的确认页展示持续访问说明，只有用户主动确认后才将该选择写入一次性授权码。原生客户端不支持此 scope；授权码兑换的请求格式不变。未申请持续授权的既有应用严格保留原响应字段（狐邮、观澜等不需要迁移）。

申请持续授权时，授权码兑换仍在原事务内建立已有服务 grant 台账，并新增以下响应字段：

| 字段 | 含义 |
| --- | --- |
| `scope` | `offline_access` |
| `refresh_token` | 独立 opaque `mar_v1` 凭据，仅在签发/轮换成功时返回明文 |
| `refreshExpiresAt` | 当前闲置截止时间（默认 90 天） |
| `refreshAbsoluteExpiresAt` | 本次授权绝对截止时间（365 天，不随轮换延长） |

Access Token 仍为 `mas_v1`，有效期最长 1 小时，且不得超过长期授权截止时间。持续授权不是永久令牌；浏览器退出与应用长期授权相互独立。

### 刷新与撤销

- POST /v1/oauth/token：`grant_type=refresh_token`、精确登记的 `client_id`、当前 `refresh_token`，支持严格 JSON 或标准表单。不得提交 client_secret、AppSecret、scope 或其他字段。响应为同一长期授权格式；每次成功返回新 Access Token 与新 Refresh Token，客户端须原子保存新凭据。
- SQLite writer transaction 原子消费旧 refresh、签发新 access/refresh、推进闲置期限。原始应用会话是授权族的生命周期锚点，access 到期不使长期授权失效；所有成员仍受账号、实例、client_id、声明 revision 与撤销状态限制。不增加第二套 service grant 台账。
- 刷新不调用 establishLoginGrants，不恢复已撤销服务、不扩大授权。GET /v1/oauth/application-session/services：应用 Access Token 查询当前账号在本实例仍有效的服务目录，响应使用 applicationServiceCatalogSchema；不返回其他实例的服务，也不签发服务票据。
- 每个授权族只有一个可轮换 refresh。匹配原 client 的已消费 refresh 被重放时，撤销该族及所有尚有效 access，提交撤销后返回 HTTP 400 / OAUTH_INVALID_GRANT。不同 client、错误摘要、未知/过期/撤销 refresh 同样返回 invalid grant，但不会误撤销别的授权族。保留有效授权族的消费摘要，不设固定轮换次数；过期或撤销族的 refresh 历史可回收。
- 客户端必须对同一授权族执行 single-flight refresh。并发使用同一 refresh 时至多一次兑换成功；重放使全族失效。若网络在提交后丢失响应，无法判断旧 refresh 是否已消费，不能盲目并发或重复使用旧凭据；重新取得用户授权是明确恢复路径。已确定事务未提交的临时故障不消耗 refresh，服务端 5xx 不等于撤销。不得自动重放此前的业务操作。
- POST /v1/oauth/revoke：`client_id`、`token`（access 或 refresh）、可选 `token_type_hint`。匹配真实摘要和 client 的长期凭据撤销整个授权族；短期 access 仅撤销自身。未知/已撤销/其他 client 的凭据返回相同 HTTP 200。应用会话 logout 对长期授权同样撤销该族，不撤销其余服务 grant。
- 账号停用/拒绝准入、改密/重置、实例停用、账号主动应用撤权均永久失效相关族；重新启用不复活。声明 revision 变化后旧族不能刷新。服务级撤权仅使对应服务失效且撤销未消费的旧授权码，身份续期仍可继续；离线签名服务票据按自己的 exp 到期。

此方案遵循 RFC 9700 §4.14 的公开客户端轮换与重放检测和 RFC 7009 撤销语义；未使用 confidential-client 凭据或登记 AppSecret。迁移 019 为新增字段和表，历史授权码默认不申请持续授权；旧版本回退不具备 refresh 能力，生产上线须按环境纪律验证迁移与回滚，不假称旧版本可消费新协议。

## 会话和授权生命周期

- GET /v1/oauth/application-session：以应用 access_token 作为 Bearer 获取 issuer、subject、audience、appId、expiresAt；服务端核对当前账号、应用启用状态、声明 revision、凭据 digest 和有效期。不返回 Cloud Session 或其它资源权限。
- POST /v1/oauth/application-session/logout：应用凭据，204；短期凭据仅撤销该应用会话；长期凭据撤销对应授权族，保留用户主动授予的服务权限。应用须自行退出本地业务会话。
- POST /v1/account/application-authorizations/:appId/revoke：账号 Cloud Session，204；撤销当前账号对该实例的全部服务 grant、应用会话及已签发未消费的 code，不能影响其它账号/实例。之后须主动重新登录。
- POST /v1/account/applications/:appId/status：所有者账号 Cloud Session，JSON {"disabled":true/false}，204。停用撤销该实例所有账号的 grant、会话、待兑换 code；启用不恢复。我的应用提供相应操作。移除 ownership 不等于停用或主动撤销用户授权。
- 服务粒度撤权保留其余服务，但使该账号对该实例此前尚未消费的 code 失效，避免旧 code 恢复撤销的服务。密码变更/重置撤销应用会话及待兑换 code；账号停用/拒绝准入亦撤销服务 grant。
- manifestRevision 发生变化时当前候选采用保守重新授权策略：旧 code、应用会话、服务 grant 均失效，即使后续恢复原服务声明也不自动恢复。登记 AppSecret 轮换不使 OAuth 凭据变成管理凭据；只有再次验证登记凭据才能更新登记元信息。
- 应用不得把本地业务 cookie 视为永久 Mira ID 授权；受保护业务操作应复核应用会话有效性。已签发的独立服务离线票据按其 exp 自然到期，不宣称瞬时撤销。

## 当前账户展示资料（OPS-063）

应用完成现有授权码交换后，可以在可信服务端使用本应用的 Access Token 查询当前账号展示资料：

```http
GET /v1/oauth/application-session/profile
Authorization: Bearer <application access token>
```

HTTP 200，`Cache-Control: no-store`，响应使用共享 `applicationOAuthProfileSchema`：

```json
{
  "subject": "account-id",
  "preferred_username": "alice"
}
```

- `subject` 与已验证的应用会话一致，仍是唯一身份标识；`preferred_username` 来自当前 accounts.username，仅用于展示，不用于授权或替代 subject。
- `name`（独立显示名）与 `picture`（头像 URL）为可选资料，目前账号数据模型没有这两项，响应省略。客户端可直接展示用户名，不将 UUID 作为用户名。
- 接口不接受查询参数，不支持查询其他账号。错误、过期、撤销、账号禁用或实例失效的应用 Access Token 被拒绝；Refresh Token、Cloud Session、AppSecret 不可使用。查询不会创建会话或服务授权。
- 现有 token、refresh 与 application-session 响应完全不变。此接口借鉴 UserInfo 语义，不是 OIDC UserInfo 实现，也不签发 ID token。

## 破坏性切换

原生 Desktop/Mobile OAuth 仅原生客户端可取得原生 Cloud Session。旧 who-you-web 和 trusted application 的 OAuth admission 已关闭；迁移 015 撤销历史非原生 OAuth 签发的 Cloud Session 及尚未兑换的旧 code。原生和直接账号会话不受影响。狐邮 OPS-048 与 Mobile MOB-105 已合入 dev；旧 registry/management 路由与 CLI 在 OPS-052 收尾中删除，V1 无读写桥接、fallback、alias。生产晋级由 OPS-053 联验及发布授权决定。

验证以隔离 SQLite、Fastify HTTP 表单/兑换/目录/取票、实际签名、撤权及失败事务为依据。登记远端 HTTP 在测试中由受控 fixture 代替，真实公网实例与终端联合验收属于 OPS-053。
