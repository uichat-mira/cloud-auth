# Mira ID 开放平台：应用接入协议 V1（设计稿）

- 维护方：cloud-auth / Mira ID；2026-11-25。
- 状态：OPS-050/051/052 已实现 dev 实例登记、应用 OAuth、目录与短票；Who You/Mobile 已迁移 dev，旧开放应用 V0 入口退役。生产部署与 OPS-053 联验另行判断。
- 适用：独立部署的应用实例，以及 Mira ID 账号、已登记终端与这些应用之间的身份和授权关系。
- 开发者接入路径见 [开放平台开发指南](open-platform-developer-guide.md)。协议语义以本文为准。
- [V0 服务登记](service-registry-v0.md) 已是历史合同；[OAuth V0](oauth-authorization-v0.md) 中原生 OAuth 合同、[服务凭据 V0](service-credentials-v0.md) 中 Relay 传输票据与 Guanlan 独立合同仍适用（Shiyan 命名受众签发已退役，Who You 命名受众此前已退役）。不要把 dev 示例当作线上部署证明。应用（含 Shiyan）与传输边界的完整对照见 [服务接入与传输边界](open-platform-service-boundaries.md)。

## 1. 产品决策（已确认）

1. 所有 Mira ID 账号拥有者天然是开发者。没有独立开发者资格、资格申请或管理员逐账号预授。既有 Mira ID 账号自身的登录和停用规则不变。
2. 应用项目与部署实例是两件事。共同开发同一项目的人可以各自部署，各自管理业务数据和资源；同一项目不具有全局唯一实例或唯一所有者。
3. 每个部署实例自行生成稳定 APP_ID 与 AppSecret。开发者登录自己的 Mira ID，在「我的应用」输入规范 HTTPS Origin、APP_ID 与 AppSecret 完成登记；Origin 只用于定位实例，APP_ID 是稳定实例身份，AppSecret 用于受保护的登记验证。Mira ID 从该 Origin 自动读取名称、回调、服务等元信息；callback、serviceId、scope、resource、MCP endpoint 不由用户手工填写。正常登记不依赖人工运维 CLI、修改静态客户端名单或联动发包。
4. 「我的应用」表示应用实例的管理关系；「关联服务」表示账号的使用授权。两者独立；自己的实例可以同时出现在两个栏目。也可以通过 OAuth 主动登录别人部署的实例，取得使用权，但不获得所有权。
5. 成功主动 OAuth 登录某实例所取得的账号级服务授权，可被该账号下全部已登记、有效且支持相应服务的 Mira 终端消费，无须每个终端配置 AppSecret 或重复登录应用。仅登录 Mira ID 不授予所有实例。
6. MCP 是现阶段重点接入的第一种服务类型，不是开放平台的定义。子应用提供完整、符合最新稳定官方规范的标准 MCP 服务，Mira 终端使用标准 MCP Client。开放平台包含 MCP，不定义 Mira 版 MCP，不裁剪或修改协议，不要求私有 MCP 字段或协商。应用可声明多个服务、不同类型与协议；其他服务类型保留扩展空间，暂不设计。Mira ID 负责身份、声明、授权与发现，不承担各类服务的业务逻辑。
7. Mira 外层应用服务声明可表达终端适用范围、能力分组、标准工具引用及非授权性质的治理提示，不是 MCP 私有协议字段。工具引用的规范身份为 `(APP_ID, serviceId, MCP tool name)`；声明只引用标准 `tools/list` 中真实存在的工具，不复制 Tool Schema。风险治理采用多维 `riskHints`，不定义 R0–R4 等单轴等级；`selectionWeightHint` 仅在已合法进入候选集的工具/能力之间提供相对排序建议。所有提示均不得授予权限、降低客户端既有安全门槛或强制 Agent 调用。

上述决策改变 OPS-049 管理员登记模式及 OPS-050 原方案的目标边界。V1 由当前 OPS-050/051/052、OPS-048、MOB-105/107 与 AGT-073 等工作项按破坏性切换实施：不承诺 V0 双读、双写、alias、旧协议 fallback 或长期兼容层。V0 文档仍描述切换前的实际运行事实；消费者完成迁移后，旧入口应删除并留下负向验证。Local/Direct/Tailscale、Host Grant、底层 Relay 传输协议及各应用业务授权边界不变（此处的 Relay 特指 `relay:transport` 传输准入票据与房间归属，不是 Portal 中写死的「Hosted Relay」服务条目；Shiyan 等业务应用不再保留命名受众特权，统一按本文接入，详见 [服务接入与传输边界](open-platform-service-boundaries.md)）。

### 1.1 第一方终端共享账号授权

