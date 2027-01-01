import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import {
  applicationServiceCredentialSchema, cloudTokenResponseSchema, cloudIdentitySchema,
} from "@uichat-mira/cloud-auth-contracts";
import { bearer, client, deployment, fixtures, setupCloud } from "../helpers/cloud.js";
import { CloudPolicy, definitionHash, sha256 } from "../../src/cloud-terminal/policy.js";
import { CloudRepository } from "../../src/cloud-terminal/repository.js";

let context: Awaited<ReturnType<typeof setupCloud>>;
let dir: string;
let now: Date;
async function setup(options: Parameters<typeof setupCloud>[1] = {}) {
  dir = mkdtempSync(join(tmpdir(), "cloud-terminal-"));
  now = new Date();
  context = await setupCloud(join(dir, "auth.sqlite"), { ...options, now: () => now });
  return context;
}
afterEach(async () => {
  await context?.app.close();
  context?.db.close();
  rmSync(dir, { force: true, recursive: true });
});

it("binds browser intent, exact callback, S256, deployment and single-use code", async () => {
  const { form, grant, exchange, get, app, db, alice } = await setup();
  const request = await form();
  request.fields.set("scope", "offline_access");
  expect((await request.submit()).statusCode).toBe(403);
  const { body, sso } = await grant("alice", false);
  expect((await exchange(body, {})).statusCode).toBe(401);
  expect((await exchange(body, { ...deployment, "x-mira-cloud-key": "x".repeat(43) })).statusCode).toBe(401);
  expect((await exchange({ ...body, redirect_uri: client.redirectUri + "/" })).statusCode).toBe(400);
  expect((await exchange({ ...body, code_verifier: "x".repeat(43) })).statusCode).toBe(400);
  expect((await exchange({ ...body, client_id: fixtures[0]!.oauth.clientId })).statusCode).toBe(400);
  const interactive = cloudTokenResponseSchema.parse((await exchange(body)).json());
  expect(interactive.purpose).toBe("interactive");
  expect(interactive).not.toHaveProperty("refresh_token");
  expect((await exchange(body)).statusCode).toBe(400);
  const consent = await grant("alice", true, undefined, sso);
  const offline = cloudTokenResponseSchema.parse((await exchange(consent.body)).json());
  expect(offline.subject).toBe(alice.account.id);
  expect(offline.purpose).toBe("offline");
  expect(offline.terminalId).not.toBe(interactive.terminalId);
  expect(cloudIdentitySchema.parse((await get(offline.access_token)).json()).terminalId).toBe(offline.terminalId);
  expect((await app.inject({ method: "GET", url: "/v1/cloud-terminal/session",
    headers: bearer(offline.access_token) })).statusCode).toBe(401);
  expect((await get(alice.sessionToken)).statusCode).toBe(401);
  for (const url of ["/v1/hosts", "/v1/devices", "/v1/application-services", "/v1/account/cloud-terminals"]) {
    expect((await get(offline.access_token, url)).statusCode).toBe(401);
  }
  expect(db.prepare("SELECT count(*) AS n FROM devices").get()?.n).toBe(2);
  expect(db.prepare("SELECT * FROM application_service_grants").all()).toEqual([]);
});

it("reads exactly native grants, never provisions, and separates service revocation from rotation", async () => {
  const { app, alice, bob, login, authorize, db, get, catalog, ticket, refresh } = await setup();
  const [mail, news, device] = fixtures;
  const ordinary = await authorize("alice", mail!);
  await authorize("alice", news!);
  await authorize("alice", device!);
  await authorize("bob", mail!);
  const snapshot = () => db.prepare("SELECT * FROM application_service_grants ORDER BY account_id,app_id").all();
  const before = snapshot();
  const a = await login();
  const b = await login("bob");
  const directory = await catalog(a.access_token);
  expect(directory.services).toHaveLength(3);
  expect((await catalog(b.access_token)).services).toHaveLength(1);
  expect((await get(alice.sessionToken, "/v1/application-services")).json().services).toEqual(directory.services);
  expect((await get(ordinary.access_token)).statusCode).toBe(401);
  expect((await get(bob.sessionToken)).statusCode).toBe(401);
  const item = directory.compatibility.find(e => e.serviceId === "news")!;
  const restricted = directory.compatibility.find(e => e.serviceId === "device")!;
  expect((await ticket(b.access_token, item)).statusCode).toBe(404);
  expect((await ticket(a.access_token, restricted)).statusCode).toBe(403);
  expect((await ticket(a.access_token, item, { accountId: bob.account.id })).statusCode).toBe(400);
  expect((await ticket(a.access_token, item, { scopes: ["news.write"] })).statusCode).toBe(400);
  expect((await ticket(a.access_token, item, { resource: item.resource + "/" })).statusCode).toBe(404);
  expect((await ticket(a.access_token, item, { expectedRevision: 99 })).statusCode).toBe(409);
  expect((await ticket(a.access_token, item, { expectedCompatibilityRevision: "a".repeat(64) })).statusCode).toBe(409);
  const credential = applicationServiceCredentialSchema.parse((await ticket(a.access_token, item)).json());
  const claims = JSON.parse(Buffer.from(credential.token.split(".")[1]!, "base64url").toString());
  expect(Object.keys(claims)).toHaveLength(11);
  expect(claims).toMatchObject({ sub: alice.account.id, device_id: a.terminalId, aud: item.resource,
    scope: ["news.read"], service_id: "news", app_id: item.appId });
  expect(snapshot()).toEqual(before);
  expect((await app.inject({ method: "POST", url: "/v1/application-services/" + item.appId + "/news/revoke",
    headers: bearer(alice.sessionToken), payload: { resource: item.resource, expectedRevision: item.revision } })).statusCode).toBe(200);
  if (a.purpose !== "offline") throw new Error("offline expected");
  const rotated = cloudTokenResponseSchema.parse((await refresh(a.refresh_token)).json());
  expect((await ticket(rotated.access_token, item)).statusCode).toBe(404);
  expect((await catalog((await login()).access_token)).services).toHaveLength(2);
  expect((await catalog(b.access_token)).services).toHaveLength(1);
});

