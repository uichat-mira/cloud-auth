import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SERVICE_CREDENTIAL_ISSUER,
  applicationDeclaredServiceSchema,
  applicationManifestSchema,
  applicationServiceCredentialSchema,
  cloudAgentCatalogSchema,
  type ApplicationManifest,
} from "@uichat-mira/cloud-auth-contracts";
import {
  createTestServiceCredentialKeyMaterial,
  provisionedSession,
  trustedServiceCredentialKeys,
} from "../helpers/service-credential.js";
import { createTestOAuthContext } from "../helpers/oauth.js";
import { MobileAgentPolicy } from "../../src/application-services/mobile-agent-policy.js";
import { ApplicationServiceRepository } from "../../src/application-services/repository.js";
import { verifyApplicationServiceCredential } from "../../src/service-credentials/verifier.js";

const samples = JSON.parse(readFileSync(
  new URL("../../../../docs/examples/mobile-agent-services-v1.json", import.meta.url), "utf8",
));
const appPiA = "app-cloud-pi-0001";
const appPiB = "app-cloud-pi-0002";
const appMcp = "app-mcp-only-0001";
const appDesktop = "app-cloud-desktop-0001";
const appDisabled = "app-cloud-disabled-0001";
const originPiA = "https://pi-a.example";
const originPiB = "https://pi-b.example";
const originMcp = "https://mcp.example";
const originDesktop = "https://desktop-agent.example";
const originDisabled = "https://disabled-agent.example";
const resourcePiA = originPiA + "/v1";
const resourcePiB = originPiB + "/v1";

let directory: string | undefined;
let context: ReturnType<typeof createTestOAuthContext> | undefined;
afterEach(async () => {
  if (context) {
    await context.app.close();
    context.db.close();
    context = undefined;
  }
  if (directory) {
    rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  }
});

function conversationService(
  origin: string,
  overrides: Partial<ApplicationManifest["services"][number]> = {},
): ApplicationManifest["services"][number] {
  return {
    serviceId: "conversation",
    name: "对话服务",
    description: "云智能体多轮对话与长期记忆",
    type: "agent",
    protocol: {
      name: "agent",
      version: "1",
      endpoint: origin + "/v1/conversations",
    },
    resource: origin + "/v1",
    scopes: ["conversation"],
    targets: ["mobile"],
    capabilities: [
      {
        id: "conversation",
        title: "多轮对话与长期记忆",
        toolRefs: [],
        endpoints: [
          { method: "GET", path: "/v1/conversations" },
          { method: "POST", path: "/v1/conversations/:conversationId/messages" },
        ],
      },
    ],
    ...overrides,
  };
}

function askService(origin: string): ApplicationManifest["services"][number] {
  return {
    serviceId: "ask",
    name: "问答服务",
    type: "mcp",
    protocol: { name: "mcp", version: "2026-07-28", endpoint: origin + "/mcp" },
    resource: origin + "/mcp",
    scopes: ["ask.read"],
    targets: ["mobile", "desktop"],
  };
}

function manifest(
  appId: string,
  origin: string,
  input: {
    name?: string;
    iconUrl?: string;
    manifestRevision?: number;
    services?: ApplicationManifest["services"];
  } = {},
): ApplicationManifest {
  return applicationManifestSchema.parse({
    schemaVersion: "1",
    appId,
    projectId: "cloud-pi",
    name: input.name ?? "烤派 " + appId,
    homeUrl: origin + "/",
    ...(input.iconUrl ? { iconUrl: input.iconUrl } : {}),
    manifestRevision: input.manifestRevision ?? 1,
    oauth: {
      clientId: "oauth-" + appId,
      redirectUris: [origin + "/oauth/callback"],
    },
    registrationVerification: { endpoint: origin + "/mira/verify-registration" },
    services: input.services ?? [conversationService(origin)],
  });
}

