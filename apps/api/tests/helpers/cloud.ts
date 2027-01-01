import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import {
  applicationManifestSchema, cloudCatalogSchema, cloudTokenResponseSchema,
  type ApplicationManifest,
} from "@uichat-mira/cloud-auth-contracts";
import { ApplicationInstanceService } from "../../src/application-instances/service.js";
import { CloudPolicy, sha256 } from "../../src/cloud-terminal/policy.js";
import { computePkceS256Challenge } from "../../src/oauth/pkce.js";
import { createFirstPartySession, createTestOAuthContext } from "./oauth.js";
import { createTestServiceCredentialKeyMaterial } from "./service-credential.js";

const password = "local fixture sign in only";
const key = randomBytes(32).toString("base64url");
const verifier = randomBytes(32).toString("base64url");
export const client = {
  clientId: "mira-cloud:fixture", deploymentId: "test-one", displayName: "Fixture Cloud",
  redirectUri: "https://cloud.example/oauth/callback", keySha256: sha256(key),
};
export const deployment = { "x-mira-cloud-key": key, "x-mira-cloud-client": client.clientId };
export const bearer = (token: string) => ({ authorization: "Bearer " + token });
export const headers = (token: string) => ({ ...deployment, ...bearer(token) });

function manifest(id: string, restricted = false) {
  const origin = "https://" + id + ".example";
  return applicationManifestSchema.parse({
    schemaVersion: "1", appId: "app-fixture-" + id, projectId: "fixture-" + id,
    name: id, homeUrl: origin, manifestRevision: 1,
    oauth: { clientId: origin + "/client", redirectUris: [origin + "/callback"] },
    registrationVerification: { endpoint: origin + "/verify" },
    services: [{ serviceId: id, name: id, type: "mcp", resource: origin + "/mcp",
      protocol: { name: "mcp", version: "2026-07-28", endpoint: origin + "/mcp" },
      ...(restricted ? { targets: ["desktop", "mobile"] } : {}), scopes: [id + ".read"] }],
  });
}
export const fixtures = [manifest("mail"), manifest("news"), manifest("device", true)];

export async function setupCloud(path: string, options: {
  policy?: CloudPolicy; now?: () => Date; manifests?: ApplicationManifest[]; noSigner?: boolean;
} = {}) {
  const cloudPolicy = options.policy ?? new CloudPolicy({ clients: [client] });
  const ctx = createTestOAuthContext(path, {
    serviceCredentialKeyMaterial: options.noSigner ? null : createTestServiceCredentialKeyMaterial(),
    cloudPolicy, ...(options.now ? { now: options.now } : {}),
  });
  const { db, app } = ctx;
  const account = async (username: string) => {
    await ctx.service.provisionAccount(username, password);
    return createFirstPartySession(ctx, { username, password, platform: username === "alice" ? "desktop" : "mobile" });
  };
  const alice = await account("alice");
  const bob = await account("bob");
  const manifests = options.manifests ?? fixtures;
  for (const item of manifests) {
    const instances = new ApplicationInstanceService(db, {
      get: async () => ({ status: 200, body: item }),
      post: async () => ({ status: 200, body: { ok: true, appId: item.appId } }),
    });
    await instances.register(bob.account.id, {
      origin: new URL(item.homeUrl).origin, appId: item.appId, appSecret: randomBytes(32).toString("hex"),
    });
  }

  async function form(offline = false, application?: ApplicationManifest, sso?: string) {
    const fields = new URLSearchParams({ response_type: "code",
      client_id: application?.oauth.clientId ?? client.clientId,
      redirect_uri: application?.oauth.redirectUris[0] ?? client.redirectUri,
      state: randomBytes(24).toString("base64url"),
      code_challenge: computePkceS256Challenge(verifier), code_challenge_method: "S256" });
    if (offline) fields.set("scope", "offline_access");
    const page = await app.inject({ method: "GET", url: "/v1/oauth/authorize?" + fields,
      headers: sso ? { cookie: sso } : {} });
    expect(page.statusCode).toBe(200);
    if (!application) expect(page.body).toContain(offline ? "确认离线托管" : "仅用于本次交互");
    for (const match of page.body.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)) {
      fields.set(match[1]!, match[2]!.replaceAll("&amp;", "&"));
    }
    const cookie = page.cookies.map(c => c.name + "=" + c.value).join("; ");
    const submit = (username = "alice") => {
      if (!sso) { fields.set("username", username); fields.set("password", password); }
      return app.inject({ method: "POST", url: "/v1/oauth/authorize", payload: fields.toString(),
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" } });
    };
    return { fields, submit };
  }
  async function grant(username = "alice", offline = true, application?: ApplicationManifest, sso?: string) {
    const { fields, submit } = await form(offline, application, sso);
    const result = await submit(username);
    expect(result.statusCode).toBe(303);
    const callback = new URL(result.headers.location!);
    expect(callback.searchParams.get("state")).toBe(fields.get("state"));
    const body = { grant_type: "authorization_code", code_verifier: verifier,
      code: callback.searchParams.get("code")!, client_id: fields.get("client_id")!,
      redirect_uri: fields.get("redirect_uri")! };
    return { body, sso: result.cookies.filter(c => c.value).map(c => c.name + "=" + c.value).join("; ") };
  }
  const exchange = (payload: Record<string, string>, auth: Record<string, string> = deployment) =>
    app.inject({ method: "POST", url: "/v1/oauth/token", headers: auth, payload });
  const login = async (username = "alice", offline = true) => {
    const response = await exchange((await grant(username, offline)).body);
    expect(response.statusCode).toBe(200);
    return cloudTokenResponseSchema.parse(response.json());
  };
  async function authorize(username: string, item: ApplicationManifest) {
    const response = await exchange((await grant(username, true, item)).body, {});
    expect(response.statusCode).toBe(200);
    return response.json();
  }
  const get = (token: string, url = "/v1/cloud-terminal/session") =>
    app.inject({ method: "GET", url, headers: headers(token) });
  const catalog = async (token: string) => {
    const response = await get(token, "/v1/cloud-terminal/services");
    expect(response.statusCode).toBe(200);
    return cloudCatalogSchema.parse(response.json());
  };
  const ticket = (token: string, item: Awaited<ReturnType<typeof catalog>>["compatibility"][number],
    extra: Record<string, unknown> = {}) => app.inject({ method: "POST", headers: headers(token),
      url: "/v1/cloud-terminal/services/" + encodeURIComponent(item.appId) + "/" + item.serviceId + "/credential",
      payload: { resource: item.resource, expectedRevision: item.revision,
        expectedCompatibilityRevision: item.compatibilityRevision, ...extra } });
  const refresh = (token: string, id = client.clientId) => exchange({
    client_id: id, grant_type: "refresh_token", refresh_token: token,
  });
  return { ...ctx, alice, bob, grant, form, login, authorize, exchange, refresh, get, catalog, ticket };
}
