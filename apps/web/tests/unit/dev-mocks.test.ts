import { describe, expect, it } from "vitest";
import {
  applicationInstanceCatalogSchema,
  applicationRegistrationResponseSchema,
  applicationServiceCatalogSchema,
  authErrorEnvelopeSchema,
  cloudSessionSchema,
  deviceListResponseSchema,
  hostGrantManagementListResponseSchema,
  hostMobileGrantMutationResponseSchema,
  issuedCloudSessionSchema,
} from "@uichat-mira/cloud-auth-contracts";
import { MOCK_SCENARIO_STORAGE_KEY, resolveInitialMockScenario } from "@/mocks/config";
import { createMockRuntime, handleMockRequest, type MockReply } from "@/mocks/server";

function call(
  runtime: ReturnType<typeof createMockRuntime>,
  method: string,
  url: string,
  body?: unknown,
): MockReply {
  const parsed = new URL(url, "http://localhost");
  const reply = handleMockRequest(runtime, {
    method,
    pathname: parsed.pathname,
    searchParams: parsed.searchParams,
    body,
  });
  expect(reply).not.toBeNull();
  return reply as MockReply;
}

describe("dev mock fixtures and contracts", () => {
  it("returns canonical schema-valid payloads for every read endpoint", () => {
    const runtime = createMockRuntime("rich");

    const session = call(runtime, "POST", "/v1/auth/browser/session");
    expect(session.status).toBe(200);
    issuedCloudSessionSchema.parse(session.body);

    const current = call(runtime, "GET", "/v1/auth/session");
    expect(current.status).toBe(200);
    cloudSessionSchema.parse(current.body);

    const devices = call(runtime, "GET", "/v1/devices");
    const parsedDevices = deviceListResponseSchema.parse(devices.body);
    expect(parsedDevices.devices.length).toBeGreaterThan(0);

    const hosts = call(runtime, "GET", "/v1/hosts/grant-management");
    const parsedHosts = hostGrantManagementListResponseSchema.parse(hosts.body);
    expect(parsedHosts.hosts.length).toBeGreaterThan(0);

    const apps = call(runtime, "GET", "/v1/account/applications");
    const parsedApps = applicationInstanceCatalogSchema.parse(apps.body);
    expect(parsedApps.applications.length).toBeGreaterThan(0);

    const services = call(runtime, "GET", "/v1/application-services");
    const parsedServices = applicationServiceCatalogSchema.parse(services.body);
    expect(parsedServices.services.length).toBeGreaterThan(0);

    // All host accountIds must match session account.id (Portal cross-account guard).
    for (const host of parsedHosts.hosts) {
      expect(host.accountId).toBe(runtime.data.account.id);
    }
  });

  it("validates stress fixtures against the same canonical schemas", () => {
    const runtime = createMockRuntime("stress");
    deviceListResponseSchema.parse(call(runtime, "GET", "/v1/devices").body);
    hostGrantManagementListResponseSchema.parse(
      call(runtime, "GET", "/v1/hosts/grant-management").body,
    );
    applicationInstanceCatalogSchema.parse(call(runtime, "GET", "/v1/account/applications").body);
    applicationServiceCatalogSchema.parse(call(runtime, "GET", "/v1/application-services").body);
  });

  it("narrows and revokes grants with revision checks", () => {
    const runtime = createMockRuntime("rich");
    const mobileId = "11111111-1111-4111-8111-111111111101";
    const path = `/v1/hosts/host-macbook-pro-01/grants/${mobileId}`;

    const narrowed = call(runtime, "PATCH", path, {
      expectedRevision: 4,
      scopes: ["threads:read"],
    });
    expect(narrowed.status).toBe(200);
    const result = hostMobileGrantMutationResponseSchema.parse(narrowed.body);
    expect(result.scopes).toEqual(["threads:read"]);
    expect(result.revision).toBe(5);

    const stale = call(runtime, "PATCH", path, {
      expectedRevision: 4,
      scopes: ["threads:read"],
    });
    expect(stale.status).toBe(409);

    const revoked = call(runtime, "DELETE", `${path}?expectedRevision=5`);
    expect(revoked.status).toBe(200);
    expect(hostMobileGrantMutationResponseSchema.parse(revoked.body).status).toBe("revoked");
  });

  it("mutates application lifecycle and authorized service catalog", () => {
    const runtime = createMockRuntime("rich");
    const disabledAppId = "app-who-you-prod";

    const before = applicationServiceCatalogSchema.parse(
      call(runtime, "GET", "/v1/application-services").body,
    );
    expect(before.services.some((s) => s.appId === disabledAppId)).toBe(true);

    // Disable revokes usage grants and updates disabledAt.
    expect(
      call(runtime, "POST", `/v1/account/applications/${disabledAppId}/status`, { disabled: true })
        .status,
    ).toBe(204);
    const afterDisable = applicationServiceCatalogSchema.parse(
      call(runtime, "GET", "/v1/application-services").body,
    );
    expect(afterDisable.services.some((s) => s.appId === disabledAppId)).toBe(false);
    const listed = applicationInstanceCatalogSchema.parse(
      call(runtime, "GET", "/v1/account/applications").body,
    );
    expect(listed.applications.find((a) => a.appId === disabledAppId)?.disabledAt).not.toBeNull();

    // Register with expected HTTP 200 (transport.json expects 200).
    const registered = call(runtime, "POST", "/v1/account/applications", {
      origin: "https://new-app.example.com",
      appId: "app-newly-added",
      appSecret: "0123456789abcdef-secret",
    });
    expect(registered.status).toBe(200);
    applicationRegistrationResponseSchema.parse(registered.body);

    // Bad secret simulates credential rejection.
    const rejected = call(runtime, "POST", "/v1/account/applications", {
      origin: "https://bad-secret.example.com",
      appId: "app-bad-secret",
      appSecret: "mock-fail-secret",
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect((rejected.body as { error: { code: string } }).error.code).toBe(
      "APPLICATION_SECRET_REJECTED",
    );

    // Remove ownership.
    const removed = call(runtime, "DELETE", "/v1/account/applications/app-newly-added");
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ appId: "app-newly-added", owned: false });

    // Revoke single service authorization.
    const firstService = afterDisable.services[0];
    expect(firstService).toBeDefined();
    if (!firstService) return;
    const revokedService = call(
      runtime,
      "POST",
      `/v1/application-services/${firstService.appId}/${firstService.serviceId}/revoke`,
      { resource: firstService.resource, expectedRevision: firstService.revision },
    );
    expect(revokedService.status).toBe(200);

    // Revoke whole app authorization.
    expect(
      call(runtime, "POST", "/v1/account/application-authorizations/app-knowledge-space/revoke")
        .status,
    ).toBe(204);
    const finalServices = applicationServiceCatalogSchema.parse(
      call(runtime, "GET", "/v1/application-services").body,
    );
    expect(finalServices.services.some((s) => s.appId === "app-knowledge-space")).toBe(false);
  });

  it("handles password validation and logout cookie effects", () => {
    const runtime = createMockRuntime("rich");
    const invalid = call(runtime, "POST", "/v1/auth/password", {
      currentPassword: "old-password-12345",
      newPassword: "short",
    });
    expect(invalid.status).toBe(400);
    expect(authErrorEnvelopeSchema.parse(invalid.body).error.code).toBe("AUTH_INVALID_PASSWORD");

    expect(
      call(runtime, "POST", "/v1/auth/password", {
        currentPassword: "old-password-12345",
        newPassword: "new-password-with-15-chars",
      }).status,
    ).toBe(204);

    const logout = call(runtime, "POST", "/v1/auth/browser/logout");
    expect(logout.status).toBe(204);
    expect(logout.effect).toBe("signed-out");
  });

  it("supports empty, error, expired and unauth scenarios", () => {
    const empty = createMockRuntime("empty");
    expect((call(empty, "GET", "/v1/devices").body as { devices: unknown[] }).devices).toEqual([]);
    expect(
      (call(empty, "GET", "/v1/hosts/grant-management").body as { hosts: unknown[] }).hosts,
    ).toEqual([]);
    expect(
      (call(empty, "GET", "/v1/account/applications").body as { applications: unknown[] })
        .applications,
    ).toEqual([]);

    const error = createMockRuntime("error");
    expect(call(error, "POST", "/v1/auth/browser/session").status).toBe(200);
    expect(call(error, "GET", "/v1/devices").status).toBe(503);
    expect(authErrorEnvelopeSchema.parse(call(error, "GET", "/v1/devices").body).error.code).toBe(
      "AUTH_BUSY",
    );

    const expired = createMockRuntime("expired");
    expect(call(expired, "POST", "/v1/auth/browser/session").status).toBe(200);
    const expiredDevice = call(expired, "GET", "/v1/devices");
    expect(expiredDevice.status).toBe(401);
    expect(authErrorEnvelopeSchema.parse(expiredDevice.body).error.code).toBe(
      "AUTH_REAUTH_REQUIRED",
    );
    expect(call(expired, "POST", "/v1/auth/browser/session").status).toBe(401);

    const unauth = createMockRuntime("unauth");
    expect(call(unauth, "POST", "/v1/auth/browser/session").status).toBe(401);
    const login = call(unauth, "POST", "/v1/auth/browser/login", {
      username: "demo",
      password: "anything",
    });
    expect(login.status).toBe(200);
    expect(login.effect).toBe("signed-in");
    expect(call(unauth, "GET", "/v1/devices").status).toBe(200);
  });

  it("mocks DC and Cloud Agent control endpoints", () => {
    const runtime = createMockRuntime("rich");
    const dcBefore = call(runtime, "GET", "/dc/api/status").body as { running: boolean };
    expect(dcBefore.running).toBe(true);
    const dcStopped = call(runtime, "POST", "/dc/api/stop", {}).body as { running: boolean };
    expect(dcStopped.running).toBe(false);
    const dcTencent = call(runtime, "GET", "/dc/api/nodes/tencent/status").body as {
      running: boolean;
    };
    expect(dcTencent.running).toBe(false);

    const agentStatus = call(runtime, "GET", "/agent-control/v1/status").body as {
      ok: boolean;
      data: { scheduler: { scheduleCount: number } };
    };
    expect(agentStatus.ok).toBe(true);
    expect(agentStatus.data.scheduler.scheduleCount).toBe(3);

    call(runtime, "POST", "/agent-control/v1/schedules/sch-morning-brief/pause");
    const schedules = call(runtime, "GET", "/agent-control/v1/schedules").body as {
      data: { schedules: { scheduleId: string; status: string }[] };
    };
    expect(schedules.data.schedules.find((s) => s.scheduleId === "sch-morning-brief")?.status).toBe(
      "paused",
    );

    call(runtime, "POST", "/agent-control/v1/schedules/sch-morning-brief/run-now");
    const runs = call(runtime, "GET", "/agent-control/v1/runs?limit=10").body as {
      data: { runs: { runId: string }[] };
    };
    expect(runs.data.runs.some((r) => r.runId.startsWith("run-mock-"))).toBe(true);
  });

  it("passes through non-API paths and resolves URL activation rules", () => {
    const runtime = createMockRuntime("rich");
    expect(
      handleMockRequest(runtime, {
        method: "GET",
        pathname: "/assets/index-abc.js",
        searchParams: new URLSearchParams(),
        body: undefined,
      }),
    ).toBeNull();

    const storage = new Map<string, string>();
    const shim = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    } as unknown as Storage;

    expect(resolveInitialMockScenario("", shim)).toBeNull();
    expect(resolveInitialMockScenario("?mock=1", shim)).toBe("rich");
    expect(resolveInitialMockScenario("", shim)).toBe("rich");
    expect(resolveInitialMockScenario("?mock=empty", shim)).toBe("empty");
    expect(resolveInitialMockScenario("", shim)).toBe("empty");
    expect(resolveInitialMockScenario("?mock=0", shim)).toBeNull();
    expect(shim.getItem(MOCK_SCENARIO_STORAGE_KEY)).toBeNull();
  });
});