**2026-12-31 产品决策定版。** Desktop、Mobile 和 Oh My Mira!（OMM）同属 Mira 第一方终端。OMM 是云端运行的终端。用户在 Mira ID 已经授权的全部有效生态服务，自动进入该账号在各有效终端的授权目录。后续新增服务也适用，用户无需在 OMM 再逐项连接、授权或配置密钥。**云端终端接入仍待实现。** 以下决策不改变现行 V1 请求、响应或令牌格式。

| 问题 | 决定方与规则 |
| --- | --- |
| 哪些服务已授权 | Cloud Auth 以 `application_service_grants` 为唯一台账，按账号及当前有效的 `APP_ID + serviceId + resource` 解析，核对实例、声明和授权修订。登录终端、读取目录、唤醒及续期都不新建或恢复服务授权 |
| 哪些终端可以消费 | Cloud Auth 验证第一方终端身份、账号归属及会话有效性。服务部署方、普通 OAuth 客户端和 SDK 调用方均不能自行取得终端资格 |
| 在本端能否运行 | 终端依据声明的适用范围、协议、版本、传输和本端能力判断。暂不兼容时保留授权事实，说明不可用原因，禁止冒充其他端取票。禁止另设服务准入名单、分端授权台账或强制二次开通 |
| 这次能做什么 | 按实际操作向 Cloud Auth 申请绑定当前账号、终端、实例、服务、资源及有效范围的短票，目标服务验证凭据与业务权限。用户任务、敏感操作审批和数据外发限制继续生效。目录本身不触发调用 |

例如，用户已授权狐邮读信，OMM 收到“明早整理重要邮件”后可按需读信，无需再连一次狐邮。该任务不包含发信。新增观澜授权会更新目录，不会自行扩大已经确认的晨报来源。Desktop 本机文件、Host Grant、Relay 传输、模型密钥和其他账号数据均不在共享范围内。

**现行接口与待补合同**

- 原生终端通过设备绑定的 Cloud Session 读账号目录、按实例取票。普通应用通过 `/v1/oauth/application-session/services` 只能读本实例的有效服务。`offline_access` 只支持该应用持续续期，不赋予任何跨应用资格。两条路径保持隔离。
- 云端终端须由 Cloud Auth 将可信运行端和已验证的用户会话绑定。用户完成登录后自动继承账号已有服务，无需再授予 OMM 一份跨应用权限。后台运行依据有效的持续会话及用户任务，不能借用浏览器 Cookie、原生设备身份或登记 AppSecret。终端认证、会话续期与终止、短票中的终端绑定及资源端验证尚待协议定稿。
- 当前显式 `targets` 只接受 `desktop` 和 `mobile`。需先明确云端适用性、历史声明兼容和修订迁移，再启用云端消费。保留现有授权，不把仅限原生端的声明解释为云端许可，也不为迁移静默增权。
- 服务撤权后拒发该服务新票。授权或声明修订变化时重新解析，终端获知失效后立即清缓存、撤下连接并丢弃迟到结果。单端退出不删除账号授权。已有离线票据可能在 `exp` 前仍能通过验签，敏感操作须在线复核，不能宣称离线即时撤销。

**跨端验收场景（待验证）**

| 编号 | 验证方法与通过条件 |
| --- | --- |
| MID-1 | 账号 A 在一端授权一个兼容服务，三端刷新后均可按需消费。追加新合规实例无需改端或重复同意。仅浏览目录不取票、不连服务、不写授权 |
| MID-2 | 账号 B、同名不同实例、错误资源和仅支持其他终端的服务分别验证。禁止串用短票，单项不兼容不影响其他授权 |
| MID-3 | 普通应用持有效长期会话、自报云终端身份或引入同一 SDK，仍只能查看本实例，不能领其他实例的票。停用终端后原会话不能续用 |
| MID-4 | 分别撤销单服务和停用账号。新取票按影响范围被拒，旧连接与迟到结果不能恢复权限。未受影响服务仍可用，离线票据单测真实到期边界 |
| MID-5 | 关闭网页后在有效托管期内按任务执行。撤销云端会话后停止后续受保护操作，不影响其他有效终端。读信任务不能据此发信或启动 Desktop Host |

以上场景共用同一组脱敏样本。发布结论还须提供隔离账号、真实终端和目标服务的联验记录，注明版本、授权修订、结果和时间，不记录令牌或业务正文。

## 2. 角色与身份

