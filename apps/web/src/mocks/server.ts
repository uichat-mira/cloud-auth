import {
  canonicalRemoteDeviceScopes,
  remoteDeviceScopeSchema,
  type ApplicationRegistrationRequest,
  type HostGrantManagementEntry,
  type HostGrantEntry,
  type OwnedApplicationInstance,
  type RemoteDeviceScope,
} from "@uichat-mira/cloud-auth-contracts";
import type { MockScenario } from "./config";
import {
  buildServiceCatalog,
  createMockDataForScenario,
  type MockData,
  type MockDcState,
  type MockSchedule,
} from "./fixtures";

export interface MockRequest {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  body: unknown;
}

export interface MockReply {
  status: number;
  body?: unknown;
  /** Internal hint used by the fetch wrapper to sync the mock CSRF cookie. */
  effect?: "signed-in" | "signed-out";
}

export interface MockRuntime {
  scenario: MockScenario;
  signedIn: boolean;
  sessionExpired: boolean;
  sequence: number;
  data: MockData;
}

export function createMockRuntime(scenario: MockScenario): MockRuntime {
  return {
    scenario,
    signedIn: scenario !== "unauth",
    sessionExpired: false,
    sequence: 1,
    data: createMockDataForScenario(scenario),
  };
}

export function resetMockRuntimeData(runtime: MockRuntime): void {
  runtime.data = createMockDataForScenario(runtime.scenario);
}

function json(status: number, body: unknown): MockReply {
  return { status, body };
}

function empty(status = 204): MockReply {
  return { status };
}

function authError(status: number, code: string, message: string): MockReply {
  return json(status, { error: { code, message } });
}

function apiError(status: number, code: string, message: string): MockReply {
  return json(status, { error: { code, message } });
}

function segment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function isProtectedDataPath(pathname: string): boolean {
  return (
    pathname === "/v1/devices" ||
    pathname.startsWith("/v1/devices/") ||
    pathname === "/v1/hosts" ||
    pathname.startsWith("/v1/hosts/") ||
    pathname.startsWith("/v1/account/") ||
    pathname === "/v1/application-services" ||
    pathname.startsWith("/v1/application-services/") ||
    pathname.startsWith("/agent-control") ||
    pathname.startsWith("/dc/api")
  );
}

/**
 * Pure mock API router. Returns `null` for paths outside Cloud Auth's HTTP API
 * so Vite assets, static files and HMR traffic pass through untouched.
 */
