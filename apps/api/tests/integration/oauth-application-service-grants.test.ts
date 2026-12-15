import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applicationManifestSchema,
  applicationOAuthTokenResponseSchema,
  applicationOAuthIdentitySchema,
  applicationOAuthProfileSchema,
  applicationOAuthLongTokenResponseSchema,
  applicationServiceCatalogSchema,
  applicationServiceCredentialSchema,
  MIRA_MOBILE_OAUTH_CLIENT_ID,
  MIRA_MOBILE_OAUTH_REDIRECT_URI,
  SERVICE_CREDENTIAL_ISSUER,
} from "@uichat-mira/cloud-auth-contracts";
import { createTestOAuthContext, createFirstPartySession } from "../helpers/oauth.js";
import { createTestServiceCredentialKeyMaterial, trustedServiceCredentialKeys } from "../helpers/service-credential.js";
import { verifyApplicationServiceCredential } from "../../src/service-credentials/verifier.js";
import { ApplicationInstanceService } from "../../src/application-instances/service.js";
import { computePkceS256Challenge } from "../../src/oauth/pkce.js";

const password = "correct horse battery staple";
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = computePkceS256Challenge(verifier);
const state = "fixture-state-0123456789abcdef";
const appA = "app-fixture-a";
const appB = "app-fixture-b";
const appAgent = "app-fixture-agent";
const agentServiceId = "cloud-pi";
const secret = "fixture-registration-" + "x".repeat(20);
const origin = (id: string) => "https://" + id + ".example";
const clientId = (id: string) => origin(id) + "/oauth-client.json";
const callback = (id: string) => origin(id) + "/auth/callback";
const resource = (id: string) => origin(id) + "/mcp";
const agentResource = (id: string) => origin(id) + "/chat";
function declaration(id: string, revision = 1, scopes = ["mail.read"]) {
  return applicationManifestSchema.parse({
    schemaVersion: "1", appId: id, projectId: "fixture-mail",
    name: "Fixture <Mail>", homeUrl: origin(id), manifestRevision: revision,
    oauth: { clientId: clientId(id), redirectUris: [callback(id)] },
    registrationVerification: { endpoint: origin(id) + "/verify" },
    services: [{ serviceId: "mail", name: "Mail", type: "mcp",
      protocol: { name: "mcp", version: "2026-07-28", endpoint: resource(id) },
      resource: resource(id), scopes }],
  });
}
/** A non-MCP agent endpoint: discovery and credentials only, no MCP tools. */
function agentDeclaration(id: string, revision = 1, scopes = ["chat.read"]) {
  return applicationManifestSchema.parse({
    schemaVersion: "1", appId: id, projectId: "fixture-agent",
    name: "Fixture Agent", homeUrl: origin(id), manifestRevision: revision,
    oauth: { clientId: clientId(id), redirectUris: [callback(id)] },
    registrationVerification: { endpoint: origin(id) + "/verify" },
    services: [{ serviceId: agentServiceId, name: "Cloud Pi", type: "agent",
      protocol: { name: "agent-chat", version: "1", endpoint: agentResource(id) },
      resource: agentResource(id), scopes }],
  });
}
let dir: string | undefined;
let ctx: ReturnType<typeof createTestOAuthContext> | undefined;
afterEach(async () => {
  if (ctx) { await ctx.app.close(); ctx.db.close(); ctx = undefined; }
  if (dir) { rmSync(dir, { recursive: true, force: true }); dir = undefined; }
});
const bearer = (token: string) => ({ authorization: "Bearer " + token });