| 对象 | 身份与职责 |
| --- | --- |
| Mira ID 账号 | 人的身份；可登记实例、管理自己登记的应用、主动登录其他实例 |
| 应用项目 | 代码/产品标识；用于展示与分组，不参与授权唯一性 |
| 部署实例 | 实例生成 APP_ID 和管理凭据，声明服务；维护自身数据、用户准入和业务权限 |
| 应用所有权 | Mira ID 账号与实例的管理关系，由有效登记证明建立 |
| 服务使用权 | Mira ID 账号与实例服务的授权关系，来自主动登录，而非所有权 |
| Mira 终端 | Cloud Auth 验证的第一方运行端，按账号消费授权目录。原生端走设备会话，云端目标见 §1.1 |
| 服务 | 实例内的逻辑资源，具有独立类型、版本、地址、scope 和访问凭据边界 |

目标身份不变量：实例标识与项目名称、软件版本、当前密钥分开；同一 APP_ID 不因软件更新或 AppSecret 轮换而变。一个项目的不同部署不得复用实例标识或密钥。服务逻辑标识在实例内唯一，授权与缓存至少以实例 + 服务为键，绝不只用 projectId 或 serviceId。

候选实现：APP_ID 为实例首次部署时生成并持久保存的高熵随机标识（可使用随机材料的 SHA-256 摘要）；公开标识不等于认证凭据。JWK Thumbprint（RFC 7638/9278）标识公钥，可另用于证明密钥身份，但不宜直接用可轮换公钥的指纹或代码 commit SHA 作为永不变的实例 ID。域名迁移、所有权转移和密钥恢复协议留待专门设计。普通升级保持原标识，独立复制部署生成新标识。

## 3. 登记与发现：V1 HTTP profile（OPS-050 已实现最小子集）

OPS-050 已冻结并实现本节的最小同源登记链路：用户提交 HTTPS Origin、APP_ID 与 AppSecret；Mira ID 从 `/.well-known/mira-application` 读取声明，并调用声明中的同源 `registrationVerification.endpoint` 完成管理凭据验证。跨源托管、域名迁移、共同所有权与其他扩展仍未冻结，不得从当前实现自行外推。

### 3.1 发现文档

建议用户输入规范 HTTPS 应用 origin、APP_ID、AppSecret（由应用部署方提供）。Mira ID 从该 origin 的固定发现地址读取 JSON：

```http
GET https://mail-a.example/.well-known/mira-application
Accept: application/json
```

这是 Mira 自定义发现约定，不是 IANA 已注册的通用 well-known suffix，也不是 MCP 元数据或 OAuth CIMD 本身。后者分别遵守各自标准。发现文档公开可读，不携带 AppSecret、私钥、用户数据或可使用的访问凭据。

候选文档示例（字段名、版本表达和路径均待冻结；example 域名仅供说明）：

```json
{
  "schemaVersion": "1",
  "appId": "app-example-instance-a",
  "projectId": "who-you",
  "name": "狐邮",
  "description": "邮件服务",
  "homeUrl": "https://mail-a.example/",
  "iconUrl": "https://mail-a.example/icon.png",
  "manifestRevision": 1,
  "oauth": {
    "clientId": "https://mail-a.example/oauth-client.json",
    "metadataUrl": "https://mail-a.example/oauth-client.json",
    "redirectUris": ["https://mail-a.example/auth/callback"]
  },
  "registrationVerification": {
    "endpoint": "https://mail-a.example/mira/verify-registration"
  },
  "services": [
    {
      "serviceId": "mail",
      "name": "邮件服务",
      "description": "检索和阅读邮件",
      "type": "mcp",
      "protocol": {
        "name": "mcp",
        "version": "2026-07-28",
        "endpoint": "https://mail-a.example/mcp"
      },
      "resource": "https://mail-a.example/mcp",
      "scopes": ["mail.read"],
      "targets": ["mobile", "desktop"],
      "capabilities": [
        {
          "id": "mail.read",
          "title": "邮件读取",
          "description": "搜索并读取当前账号已授权邮件",
          "toolRefs": ["mail.search", "mail.get_message"],
          "selectionWeightHint": 0.8
        }
      ],
      "toolGovernance": [
        {
          "toolRef": "mail.search",
          "riskHints": ["sensitive-data-read"],
          "confirmationHint": "recommended"
        }
      ],
      "extensions": {}
    }
  ]
}
```