export function handleMockRequest(runtime: MockRuntime, req: MockRequest): MockReply | null {
  const { pathname } = req;
  const method = req.method.toUpperCase();

  const knownPrefix =
    pathname.startsWith("/v1/") ||
    pathname.startsWith("/agent-control") ||
    pathname.startsWith("/dc/api") ||
    pathname === "/health" ||
    pathname === "/ready" ||
    pathname.startsWith("/.well-known/");
  if (!knownPrefix) return null;

  if (pathname === "/health") return json(200, { status: "ok" });
  if (pathname === "/ready") return json(200, { status: "ready" });

  // --- Auth endpoints (never blocked by the `error` scenario) ---
  if (pathname === "/v1/auth/browser/login" || pathname === "/v1/auth/login") {
    if (method !== "POST") return empty(405);
    const body = asRecord(req.body);
    const username =
      typeof body.username === "string" && body.username.trim() !== ""
        ? body.username.trim()
        : runtime.data.account.username;
    runtime.data.account = { id: runtime.data.account.id, username };
    runtime.signedIn = true;
    runtime.sessionExpired = false;
    return { status: 200, body: issuedSession(runtime), effect: "signed-in" };
  }

  if (pathname === "/v1/auth/browser/handoff/exchange") {
    runtime.signedIn = true;
    return { status: 200, body: issuedSession(runtime), effect: "signed-in" };
  }

  if (pathname === "/v1/auth/browser/session") {
    if (!runtime.signedIn || runtime.sessionExpired) {
      if (runtime.sessionExpired) {
        runtime.signedIn = false;
        return {
          ...authError(401, "AUTH_REAUTH_REQUIRED", "Mock：登录状态已过期"),
          effect: "signed-out",
        };
      }
      return authError(401, "AUTH_REAUTH_REQUIRED", "Mock：尚未登录");
    }
    return { status: 200, body: issuedSession(runtime), effect: "signed-in" };
  }

  if (pathname === "/v1/auth/browser/logout" || pathname === "/v1/auth/logout") {
    runtime.signedIn = false;
    return { ...empty(204), effect: "signed-out" };
  }

  if (pathname === "/v1/auth/session") {
    if (!runtime.signedIn || runtime.sessionExpired) {
      return {
        ...authError(401, "AUTH_REAUTH_REQUIRED", "Mock：会话已失效"),
        effect: "signed-out",
      };
    }
    return json(200, {
      account: runtime.data.account,
      expiresAt: sessionExpiry(),
      deviceId: null,
    });
  }

  if (pathname === "/v1/auth/session/renew") {
    if (!runtime.signedIn || runtime.sessionExpired) {
      return {
        ...authError(401, "AUTH_REAUTH_REQUIRED", "Mock：会话已失效"),
        effect: "signed-out",
      };
    }
    return { status: 200, body: issuedSession(runtime), effect: "signed-in" };
  }

  if (pathname === "/v1/auth/password") {
    const body = asRecord(req.body);
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    if ([...newPassword].length < 15) {
      return authError(400, "AUTH_INVALID_PASSWORD", "新密码至少需要 15 个字符");
    }
    return empty(204);
  }

  // --- Scenario gates for protected data ---
  if (isProtectedDataPath(pathname)) {
    if (!runtime.signedIn) {
      return scenarioUnauthorized(pathname);
    }
    if (runtime.scenario === "expired") {
      runtime.sessionExpired = true;
      runtime.signedIn = false;
      return scenarioUnauthorized(pathname);
    }
    if (runtime.scenario === "error") {
      if (pathname.startsWith("/agent-control")) {
        return json(503, {
          ok: false,
          error: { code: "MOCK_UPSTREAM", message: "Mock 模拟：Cloud Agent 控制服务暂不可用" },
        });
      }
      if (pathname.startsWith("/dc/api")) {
        return json(503, { error: "Mock 模拟：DC 控制服务暂时不可用（503）" });
      }
      return apiError(503, "AUTH_BUSY", "Mock 模拟：云端服务暂时不可用，请点击重试");
    }
  }

  // --- Host-local controllers proxied in production (Agent & DC) ---
  if (pathname.startsWith("/agent-control")) {
    return handleAgentRequest(runtime, method, pathname, req.searchParams);
  }
  if (pathname.startsWith("/dc/api")) {
    return handleDcRequest(runtime, method, pathname, req.body);
  }

  // --- Devices & Host grants ---
  if (pathname === "/v1/devices" && method === "GET") {
    return json(200, { devices: runtime.data.devices });
  }
  if (pathname.startsWith("/v1/devices/") && method === "DELETE") {
    const id = segment(pathname.slice("/v1/devices/".length));
    const device = runtime.data.devices.find((d) => d.id === id);
    if (device) device.revokedAt = new Date().toISOString();
    return empty(204);
  }
  if (pathname === "/v1/hosts/grant-management" && method === "GET") {
    return json(200, { hosts: runtime.data.hosts });
  }

  const grantMatch = /^\/v1\/hosts\/([^/]+)\/grants\/([^/]+)$/.exec(pathname);
  if (grantMatch) {
    const hostId = segment(grantMatch[1] ?? "");
    const mobileDeviceId = segment(grantMatch[2] ?? "");
    return handleGrantMutation(runtime, method, hostId, mobileDeviceId, req);
  }

  // --- Application instances ("我的应用") ---
  if (pathname === "/v1/account/cloud-terminals" && method === "GET") {
    return json(200, { terminals: [] });
  }
  if (pathname === "/v1/account/applications") {
    if (method === "GET") return json(200, { applications: runtime.data.applications });
    if (method === "POST") return handleApplicationRegister(runtime, req.body);
  }

  const appStatusMatch = /^\/v1\/account\/applications\/([^/]+)\/status$/.exec(pathname);
  if (appStatusMatch && method === "POST") {
    const appId = segment(appStatusMatch[1] ?? "");
    const app = runtime.data.applications.find((a) => a.appId === appId);
    if (!app) return apiError(404, "APPLICATION_NOT_FOUND", "应用不存在");
    const disabled = asRecord(req.body).disabled === true;
    app.disabledAt = disabled ? new Date().toISOString() : null;
    app.updatedAt = new Date().toISOString();
    if (disabled) {
      // Mirror backend semantics: disabling revokes active authorizations.
      runtime.data.serviceGrants = runtime.data.serviceGrants.filter((g) => g.appId !== appId);
    }
    return empty(204);
  }

  const appItemMatch = /^\/v1\/account\/applications\/([^/]+)$/.exec(pathname);
  if (appItemMatch && method === "DELETE") {
    const appId = segment(appItemMatch[1] ?? "");
    runtime.data.applications = runtime.data.applications.filter((a) => a.appId !== appId);
    return json(200, { appId, owned: false });
  }

  const appAuthRevokeMatch = /^\/v1\/account\/application-authorizations\/([^/]+)\/revoke$/.exec(
    pathname,
  );
  if (appAuthRevokeMatch && method === "POST") {
    const appId = segment(appAuthRevokeMatch[1] ?? "");
    runtime.data.serviceGrants = runtime.data.serviceGrants.filter((g) => g.appId !== appId);
    return empty(204);
  }

  // --- Authorized service catalog ("关联服务") ---
  if (pathname === "/v1/application-services" && method === "GET") {
    return json(200, { services: buildServiceCatalog(runtime.data) });
  }
  const serviceRevokeMatch = /^\/v1\/application-services\/([^/]+)\/([^/]+)\/revoke$/.exec(
    pathname,
  );
  if (serviceRevokeMatch && method === "POST") {
    const appId = segment(serviceRevokeMatch[1] ?? "");
    const serviceId = segment(serviceRevokeMatch[2] ?? "");
    const body = asRecord(req.body);
    const grant = runtime.data.serviceGrants.find(
      (g) => g.appId === appId && g.serviceId === serviceId,
    );
    if (!grant) return apiError(404, "APPLICATION_SERVICE_NOT_FOUND", "授权不存在或已撤销");
    if (typeof body.expectedRevision === "number" && body.expectedRevision !== grant.revision) {
      return apiError(409, "APPLICATION_SERVICE_CHANGED", "授权已变更，请刷新后重试");
    }
    runtime.data.serviceGrants = runtime.data.serviceGrants.filter((g) => g !== grant);
    return json(200, { revision: grant.revision + 1 });
  }

  // Brand icons are loaded via <img> (not window.fetch), so browsers reach the
  // real API and naturally exercise the first-letter fallback. Keep a clean
  // 404 envelope here for any direct fetch.
  if (pathname.startsWith("/v1/application-brand/")) {
    return apiError(404, "BRAND_NOT_FOUND", "Mock：使用首字母图标回退");
  }

  return apiError(404, "NOT_FOUND", "Mock：未匹配的接口路径");
}

