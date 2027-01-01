# Mira Cloud Auth

<p align="center">
  <img src="docs/assets/mira-logo.png" alt="Mira Cloud" width="200" />
</p>

Mira Cloud Auth is the shared identity service for Mira-operated cloud services.

Work item: [OPS-001](https://github.com/uichat-mira/cloud-auth/issues/1)
Canonical design: https://github.com/uichat-mira/.github/blob/main/docs/engineering/mira-cloud-auth.md
Phase III roadmap: https://github.com/uichat-mira/mira-desktop/issues/315

## V0 boundary

This service owns Mira Cloud Account, Mira Device, Cloud Session, and audience-bound service credential issuance.

It does not replace:

- Desktop or Mobile local identity;
- Local Provider credentials;
- Remote Host V1 pairing and business authorization;
- Shiyan-specific business authorization;
- Relay's transport-only boundary.

Local, Direct, and Tailscale product paths remain independent from Mira Cloud Auth.

See [First-party cloud terminals](docs/cloud-terminal.md) for deployment registration, offline sessions, service tickets and rollback. Cloud clients are disabled by default.

## Repository layout

- `apps/api`: the Cloud Auth Fastify API package
- `apps/web`: the Mira Cloud Account web application (Vite + React + TypeScript)
- `packages/contracts`: browser-safe runtime contracts shared by clients
- `pnpm-workspace.yaml` and `pnpm-lock.yaml`: authoritative workspace and lockfile

Run workspace commands from the repository root; API package-local source, tests, migrations, and runtime scripts live under `apps/api`.

## Bootstrap runtime

- Node.js 24 LTS + TypeScript
- Fastify API + SQLite WAL
- Vite/React Account Portal
- Docker / Docker Compose
- Caddy TLS, API reverse proxy, and static SPA delivery on the Mira self-managed server

The web application is a separate Vite build providing the `/` account portal home, `/login`, `/account`, the public `/open-platform` overview, the in-app `/docs` documentation reader, and not-found routes. The home page stays visible regardless of session state and offers the appropriate login or account entry. The legacy embedded browser acceptance harness has been retired; use the real Portal for acceptance. Route components use a typed Cloud Auth client and session state layer; `apps/web/src/lib/auth` owns HTTP transport, contract validation, session persistence, and auth state so route components never handle bearer tokens directly.

Historically, OPS-001 established the service boundary, persistence/migrations, health and operations substrate. Account/password, device lifecycle, first-party OAuth and service credentials are now implemented in later work items; inspect current code and runtime rather than treating OPS-001 scope as a present-day limitation.

## Who You product boundary (2026-11-21)

Who You is an **MCP Server**, and Mira clients are consumers. Cloud Auth owns login, device-bound Cloud Session and short-lived service-credential issuance, **not** Gmail/Microsoft/IMAP credentials or mailbox management. The one canonical cross-product decision record lives in [Who You product boundaries](https://github.com/uichat-mira/who-you/blob/dev/docs/product-design.md); do not copy a parallel product PRD here.

Current code supports the first-party client `who-you-web` and its **exact** HTTPS callback `https://who-you.tomz.io/auth/callback` (see [OAuth contract](docs/oauth-authorization-v0.md)). The `apps/web` `/account/services` route already exists, but `apps/web/src/components/associated-services.tsx` **does not yet include Who You**: its service entry, reliable consent/connection status and revoke UX are not implemented. Only the identity/entry UI belongs here; actual mailbox linking, provider credentials and unlink belong to Who You. A successfully minted `whoyou.read` ticket must never be displayed as durable mailbox consent.

**Known UI defect, not yet fixed:** `apps/api/src/oauth/routes.ts` maps all non-Desktop clients to the literal `Mira Mobile` in its authorization form. As a result `who-you-web` can be mislabeled in the login/authorization screen despite being correctly registered and cryptographically constrained. This requires a separate code fix and regression test; documentation alone does not make it resolved.

## Deployment and operations

- [Cloud Auth 部署与排障指南（中文）](docs/deployment.md)：部署前检查、GitHub Actions 发布、Caddy 监听与 NAT、T5 验收、回滚及 2026-10-24 事故复盘。

## Development

1. `pnpm install --frozen-lockfile`
2. `cp .env.example .env` and set `MIRA_AUTH_SEED_USERNAME` / `MIRA_AUTH_SEED_PASSWORD`
3. `pnpm run seed:dev`
4. `pnpm run check`
5. `pnpm run dev`

`.env` is gitignored. `pnpm run dev`, `pnpm run dev:web` and `pnpm run seed:dev` load the repository-root `.env` when it exists; production ignores it and receives configuration from the process environment. Environment variables already exported in your shell still win over `.env`. `pnpm run seed:dev` provisions the seed account, or resets its password when it already exists, and always leaves it allowed and enabled — it reads the password from `.env` and never prints it or accepts one on the command line.

`pnpm run dev` builds `packages/contracts`, then starts the Fastify API (`http://localhost:8788`) and the Vite Account Portal (`http://localhost:5173`) together. The Vite dev server proxies `/v1`, `/health`, `/ready`, and `/.well-known` to the API, so the Portal talks to a same-origin API exactly as it does in production behind Caddy. If `5173` is already taken, Vite picks the next free port; set `MIRA_AUTH_DEV_API_ORIGIN` in the root `.env` (for example `http://127.0.0.1:9000`) when the API listens elsewhere — the Vite config reads that file, so exporting the variable in your shell also works.

- `pnpm run dev:api`: API only.
- `pnpm run dev:web`: Portal only, expects an API at the proxy target above.

### Frontend mock data (local development only)

For UI revamps without seeding the local SQLite database or running external services, open the Vite dev server with `?mock=1`:

- `http://localhost:15173/account?mock=1` — auto-authenticated mock session with rich data for account overview, devices/grants, applications, authorized services, security, Cloud Agent and DC console. Use the port configured in `MIRA_AUTH_WEB_PORT` (default `5173`).
- `?mock=<scenario>` or the bottom-right mock panel switches scenarios: `rich` (default), `empty` (empty states), `stress` (long labels and large lists), `slow` (~2.2s latency for skeletons), `error` (503 failures), `expired` (401 session invalidation after entering), `unauth` (starts signed out; any non-empty credentials sign in).
- Mock requests are intercepted in the browser via `window.fetch`; in-memory mutations (narrow/revoke grants, disable/remove/register apps, revoke service grants, pause/run schedules, DC start/stop) never touch the backend or SQLite. Non-API requests pass through to the real API.
- Exit via the panel's **退出 Mock** button or open any page with `?mock=0` (tab-scoped `sessionStorage` keeps mock off afterwards). `import.meta.env.DEV` dead-code elimination keeps the mock code and fixtures out of production bundles.

Implementation lives in `apps/web/src/mocks/` (covered by `apps/web/tests/unit/dev-mocks.test.ts`).
- `pnpm run seed:dev`: create or reset the local seed account from `.env`.

Node.js 24 or newer is required: the API relies on `node:sqlite` and `crypto.argon2`. Verify with `node -v` before starting the stack, since a Node 22 default shell silently lacks `crypto.argon2`.

DC control development: the Portal routes `/account/services/dc` inside the same React account shell. Both Vite dev and preview proxy `/dc/api/*` to the **local** `127.0.0.1:8792` host controller, when explicitly installed. If no local controller exists, it remains unavailable; do not silently tunnel to the production host or bypass its owner/session/Origin checks. The production Caddy `/dc/*` proxy remains the independent host-service integration boundary.

The API default local database path is `./data/auth.sqlite` relative to `apps/api`. Use `pnpm run build` to produce the Portal's production bundle under `apps/web/dist`.

## Endpoints

- GET /health: process liveness
- GET /ready: process + database readiness
- POST /v1/auth/login: account/password root authentication with optional Mira Device context
- GET /v1/auth/session: restore accepted Cloud Session
- POST /v1/auth/session/renew: rotate/extend Cloud Session without resending password
- POST /v1/auth/password: change the authenticated account password and revoke all sessions
- POST /v1/auth/logout: revoke current Cloud Session
- GET /v1/oauth/authorize: issue a short-lived OAuth authorization code to an exact registered Desktop/Mobile/Who You Web callback (PKCE S256)
- POST /v1/oauth/token: redeem one authorization code + S256 verifier for a device-bound Cloud Session
- POST /v1/devices: register the current installation as a Mira Device
- GET /v1/devices: list the authenticated account's Mira Devices
- GET /v1/devices/active-sessions: list devices with a currently valid Cloud Session; Session restore/renew/exchange includes the server-owned current deviceId
- DELETE /v1/devices/:deviceId: revoke one owned Mira Device and its Cloud Sessions
- POST /v1/hosts: register or refresh the approved Desktop Host presence lease
- GET /v1/hosts: list the authenticated account's registered Desktop Hosts and lease state
- PUT /v1/hosts/:hostId/grant-policy: set the Desktop owner's Host -> Mobile capability ceiling
- GET /v1/hosts/:hostId/grants: read the bounded, revisioned Host grant snapshot
- GET /v1/hosts/:hostId/grant: read the Mobile caller's own effective Host grant
- PATCH /v1/hosts/:hostId/grants/:mobileDeviceId: narrow one Mobile grant from an account session
- DELETE /v1/hosts/:hostId/grants/:mobileDeviceId: revoke one Mobile grant from an account session
- POST /v1/service-credentials: exchange a device-bound Cloud Session for one audience-bound short-lived service credential
- GET /.well-known/jwks.json: publish the active and retiring Ed25519 verification public keys

See docs/auth-v0.md for the OPS-006 account/session contract, the OPS-007 Mira Device lifecycle, and maintainer administration.

See docs/service-credentials-v0.md for the OPS-008 canonical claims, issuance endpoint, offline verification, signing configuration, trust assumptions, V0 key-overlap rotation, and remaining deferred work.

See docs/oauth-authorization-v0.md for the OPS-016 first-party client and callback registry, PKCE S256 authorization request/code contract, code storage, and the OPS-017 one-time device-bound token exchange.

See docs/hosts-v0.md for the OPS-018 Desktop Host caller contract, presence lease, account-scoped discovery, server-controlled Relay room, room-ownership input for OPS-019, and its explicit trust limitations.

See docs/host-grants-v0.md for the OPS-020 Host -> Mobile Remote V1 scope ledger, revision/TTL snapshot contract, Portal narrowing/revocation, and DSK-005/DSK-007/OPS-021 consumer fixtures.

### Application ecosystem / 开放平台

- Current dev contract: [Mira ID 开放平台接入协议](docs/open-platform-protocol-v1.md).
- Developer-facing walkthrough: [开放平台开发指南](docs/open-platform-developer-guide.md).
- Historical (retired): [OPS-047 / OPS-049 service registry](docs/service-registry-v0.md)
- Boundary & migration: [生态服务接入与传输边界说明](docs/open-platform-service-boundaries.md)（Shiyan 迁移、Portal 占位清理与 Relay 传输边界）.

On dev, OPS-050/051/052 provide instance registration, application-scoped OAuth and instance-bound service credentials. Who You and Mobile have migrated on their dev branches. Legacy administrator enrollment, management bearer, serviceId-only catalog/credential and Who You named-audience issuance are removed; historical rows and migrations are not used as authorization. Native Desktop/Mobile OAuth, Relay transport tickets and Guanlan credential issuance remain independent; Shiyan's hardcoded named audience (`mira:cloud-shiyan` / `shiyan:authenticate`) is retired, and Shiyan and other ecosystem services integrate via Open Platform V1 instance services. The Portal no longer hardcodes "尚未接入" placeholders for Cloud Shiyan or Hosted Relay. Production deployment and cross-environment acceptance are separate; see OPS-053.