- schemaVersion 是 Mira 应用声明协议版本；manifestRevision 是实例声明修订；protocol.version 是对应服务协议的版本，不能混用。MCP 示例采用截至 2026-11-25 的最新稳定官方版本 2026-07-28；新接入随官方稳定版本演进，既有 2025-11-25 消费链路仅属迁移兼容，不是新接入目标。
- APP_ID 是 Mira 应用实例身份；OAuth client_id 是 OAuth 客户端身份，两者可以不同，必须由经过验证的登记记录建立唯一绑定。使用 HTTPS client_id URL 是 CIMD 候选，非现行 V0 支持项。
- type 指服务类型；protocol 描述标准连接协议。`capabilities`、`toolGovernance`、`extensions` 是 Mira 外层声明字段，与 MCP 官方 capabilities.extensions、_meta 无关，不注入或改写 MCP 消息。服务内 `toolRefs` / `toolRef` 的值必须精确匹配该服务标准 `tools/list` 返回的 MCP tool name；其规范身份由外层上下文解析为 `(APP_ID, serviceId, MCP tool name)`。工具参数 schema、annotations、分页与能力发现以标准协议及服务实际响应为准，不在 Mira ID 复制 Tool Schema。外层治理信息见 §5.2。
- `type` 与 `protocol.name` 只要求服务类型标识形状（小写字母开头，可含数字与连字符），**不设 `mcp` 白名单**。非 `mcp` 类型（例如 `agent`）当前也可以完成登记、出现在授权目录并按其 `resource` 取得短期凭据；这仅说明发现与凭据成立，不表示 Mira 解释或代理该类型自己的业务协议。`agent` 在 §5.3 仅表示手机目录的服务类别，业务语义仍由应用定义；未知或非 MCP 类型不得被当作 MCP 服务做 discovery、`tools/list` 或 `tools/call`。该澄清不新增目录字段或错误码，也不改变 `schemaVersion` 与既有错误语义。
- targets 只是实例声明的适用环境；消费端按支持的类型、协议版本、授权和本地能力治理取交集。未知类型可以显示元数据，不自动调用、不被当作 MCP。不要为尚未出现的类型规定实现。
- 同一项目的第二个实例具有不同 origin、APP_ID、OAuth client_id、资源地址；服务的 local serviceId 可以相同。

### 3.2 登记验证

V1 采用最小登记流程，不引入 challenge、公私钥所有权协议或额外人工字段：

1. 已登录 Mira ID 的开发者提交规范 HTTPS Origin、APP_ID 与 AppSecret。
2. Mira ID 服务端从该 Origin 的固定发现地址读取公开元信息，验证发现文档中的 APP_ID 与输入一致，并校验 Origin、OAuth 回调、服务 endpoint/resource 等关系。应用名称和图标只用于展示，不能证明身份。
3. Mira ID 服务端向发现文档声明的同源登记验证 endpoint 发起 HTTPS POST，提交 APP_ID 与用户提供的 AppSecret。应用服务端验证这组管理凭据后只返回有界成功/失败结果。AppSecret 不进入 URL、重定向、日志、公开声明、模型上下文或终端；验证接口应限制失败频率、请求大小和滥用。
4. Mira ID 仅在验证成功后建立账号—实例 ownership，并保存 verified Origin、APP_ID 与必要的声明快照。默认登记流程不要求长期保存 AppSecret 明文；公开元信息可从 verified Origin 刷新，涉及 ownership、敏感 endpoint 或密钥变更时可要求重新输入管理凭据。
5. 登记成功后实例出现在「我的应用」；登记本身不授予服务使用权。已有有效实例的重复登记、共享管理、移除和转移不能通过重复提交凭据偷换所有者。

AppSecret 是 Mira 自定义的部署管理凭据，不是用户密码，也**不默认等同于 OAuth client_secret**。OAuth client identity 与 confidential-client authentication 由已验证登记记录和 §4 的独立合同决定，不能因为登记阶段存在 AppSecret 就自动复用它。

### 3.3 声明验证、刷新与信任

**OPS-056 图标合同**：顶层可选 `iconUrl` 是与已登记 Origin 同源的公开 HTTPS 图片地址；禁止用户名、密码、fragment 或凭据参数。Mira ID 复用登记时的安全网络传输及同源验证，登记阶段只保存 URL，不抓取图片内容。Mira ID Web 与 OAuth 浏览器界面通过同源的内部品牌资源路由读取已登记 APP_ID 对应的已验证图片；路由不接受外部 URL，复用公网 DNS 钉扎、拒绝重定向、超时、大小及图片类型约束，不转发凭据。此呈现路径不改变目录 URL 合同，也不是通用代理。授权目录投影为可选 `appIconUrl`。终端加载时不附带 Cloud Session、服务票据、AppSecret 或用户 cookies；仅允许同源公开 HTTPS 图片，拒绝不安全目标及重定向，限制类型、大小和时限，失败/缺失使用通用占位。实际图片加载与缓存由终端后续实现，不是本卡已验证能力。更新图片建议使用新版本 URL。

仅图标新增、替换或移除可以保持 `manifestRevision` 不变，使用现有登记 POST、原 APP_ID / Origin / AppSecret 及所有者身份重新读取并保存 manifest。服务端精确比较排除顶层 `iconUrl` 后的完整声明；其余字段（含 OAuth 同意页面所用名称、服务治理、回调、scope、resource 等）仍遵守原修订门禁。任何修订递增均保留原失效行为；旧修订不能回滚。此方案无需改变授权表或放宽凭据校验。