function sessionExpiry(): string {
  return new Date(Date.now() + 2 * 3_600_000).toISOString();
}

function issuedSession(runtime: MockRuntime) {
  return {
    account: runtime.data.account,
    expiresAt: sessionExpiry(),
    deviceId: null,
    sessionToken: `mock_session_${runtime.sequence++}_${Date.now()}`,
  };
}

function scenarioUnauthorized(pathname: string): MockReply {
  if (pathname.startsWith("/agent-control")) {
    return json(401, {
      ok: false,
      error: { code: "UNAUTHORIZED", message: "登录凭证已失效，请重新登录。" },
    });
  }
  if (pathname.startsWith("/dc/api")) {
    return json(401, { error: "Mira 账号会话已失效，请重新登录。" });
  }
  return authError(401, "AUTH_REAUTH_REQUIRED", "Mock：Cloud Session 已失效，请重新登录");
}

function handleGrantMutation(
  runtime: MockRuntime,
  method: string,
  hostId: string,
  mobileDeviceId: string,
  req: MockRequest,
): MockReply {
  const host: HostGrantManagementEntry | undefined = runtime.data.hosts.find(
    (h) => h.host.id === hostId,
  );
  if (!host) return apiError(404, "HOST_NOT_FOUND", "Desktop Host 不存在");

  const queryRevision = Number(req.searchParams.get("expectedRevision"));
  const body = asRecord(req.body);
  const expectedRevision =
    method === "PATCH"
      ? typeof body.expectedRevision === "number"
        ? body.expectedRevision
        : NaN
      : Number.isFinite(queryRevision)
        ? queryRevision
        : NaN;

  if (!Number.isInteger(expectedRevision) || expectedRevision !== host.revision) {
    return apiError(409, "HOST_GRANT_STALE_REVISION", "授权已被其他操作更新，请刷新后重试");
  }

  const existing: HostGrantEntry | undefined = host.grants.find(
    (g) => g.mobileDeviceId === mobileDeviceId,
  );
  if (!existing) {
    return apiError(404, "HOST_GRANT_NOT_FOUND", "该手机在此 Host 上没有授权记录");
  }

  let nextScopes: RemoteDeviceScope[];
  let status: "active" | "revoked";
  if (method === "PATCH") {
    const rawScopes = Array.isArray(body.scopes) ? body.scopes : [];
    const scopes = rawScopes.filter(
      (item): item is RemoteDeviceScope =>
        typeof item === "string" && remoteDeviceScopeSchema.safeParse(item).success,
    );
    // Narrowing only: intersect with current scopes and the Host policy ceiling.
    nextScopes = canonicalRemoteDeviceScopes(
      scopes.filter(
        (scope) =>
          existing.scopes.includes(scope) &&
          (!host.policyConfigured || host.policyScopes.includes(scope)),
      ),
    );
    status = "active";
  } else if (method === "DELETE") {
    nextScopes = [];
    status = "revoked";
  } else {
    return empty(405);
  }

  host.revision += 1;
  existing.scopes = nextScopes;
  existing.status = status;

  return json(200, {
    hostId,
    mobileDeviceId,
    revision: host.revision,
    scopes: nextScopes,
    status,
    updatedAt: new Date().toISOString(),
  });
}