it("rotates once with a stable terminal and commits family revocation on replay", async () => {
  const { login, refresh, get, db } = await setup();
  const a = await login();
  const b = await login("bob");
  if (a.purpose !== "offline") throw new Error("offline expected");
  const next = cloudTokenResponseSchema.parse((await refresh(a.refresh_token)).json());
  if (next.purpose !== "offline") throw new Error("offline expected");
  expect(next.terminalId).toBe(a.terminalId);
  expect(next.refresh_token).not.toBe(a.refresh_token);
  expect((await get(a.access_token)).statusCode).toBe(401);
  expect((await get(next.access_token)).statusCode).toBe(200);
  expect((await refresh(a.refresh_token)).statusCode).toBe(400);
  expect((await get(next.access_token)).statusCode).toBe(401);
  expect((await refresh(next.refresh_token)).statusCode).toBe(400);
  expect((await get(b.access_token)).statusCode).toBe(200);
  expect(db.prepare("SELECT revoke_reason FROM cloud_terminals WHERE id=?").get(a.terminalId)?.revoke_reason).toBe("replay");
});

it("limits ticket expiration to access lifetime and respects idle and absolute bounds", async () => {
  const { login, get, ticket, catalog, authorize, refresh } = await setup();
  await authorize("alice", fixtures[0]!);
  const a = await login();
  const b = await login("bob");
  if (a.purpose !== "offline" || b.purpose !== "offline") throw new Error("offline expected");
  const item = (await catalog(a.access_token)).compatibility[0]!;
  now = new Date(Date.parse(a.expiresAt) - 15000);
  const issued = (await ticket(a.access_token, item)).json();
  expect(issued.expiresAt).toBe(a.expiresAt);
  now = new Date(a.expiresAt);
  expect((await get(a.access_token)).statusCode).toBe(401);
  let current = a;
  for (let i = 0; i < 4; i++) {
    now = new Date(Date.parse(current.refreshExpiresAt) - 1000);
    const next = cloudTokenResponseSchema.parse((await refresh(current.refresh_token)).json());
    if (next.purpose !== "offline") throw new Error("offline expected");
    current = next;
  }
  expect((await refresh(b.refresh_token)).statusCode).toBe(400);
  expect(current.refreshExpiresAt).toEqual(a.refreshAbsoluteExpiresAt);
  now = new Date(a.refreshAbsoluteExpiresAt);
  expect((await refresh(current.refresh_token)).statusCode).toBe(400);
});

