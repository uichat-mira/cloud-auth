# Mira ID 第一方云端终端

云端终端沿用账号在 Mira ID 的服务授权。云端登录、确认托管、续期、读取目录和取票都不会新增服务授权。用户不需要在消费端再次连接服务。普通应用的 `offline_access` 仍只续期该应用。

运行时合同见 [cloud-terminal.ts](../packages/contracts/src/cloud-terminal.ts)。独立迁移 [021](../apps/api/migrations/021_cloud_terminals.sql) 存储授权码摘要、终端及续期记录。云端终端不登记为设备，不提供 Host、Relay、配对、账号管理或应用实例所有权。

## 平台登记

默认关闭。单机部署将 `MIRA_AUTH_CLOUD_TERMINALS` 作为 JSON 注入 API。测试和生产应独立登记，使用各自专用的部署标识、精确 HTTPS 回调和密钥。下面的占位摘要故意不能通过配置校验。

```json
{
  "clients": [{
    "clientId": "mira-cloud:example",
    "deploymentId": "example-one",
    "displayName": "Example",
    "redirectUri": "https://cloud.example/sign-in/callback",
    "keySha256": "<64 位小写十六进制摘要>"
  }],
  "approvals": []
}
```

- 后端安全生成 32 字节随机数，编码为 43 字符无填充 base64url 字符串。Cloud Auth 只登记该字符串的 UTF-8 SHA-256 摘要。原文交给对应后端的密钥管理设施。禁止使用应用登记密钥、原生会话、机器账号或用户令牌替代。
- 本版采用独立后端密钥。通过 TLS 传输，代理到 API 的链路须隔离。代理和应用日志禁止记录密钥头、Bearer、请求正文和回调查询参数。未接入双向 TLS。浏览器只持有消费端业务会话，长期凭据不得出现在任务检查点或模型上下文中。
- 四项唯一约束覆盖客户端、部署、回调和密钥摘要。开放应用注册不能占用 `mira-cloud:` 前缀。启用前检查历史客户端是否占用该前缀。平台拒绝与现有应用冲突的登记。
- 启动时把配置指纹写入当前库。删除客户端或修改其登记字段会使原有授权码及会话失效，恢复旧配置也不会恢复旧会话。仅变更兼容声明时保留会话。单节点统一重启，避免混用配置。旧配置进程不能继续为新配置签票。表单证明使用进程内密钥，重启后需重新打开登录页。

## 生产交付

- 通过 GitHub 仓库变量 `MIRA_AUTH_CLOUD_TERMINALS` 提供以上公开策略，只允许登记摘要。部署密钥原文由消费端独立保存，禁止写入变量、构建产物或日志。OMM 的精确回调为其 HTTPS 来源加 `/api/v1/auth/callback`。客户端和部署标识必须与对应 OMM 实例一致。
- [生产工作流](../.github/workflows/deploy-prod.yml)在候选镜像内校验策略，只将通过合同校验的规范化 JSON 放入发布包。仓库变量缺省时发布包会覆盖旧文件为空，由[部署脚本](../scripts/deploy-prod.sh)读取宿主 Compose 的有效配置。首次部署无登记时保持关闭。
- 已运行服务沿用切换前的 SQLite 一致性快照。[只读检查](../apps/api/src/cloud-terminal/deployment.ts)允许 021 迁移前的快照，拒绝任何占用保留前缀的历史应用。如果缺省变量导致宿主配置与数据库已有策略指纹不符，发布在替换容器前终止。恢复原有配置或显式提交完整策略再发布。修改、删除客户端会使相关会话失效。
- 切换后在实际容器中对比预期策略、运行环境与数据库指纹。[核验脚本](../apps/api/scripts/check-cloud-terminals.mjs)只读，不签发票据。发布成功后仍需分别验证登录、托管、目录、短票、撤权及旧端。若要停用全部云端终端，先暂停消费端，再明确设置 `{"clients":[],"approvals":[]}` 并重新部署，核实入口关闭及原会话撤销后再考虑回退代码。不要通过删除仓库变量停用客户端。

## 消费端流程

1. 后端保存一次性浏览器事务，绑定高熵 state、S256 verifier、回调、发起账号和用途。浏览器访问 `GET /v1/oauth/authorize`，使用 `response_type=code`、`client_id`、`redirect_uri`、`state`、`code_challenge`、`code_challenge_method=S256`。交互登录省略 scope。需要独立离线托管时另发起一次 `scope=offline_access`。登录页支持密码和已有 SSO 显式确认。
2. 回调核对并消费原事务，拒绝缺失或不匹配的 state。后端调用 `POST /v1/oauth/token`，发送 `X-Mira-Cloud-Key` 和表单或 JSON。兑换字段为 `client_id, grant_type=authorization_code, code, code_verifier, redirect_uri`。响应中复核 issuer 为 `mira:cloud-auth`、subject、audience、deploymentId、purpose 及 expiresAt。离线返回主体须与发起者一致。发现换号或事务失效立即停止绑定并撤销多余会话。
3. 云端受保护请求同时发送 `X-Mira-Cloud-Client`、`X-Mira-Cloud-Key`、`Authorization: Bearer <access_token>`。每次唤醒先读 `GET /v1/cloud-terminal/session`。仅凭部署密钥不能访问账号。交互和离线访问令牌均以 `mta_v1.` 开头，最长一小时。
4. `GET /v1/cloud-terminal/services` 返回当前账号完整 V1 services，另附 compatibility。按 appId、serviceId、resource、revision、manifestRevision 对齐。目录不探测工具、不领票、不调用模型。新授权下次读取即可见。
5. 需要执行时调用 `POST /v1/cloud-terminal/services/{appId}/{serviceId}/credential`，路径分段编码。正文仅允许 resource、expectedRevision 和 expectedCompatibilityRevision。账号、终端、权限及受众由服务端在同一 SQLite 写事务中复核。短票保留 V1 的 11 个字段，device_id 使用终端 UUID。权限沿用服务授权快照，消费端仍须遵守用户指令和工具审批。只把短票交给对应实例。
6. 仅离线会话返回 `mtr_v1.` 刷新令牌。仍在 token 路径用密钥头和 `client_id, grant_type=refresh_token, refresh_token` 续期。闲置 90 天、最长 365 天。每次轮换使旧访问令牌失效，终端 ID 不变。旧刷新令牌重放会撤销整个族。消费端按族跨进程合并刷新，持久化在途标记，以版本条件写入轮换结果。响应不确定时停止并重新认证，禁止重发旧令牌。
7. `POST /v1/oauth/revoke` 用密钥头和 `client_id, token` 撤销本部署指定会话族。Mira ID「账户安全」可逐条结束登录或撤销托管，管理端仅用原有账号会话访问 `GET /v1/account/cloud-terminals` 和 `POST /v1/account/cloud-terminals/{id}/revoke`。退出浏览器不会取消独立托管。撤销云会话不会删除其他端的服务授权。停用账号、取消准入或修改密码使待兑换码和已有会话失效。