function handleApplicationRegister(runtime: MockRuntime, rawBody: unknown): MockReply {
  const body = asRecord(rawBody) as Partial<ApplicationRegistrationRequest>;
  const origin = typeof body.origin === "string" ? body.origin.replace(/\/+$/, "") : "";
  const appId = typeof body.appId === "string" ? body.appId.trim() : "";
  const appSecret = typeof body.appSecret === "string" ? body.appSecret : "";

  if (!/^https:\/\/[^\s/]+$/i.test(origin)) {
    return apiError(400, "APPLICATION_UNSAFE_ORIGIN", "应用地址必须是 HTTPS Origin");
  }
  if (appId.length < 8 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(appId)) {
    return apiError(400, "APPLICATION_ID_MISMATCH", "APP_ID 格式不合法（至少 8 位字母数字）");
  }
  if (appSecret === "mock-fail-secret") {
    return apiError(403, "APPLICATION_SECRET_REJECTED", "Mock：AppSecret 验证失败");
  }
  if (appSecret.length < 16) {
    return apiError(
      400,
      "APPLICATION_SECRET_REJECTED",
      "AppSecret 至少 16 位（输入 mock-fail-secret 可模拟验证失败）",
    );
  }
  if (runtime.data.applications.some((a) => a.appId === appId)) {
    return apiError(409, "APPLICATION_ALREADY_OWNED", "这个应用实例已登记过");
  }

  const projectId = appId
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^[^a-z]+/, "app-")
    .slice(0, 63);
  const now = new Date().toISOString();
  const application: OwnedApplicationInstance = {
    appId,
    origin,
    manifest: {
      schemaVersion: "1",
      appId,
      projectId,
      name: `Mock 登记应用 · ${new URL(origin).hostname}`,
      description: "由本地 Mock 登记流程创建（未请求真实外部元信息）。",
      homeUrl: origin,
      manifestRevision: 1,
      oauth: { clientId: `mock-${projectId}`, redirectUris: [`${origin}/auth/callback`] },
      registrationVerification: { endpoint: `${origin}/.well-known/mira-registration-verify` },
      services: [
        {
          serviceId: "default-mcp",
          name: "默认 MCP 服务",
          description: "Mock 自动发现的示例服务",
          type: "mcp",
          protocol: { name: "mcp", version: "1.0.0", endpoint: `${origin}/mcp` },
          resource: `${origin}/services/default-mcp`,
          scopes: ["read", "write"],
        },
      ],
    },
    disabledAt: null,
    createdAt: now,
    updatedAt: now,
  };

  runtime.data.applications.unshift(application);
  // Management relation != usage grant, so serviceGrants is intentionally untouched.
  return json(200, { application });
}

