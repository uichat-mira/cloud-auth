import { afterEach, describe, expect, it } from "vitest";
import { sign as cryptoSign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLOUD_GUANLAN_AUDIENCE,
  SERVICE_CREDENTIAL_ISSUER,
  applicationManifestSchema,
  applicationServiceCatalogSchema,
  applicationServiceCredentialSchema,
  serviceCredentialAudienceSchema,
  type ApplicationManifest,
  type ServiceCredentialAudience,
  type ServiceCredentialScope,
} from "@uichat-mira/cloud-auth-contracts";
import { ApplicationServiceRepository } from "../../src/application-services/repository.js";
import { verifyApplicationServiceCredential } from "../../src/service-credentials/verifier.js";
import { verifyServiceCredential } from "../../src/service-credentials/verifier.js";
import { issueServiceCredential } from "../../src/service-credentials/signer.js";
import { ServiceCredentialIssuanceError } from "../../src/service-credentials/errors.js";
import {
  createTestServiceCredentialContext,
  createTestServiceCredentialKeyMaterial,
  provisionedSession,
  trustedServiceCredentialKeys,
} from "../helpers/service-credential.js";

const appA = "app-a-instance-0001";
const appB = "app-b-instance-0001";
const originA = "https://mail-a.example";
const originB = "https://mail-b.example";
const resourceA = originA + "/mcp";
const resourceB = originB + "/mcp";
const projectId = "mail-project";
const serviceId = "mail";

/** Hand-sign an arbitrary compact JWS so historical tokens stay testable. */
function signRawToken(header: unknown, payload: unknown, key: KeyObject): string {
  const headerSegment = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const payloadSegment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = cryptoSign(null, Buffer.from(signingInput, "ascii"), key);
  return `${signingInput}.${signature.toString("base64url")}`;
}

let directory: string | undefined;
let context: ReturnType<typeof createTestServiceCredentialContext> | undefined;
afterEach(async () => {
  if (context) { await context.app.close(); context.db.close(); context = undefined; }
  if (directory) { rmSync(directory, { recursive: true, force: true }); directory = undefined; }
});

function manifest(
  appId: string,
  origin: string,
  manifestRevision = 1,
  scopes = ["mail.read"],
): ApplicationManifest {
  return applicationManifestSchema.parse({
    schemaVersion: "1",
    appId,
    projectId,
    name: "Mail " + appId,
    homeUrl: origin + "/",
    manifestRevision,
    oauth: {
      clientId: origin + "/oauth-client.json",
      redirectUris: [origin + "/auth/callback"],
    },
    registrationVerification: { endpoint: origin + "/mira/verify-registration" },
    services: [{
      serviceId,
      name: "Mail",
      type: "mcp",
      protocol: { name: "mcp", version: "2026-07-28", endpoint: origin + "/mcp" },
      resource: origin + "/mcp",
      scopes,
    }],
  });
}