async function setup() {
  dir = mkdtempSync(join(tmpdir(), "oauth-app-v1-"));
  const context = createTestOAuthContext(join(dir, "auth.sqlite"), {
    serviceCredentialKeyMaterial: createTestServiceCredentialKeyMaterial(),
  });
  ctx = context;
  await context.service.provisionAccount("alice", password);
  await context.service.provisionAccount("bob", password);
  const alice = await createFirstPartySession(context, { username: "alice", password, platform: "mobile" });
  const bob = await createFirstPartySession(context, { username: "bob", password, platform: "mobile" });
  const manifests = new Map([
    ...([appA, appB] as const).map(id => [origin(id), declaration(id)] as const),
    [origin(appAgent), agentDeclaration(appAgent)] as const,
  ]);
  const instances = new ApplicationInstanceService(context.db, {
    get: async url => ({ status: 200, body: manifests.get(new URL(url).origin) }),
    post: async (url, body) => {
      const manifest = manifests.get(new URL(url).origin);
      const input = body as { appId: string; appSecret: string };
      return manifest && input.appId === manifest.appId && input.appSecret === secret
        ? { status: 200, body: { ok: true, appId: input.appId } }
        : { status: 403, body: { ok: false } };
    },
  });
  for (const id of [appA, appB, appAgent]) {
    await instances.register(bob.account.id, { origin: origin(id), appId: id, appSecret: secret });
  }
  const authorize = async (id = appA, username = "alice", html = false, offline = false) => {
    const fields = new URLSearchParams({ response_type: "code", client_id: clientId(id),
      redirect_uri: callback(id), state, code_challenge: challenge, code_challenge_method: "S256" });
    if (offline) fields.set("scope", "offline_access");
    const page = await context.app.inject({ method: "GET", url: "/v1/oauth/authorize?" + fields });
    if (offline) {
      expect(page.body).toContain("持续访问");
      expect(page.body).toContain('name="scope" value="offline_access"');
    }
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(manifests.get(origin(id))!.name
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
    expect(page.body).toContain(origin(id));
    if (manifests.get(origin(id))?.iconUrl) expect(page.body).toContain("/v1/application-brand/" + id);
    const cookie = String(page.headers["set-cookie"]).split(";")[0]!;
    fields.set("csrf_token", cookie.split("=")[1]!);
    fields.set("manifest_revision", String(manifests.get(origin(id))!.manifestRevision));
    fields.set("username", username);
    fields.set("password", password);
    const response = await context.app.inject({ method: "POST", url: "/v1/oauth/authorize",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded", ...(html ? { accept: "text/html" } : {}) }, payload: fields.toString() });
    expect(response.statusCode).toBe(html ? 200 : 303);
    if (html) expect(response.body).toContain("授权成功");
    if (html) {
      const script = response.body.match(/<script nonce="[^"]+">([^<]+)<\/script>/)?.[1];
      const href = response.body.match(/id="return-app" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
      expect(script && href).toBeTruthy();
      for (const automaticFirst of [true, false]) {
        const navigations: string[] = [];
        let tick!: () => void;
        let click!: (event: { preventDefault(): void }) => void;
        const link = { href, protocol: "https:", addEventListener: (_: string, listener: typeof click) => { click = listener; } };
        new Function("document", "window", "setTimeout", "clearTimeout", script!)(
          { getElementById: () => link },
          { location: { replace: (target: string) => navigations.push(target) }, addEventListener: () => undefined },
          (callback: () => void) => { tick = callback; return 1; }, () => undefined,
        );
        const event = { preventDefault: () => undefined };
        if (automaticFirst) tick();
        click(event);
        tick();
        click(event);
        expect(navigations).toEqual([href]);
      }
    }

    const href = html ? response.body.match(/id="return-app" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&") : response.headers.location;
    const returned = new URL(String(href));
    expect(returned.searchParams.get("state")).toBe(state);
    return returned.searchParams.get("code")!;
  };
  const exchange = (code: string, id = appA, extra: Record<string, unknown> = {}) => context.app.inject({
    method: "POST", url: "/v1/oauth/token", payload: {
      grant_type: "authorization_code", client_id: clientId(id), redirect_uri: callback(id), code,
      code_verifier: verifier, ...extra,
    },
  });
  const catalog = async (token = alice.sessionToken) => {
    const response = await context.app.inject({ method: "GET", url: "/v1/application-services", headers: bearer(token) });
    expect(response.statusCode).toBe(200);
    return applicationServiceCatalogSchema.parse(response.json()).services;
  };
  const credential = (id = appA, revision = 1, token = alice.sessionToken) => context.app.inject({
    method: "POST", url: "/v1/application-services/" + id + "/mail/credential",
    headers: bearer(token), payload: { resource: resource(id), expectedRevision: revision },
  });
  const agentCredential = (
    id = appAgent,
    revision = 1,
    token = alice.sessionToken,
    expectedResource = agentResource(id),
  ) => context.app.inject({
    method: "POST", url: "/v1/application-services/" + id + "/" + agentServiceId + "/credential",
    headers: bearer(token), payload: { resource: expectedResource, expectedRevision: revision },
  });
  const appSession = (token: string) => context.app.inject({
    method: "GET", url: "/v1/oauth/application-session", headers: bearer(token),
  });
  const count = (table: "sessions" | "devices" | "application_oauth_sessions" | "application_service_grants") =>
    Number((context.db.prepare("SELECT COUNT(*) AS n FROM " + table).get() as { n: number }).n);
  const status = (disabled: boolean, token = bob.sessionToken) => context.app.inject({
    method: "POST", url: "/v1/account/applications/" + appA + "/status",
    headers: bearer(token), payload: { disabled },
  });
  return { context, alice, bob, authorize, exchange, catalog, credential, agentCredential, appSession, count, status, instances, manifests };
}

describe("OPS-063 application account profile", () => {
  const path = "/v1/oauth/application-session/profile";
  const profile = (s: Awaited<ReturnType<typeof setup>>, token: string, suffix = "") =>
    s.context.app.inject({ method: "GET", url: path + suffix, headers: bearer(token) });
  const exchange = async (s: Awaited<ReturnType<typeof setup>>, username = "alice") =>
    applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize(appA, username))).json());

  it("returns only the current account's authoritative username and preserves strict identity contracts", async () => {
    const s = await setup();
    const a = await exchange(s);
    const b = await exchange(s, "bob");
    const grants = s.count("application_service_grants");
    const sessions = s.count("application_oauth_sessions");
    for (const [token, account, username] of [[a.access_token, s.alice.account.id, "alice"], [b.access_token, s.bob.account.id, "bob"]] as const) {
      const res = await profile(s, token);
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(applicationOAuthProfileSchema.parse(res.json())).toEqual({ subject: account, preferred_username: username });
      expect(res.json()).toEqual({ subject: account, preferred_username: username });
      expect(applicationOAuthIdentitySchema.parse((await s.appSession(token)).json()).subject).toBe(account);
    }
    expect((await profile(s, a.access_token, "?subject=" + s.bob.account.id)).statusCode).toBe(400);
    expect(s.count("application_service_grants")).toBe(grants);
    expect(s.count("application_oauth_sessions")).toBe(sessions);
    expect(applicationOAuthProfileSchema.safeParse({ subject: a.subject }).success).toBe(false);
    expect(applicationOAuthProfileSchema.safeParse({ subject: a.subject, preferred_username: "" }).success).toBe(false);
  });

  it("rejects missing, wrong, expired, revoked and disabled application credentials", async () => {
    const s = await setup();
    const a = await exchange(s);
    const long = applicationOAuthLongTokenResponseSchema.parse((await s.exchange(await s.authorize(appA, "alice", false, true))).json());
    for (const token of [secret, long.refresh_token, s.alice.sessionToken, "invalid", a.access_token.slice(0, -1) + (a.access_token.endsWith("A") ? "B" : "A")]) {
      const res = await profile(s, token);
      expect(res.statusCode).toBe(401);
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    expect((await s.context.app.inject({ method: "GET", url: path })).statusCode).toBe(401);
    s.context.db.prepare("UPDATE application_oauth_sessions SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), a.access_token.split(".")[1]!);
    expect((await profile(s, a.access_token)).statusCode).toBe(401);
    expect((await profile(s, long.access_token)).statusCode).toBe(200);
    expect((await s.context.app.inject({ method: "POST", url: "/v1/oauth/application-session/logout", headers: bearer(long.access_token) })).statusCode).toBe(204);
    expect((await profile(s, long.access_token)).statusCode).toBe(401);
    const disabled = await exchange(s);
    s.context.service.setDisabled("alice", true);
    expect((await profile(s, disabled.access_token)).statusCode).toBe(401);
    s.context.service.setDisabled("alice", false);
    const instance = await exchange(s);
    expect((await s.status(true)).statusCode).toBe(204);
    expect((await profile(s, instance.access_token)).statusCode).toBe(401);
    expect((await s.status(false)).statusCode).toBe(204);
    const revision = await exchange(s);
    s.manifests.set(origin(appA), declaration(appA, 2));
    await s.instances.register(s.bob.account.id, { origin: origin(appA), appId: appA, appSecret: secret });
    expect((await profile(s, revision.access_token)).statusCode).toBe(401);
  });
});

describe("OPS-062 application refresh lifecycle", () => {
  const exchangeLong = async (s: Awaited<ReturnType<typeof setup>>, app = appA, username = "alice") =>
    applicationOAuthLongTokenResponseSchema.parse((await s.exchange(await s.authorize(app, username, false, true), app)).json());
  const refresh = (context: ReturnType<typeof createTestOAuthContext>, token: string, app = appA) =>
    context.app.inject({ method: "POST", url: "/v1/oauth/token", payload: {
      grant_type: "refresh_token", client_id: clientId(app), refresh_token: token,
    } });
  const revoke = (context: ReturnType<typeof createTestOAuthContext>, token: string, app = appA) =>
    context.app.inject({ method: "POST", url: "/v1/oauth/revoke", payload: {
      client_id: clientId(app), token, token_type_hint: "refresh_token",
    } });
  const services = async (context: ReturnType<typeof createTestOAuthContext>, token: string) => {
    const r = await context.app.inject({ method: "GET", url: "/v1/oauth/application-session/services", headers: bearer(token) });
    expect(r.statusCode).toBe(200);
    return applicationServiceCatalogSchema.parse(r.json()).services;
  };

  it("opts in explicitly, preserves strict legacy response, rotates after access expiry and restart, never restores a revoked service", async () => {
    const s = await setup();
    const legacy = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize(appB), appB)).json());
    expect(legacy).not.toHaveProperty("refresh_token");
    const first = await exchangeLong(s);
    expect(first.expires_in).toBeLessThanOrEqual(3600);
    expect(Date.parse(first.refreshExpiresAt) - Date.now()).toBeGreaterThan(89 * 86400000);
    expect(Date.parse(first.refreshAbsoluteExpiresAt) - Date.now()).toBeGreaterThan(364 * 86400000);
    expect((await services(s.context, first.access_token)).map(x => x.appId)).toEqual([appA]);
    expect((await services(s.context, legacy.access_token)).map(x => x.appId)).toEqual([appB]);
    expect((await refresh(s.context, first.refresh_token, appB)).statusCode).toBe(400);
    expect((await s.context.app.inject({ method: "POST", url: "/v1/application-services/" + appA + "/mail/revoke",
      headers: bearer(s.alice.sessionToken), payload: { resource: resource(appA), expectedRevision: 1 } })).statusCode).toBe(200);
    s.context.db.prepare("UPDATE application_oauth_sessions SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), first.access_token.split(".")[1]!);
    expect((await s.appSession(first.access_token)).statusCode).toBe(401);
    await s.context.app.close(); s.context.db.close(); ctx = undefined;
    const reopened = createTestOAuthContext(join(dir!, "auth.sqlite")); ctx = reopened;
    let current = applicationOAuthLongTokenResponseSchema.parse((await refresh(reopened, first.refresh_token)).json());
    expect(current.refresh_token).not.toBe(first.refresh_token);
    expect(current.refreshAbsoluteExpiresAt).toBe(first.refreshAbsoluteExpiresAt);
    expect(await services(reopened, current.access_token)).toEqual([]);
    for (let i = 0; i < 65; i++) current = applicationOAuthLongTokenResponseSchema.parse((await refresh(reopened, current.refresh_token)).json());
    expect(await services(reopened, current.access_token)).toEqual([]);
    expect(reopened.db.prepare("SELECT COUNT(*) AS n FROM application_oauth_refresh_tokens WHERE consumed_at IS NULL").get()).toMatchObject({ n: 1 });
    expect(reopened.db.prepare("SELECT COUNT(*) AS n FROM application_service_grants WHERE account_id = ? AND app_id = ? AND revoked_at IS NOT NULL").get(s.alice.account.id, appA)).toMatchObject({ n: 1 });
    const raw = JSON.stringify(reopened.db.prepare("SELECT * FROM application_oauth_refresh_tokens").all());
    expect(raw).not.toContain(first.refresh_token.split(".")[2]);
    expect(raw).not.toContain(current.refresh_token.split(".")[2]);
    expect((await refresh(reopened, first.refresh_token)).statusCode).toBe(400);
    expect((await refresh(reopened, current.refresh_token)).statusCode).toBe(400);
    expect((await reopened.app.inject({ method: "GET", url: "/v1/oauth/application-session", headers: bearer(current.access_token) })).statusCode).toBe(401);
    expect((await reopened.app.inject({ method: "GET", url: "/v1/oauth/application-session", headers: bearer(legacy.access_token) })).statusCode).toBe(200);
  });

  it("rolls back partial rotation, then commits replay revocation across concurrent exchanges", async () => {
    const s = await setup();
    const first = await exchangeLong(s);
    s.context.db.exec("CREATE TRIGGER fail_refresh BEFORE INSERT ON application_oauth_refresh_tokens BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;");
    expect((await refresh(s.context, first.refresh_token)).statusCode).toBe(500);
    expect(s.context.db.prepare("SELECT consumed_at FROM application_oauth_refresh_tokens").get()).toMatchObject({ consumed_at: null });
    expect(s.count("application_oauth_sessions")).toBe(1);
    s.context.db.exec("DROP TRIGGER fail_refresh");
    const results = await Promise.all([refresh(s.context, first.refresh_token), refresh(s.context, first.refresh_token)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 400]);
    const next = applicationOAuthLongTokenResponseSchema.parse(results.find(r => r.statusCode === 200)!.json());
    expect((await refresh(s.context, next.refresh_token)).statusCode).toBe(400);
    expect((await s.appSession(next.access_token)).statusCode).toBe(401);
    expect((await s.appSession(first.access_token)).statusCode).toBe(401);
  });

  it("caps idle renewal at the absolute deadline and refuses expired families", async () => {
    const s = await setup();
    const first = await exchangeLong(s);
    const cap = new Date(Date.now() + 120000).toISOString();
    s.context.db.prepare("UPDATE application_oauth_refresh_families SET idle_expires_at = ?, absolute_expires_at = ?").run(cap, cap);
    const next = applicationOAuthLongTokenResponseSchema.parse((await refresh(s.context, first.refresh_token)).json());
    expect(next.refreshExpiresAt).toBe(cap);
    expect(next.refreshAbsoluteExpiresAt).toBe(cap);
    expect(next.expires_in).toBeLessThanOrEqual(120);
    const past = new Date(Date.now() - 1000).toISOString();
    s.context.db.prepare("UPDATE application_oauth_refresh_families SET idle_expires_at = ?").run(past);
    expect((await refresh(s.context, next.refresh_token)).statusCode).toBe(400);
    expect((await s.appSession(next.access_token)).statusCode).toBe(401);
  });

  it("revokes only the bound family through token revoke or app logout, preserving service grants", async () => {
    const s = await setup();
    const first = await exchangeLong(s);
    const second = await exchangeLong(s);
    const foreign = await exchangeLong(s, appB);
    expect((await revoke(s.context, first.refresh_token, appB)).statusCode).toBe(200);
    const next = applicationOAuthLongTokenResponseSchema.parse((await refresh(s.context, first.refresh_token)).json());
    expect((await revoke(s.context, next.refresh_token)).statusCode).toBe(200);
    expect((await revoke(s.context, next.refresh_token)).statusCode).toBe(200);
    expect((await refresh(s.context, next.refresh_token)).statusCode).toBe(400);
    expect((await s.appSession(next.access_token)).statusCode).toBe(401);
    expect((await s.appSession(second.access_token)).statusCode).toBe(200);
    expect((await s.context.app.inject({ method: "POST", url: "/v1/oauth/application-session/logout", headers: bearer(second.access_token) })).statusCode).toBe(204);
    expect((await refresh(s.context, second.refresh_token)).statusCode).toBe(400);
    expect((await s.appSession(foreign.access_token)).statusCode).toBe(200);
    expect((await s.catalog()).map(x => x.appId).sort()).toEqual([appA, appB].sort());
  });

  it("permanently invalidates families on account/app revocation, re-enable, password reset and manifest revision", async () => {
    const s = await setup();
    const first = await exchangeLong(s);
    expect((await s.context.app.inject({ method: "POST", url: "/v1/account/application-authorizations/" + appA + "/revoke", headers: bearer(s.alice.sessionToken) })).statusCode).toBe(204);
    const second = await exchangeLong(s);
    expect((await refresh(s.context, first.refresh_token)).statusCode).toBe(400);
    expect((await s.status(true)).statusCode).toBe(204);
    expect((await s.status(false)).statusCode).toBe(204);
    expect((await refresh(s.context, second.refresh_token)).statusCode).toBe(400);
    const third = await exchangeLong(s);
    s.manifests.set(origin(appA), declaration(appA, 2));
    await s.instances.register(s.bob.account.id, { origin: origin(appA), appId: appA, appSecret: secret });
    expect((await refresh(s.context, third.refresh_token)).statusCode).toBe(400);
    const fourth = await exchangeLong(s);
    s.context.service.setDisabled("alice", true);
    s.context.service.setDisabled("alice", false);
    expect((await refresh(s.context, fourth.refresh_token)).statusCode).toBe(400);
    const fifth = await exchangeLong(s);
    await s.context.service.resetPassword("alice", "replacement fixture password");
    expect((await refresh(s.context, fifth.refresh_token)).statusCode).toBe(400);
    expect((await s.appSession(fifth.access_token)).statusCode).toBe(401);
  });
});

describe("V1 registered application OAuth and instance service grants", () => {
  it("uses one MID browser login for two distinct registered application consents", async () => {
    const s = await setup();
    const host = "localhost:80";
    const browserOrigin = "http://localhost:80";
    const login = await s.context.app.inject({
      method: "POST", url: "/v1/auth/browser/login",
      headers: { host, origin: browserOrigin }, payload: { username: "alice", password },
    });
    expect(login.statusCode).toBe(200);
    const identity = login.cookies.map(c => c.name + "=" + c.value).join("; ");
    const sessionCsrf = login.cookies.find(c => c.name === "mira_browser_csrf")!.value;
    for (const id of [appA, appB]) {
      const fields = new URLSearchParams({ response_type: "code", client_id: clientId(id),
        redirect_uri: callback(id), state, code_challenge: challenge, code_challenge_method: "S256" });
      const page = await s.context.app.inject({ method: "GET", url: "/v1/oauth/authorize?" + fields,
        headers: { host, cookie: identity } });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('name="decision" value="authorize"');
      expect(page.body).not.toContain('name="password"');
      expect(page.body).toContain("alice");
      expect((await s.catalog()).some(x => x.appId === id)).toBe(false);
      const csrf = page.cookies.find(c => c.name.startsWith("mira_oauth_csrf_"))!;
      const browserSessionId = page.body.match(/name="browser_session_id" value="([^"]+)"/)?.[1];
      expect(browserSessionId).toBeTruthy();
      fields.set("csrf_token", csrf.value);
      fields.set("manifest_revision", "1");
      fields.set("decision", "authorize");
      fields.set("browser_session_id", browserSessionId!);
      const response = await s.context.app.inject({ method: "POST", url: "/v1/oauth/authorize",
        headers: { host, cookie: identity + "; " + csrf.name + "=" + csrf.value,
          "content-type": "application/x-www-form-urlencoded" }, payload: fields.toString() });
      expect(response.statusCode).toBe(303);
      const code = new URL(String(response.headers.location)).searchParams.get("code")!;
      const exchange = await s.exchange(code, id);
      expect(exchange.statusCode).toBe(200);
      expect(applicationOAuthTokenResponseSchema.parse(exchange.json())).toMatchObject({ subject: s.alice.account.id, appId: id });
    }
    const logout = await s.context.app.inject({ method: "POST", url: "/v1/auth/browser/logout",
      headers: { host, origin: browserOrigin, cookie: identity, "x-mira-csrf": sessionCsrf } });
    expect(logout.statusCode).toBe(204);
    const fields = new URLSearchParams({ response_type: "code", client_id: clientId(appA),
      redirect_uri: callback(appA), state, code_challenge: challenge, code_challenge_method: "S256" });
    const page = await s.context.app.inject({ method: "GET", url: "/v1/oauth/authorize?" + fields, headers: { cookie: identity } });
    expect(page.body).toContain('name="password"');
    // Browser sign-out does not revoke previously granted application services.
    expect((await s.catalog()).map(x => x.appId).sort()).toEqual([appA, appB].sort());
  });

  it("uses real browser authorization and atomic exchange without native session or device creation", async () => {
    const s = await setup();
    expect(await s.catalog()).toEqual([]);
    const nativeSessions = s.count("sessions"), nativeDevices = s.count("devices");
    const code = await s.authorize(appA, "alice", true);
    expect(await s.catalog()).toEqual([]);
    for (const response of [
      await s.exchange(code, appB),
      await s.exchange(code, appA, { code_verifier: "x".repeat(43) }),
      await s.exchange(code, appA, { redirect_uri: callback(appB) }),
      await s.exchange(code, appA, { client_secret: secret }),
      await s.exchange(code, appA, { installation_id: "01890f6e-4f3c-4cc8-9dbc-55116c2f", platform: "web" }),
      await s.exchange(code, appA, { client_id: MIRA_MOBILE_OAUTH_CLIENT_ID, redirect_uri: MIRA_MOBILE_OAUTH_REDIRECT_URI,
        installation_id: "01890f6e-4f3c-4cc8-9dbc-55116c2f", platform: "mobile" }),
    ]) expect(response.statusCode).toBe(400);
    expect(await s.catalog()).toEqual([]);
    const result = await s.exchange(code);
    expect(result.statusCode).toBe(200);
    const issued = applicationOAuthTokenResponseSchema.parse(result.json());
    expect(issued).toMatchObject({ subject: s.alice.account.id, appId: appA, audience: clientId(appA) });
    expect(issued).not.toHaveProperty("sessionToken");
    expect(s.count("sessions")).toBe(nativeSessions);
    expect(s.count("devices")).toBe(nativeDevices);
    expect(s.count("application_oauth_sessions")).toBe(1);
    expect((await s.appSession(issued.access_token)).json()).toMatchObject({ appId: appA, subject: s.alice.account.id });
    for (const url of ["/v1/auth/session", "/v1/devices", "/v1/account/applications", "/v1/application-services"]) {
      expect((await s.context.app.inject({ method: "GET", url, headers: bearer(issued.access_token) })).statusCode).toBe(401);
    }
    expect((await s.credential(appA, 1, issued.access_token)).statusCode).toBe(401);
    expect(await s.catalog(s.bob.sessionToken)).toEqual([]);
    expect((await s.catalog()).map(x => [x.appId, x.serviceId, x.appName, x.name])).toEqual([[appA, "mail", "Fixture <Mail>", "Mail"]]);
    expect((await s.credential(appB)).statusCode).toBe(404);
    const ticket = applicationServiceCredentialSchema.parse((await s.credential()).json());
    expect(verifyApplicationServiceCredential(ticket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER, expectedApplication: { appId: appA, serviceId: "mail", resource: resource(appA) },
      publicKeys: trustedServiceCredentialKeys(s.context),
    }).claims.sub).toBe(s.alice.account.id);
    expect((await s.exchange(code)).statusCode).toBe(400);
    expect((await s.exchange(await s.authorize(appB), appB)).statusCode).toBe(200);
    expect((await s.catalog()).map(x => x.appId)).toEqual([appA, appB]);
  });

  it("declares and serves a non-MCP agent service through the same registration, catalog and credential contract", async () => {
    const s = await setup();
    const registered = s.instances.get(s.bob.account.id, appAgent);
    expect(registered.manifest.services).toEqual([
      expect.objectContaining({
        serviceId: agentServiceId,
        type: "agent",
        protocol: { name: "agent-chat", version: "1", endpoint: agentResource(appAgent) },
      }),
    ]);
    expect(await s.catalog()).toEqual([]);

    expect((await s.exchange(await s.authorize(appAgent), appAgent)).statusCode).toBe(200);
    const entries = await s.catalog();
    const entry = entries.find((service) => service.appId === appAgent);
    expect(entry).toMatchObject({
      appId: appAgent,
      projectId: "fixture-agent",
      appName: "Fixture Agent",
      serviceId: agentServiceId,
      name: "Cloud Pi",
      type: "agent",
      protocol: { name: "agent-chat", version: "1", endpoint: agentResource(appAgent) },
      resource: agentResource(appAgent),
      scopes: ["chat.read"],
      revision: 1,
      manifestRevision: 1,
    });
    // The server must not coerce or relabel a non-MCP declaration as an MCP
    // service. A terminal's MCP discovery selection therefore cannot match it.
    expect(entry?.type).not.toBe("mcp");
    expect(entry?.protocol.name).not.toBe("mcp");
    expect(entries.filter((service) => service.type === "mcp" && service.protocol.name === "mcp"))
      .toEqual([]);

    const ticket = applicationServiceCredentialSchema.parse((await s.agentCredential()).json());
    expect(ticket).toMatchObject({
      appId: appAgent,
      serviceId: agentServiceId,
      resource: agentResource(appAgent),
      revision: 1,
      scopes: ["chat.read"],
    });
    expect(verifyApplicationServiceCredential(ticket.token, {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      expectedApplication: { appId: appAgent, serviceId: agentServiceId, resource: agentResource(appAgent) },
      publicKeys: trustedServiceCredentialKeys(s.context),
    }).claims).toMatchObject({
      sub: s.alice.account.id,
      aud: agentResource(appAgent),
      app_id: appAgent,
      service_id: agentServiceId,
      resource: agentResource(appAgent),
      scope: ["chat.read"],
    });

    // The negative matrix is unchanged for a non-MCP service.
    expect((await s.agentCredential(appAgent, 1, s.alice.sessionToken, origin(appAgent) + "/other"))
      .statusCode).toBe(404);
    expect((await s.agentCredential(appAgent, 2)).statusCode).toBe(409);
    expect((await s.agentCredential(appAgent, 1, s.bob.sessionToken)).statusCode).toBe(404);

    expect((await s.context.app.inject({
      method: "POST", url: "/v1/application-services/" + appAgent + "/" + agentServiceId + "/revoke",
      headers: bearer(s.alice.sessionToken),
      payload: { resource: agentResource(appAgent), expectedRevision: 1 },
    })).statusCode).toBe(200);
    expect((await s.catalog()).some((service) => service.appId === appAgent)).toBe(false);
    expect((await s.agentCredential(appAgent, 1)).statusCode).toBe(404);

    // A new declaration invalidates the old grant exactly as for MCP services.
    expect((await s.exchange(await s.authorize(appAgent), appAgent)).statusCode).toBe(200);
    s.manifests.set(origin(appAgent), agentDeclaration(appAgent, 2, ["chat.read", "chat.write"]));
    await s.instances.register(s.bob.account.id, { origin: origin(appAgent), appId: appAgent, appSecret: secret });
    expect((await s.catalog()).some((service) => service.appId === appAgent)).toBe(false);
    const stale = await s.agentCredential(appAgent, 3);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: "APPLICATION_SERVICE_DECLARATION_CHANGED" } });

    expect((await s.exchange(await s.authorize(appAgent), appAgent)).statusCode).toBe(200);
    expect((await s.catalog()).find((service) => service.appId === appAgent)).toMatchObject({
      type: "agent",
      revision: 4,
      manifestRevision: 2,
      scopes: ["chat.read", "chat.write"],
    });
    expect((await s.agentCredential(appAgent, 4)).statusCode).toBe(200);
  });

  it("projects per-instance icons and refreshes them without changing authorization", async () => {
    const s = await setup();
    const refresh = async (id: string, manifest: ReturnType<typeof declaration>) => {
      s.manifests.set(origin(id), manifest);
      return s.instances.register(s.bob.account.id, { origin: origin(id), appId: id, appSecret: secret });
    };
    const baseA = declaration(appA, 2);
    const mail = baseA.services[0]!;
    baseA.services.push({ ...mail, serviceId: "archive", name: "Archive" });
    const iconA = origin(appA) + "/icon.png";
    const iconB = origin(appB) + "/icon.png";
    const brandedA = { ...baseA, iconUrl: iconA };
    await refresh(appA, brandedA);
    await refresh(appB, { ...declaration(appB), iconUrl: iconB });
    const session = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize())).json());
    expect((await s.exchange(await s.authorize(appB), appB)).statusCode).toBe(200);
    const before = await s.catalog();
    expect(before.map(x => [x.appId, x.serviceId, x.appIconUrl])).toEqual([
      [appA, "archive", iconA], [appA, "mail", iconA], [appB, "mail", iconB],
    ]);
    expect(await s.catalog(s.bob.sessionToken)).toEqual([]);
    const iconV2 = origin(appA) + "/icon-v2.png";
    const updated = { ...brandedA, iconUrl: iconV2 };
    s.manifests.set(origin(appA), updated);
    await expect(s.instances.register(s.alice.account.id, { origin: origin(appA), appId: appA, appSecret: secret }))
      .rejects.toMatchObject({ code: "APPLICATION_ALREADY_OWNED" });
    expect(await s.catalog()).toEqual(before);
    await refresh(appA, updated);
    expect(await s.catalog()).toEqual(before.map(x => x.appId === appA ? { ...x, appIconUrl: iconV2 } : x));
    expect((await s.credential(appA, 1)).statusCode).toBe(200);
    expect((await s.appSession(session.access_token)).statusCode).toBe(200);

    // Changing a security field at the same revision is still forbidden, even with an icon update.
    await expect(refresh(appA, { ...updated, services: [{ ...mail, scopes: ["mail.read", "mail.write"] }] }))
      .rejects.toMatchObject({ code: "APPLICATION_MANIFEST_REVISION_REQUIRED" });
    await expect(refresh(appA, { ...updated, iconUrl: origin(appB) + "/foreign.png" }))
      .rejects.toMatchObject({ code: "APPLICATION_METADATA_ORIGIN_MISMATCH_ICON" });
    await refresh(appA, baseA);
    expect((await s.catalog()).filter(x => x.appId === appA).every(x => !("appIconUrl" in x))).toBe(true);
    expect((await s.credential()).statusCode).toBe(200);

    // A brand refresh cannot resurrect a revoked grant.
    expect((await s.context.app.inject({ method: "POST", url: "/v1/application-services/" + appA + "/mail/revoke",
      headers: bearer(s.alice.sessionToken), payload: { resource: resource(appA), expectedRevision: 1 } })).statusCode).toBe(200);
    await refresh(appA, updated);
    expect((await s.catalog()).some(x => x.appId === appA && x.serviceId === "mail")).toBe(false);
    expect((await s.credential()).statusCode).toBe(404);
    // Nor can it restore grants or sessions invalidated by a security revision.
    await refresh(appA, { ...updated, manifestRevision: 3, services: [{ ...mail, scopes: ["mail.read", "mail.write"] }] });
    await refresh(appA, { ...updated, manifestRevision: 4 });
    await refresh(appA, { ...updated, manifestRevision: 4, iconUrl: iconA });
    expect((await s.catalog()).map(x => x.appId)).toEqual([appB]);
    expect((await s.appSession(session.access_token)).statusCode).toBe(401);
    expect((await s.credential()).statusCode).toBe(404);
  });

  it("keeps logout separate from authorization; app revoke invalidates sessions and pending codes", async () => {
    const s = await setup();
    const first = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize())).json());
    expect((await s.context.app.inject({ method: "POST", url: "/v1/oauth/application-session/logout", headers: bearer(first.access_token) })).statusCode).toBe(204);
    expect((await s.appSession(first.access_token)).statusCode).toBe(401);
    expect(await s.catalog()).toHaveLength(1);
    const second = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize())).json());
    const pending = await s.authorize();
    expect((await s.context.app.inject({ method: "POST", url: "/v1/account/application-authorizations/" + appA + "/revoke", headers: bearer(s.alice.sessionToken) })).statusCode).toBe(204);
    expect((await s.appSession(second.access_token)).statusCode).toBe(401);
    expect((await s.exchange(pending)).statusCode).toBe(400);
    expect(await s.catalog()).toEqual([]);
    expect((await s.credential()).statusCode).toBe(404);
    expect((await s.exchange(await s.authorize())).statusCode).toBe(200);
    expect((await s.catalog())[0]?.revision).toBe(3);
  });

  it("owner disable invalidates all prior sessions, codes and grants; enabling never restores them", async () => {
    const s = await setup();
    const first = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize())).json());
    const pending = await s.authorize();
    expect((await s.status(true, s.alice.sessionToken)).statusCode).toBe(400);
    expect((await s.status(true)).statusCode).toBe(204);
    expect((await s.appSession(first.access_token)).statusCode).toBe(401);
    expect(await s.catalog()).toEqual([]);
    expect((await s.credential()).statusCode).toBe(404);
    expect((await s.exchange(pending)).statusCode).toBe(400);
    expect((await s.status(false)).statusCode).toBe(204);
    expect((await s.exchange(pending)).statusCode).toBe(400);
    expect(await s.catalog()).toEqual([]);
    expect((await s.exchange(await s.authorize())).statusCode).toBe(200);
  });

  it("a service-specific revoke also invalidates pre-revoke OAuth codes", async () => {
    const s = await setup();
    await s.exchange(await s.authorize());
    const pending = await s.authorize();
    expect((await s.context.app.inject({ method: "POST", url: "/v1/application-services/" + appA + "/mail/revoke",
      headers: bearer(s.alice.sessionToken), payload: { resource: resource(appA), expectedRevision: 1 } })).statusCode).toBe(200);
    expect((await s.exchange(pending)).statusCode).toBe(400);
    expect(await s.catalog()).toEqual([]);
    expect((await s.exchange(await s.authorize())).statusCode).toBe(200);
  });

  it("manifest change invalidates pending grants and sessions even if an earlier declaration returns", async () => {
    const s = await setup();
    const first = applicationOAuthTokenResponseSchema.parse((await s.exchange(await s.authorize())).json());
    const pending = await s.authorize();
    for (const revision of [2, 3]) {
      s.manifests.set(origin(appA), declaration(appA, revision, revision === 2 ? ["mail.read", "mail.write"] : ["mail.read"]));
      await s.instances.register(s.bob.account.id, { origin: origin(appA), appId: appA, appSecret: secret });
    }
    expect(await s.catalog()).toEqual([]);
    expect((await s.exchange(pending)).statusCode).toBe(400);
    expect((await s.appSession(first.access_token)).statusCode).toBe(401);
    expect((await s.exchange(await s.authorize())).statusCode).toBe(200);
    expect((await s.catalog())[0]).toMatchObject({ manifestRevision: 3, revision: 2, scopes: ["mail.read"] });
  });

  it("rolls back code consumption, grant and session on a failed write", async () => {
    const s = await setup();
    const code = await s.authorize();
    s.context.db.exec("CREATE TRIGGER fail_app_session BEFORE INSERT ON application_oauth_sessions BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;");
    expect((await s.exchange(code)).statusCode).toBe(500);
    expect(s.count("application_oauth_sessions")).toBe(0);
    expect(s.count("application_service_grants")).toBe(0);
    s.context.db.exec("DROP TRIGGER fail_app_session");
    expect((await s.exchange(code)).statusCode).toBe(200);
    expect((await s.exchange(code)).statusCode).toBe(400);
  });

  it("rejects V0 trusted application OAuth even when the old enrollment exists", async () => {
    const s = await setup();
    s.context.db.prepare(
      "INSERT INTO oauth_cloud_applications(client_id,project_id,display_name,redirect_uri,endpoint_origins_json) VALUES(?,?,?,?,?)",
    ).run("legacy-web","legacy","Legacy","https://legacy.example/callback",'["https://legacy.example"]');
    const query = new URLSearchParams({ response_type: "code", client_id: "legacy-web",
      redirect_uri: "https://legacy.example/callback", state, code_challenge: challenge, code_challenge_method: "S256" });
    expect((await s.context.app.inject({ method: "GET", url: "/v1/oauth/authorize?" + query })).statusCode).toBe(400);
    expect(await s.catalog()).toEqual([]);
  });
});