it("scopes revocation to the owner, deployment and requested family and fences stale workers", async () => {
  const { app, login, alice, bob, db, get, refresh, grant, exchange } = await setup();
  const a = await login();
  const other = await login("alice", false);
  const list = (await get(alice.sessionToken, "/v1/account/cloud-terminals")).json();
  expect(list.terminals).toHaveLength(2);
  expect(JSON.stringify(list)).not.toContain("token");
  const revoke = (token: string) => app.inject({ method: "POST",
    url: "/v1/account/cloud-terminals/" + a.terminalId + "/revoke", headers: bearer(token) });
  await revoke(bob.sessionToken);
  expect((await get(a.access_token)).statusCode).toBe(200);
  await revoke(alice.sessionToken);
  expect((await get(a.access_token)).statusCode).toBe(401);
  if (a.purpose !== "offline") throw new Error("offline expected");
  expect((await refresh(a.refresh_token)).statusCode).toBe(400);
  expect((await get(other.access_token)).statusCode).toBe(200);
  const revokePayload = { client_id: client.clientId, token: other.access_token };
  expect((await app.inject({ method: "POST", url: "/v1/oauth/revoke", payload: revokePayload })).statusCode).toBe(401);
  expect((await app.inject({ method: "POST", url: "/v1/oauth/revoke", headers: deployment,
    payload: revokePayload })).statusCode).toBe(200);
  expect((await get(other.access_token)).statusCode).toBe(401);
  const fresh = await login();
  expect(fresh.terminalId).not.toBe(a.terminalId);
  const { body } = await grant();
  new CloudRepository(db, new CloudPolicy({ clients: [] }));
  expect((await get(fresh.access_token)).statusCode).toBe(401);
  new CloudRepository(db, new CloudPolicy({ clients: [client] }));
  expect((await get(fresh.access_token)).statusCode).toBe(401);
  expect((await exchange(body)).statusCode).toBe(400);
  expect((await get(alice.sessionToken, "/v1/application-services")).statusCode).toBe(200);
});

it("invalidates pending codes and refresh families across disable and re-enable", async () => {
  const { db, alice, grant, login, get, refresh, exchange } = await setup();
  const a = await login();
  const { body } = await grant();
  for (const allowed of [0, 1]) db.prepare("UPDATE accounts SET is_allowed=? WHERE id=?").run(allowed, alice.account.id);
  expect((await exchange(body)).statusCode).toBe(400);
  expect((await get(a.access_token)).statusCode).toBe(401);
  if (a.purpose !== "offline") throw new Error("offline expected");
  expect((await refresh(a.refresh_token)).statusCode).toBe(400);
  const fresh = await login();
  db.prepare("UPDATE accounts SET password_version=password_version+1 WHERE id=?").run(alice.account.id);
  expect((await get(fresh.access_token)).statusCode).toBe(401);
});

it("requires exact current review for restricted services without changing native grants or app sessions", async () => {
  const device = fixtures[2]!;
  const service = device.services[0]!;
  const review = { appId: device.appId, projectId: device.projectId, serviceId: service.serviceId,
    origin: new URL(service.resource).origin, resource: service.resource, manifestRevision: device.manifestRevision,
    definitionSha256: definitionHash({ ...service, appId: device.appId, projectId: device.projectId,
      appName: device.name, revision: 1, manifestRevision: device.manifestRevision }),
    enabled: true, expiresAt: new Date(Date.now() + 60000).toISOString(), revision: 1 };
  const { authorize, login, ticket, catalog, get, alice, refresh } =
    await setup({ policy: new CloudPolicy({ clients: [client], approvals: [review] }) });
  const app = await authorize("alice", device);
  const cloud = await login();
  const before = await catalog(cloud.access_token);
  const item = before.compatibility[0]!;
  expect(item.reason).toBe("verified");
  const limited = await ticket(cloud.access_token, item);
  expect(limited.statusCode).toBe(200);
  expect(Date.parse(limited.json().expiresAt)).toBe(Math.floor(Date.parse(review.expiresAt) / 1000) * 1000);
  now = new Date(review.expiresAt);
  expect((await ticket(cloud.access_token, item)).statusCode).toBe(409);
  const after = await catalog(cloud.access_token);
  expect((await ticket(cloud.access_token, after.compatibility[0]!)).statusCode).toBe(403);
  expect(after.services).toEqual(before.services);
  expect((await get(alice.sessionToken, "/v1/application-services")).json().services).toEqual(before.services);
  expect((await refresh(app.refresh_token, device.oauth.clientId)).statusCode).toBe(200);
});

it("returns 503 without a signer and never falls back to device credentials", async () => {
  const { authorize, login, ticket, catalog } = await setup({ noSigner: true });
  await authorize("alice", fixtures[0]!);
  const a = await login();
  const item = (await catalog(a.access_token)).compatibility[0]!;
  expect((await ticket(a.access_token, item)).statusCode).toBe(503);
});