首次与每次敏感变更均验证回调、资源和归属。最小候选 profile 使用 HTTPS、无通配回调、严格 origin 绑定（同源为简单默认，跨源需要可验证的绑定方案，而非永久预授域名名单）。OAuth 请求按已验证的完整 URI 精确匹配，不相信请求方临时给出的回调。

服务端抓取开发者自定义 URL 是新的信任边界：须防止 SSRF/DNS rebinding，限制连接范围、响应大小、时长、并发，拒绝私有/环回/link-local/metadata 地址及未重新验证的跳转；验证最终连接目标，图标、公钥、回调、服务地址同样按用途校验。不把任何凭据附到不相关 origin。这里是工程安全不变量，不是开发者资格审批。

建议采用有界缓存与声明修订，所有权、绑定、授权记录与声明快照分离。正常升级刷新描述；敏感 endpoint、回调、scope 或所有权变化不能静默把旧授权转发到不同资源或提升权限。断网与验证失败分开处理；失败不能伪装成空目录或已验证成功。刷新触发方式、缓存时间、域名迁移和既有授权扩张语义待冻结。

## 4. OAuth 登录与账号使用授权

OPS-051 冻结开放应用登录为**已登记的公开 OAuth 客户端 + 授权码 + PKCE S256**。客户端标识从已验证的实例声明绑定到 APP_ID，支持同源 HTTPS URL 或合法的不透明标识；不做未经登记的 CIMD 自动发现，不复用登记 AppSecret 作为 client_secret，不提供 OIDC ID token 或通用 Cloud Session。

完整 HTTP 请求、响应、会话生命周期与负向边界由 [开放应用 OAuth V1](application-oauth-v1.md) 统一定义；服务授权目录、复合身份和短期服务凭据由 [实例级服务凭据 V1](open-platform-service-credentials-v1.md) 定义。

主动登录开放应用的授权码兑换事务消费一次性 code、更新实例级服务授权台账并创建应用专属会话。选择持续授权时可按应用合同轮换凭据，刷新不重建服务授权。应用凭据不能访问原生 Cloud Session API，也不能取得第一方终端目录。应用负责自身业务准入、资源归属与会话。用户退出应用与撤销服务授权相互独立。

## 5. 终端发现与服务消费

逻辑流程：

```text
Mira 终端 -> Mira ID: 有效账号/终端会话，读取授权目录
Mira ID -> 终端: 实例身份 + 已授权服务描述 + 修订
终端 -> Mira ID: 请求指定实例/服务的短期访问凭据
Mira ID -> 终端: 仅对该资源与授权范围有效的凭据
终端 -> 实例服务: 按其协议直接访问
```

建议复用现有目录与短期签发的内部能力，而不是把 V0 路径/响应直接宣称为 V1。候选新目录至少含实例 APP_ID、projectId、serviceId、类型、资源/端点、scope、适用终端、声明/授权修订；凭据请求至少绑定实例、服务、resource 与修订，账号及终端身份由认证上下文得出。V1 API 路径和 token 格式以实例级服务凭据 V1 合同为准；对外合同按破坏性切换实施，不把旧裸 serviceId 路径包装成长期兼容接口。

OPS-052 已冻结并实现其独立子集：目录为 `GET /v1/application-services`，取票与撤权为 `POST /v1/application-services/{appId}/{serviceId}/credential|revoke`；凭据 claims 绑定 `iss/sub/device_id/aud(=resource)/app_id/service_id/resource/scope/exp`。账号 grant 的写入权威、应用停用状态机与真实 OAuth 联验仍按 OPS-051 对齐；详细契约、错误和切换顺序见 [实例级服务目录与短期凭据 V1](open-platform-service-credentials-v1.md)。

资源隔离优先参考 RFC 8707 与 RFC 9728。应用 A 与 B 即使同名同项目，凭据也不能互相使用；服务应验证可信 issuer、签名或认可的 introspection、精确 audience/resource、有效期、scope 及业务 subject，不接受仅凭 projectId 或全局 whoyou.read 推断实例授权。短期访问凭据的受众、实例和资源映射必须唯一，避免同源多个资源间混用；终端不可直接使用 AppSecret 或将原始 Cloud Session 传给服务。缓存绑定账号、终端、实例、服务、资源、声明/授权修订和有效期，变化时重新发现，不因缓存继续扩大权限。

### 5.1 标准 MCP：现阶段接入重点