function insertInstance(
  db: NonNullable<typeof context>["db"],
  value: ApplicationManifest,
  origin: string,
) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO application_instances(
       app_id, owner_account_id, origin, project_id, display_name,
       manifest_revision, manifest_json, created_at, updated_at
     ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    value.appId,
    origin,
    value.projectId,
    value.name,
    value.manifestRevision,
    JSON.stringify(value),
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

function loginGrant(
  db: NonNullable<typeof context>["db"],
  accountId: string,
  appId: string,
  manifestRevision: number,
) {
  const repository = new ApplicationServiceRepository(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    repository.establishLoginGrants(accountId, appId, manifestRevision);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return repository;
}

async function setup() {
  directory = mkdtempSync(join(tmpdir(), "application-service-"));
  const ctx = createTestServiceCredentialContext(
    join(directory, "auth.sqlite"),
    createTestServiceCredentialKeyMaterial(),
  );
  context = ctx;
  const alice = await provisionedSession(ctx, "alice");
  const bob = await provisionedSession(ctx, "bob");
  insertInstance(ctx.db, manifest(appA, originA), originA);
  insertInstance(ctx.db, manifest(appB, originB), originB);
  return { ctx, alice, bob };
}

function headers(token: string) {
  return { authorization: "Bearer " + token };
}

function catalog(ctx: NonNullable<typeof context>, token: string) {
  return ctx.app.inject({
    method: "GET",
    url: "/v1/application-services",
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
) {
  return ctx.app.inject({
    method: "POST",
    url: `/v1/application-services/${appId}/${serviceId}/revoke`,
    headers: headers(token),
    payload: { resource, expectedRevision },
  });
}

describe("instance-scoped application service catalog and credentials", () => {
  it("projects the verified manifest name for each authorized service without conflating names or grants", async () => {
    const { ctx, alice, bob } = await setup();
    const initial = manifest(appA, originA);
    replaceInstance(ctx.db, applicationManifestSchema.parse({
      ...initial,
      name: "狐邮 Who You",
      services: [
        { ...initial.services[0], name: "狐邮邮件服务" },
        { ...initial.services[0], serviceId: "archive", name: "归档服务",
          resource: originA + "/archive", protocol: { ...initial.services[0]!.protocol, endpoint: originA + "/archive" } },
      ],
    }), originA);
    loginGrant(ctx.db, alice.account.id, appA, 1);
    const read = async () => applicationServiceCatalogSchema.parse((await catalog(ctx, alice.sessionToken)).json()).services;
    expect((await read()).map(({ appId, appName, serviceId, name }) => ({ appId, appName, serviceId, name }))).toEqual([
      { appId: appA, appName: "狐邮 Who You", serviceId: "archive", name: "归档服务" },
      { appId: appA, appName: "狐邮 Who You", serviceId: "mail", name: "狐邮邮件服务" },
    ]);
    expect((await catalog(ctx, bob.sessionToken)).json()).toEqual({ services: [] });
    expect((await revoke(ctx, alice.sessionToken, appA, resourceA, 1)).statusCode).toBe(200);
    expect((await read()).map(({ serviceId, appName }) => ({ serviceId, appName }))).toEqual([
      { serviceId: "archive", appName: "狐邮 Who You" },
    ]);
  });

  it("isolates two APP_IDs that declare the same serviceId and only issues for the granted instance", async () => {
    const { ctx, alice, bob } = await setup();
    expect((await catalog(ctx, alice.sessionToken)).json()).toEqual({ services: [] });

    loginGrant(ctx.db, alice.account.id, appA, 1);
    const current = applicationServiceCatalogSchema.parse(
      (await catalog(ctx, alice.sessionToken)).json(),
    );
    expect(current.services.map((entry) => [entry.appId, entry.serviceId, entry.resource, entry.revision]))
      .toEqual([[appA, serviceId, resourceA, 1]]);
    expect((await catalog(ctx, bob.sessionToken)).json()).toEqual({ services: [] });

    const issuedResponse = await credential(ctx, alice.sessionToken, appA, resourceA, 1);
    expect(issuedResponse.statusCode).toBe(200);
    const ticket = applicationServiceCredentialSchema.parse(issuedResponse.json());
    expect(ticket).toMatchObject({
      appId: appA,
      serviceId,
      resource: resourceA,
      revision: 1,
      scopes: ["mail.read"],
    });
    const verified = verifyApplicationServiceCredential(ticket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: appA, serviceId, resource: resourceA },
      publicKeys: trustedServiceCredentialKeys(ctx),
    });
    expect(verified.claims).toMatchObject({
      sub: alice.account.id,
      device_id: alice.deviceId,
      app_id: appA,
      service_id: serviceId,
      resource: resourceA,
      aud: resourceA,
      scope: ["mail.read"],
    });
    expect(() => verifyApplicationServiceCredential(ticket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: appB, serviceId, resource: resourceB },
      publicKeys: trustedServiceCredentialKeys(ctx),
    })).toThrow();

    expect((await credential(ctx, alice.sessionToken, appB, resourceB, 1)).statusCode).toBe(404);
    expect((await credential(ctx, bob.sessionToken, appA, resourceA, 1)).statusCode).toBe(404);
    expect((await credential(ctx, alice.sessionToken, appA, resourceB, 1)).statusCode).toBe(404);
    expect((await credential(ctx, alice.sessionToken, appA, resourceA, 2)).statusCode).toBe(409);

    expect((await revoke(ctx, alice.sessionToken, appA, resourceA, 1)).json()).toEqual({ revision: 2 });
    expect((await catalog(ctx, alice.sessionToken)).json()).toEqual({ services: [] });
    expect((await credential(ctx, alice.sessionToken, appA, resourceA, 1)).statusCode).toBe(404);
    expect((await credential(ctx, alice.sessionToken, appA, resourceA, 2)).statusCode).toBe(404);

    loginGrant(ctx.db, alice.account.id, appA, 1);
    const regranted = applicationServiceCatalogSchema.parse(
      (await catalog(ctx, alice.sessionToken)).json(),
    );
    expect(regranted.services[0]?.revision).toBe(3);
    expect((await credential(ctx, alice.sessionToken, appA, resourceA, 3)).statusCode).toBe(200);
  });

  it("invalidates stale declarations, does not widen scope silently, and leaves old tickets to expire naturally", async () => {
    const { ctx, alice } = await setup();
    loginGrant(ctx.db, alice.account.id, appA, 1);
    const first = applicationServiceCredentialSchema.parse(
      (await credential(ctx, alice.sessionToken, appA, resourceA, 1)).json(),
    );
    const verifier = {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: appA, serviceId, resource: resourceA },
      publicKeys: trustedServiceCredentialKeys(ctx),
    };
    expect(verifyApplicationServiceCredential(first.token, verifier).claims.scope)
      .toEqual(["mail.read"]);

    replaceInstance(ctx.db, manifest(appA, originA, 2, ["mail.read", "mail.write"]), originA);
    expect((await catalog(ctx, alice.sessionToken)).json()).toEqual({ services: [] });
    const stale = await credential(ctx, alice.sessionToken, appA, resourceA, 1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: "APPLICATION_SERVICE_DECLARATION_CHANGED" } });

    // A previously signed offline ticket is not instantly revocable; it is
    // accepted only until its own exp.
    expect(() => verifyApplicationServiceCredential(first.token, {
      ...verifier,
      now: () => new Date(Date.now() + 601_000),
    })).toThrow(/expired/i);

    loginGrant(ctx.db, alice.account.id, appA, 2);
    const refreshed = applicationServiceCatalogSchema.parse(
      (await catalog(ctx, alice.sessionToken)).json(),
    );
    expect(refreshed.services[0]).toMatchObject({
      revision: 2,
      manifestRevision: 2,
      scopes: ["mail.read", "mail.write"],
    });
    const widened = applicationServiceCredentialSchema.parse(
      (await credential(ctx, alice.sessionToken, appA, resourceA, 2)).json(),
    );
    expect(verifyApplicationServiceCredential(widened.token, verifier).claims.scope)
      .toEqual(["mail.read", "mail.write"]);
  });

  it("does not let ordinary login or the V0 bare-serviceId path create or consume an instance grant", async () => {
    const { ctx, alice } = await setup();
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM application_service_grants").get())
      .toEqual({ n: 0 });

    const legacyAudience = `mira:service:${serviceId}` as const;
    // Historical rows cannot reactivate a retired route. No legacy grant is
    // translated or copied into the authoritative instance grant ledger.
    ctx.db.prepare(
      "INSERT INTO service_registrations(account_id, service_id, definition_json, revision, revoked_at) VALUES(?,?,?,?,NULL)",
    ).run(alice.account.id, serviceId, JSON.stringify({
      serviceId, projectId, displayName: "Legacy mail",
      protocol: { name: "mcp", version: "2025-11-25", endpoint: resourceA },
      audience: legacyAudience, scopes: ["service:mail:read"],
    }), 1);
    for (const [method,url] of [
      ["GET","/v1/services"],
      ["POST", "/v1/services/"+serviceId+"/credential"],
      ["POST", "/v1/services/"+serviceId+"/revoke"],
      ["GET","/v1/application/services"],
      ["PUT","/v1/application/services/"+serviceId],
      ["POST","/v1/application/services/"+serviceId+"/retire"],
    ] as const) {
      const response = await ctx.app.inject({method,url,headers:headers(alice.sessionToken),
        ...(method === "GET" ? {} : {payload:{expectedRevision:1}})});
      expect(response.statusCode, method+" "+url).toBe(404);
    }
    expect((await ctx.app.inject({method:"POST",url:"/v1/service-credentials",
      headers:headers(alice.sessionToken),payload:{audience:legacyAudience}})).statusCode).toBe(400);
    expect((await credential(ctx, alice.sessionToken, appA, resourceA, 1)).statusCode).toBe(404);

    if (!ctx.keyRing || !alice.deviceId) throw new Error("Missing fixture signing key or device");
    const { signer } = ctx.keyRing;
    const deviceId = alice.deviceId;
    const legacyScope = ["service:mail:read"];

    // The canonical signer can no longer mint a bare-serviceId ticket at all.
    expect(() => issueServiceCredential(signer, {
      accountId: alice.account.id, deviceId,
      audience: legacyAudience as ServiceCredentialAudience,
      scope: legacyScope as ServiceCredentialScope[],
    })).toThrow(ServiceCredentialIssuanceError);

    // A genuinely signed, previously issued V0 ticket still cannot cross the V1 boundary.
    const issuedAt = Math.floor(Date.now() / 1000);
    const legacyTicket = signRawToken(
      { alg: "EdDSA", typ: "JWT", kid: signer.keyId },
      {
        iss: SERVICE_CREDENTIAL_ISSUER,
        sub: alice.account.id,
        device_id: deviceId,
        aud: legacyAudience,
        scope: legacyScope,
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + 300,
      },
      signer.privateKey as KeyObject,
    );
    expect(() => verifyApplicationServiceCredential(legacyTicket, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: appA, serviceId, resource: resourceA },
      publicKeys: trustedServiceCredentialKeys(ctx),
    })).toThrow(/claims|audience/i);

    loginGrant(ctx.db, alice.account.id, appA, 1);
    const instanceTicket = applicationServiceCredentialSchema.parse(
      (await credential(ctx, alice.sessionToken, appA, resourceA, 1)).json(),
    );
    // Retired bare-serviceId audience is no longer a valid verifier config audience.
    expect(serviceCredentialAudienceSchema.safeParse(legacyAudience).success).toBe(false);
    expect(() => verifyServiceCredential(instanceTicket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      audience: legacyAudience as ServiceCredentialAudience,
      publicKeys: trustedServiceCredentialKeys(ctx),
    })).toThrow();
    // An instance-bound ticket also fails canonical named-audience verification.
    expect(() => verifyServiceCredential(instanceTicket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      audience: CLOUD_GUANLAN_AUDIENCE,
      publicKeys: trustedServiceCredentialKeys(ctx),
    })).toThrow();
  });
});