function dcStatusPayload(state: MockDcState) {
  return {
    running: state.running,
    legacyRunning: false,
    remainingSeconds: state.remainingSeconds,
    memoryBytes: state.running ? 286_261_248 : null,
    policy: state.policy,
    at: new Date().toISOString(),
  };
}

function handleDcRequest(
  runtime: MockRuntime,
  method: string,
  pathname: string,
  body: unknown,
): MockReply {
  let node: "aliyun" | "tencent" = "aliyun";
  let subPath = pathname.slice("/dc/api".length);
  if (subPath.startsWith("/nodes/tencent")) {
    node = "tencent";
    subPath = subPath.slice("/nodes/tencent".length);
  }
  const state = runtime.data.dc[node];

  if (method === "GET" && subPath === "/status") return json(200, dcStatusPayload(state));
  if (method === "PUT" && subPath === "/policy") {
    const raw = asRecord(body);
    const durations = [15, 30, 60, 120, 240] as const;
    const memories = [256, 384, 512] as const;
    const cpus = [25, 50, 100] as const;
    const minimums = [384, 512, 640] as const;
    const durationMinutes = durations.find((v) => v === raw.durationMinutes);
    const memoryMiB = memories.find((v) => v === raw.memoryMiB);
    const cpuPercent = cpus.find((v) => v === raw.cpuPercent);
    const minAvailableMiB = minimums.find((v) => v === raw.minAvailableMiB);
    if (durationMinutes && memoryMiB && cpuPercent && minAvailableMiB) {
      state.policy = { durationMinutes, memoryMiB, cpuPercent, minAvailableMiB };
    }
    return json(200, dcStatusPayload(state));
  }
  if (method === "POST" && subPath === "/start") {
    state.running = true;
    state.remainingSeconds = state.policy.durationMinutes * 60;
    return json(200, dcStatusPayload(state));
  }
  if (method === "POST" && subPath === "/stop") {
    state.running = false;
    state.remainingSeconds = null;
    return json(200, dcStatusPayload(state));
  }
  return json(404, { error: "Mock：未知的 DC 接口" });
}

function handleAgentRequest(
  runtime: MockRuntime,
  method: string,
  pathname: string,
  searchParams: URLSearchParams,
): MockReply {
  const sub = pathname.slice("/agent-control".length);
  if (method === "GET" && sub === "/v1/status") {
    const byStatus: Record<string, number> = {};
    for (const s of runtime.data.schedules) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
    return json(200, {
      ok: true,
      data: {
        checkedAt: new Date().toISOString(),
        scheduler: {
          scheduleCount: runtime.data.schedules.length,
          activeRuns: runtime.data.runs.filter((r) => r.status === "running").length,
          byStatus,
        },
        research: { runCount: runtime.data.runs.length },
      },
    });
  }
  if (method === "GET" && sub === "/v1/schedules") {
    return json(200, { ok: true, data: { schedules: runtime.data.schedules } });
  }
  if (method === "GET" && sub === "/v1/runs") {
    const limit = Number(searchParams.get("limit") || "10");
    return json(200, {
      ok: true,
      data: { runs: runtime.data.runs.slice(0, Number.isFinite(limit) ? limit : 10) },
    });
  }

  const actionMatch = /^\/v1\/schedules\/([^/]+)\/(pause|enable|run-now)$/.exec(sub);
  if (method === "POST" && actionMatch) {
    const id = segment(actionMatch[1] ?? "");
    const action = actionMatch[2];
    const schedule: MockSchedule | undefined = runtime.data.schedules.find(
      (s) => s.scheduleId === id,
    );
    if (!schedule) {
      return json(404, { ok: false, error: { code: "NOT_FOUND", message: "研究计划不存在" } });
    }
    if (action === "pause") {
      schedule.status = "paused";
      schedule.nextRunAt = null;
    } else if (action === "enable") {
      schedule.status = "active";
      schedule.nextRunAt = new Date(Date.now() + 3_600_000).toISOString();
    } else {
      runtime.data.runs.unshift({
        runId: `run-mock-${String(runtime.sequence++).padStart(4, "0")}`,
        status: "succeeded",
        createdAt: new Date().toISOString(),
        finishedAt: new Date(Date.now() + 1000).toISOString(),
        chat: { channel: "Mock 手动执行" },
      });
    }
    return json(200, { ok: true, data: { ok: true } });
  }

  return json(404, { ok: false, error: { code: "NOT_FOUND", message: "Mock：未知的 Agent 接口" } });
}