function insertInstance(
  db: NonNullable<typeof context>["db"],
  value: ApplicationManifest,
  origin: string,
  disabled = false,
) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO application_instances(
       app_id, owner_account_id, origin, project_id, display_name,
       manifest_revision, manifest_json, disabled_at, created_at, updated_at
     ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    value.appId,
    origin,
    value.projectId,
    value.name,
    value.manifestRevision,
    JSON.stringify(value),
    disabled ? now : null,
    now,
    now,
  );
}

function replaceInstance(
  db: NonNullable<typeof context>["db"],
  value: ApplicationManifest,
  origin: string,
) {
  db.prepare(
    `UPDATE application_instances
        SET project_id = ?, display_name = ?, manifest_revision = ?, manifest_json = ?, updated_at = ?
      WHERE app_id = ?`,
  ).run(
    value.projectId,
    value.name,
    value.manifestRevision,
    JSON.stringify(value),
    new Date().toISOString(),
    value.appId,
  );
}

function approval(appId: string, declaration: ApplicationManifest["services"][number]) {
  const { serviceId, resource, scopes, type, protocol, targets } = declaration;
  return { appId, projectId: "cloud-pi", service: { serviceId, resource, scopes, type, protocol, targets } };
}

async function setup(approvals = [
  approval(appPiA, conversationService(originPiA)),
  approval(appPiB, conversationService(originPiB)),
  approval(appDisabled, conversationService(originDisabled)),
]) {
  directory = mkdtempSync(join(tmpdir(), "cloud-agent-"));
  const ctx = createTestOAuthContext(join(directory, "auth.sqlite"), {
    serviceCredentialKeyMaterial: createTestServiceCredentialKeyMaterial(),
    mobileAgentPolicy: new MobileAgentPolicy(approvals),
  });
  context = ctx;
  const alice = await provisionedSession(ctx, "alice");
  const bob = await provisionedSession(ctx, "bob");
  insertInstance(
    ctx.db,
    manifest(appPiA, originPiA, {
      name: "烤派 A",
      iconUrl: originPiA + "/icon.png",
      services: [askService(originPiA), conversationService(originPiA)],
    }),
    originPiA,
  );
  insertInstance(ctx.db, manifest(appPiB, originPiB, { name: "烤派 B" }), originPiB);
  insertInstance(
    ctx.db,
    manifest(appMcp, originMcp, { services: [askService(originMcp)] }),
    originMcp,
  );
  insertInstance(
    ctx.db,
    manifest(appDesktop, originDesktop, {
      services: [conversationService(originDesktop, { targets: ["desktop"] })],
    }),
    originDesktop,
  );
  insertInstance(ctx.db, manifest(appDisabled, originDisabled), originDisabled, true);
  return { ctx, alice, bob };
}

function headers(token?: string) {
  return token ? { authorization: "Bearer " + token } : {};
}

function cloudAgents(
  ctx: NonNullable<typeof context>,
  token?: string,
) {
  return ctx.app.inject({
    method: "GET",
    url: "/v1/cloud-agents",
    headers: headers(token),
  });
}

function credential(
  ctx: NonNullable<typeof context>,
  token: string,
  appId: string,
  resource: string,
  expectedRevision: number,
  serviceId = "conversation",
) {
  return ctx.app.inject({
    method: "POST",
    url: `/v1/application-services/${appId}/${serviceId}/credential`,
    headers: headers(token),
    payload: { resource, expectedRevision },
  });
}

function revoke(
  ctx: NonNullable<typeof context>,
  token: string,
  appId: string,
  resource: string,
  expectedRevision: number,
  serviceId = "conversation",
) {
  return ctx.app.inject({
    method: "POST",
    url: `/v1/application-services/${appId}/${serviceId}/revoke`,
    headers: headers(token),
    payload: { resource, expectedRevision },
  });
}