MCP 是完整独立的官方协议，不是 Mira 自定义传输或子集。新应用和 Mira 消费端以 [最新稳定 MCP 规范](https://modelcontextprotocol.io/specification/latest) 为准（2026-11-25 核对：2026-07-28）。满足全部适用的规范要求；官方可选能力及扩展按实际支持情况声明，依官方协商规则使用，不假装支持未实现的能力。

- 应用发现：Mira ID 读取外层应用声明，识别实例、资源、授权关系与端点。
- 服务发现：标准 MCP Client 直接访问该实例的 MCP endpoint；受保护 HTTP 服务遵守官方 MCP Authorization、RFC 9728 资源及授权服务器发现、标准授权服务器元数据、客户端身份和资源绑定等要求。Mira ID 作为授权中心必须兼容这些要求；既有账号级授权可以简化凭据获取，但不能替代或破坏标准授权协议。
- 能力发现：2026-07-28 使用无状态、逐请求版本与能力元数据，服务端实现标准 server/discover；不以旧版 initialize 握手为新协议前置条件。通过标准 tools/list、tools/call 消费工具，遵守适用的分页、缓存、变化通知、JSON Schema、错误语义和传输要求；resources、prompts、官方可选扩展按官方规范和实际支持能力使用。
- 标准互操作：非 Mira 标准 MCP Client 在满足标准认证及业务授权前提下，可以直接使用该服务，不需要理解 Mira 应用声明、私有工具字段或私有能力协商；Mira Client 同样不要求 MCP 服务修改 wire protocol。

既有 2025-11-25/2025-06-18 实现只作为迁移来源，不是 V1 兼容目标。当前实施合同要求 Mobile 与 Desktop 直接切到 2026-07-28，不保留 initialize/initialized、旧版本协商或失败后降级；Who-You 同样以 2026-07-28 作为纵切目标。具体 SDK 与跨仓实现仍需验证；本文不宣称当前代码已经符合最新版本。

### 5.2 Mira 外层服务声明与治理信息

Mira 扩展应用/服务的描述维度，而不是 MCP 协议。Mira ID 目录识别实例、服务与授权；实际工具、Tool Schema 与标准 annotations 始终由 MCP Server 的标准协议响应提供。Mira 消费端可将外层声明与实际能力关联，用于环境 → 能力 → 工具三层披露及本地治理。

#### 工具引用：只引用，不复制

Mira 外层工具的规范身份固定为三元组：

```text
(APP_ID, serviceId, MCP tool name)
```

在单个服务声明内部，`toolRefs[]` 与 `toolGovernance[].toolRef` 只写 MCP tool name；`APP_ID` 与 `serviceId` 从所属应用/服务上下文继承。tool name 必须与标准 `tools/list` 返回值精确、区分大小写地匹配，不允许通配、别名或按描述猜测。

- 能力分组只维护 tool name 的引用关系，不复制 description、inputSchema、outputSchema、ToolAnnotations 或调用语义。非 MCP 服务可在 `capabilities[].endpoints` 附带可选的 `{ method, path }` 公开接口说明元数据；Mira ID 仅校验并原样保留，不据此代理请求或扩大授权。
- 引用在当前 `tools/list` 中不存在时，该引用为 unresolved；客户端不得凭外层声明伪造一个工具。
- `tools/list` 出现尚未分组的新工具时，工具仍可作为“未分组工具”参与标准发现；不得因为 Mira 外层分组缺失而吞掉一个本来合法、已授权、客户端支持的 MCP Tool。
- 工具改名视为新的规范身份；旧引用保持 unresolved，直到发布者更新声明。manifestRevision 可用于缓存失效，但不能改变工具身份语义。

#### 多维治理提示：只允许增加上下文，不允许降低安全性

Mira V1 不定义 R0–R4、Low/Medium/High 等单轴风险等级。外层 `toolGovernance[].riskHints` 是可选的、可累加的风险维度列表；V1 固定值为：

| riskHint | 含义 |
| --- | --- |
| `sensitive-data-read` | 可能读取个人、机密或其他敏感数据 |
| `external-side-effect` | 可能向外部系统写入、发送、发布或改变外部状态 |
| `irreversible` | 操作结果可能无法可靠撤销或回滚 |
| `credential-use` | 调用会使用账号、密钥、令牌或其他受保护凭据访问外部资源 |
| `code-execution` | 会执行代码、脚本、命令或等价可执行内容 |
| `financial-action` | 会产生付款、下单、转账、计费、合约或其他财务承诺 |

风险列表只表达“发布者认为此风险维度存在”。**缺失某个值不等于风险不存在**，V1 不提供 `false` 或“低风险”声明来降低客户端安全判断。未知 riskHint 必须忽略其语义但保留原始值供诊断，不得因此自动放行。

`confirmationHint` V1 仅允许值 `recommended`，表示发布者建议在实际执行前获取用户确认；字段缺失不表示“不需要确认”。客户端始终可以依据本地策略要求更强确认。

标准 MCP ToolAnnotations（如 readOnlyHint、destructiveHint、idempotentHint、openWorldHint）按官方定义原样使用。Mira riskHints 不替代、不覆盖它们，两者都只是行为/风险提示而非授权证明。只读也可能是高敏感读取；标注可逆也不能证明当前参数一定安全。

#### 建议权重：只在已经合法的候选集里排序

`selectionWeightHint` 是可选的 0 到 1 数值，表示发布者对能力/工具被 Agent 优先考虑的相对建议。它只在**同一服务的同一 manifestRevision** 内有比较意义；跨应用、跨服务不建立全局排名。客户端可以归一化、忽略或被本地策略覆盖。

权重不能使一个未授权、未披露、客户端不支持或被本地政策拒绝的工具进入候选集，也不能跳过确认。没有权重时不得假设默认高优先级。

#### Runtime 最终决策

Mira Runtime 的实际调用判断至少综合：账号/OAuth 与业务权限、服务端实际可用性、标准 MCP ToolAnnotations、Mira riskHints、当前调用参数与上下文、以及本地用户/设备策略。外层治理声明只能提供上下文，不能扩大权限。

因此，标准 MCP Client 在合法授权下仍可完全不理解 Mira 声明而正常互操作；Mira Client 也不得要求服务修改 MCP wire protocol。其他服务类型未来可定义自己的工具/操作引用 profile，但不得把本节的 MCP toolRef 规则冒充成通用协议。

### 5.3 非 MCP 服务类型：只做发现与凭据

`type` / `protocol` 不是 MCP 专属字段。已登记实例可以声明非 MCP 的 agent 型服务；Mira ID 只负责把它投影到授权目录并按精确 `resource` 签发短期凭据，不改写其 `type`、`protocol`、`endpoint`、`resource` 或 `scopes`。非 MCP 条目仍使用同一 canonical 身份 `APP_ID + serviceId + resource`，取票校验（`aud = resource`、grant 与当前声明及修订精确一致）与 MCP 服务完全相同。

这不定义 agent 型服务的多轮会话、记忆或工具语义，也不代表 Mira 终端会调用它。MCP client 的 discovery、`tools/list`、`tools/call` 链路只消费 `type` 与 `protocol.name` 均为 `mcp` 的服务；其他类型只能作为元数据展示，除非未来工作项单独冻结其消费合同。

#### 手机云端智能体目录

通用登记接受多种服务。手机目录只返回当前账号有权使用的候选，手机再判断本机能否连接。三步各有独立依据。

| 判断 | 依据 |
| --- | --- |
| 服务是否属于目录 | 已启用、已核验的实例。新声明要求 `type: "agent"`、`targets` 明确含 `mobile`、`protocol.name` 为非 MCP 的协议标识、`protocol.version` 非空且无首尾空白。入口和资源须满足登记时的同源约束。 |
| 账号能否使用 | 当前账号对该实例服务的有效授权。登录即用的适用范围、存量过渡和撤销按[服务凭据 V1 §3.1](open-platform-service-credentials-v1.md)执行。登记人身份、品牌、能力描述和声明类型都不能单独授予使用权。 |
| 手机能否连接 | 手机按随包适配支持的目标、协议名和版本匹配，再核对入口、精确资源和权限。遇到未知协议、版本不兼容或地址冲突，停止取票和业务请求，不试探其他协议。 |

实例可只提供一项原生对话服务，无需对外提供 MCP。服务编号、协议名、scope 可以不同。协议路径、线程、事件、附件和可选操作由提供方与终端适配共同约定。目录顺序、应用名称、图标和域名不能代替服务绑定。手机的入口选择不改变账号授权。

[可复用的服务声明样例](https://github.com/uichat-mira/cloud-auth/blob/dev/docs/examples/mobile-agent-services-v1.json)中，每个值是一个独立的 `services[]` 元素，示例使用保留域名。新协议名仅用于测试。

| 样例 | 组合及预期 |
| --- | --- |
| `agentA`、`agentB` | 分别将单项声明放入两个不同 APP_ID 的同源清单。两项均获授权后可同时出现。撤销 A 再读目录，只剩 B，A 申请新票返回 404。 |
| `legacy` | 来自 [cloud-pi 的实际生成函数](https://github.com/uichat-mira/cloud-pi/blob/80784000ad7d79f1a8096cb000a01f72b0270c1d/src/mira/conversation.mjs)，只替换了来源。仅供存量合同过渡，不能依靠复制声明获得免登。 |
| `calendar`、`desktop`、`mcp` | 即使已获普通应用授权也不列入。将 `agentA.targets` 置空或省略同样不列入。纯网页实例的 `services: []` 没有候选。 |

## 6. 参考标准与边界

核对日期：2026-11-25。以下是一手规范与实现参考，不表示 Mira 已经符合全部标准。

| 来源 | 借鉴范围 |
| --- | --- |
| [IETF OAuth CIMD draft-03](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03) | HTTPS client_id 自描述、元数据获取与精确绑定、预登记可选、SSRF；仍为草案；不包含 Mira 所有权 AppSecret |
| [AT Protocol OAuth](https://atproto.com/specs/oauth) | 独立部署与 URL 客户端元数据的实践；不照搬其完整身份系统 |
| [RFC 6749](https://www.rfc-editor.org/rfc/rfc6749.html)、[RFC 7636](https://www.rfc-editor.org/rfc/rfc7636.html)、[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html) | OAuth 授权码、PKCE、安全最佳实践；非新业务授权模型 |
| [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414.html)、[RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html)、[RFC 8707](https://www.rfc-editor.org/rfc/rfc8707.html) | 授权服务器/受保护资源发现与资源级访问凭据 |
| [RFC 7638](https://www.rfc-editor.org/rfc/rfc7638.html)、[RFC 7523](https://www.rfc-editor.org/rfc/rfc7523.html) | 公钥指纹与 JWT 证明；与实例身份、管理凭据分离 |
| [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)、[版本与兼容性](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)、[Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)、[Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)、[MCP Registry](https://registry.modelcontextprotocol.io/) | 首种服务的完整标准协议；外层应用登记不属于 MCP 规范 |
| [MCP 官方 Tool Annotations 风险研究](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/) | 区分行为提示、风险信息与授权；研究文章不等于规范，Mira 治理声明不改变 MCP |

Mira 自定义部分：应用实例所有权登记、跨实例账号使用授权、账号向有效终端传播授权目录、通用多类型声明、端适用性及 Agent 建议权重。OAuth 认证不是自动信任应用内容或自动批准工具执行；外部应用不得读取超出其资源范围的账号数据。

## 7. 实施前的未决问题与验收证据

本文没有裁定以下产品/信任取舍：应用对其他账号的开放/邀请准入；共同所有者与转移、移除、恢复；声明新增服务/扩大 scope 是否需要重新授权与其交互；是否支持跨域托管、域名迁移；服务端错误/缓存和密钥生命周期。工具引用、多维治理提示与建议权重的 V1 语义已在 §5.2 冻结；具体客户端如何把这些提示映射为 UI、审批强度或 Agent 调度策略属于消费端本地策略，不由开放平台声明强制。具体发现技术可在不改变产品目标的前提下完善；未确认的产品策略不能由施工自行变成资格审核、全局保留项目或固定域名制度。

验证应覆盖：两个独立部署同项目同 serviceId，不同 APP_ID/资源/密钥；任意有效账号可登记自己的实例；错误凭据、重放、跨账号抢占、伪造来源或回调失败；其他账号主动登录对方实例，仅关联不成为所有者；同账号两台有效终端无需重复应用授权，分别拿到实例限定凭据；未知服务类型不被当作 MCP；撤权、错误实例票据、声明变更不越权；现有第一方登录与本地路径不破坏。另须验证非 Mira 标准 MCP Client 在合法授权下直连服务，Mira Client 按最新官方协议发现及调用，缺少外层治理声明仍保持标准互操作且不绕过本地治理。应使用真实运行链路与隔离实例验证，非仅 UI、mock 或 CI。

## 8. 迁移边界

- 现行 dev V0 的 OAuth client ID、project/service 唯一约束、管理员 enrollment、managementToken、Cloud Session→开放应用以及裸 serviceId 服务凭据不能表达 V1 多实例目标。已有授权码、签发、目录、修订与撤权内部能力可按实际代码复用，但**V0 对外合同不作为兼容目标**。
- OPS-050 #208 的旧“由 Mira ID 创建/签发应用凭据与开发者资格”方案及 Draft PR #209 已被当前合同取代，不得继续作为可合并候选。当前登记输入固定为 HTTPS Origin + APP_ID + AppSecret，其余 callback/service/scope/resource 元信息自动读取。
- OPS-048 #83、MOB-105 #392、MOB-107、AGT-073 及 OPS-051/052 按 breaking cutover 实施：不建立双读、双写、alias、legacy adapter、旧 MCP 握手或静默 fallback。真实消费者迁移完成后直接删除旧入口，并用负向测试证明旧路径不能重新进入成功链路。
- V0 开放应用文档在 dev 切换后保留为历史记录，不作为当前接入指南。生产账号、密钥、真实数据和发布仍由各自授权与发布任务控制。