describe("V1 application browser authorization cookie isolation", () => {
  it("completes the first application login after repeated page loads and another application flow", async () => {
    const s = await setup();
    const fieldsFor = (id: string) => new URLSearchParams({
      response_type: "code", client_id: clientId(id), redirect_uri: callback(id),
      state, code_challenge: challenge, code_challenge_method: "S256",
    });
    const requests = [appA, appA, appB].map(fieldsFor);
    const pages = await Promise.all(requests.map(fields => s.context.app.inject({
      method: "GET", url: "/v1/oauth/authorize?" + fields, headers: { accept: "text/html" },
    })));
    expect(pages.every(page => page.statusCode === 200)).toBe(true);
    const cookies = pages.map(page => String(page.headers["set-cookie"]).split(";")[0]!);
    expect(new Set(cookies.map(cookie => cookie.split("=")[0])).size).toBe(3);
    for (const index of [0, 2]) {
      const fields = requests[index]!;
      fields.set("csrf_token", cookies[index]!.split("=")[1]!);
      fields.set("username", "alice");
      fields.set("password", password);
      fields.set("manifest_revision", "1");
      const response = await s.context.app.inject({
        method: "POST", url: "/v1/oauth/authorize", headers: {
          accept: "text/html", "content-type": "application/x-www-form-urlencoded",
          cookie: cookies.slice(index).join("; "),
        }, payload: fields.toString(),
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("授权成功");
      const href = response.body.match(/id="return-app" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
      const returned = new URL(href!);
      expect(returned.searchParams.get("state")).toBe(state);
      const id = index === 0 ? appA : appB;
      expect(returned.origin + returned.pathname).toBe(callback(id));
      const exchanged = await s.exchange(returned.searchParams.get("code")!, id);
      expect(exchanged.statusCode).toBe(200);
      expect(applicationOAuthTokenResponseSchema.parse(exchanged.json()).appId).toBe(id);
    }
  });
});