describe("cloud agent auto discovery", () => {
  it("lists connected non-MCP mobile cloud agents for a signed-in account without a prior app login", async () => {
    const { ctx, alice } = await setup();
    const response = await cloudAgents(ctx, alice.sessionToken);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const catalog = cloudAgentCatalogSchema.parse(response.json());
    expect(
      catalog.agents.map((entry) => ({
        appId: entry.appId,
        appName: entry.appName,
        appIconUrl: entry.appIconUrl,
        serviceId: entry.serviceId,
        type: entry.type,
        protocolName: entry.protocol.name,
        resource: entry.resource,
        targets: entry.targets,
        revision: entry.revision,
      })),
    ).toEqual([
      {
        appId: appPiA,
        appName: "烤派 A",
        appIconUrl: originPiA + "/icon.png",
        serviceId: "conversation",
        type: "agent",
        protocolName: "agent",
        resource: resourcePiA,
        targets: ["mobile"],
        revision: 1,
      },
      {
        appId: appPiB,
        appName: "烤派 B",
        appIconUrl: undefined,
        serviceId: "conversation",
        type: "agent",
        protocolName: "agent",
        resource: resourcePiB,
        targets: ["mobile"],
        revision: 1,
      },
    ]);

    const issued = await credential(ctx, alice.sessionToken, appPiA, resourcePiA, 1);
    expect(issued.statusCode).toBe(200);
    const body = applicationServiceCredentialSchema.parse(issued.json());
    expect(body).toMatchObject({
      tokenType: "Bearer",
      appId: appPiA,
      serviceId: "conversation",
      resource: resourcePiA,
      revision: 1,
      scopes: ["conversation"],
    });
  });

  it("requires an authenticated account session", async () => {
    const { ctx } = await setup();
    const response = await cloudAgents(ctx);
    expect(response.statusCode).toBe(401);
  });

  it("keeps returning healthy agents when another instance has an unreadable manifest", async () => {
    const { ctx, alice } = await setup();
    const now = new Date().toISOString();
    ctx.db.prepare(
      `INSERT INTO application_instances(
         app_id, owner_account_id, origin, project_id, display_name,
         manifest_revision, manifest_json, disabled_at, created_at, updated_at
       ) VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      "app-legacy-broken-0001",
      "https://legacy.example",
      "legacy",
      "Legacy",
      1,
      "{not-valid-manifest",
      now,
      now,
    );
    const response = await cloudAgents(ctx, alice.sessionToken);
    expect(response.statusCode).toBe(200);
    const catalog = cloudAgentCatalogSchema.parse(response.json());
    expect(catalog.agents.map((entry) => entry.appId)).toEqual([appPiA, appPiB]);
    expect(catalog.agents[0]?.capabilities?.[0]?.endpoints).toEqual([
      { method: "GET", path: "/v1/conversations" },
      { method: "POST", path: "/v1/conversations/:conversationId/messages" },
    ]);
  });

  it("respects explicit revocation per account and refreshes revised declarations", async () => {
    const { ctx, alice, bob } = await setup();
    expect((await cloudAgents(ctx, alice.sessionToken)).statusCode).toBe(200);
    expect((await revoke(ctx, alice.sessionToken, appPiA, resourcePiA, 1)).statusCode).toBe(200);

    const afterRevoke = cloudAgentCatalogSchema.parse(
      (await cloudAgents(ctx, alice.sessionToken)).json(),
    );
    expect(afterRevoke.agents.map((entry) => entry.appId)).toEqual([appPiB]);
    const bobCatalog = cloudAgentCatalogSchema.parse(
      (await cloudAgents(ctx, bob.sessionToken)).json(),
    );
    expect(bobCatalog.agents.map((entry) => entry.appId)).toEqual([appPiA, appPiB]);

    replaceInstance(
      ctx.db,
      manifest(appPiB, originPiB, {
        name: "烤派 B v2",
        manifestRevision: 2,
        services: [
          conversationService(originPiB, {
            description: "云智能体对话服务 v2",
          }),
        ],
      }),
      originPiB,
    );
    const refreshed = cloudAgentCatalogSchema.parse(
      (await cloudAgents(ctx, alice.sessionToken)).json(),
    );
    expect(refreshed.agents).toHaveLength(1);
    expect(refreshed.agents[0]).toMatchObject({
      appId: appPiB,
      appName: "烤派 B v2",
      revision: 2,
      manifestRevision: 2,
      description: "云智能体对话服务 v2",
    });
    expect((await credential(ctx, alice.sessionToken, appPiB, resourcePiB, 1)).statusCode).toBe(409);
    expect((await credential(ctx, alice.sessionToken, appPiB, resourcePiB, 2)).statusCode).toBe(200);
  });
});

function loginGrant(ctx: NonNullable<typeof context>, accountId: string, appId: string, revision = 1) {
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    new ApplicationServiceRepository(ctx.db).establishLoginGrants(accountId, appId, revision);
    ctx.db.exec("COMMIT");
  } catch (error) {
    ctx.db.exec("ROLLBACK");
    throw error;
  }
}

function grants(ctx: NonNullable<typeof context>) {
  return ctx.db.prepare(
    "SELECT * FROM application_service_grants ORDER BY account_id, app_id, service_id",
  ).all();
}

describe("account grants and mobile discovery", () => {
  it("inventories current declarations and grant counts without exposing accounts or writing grants", async () => {
    const { ctx, alice, bob } = await setup([]);
    loginGrant(ctx, alice.account.id, appPiA);
    loginGrant(ctx, bob.account.id, appPiA);
    expect((await revoke(ctx, alice.sessionToken, appPiA, resourcePiA, 1)).statusCode).toBe(200);
    const before = grants(ctx);
    const sql = readFileSync(new URL("../../scripts/mobile-agent-inventory.sql", import.meta.url), "utf8");
    ctx.db.exec("PRAGMA query_only = ON");
    const rows = ctx.db.prepare(sql).all();
    expect(rows.find(row => row.app_id === appPiA && row.service_id === "conversation"))
      .toMatchObject({ not_revoked: 1, revoked: 1, resource: resourcePiA });
    expect(rows.find(row => row.app_id === appDisabled)).toMatchObject({ disabled: 1, not_revoked: 0 });
    expect(JSON.stringify(rows)).not.toContain(alice.account.id);
    expect(grants(ctx)).toEqual(before);
  });

  it("does not grant calendar, web, missing target, disabled, MCP or self-declared services", async () => {
    const { ctx, alice, bob } = await setup([]);
    for (const [id, declarations] of [
      ["calendar", [samples.calendar]], ["website", []], ["self", [samples.agentA]],
      ["legacy", [samples.legacy]], ["missing", [{ ...samples.agentB, targets: undefined }]],
    ] as const) {
      const origin = declarations[0] ? new URL(declarations[0].resource).origin : "https://web.example";
      insertInstance(ctx.db, manifest("app-" + id, origin, { services: [...declarations] }), origin);
    }
    expect((await cloudAgents(ctx, alice.sessionToken)).json()).toEqual({ agents: [] });
    expect(grants(ctx)).toEqual([]);
    for (const appId of ["app-calendar", "app-legacy", "app-missing", appMcp, appDesktop]) {
      loginGrant(ctx, alice.account.id, appId);
    }
    const before = grants(ctx);
    expect(before).toHaveLength(5);
    expect((await cloudAgents(ctx, alice.sessionToken)).json()).toEqual({ agents: [] });
    expect((await cloudAgents(ctx, bob.sessionToken)).json()).toEqual({ agents: [] });
    expect(grants(ctx)).toEqual(before);
    expect((await credential(ctx, alice.sessionToken, "app-calendar", samples.calendar.resource, 1, "calendar"))
      .statusCode).toBe(200);
    expect((await credential(ctx, alice.sessionToken, "app-self", samples.agentA.resource, 1, "inbox"))
      .statusCode).toBe(404);
  });

  it("keeps two conversation-only grants isolated, including the signed audience and revocation", async () => {
    const { ctx, alice, bob } = await setup([]);
    const first = "app-sample-a";
    const second = "app-sample-b";
    for (const [appId, raw] of [[first, samples.agentA], [second, samples.agentB]] as const) {
      const service = applicationDeclaredServiceSchema.parse(raw);
      const origin = new URL(service.resource).origin;
      insertInstance(ctx.db, manifest(appId, origin, { services: [service] }), origin);
      loginGrant(ctx, alice.account.id, appId);
    }
    const ids = async () => cloudAgentCatalogSchema.parse((await cloudAgents(ctx, alice.sessionToken)).json())
      .agents.map((entry) => entry.appId);
    const before = grants(ctx);
    expect(await ids()).toEqual([first, second]);
    expect((await cloudAgents(ctx, bob.sessionToken)).json()).toEqual({ agents: [] });
    expect(grants(ctx)).toEqual(before);
    const resource = samples.agentA.resource;
    const issued = await credential(ctx, alice.sessionToken, first, resource, 1, "inbox");
    const { token } = applicationServiceCredentialSchema.parse(issued.json());
    const verify = () => verifyApplicationServiceCredential(token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: first, serviceId: "inbox", resource },
      publicKeys: trustedServiceCredentialKeys(ctx),
    });
    expect(verify().claims).toMatchObject({ aud: resource, scope: ["chat.send"], sub: alice.account.id });
    expect((await credential(ctx, alice.sessionToken, second, resource, 1, "inbox")).statusCode).toBe(404);
    expect((await revoke(ctx, alice.sessionToken, first, resource, 1, "inbox")).statusCode).toBe(200);
    expect(await ids()).toEqual([second]);
    expect((await credential(ctx, alice.sessionToken, first, resource, 1, "inbox")).statusCode).toBe(404);
    expect((await credential(ctx, alice.sessionToken, second, samples.agentB.resource, 1, "inbox")).statusCode).toBe(200);
    expect(verify().claims.aud).toBe(resource);
  });
});

describe("platform-approved mobile contracts", () => {
  it("admits the verified legacy service only and never grants its sibling or a copy", async () => {
    const legacy = applicationDeclaredServiceSchema.parse(samples.legacy);
    const appId = "app-legacy";
    const { ctx, alice } = await setup([approval(appId, legacy)]);
    const origin = new URL(legacy.resource).origin;
    insertInstance(ctx.db, manifest(appId, origin, { services: [legacy, askService(origin)] }), origin);
    const other = "https://other.example";
    insertInstance(ctx.db, manifest("app-imitator", other, {
      services: [{ ...legacy, resource: other + "/v1", protocol: {
        ...legacy.protocol, endpoint: other + "/v1/conversations",
      } }],
    }), other);
    const read = async () => cloudAgentCatalogSchema.parse((await cloudAgents(ctx, alice.sessionToken)).json());
    expect((await read()).agents).toMatchObject([{ appId, ...legacy }]);
    const before = grants(ctx);
    expect(before).toHaveLength(1);
    expect((await read()).agents).toHaveLength(1);
    expect(grants(ctx)).toEqual(before);
    expect((await credential(ctx, alice.sessionToken, appId, legacy.resource, 1)).statusCode).toBe(200);
    expect((await revoke(ctx, alice.sessionToken, appId, legacy.resource, 1)).statusCode).toBe(200);
    replaceInstance(ctx.db, manifest(appId, origin, { manifestRevision: 2, services: [legacy] }), origin);
    expect((await read()).agents).toEqual([]);
    expect((await credential(ctx, alice.sessionToken, appId, legacy.resource, 2)).statusCode).toBe(404);
  });

  it("does not silently replace an older grant even if the replacement has its own approval", async () => {
    const original = conversationService(originPiB);
    const changes = [
      { ...original, scopes: ["conversation", "edit"] },
      { ...original, scopes: [] },
      { ...original, resource: originPiB + "/other" },
      { ...original, protocol: { ...original.protocol, endpoint: originPiB + "/other" } },
      { ...original, protocol: { ...original.protocol, version: "2" } },
    ];
    const { ctx, alice, bob } = await setup([]);
    loginGrant(ctx, alice.account.id, appPiB);
    const originalGrant = grants(ctx);
    for (const [index, change] of changes.entries()) {
      replaceInstance(ctx.db, manifest(appPiB, originPiB, {
        manifestRevision: index + 2, services: [change],
      }), originPiB);
      const repo = new ApplicationServiceRepository(ctx.db, new MobileAgentPolicy([approval(appPiB, change)]));
      expect(repo.listCloudAgents(alice.account.id)).toEqual([]);
      expect(grants(ctx)).toEqual(originalGrant);
      expect((await credential(ctx, alice.sessionToken, appPiB, resourcePiB, 1)).statusCode).toBe(409);
    }
    const stale = new ApplicationServiceRepository(ctx.db, new MobileAgentPolicy([approval(appPiB, original)]));
    expect(stale.listCloudAgents(bob.account.id)).toEqual([]);
    expect(grants(ctx)).toEqual(originalGrant);
  });

  it("requires a new account grant to migrate an existing HTTP binding to an agent protocol", async () => {
    const legacy = applicationDeclaredServiceSchema.parse(samples.legacy);
    const appId = "app-legacy";
    const origin = new URL(legacy.resource).origin;
    const next = conversationService(origin);
    const { ctx, alice, bob } = await setup([approval(appId, next)]);
    insertInstance(ctx.db, manifest(appId, origin, { services: [legacy] }), origin);
    loginGrant(ctx, alice.account.id, appId);
    replaceInstance(ctx.db, manifest(appId, origin, { manifestRevision: 2, services: [next] }), origin);
    expect((await cloudAgents(ctx, alice.sessionToken)).json()).toEqual({ agents: [] });
    expect((await credential(ctx, alice.sessionToken, appId, legacy.resource, 1)).statusCode).toBe(409);
    expect((await cloudAgents(ctx, bob.sessionToken)).json().agents).toMatchObject([{ appId, revision: 1 }]);
    loginGrant(ctx, alice.account.id, appId, 2);
    expect((await cloudAgents(ctx, alice.sessionToken)).json().agents).toMatchObject([{ appId, revision: 2 }]);
    expect((await credential(ctx, alice.sessionToken, appId, legacy.resource, 2)).statusCode).toBe(200);
  });

  it("does not refresh an unchanged MCP grant when the instance revision advances", async () => {
    const { ctx, alice } = await setup();
    loginGrant(ctx, alice.account.id, appPiA);
    const ask = () => credential(ctx, alice.sessionToken, appPiA, originPiA + "/mcp", 1, "ask");
    expect((await ask()).statusCode).toBe(200);
    replaceInstance(ctx.db, manifest(appPiA, originPiA, {
      manifestRevision: 2,
      services: [askService(originPiA), conversationService(originPiA, { name: "Renamed" })],
    }), originPiA);
    const result = cloudAgentCatalogSchema.parse((await cloudAgents(ctx, alice.sessionToken)).json());
    expect(result.agents[0]).toMatchObject({ appId: appPiA, name: "Renamed", revision: 2 });
    expect((await ask()).statusCode).toBe(409);
    expect(grants(ctx).find(row => row.service_id === "ask")).toMatchObject({ revision: 1, manifest_revision: 1 });
  });

  it("isolates damaged data even for approved applications with prior grants", async () => {
    const { ctx, alice } = await setup();
    loginGrant(ctx, alice.account.id, appPiA);
    ctx.db.prepare("UPDATE application_instances SET manifest_json = ? WHERE app_id = ?").run("{", appPiA);
    expect((await cloudAgents(ctx, alice.sessionToken)).json().agents).toMatchObject([{ appId: appPiB }]);
    replaceInstance(ctx.db, manifest(appPiA, originPiA, { manifestRevision: 2 }), originPiA);
    ctx.db.prepare("UPDATE application_service_grants SET definition_json = ? WHERE app_id = ?").run("{", appPiA);
    expect((await cloudAgents(ctx, alice.sessionToken)).json().agents).toMatchObject([{ appId: appPiB }]);
  });
});
