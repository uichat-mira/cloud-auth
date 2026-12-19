import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applicationManifestSchema,
  applicationServiceCredentialSchema,
  cloudAgentCatalogSchema,
  type ApplicationManifest,
} from "@uichat-mira/cloud-auth-contracts";
import {
  createTestServiceCredentialContext,
  createTestServiceCredentialKeyMaterial,
  provisionedSession,
} from "../helpers/service-credential.js";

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
let context: ReturnType<typeof createTestServiceCredentialContext> | undefined;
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

async function setup() {
  directory = mkdtempSync(join(tmpdir(), "cloud-agent-"));
  const ctx = createTestServiceCredentialContext(
    join(directory, "auth.sqlite"),
    createTestServiceCredentialKeyMaterial(),
  );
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
) {
  return ctx.app.inject({
    method: "POST",
    url: `/v1/application-services/${appId}/conversation/credential`,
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
) {
  return ctx.app.inject({
    method: "POST",
    url: `/v1/application-services/${appId}/conversation/revoke`,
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