## 兼容声明与撤权

未限定 targets 的同源 MCP 2026-07-28 服务可直接取票。其他协议在本版只展示。显式限定旧端的服务默认展示为不可用。不得改动 V1 清单、添加云端 JWT 字段或批量重写旧授权。

平台运营方须先核验已登记的实例归属、提供方对云端的明确支持和既有授权适用范围。当前采用人工核验后注入配置，未实现在线提交、自动同源取证或审批系统。若原用户授权排除了云端，不能以兼容配置扩大权限。

每条 approvals 记录必须包含 origin、appId、projectId、serviceId、resource、manifestRevision、definitionSha256、独立正整数 revision、UTC expiresAt 和 enabled。实例及声明与现有授权完全一致才生效。用 [definitionHash](../apps/api/src/cloud-terminal/policy.ts) 计算平台规范化服务定义摘要，去除目录附加的应用信息和修订，排序 scopes，保留协议、权限、目标和扩展。变更审批时递增 revision。关闭或到期后停止新签发。只对有明确目标限制的服务使用这条例外。

| 返回 | 消费端行为 |
| --- | --- |
| 400 | 拒绝格式错误或已消费的授权码、无效续期，不重放 |
| 401 | 暂停当前执行，核对部署和账号会话 |
| 403 | 当前环境不兼容，保留已授权项的展示 |
| 404 | 清除已撤销、缺失或资源不匹配的旧连接 |
| 409 | 重读授权、声明和兼容版本，不自动重放业务操作 |
| 503 | 缺少签发器，暂停并上报 |

每项新操作重新取票，禁止跨操作复用旧票或授权状态。已发票离线验签可能仍有效，默认 300 秒，最长 600 秒，同时受访问会话及兼容有效期限制。需要受理时立即判撤权的资源须另做在线复核。回退时先停消费端执行和连接，再清空客户端配置并重启，确认原生端和普通应用正常。保留原授权数据库，等待已发票到期。

## 验证记录

2026-12-31 在隔离环境从 Cloud Auth dev 基线 `a66e851` 验证。仓库内 [合同测试](../apps/api/tests/contract/cloud-terminal.test.ts) 和 [API 集成测试](../apps/api/tests/integration/cloud-terminal.test.ts) 使用合成账号、临时 SQLite、临时密钥。Web 用例覆盖确认、取消和保留其他会话，Chrome 按 1440×900 与 390×844 跑账户安全页。

另行执行的本地实验使用当日公开清单，模拟登记验证通道，为两名合成账号走应用 OAuth 建立原授权，再用云端登录和续期路径签票。服务端从 prod 检出，以下均为隔离实验结果，未访问用户真实邮箱、订阅、设备或生产授权库。

| 位置 | 版本 | 本地实测 |
| --- | --- | --- |
| 狐邮 | d62d842 | Worker 通过模拟 JWKS 出站响应验签，whoami 与 mailbox_get 分别读到各自账号和测试邮箱 |
| 观澜 | ed33a92 | Worker 走同一验签边界，whoami 与 news_recent 各返回本账号的一条独立新闻，未调用写入工具 |
| 穿云 | 7fdf200 | 仅测试配置提供匹配声明，Go 验票器与归属网关执行 list_devices，两个账号在首次、续期、切换用途下均只见自己的模拟设备 |
| Desktop | 329b7e0 | 主会场真实目录与原生短票解析器识别三项，拒绝云票替代本机票 |
| Mobile | af0420e | 隔离宿主依赖，真实目录和短票解析器识别三项，拒绝错账号票 |

两家 Worker 使用各自锁文件和 Miniflare，由本地测试入口还原清单中的主机名，保留原有 Host 检查。穿云启用了测试声明，未取得生产兼容确认。验过终端标识在续期后稳定、换用途后改变，未实测跨终端复用真实设备的活跃操作句柄。旧端测试未运行整包。

两个临时消费进程各发起 25 次续期需求，经 SQLite 条件写入合并为一次 HTTP 轮换。模拟丢失响应后，第三个进程读取结果未知状态，没有重发旧凭据。该实验验证的是参考消费流程。OMM 仍需在自身持久化层实现并验证。编译产物按关闭、启用、关闭顺序重启，云端授权入口依次返回 400、200、400。

上线前还需在隔离验收账号中核对平台登记和实际部署清单、专用密钥交付及代理日志、真实 JWKS 轮换、穿云提供方核验、跨端撤权和三家只读调用。不得把本地验证当作生产放行记录。