it("rejects a different authenticated deployment on every cloud path", async () => {
  const secret = "B".repeat(43);
  const second = { ...client, clientId: "mira-cloud:second", deploymentId: "second",
    redirectUri: "https://other.example/callback", keySha256: sha256(secret) };
  const { exchange, grant, get, app, refresh } = await setup({ policy: new CloudPolicy({ clients: [client, second] }) });
  const other = { "x-mira-cloud-client": second.clientId, "x-mira-cloud-key": secret };
  const { body } = await grant();
  expect((await exchange({ ...body, client_id: second.clientId, redirect_uri: second.redirectUri }, other)).statusCode).toBe(400);
  const a = cloudTokenResponseSchema.parse((await exchange(body)).json());
  if (a.purpose !== "offline") throw new Error("offline expected");
  for (const url of ["/v1/cloud-terminal/session", "/v1/cloud-terminal/services"]) {
    expect((await app.inject({ method: "GET", url, headers: { ...bearer(a.access_token), ...other } })).statusCode).toBe(401);
  }
  expect((await exchange({ client_id: second.clientId, grant_type: "refresh_token", refresh_token: a.refresh_token }, other)).statusCode).toBe(400);
  await app.inject({ method: "POST", url: "/v1/oauth/revoke", headers: other,
    payload: { client_id: second.clientId, token: a.refresh_token } });
  expect((await get(a.access_token)).statusCode).toBe(200);
  expect((await refresh(a.refresh_token)).statusCode).toBe(200);
});

it("prevents a stale consent or authorization code from acquiring a new cloud family", async () => {
  const { grant, form, exchange } = await setup();
  const first = await grant();
  const second = await grant("bob");
  const page = await form(true, undefined, first.sso);
  const replacement = await form(true, undefined, second.sso);
  replacement.fields.set("cloud_proof", page.fields.get("cloud_proof")!);
  expect((await replacement.submit()).statusCode).toBe(403);
  now = new Date(now.getTime() + 301000);
  expect((await exchange(first.body)).statusCode).toBe(400);
  expect((await exchange(second.body)).statusCode).toBe(400);
});

it("starts empty and discovers later grants without relogin or ambient writes", async () => {
  const { db, login, authorize, get, catalog, ticket, alice, app } = await setup();
  const a = await login();
  expect((await catalog(a.access_token)).services).toEqual([]);
  await authorize("alice", fixtures[0]!);
  const writes = () => db.prepare("SELECT total_changes() AS n").get()?.n;
  const before = writes();
  const item = (await catalog(a.access_token)).compatibility[0]!;
  expect(writes()).toEqual(before);
  expect((await get(a.access_token, "/v1/cloud-terminal/services?accountId=other")).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/v1/account/application-authorizations/" + item.appId + "/revoke",
    headers: bearer(alice.sessionToken) })).statusCode).toBe(204);
  expect((await ticket(a.access_token, item)).statusCode).toBe(404);
  await authorize("alice", fixtures[0]!);
  expect((await ticket(a.access_token, item)).statusCode).toBe(409);
  expect((await ticket(a.access_token, (await catalog(a.access_token)).compatibility[0]!)).statusCode).toBe(200);
});

it("rechecks the current declaration and exact approval even after a review update or rollback", async () => {
  const device = fixtures[2]!;
  const { db, login, authorize, catalog, ticket, alice, get, refresh } = await setup();
  const app = await authorize("alice", device);
  const a = await login();
  const directory = await catalog(a.access_token);
  const entry = directory.services[0]!;
  const { appId, projectId, serviceId, resource, manifestRevision } = entry;
  const approval = { appId, projectId, serviceId, resource, manifestRevision,
    origin: new URL(resource).origin, definitionSha256: definitionHash(entry),
    revision: 1, enabled: true, expiresAt: new Date(now.getTime() + 60000).toISOString() };
  for (const change of [{ definitionSha256: "0".repeat(64) }, { enabled: false }, { manifestRevision: 2 },
    { projectId: "other" }, { origin: "https://other.example" }, { serviceId: "another" }]) {
    const updated = new CloudPolicy({ clients: [client], approvals: [{ ...approval, ...change }] });
    expect(updated.compatibility(entry, now.getTime() / 1000).status).toBe("unsupported");
  }
  const newConfig = new CloudPolicy({ clients: [client], approvals: [approval] });
  const pending = await context.grant();
  new CloudRepository(db, newConfig, () => now);
  expect((await get(a.access_token)).statusCode).toBe(401);
  const current = new CloudRepository(db, context.oauthService.cloud!.policy, () => now);
  expect((await get(a.access_token)).statusCode).toBe(200);
  expect(current.listOwned(alice.account.id)).toHaveLength(1);
  expect((await context.exchange(pending.body)).statusCode).toBe(200);
  expect((await get(alice.sessionToken, "/v1/application-services")).json().services).toEqual(directory.services);
  expect((await refresh(app.refresh_token, device.oauth.clientId)).statusCode).toBe(200);
  db.prepare("UPDATE application_instances SET manifest_revision=manifest_revision+1 WHERE app_id=?").run(appId);
  expect((await ticket(a.access_token, directory.compatibility[0]!)).statusCode).toBe(409);
});
