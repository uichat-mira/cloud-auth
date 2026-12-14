import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MIRA_DESKTOP_OAUTH_CLIENT_ID,
  MIRA_DESKTOP_OAUTH_REDIRECT_URI,
  MIRA_MOBILE_OAUTH_CLIENT_ID,
  MIRA_MOBILE_OAUTH_REDIRECT_URI,
  WHO_YOU_WEB_OAUTH_CLIENT_ID,
  WHO_YOU_WEB_OAUTH_REDIRECT_URI,
  oauthApiErrorEnvelopeSchema,
  oauthAuthorizationCallbackErrorSchema,
  oauthAuthorizationCodeSchema,
} from "@uichat-mira/cloud-auth-contracts";
import { parseAuthorizationCode } from "../../src/oauth/authorization-code.js";
import { createTestOAuthContext } from "../helpers/oauth.js";

const cleanup: string[] = [];
const password = "correct horse battery staple";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const state = "state-0123456789-abcdef";

afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

function context() {
  const dir = mkdtempSync(join(tmpdir(), "mira-oauth-contract-"));
  cleanup.push(dir);
  return createTestOAuthContext(join(dir, "auth.sqlite"));
}

function authorizeUrl(overrides: Record<string, string | null> = {}): string {
  const parameters: Record<string, string> = {
    response_type: "code",
    client_id: MIRA_DESKTOP_OAUTH_CLIENT_ID,
    redirect_uri: MIRA_DESKTOP_OAUTH_REDIRECT_URI,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete parameters[key];
    else parameters[key] = value;
  }
  return "/v1/oauth/authorize?" + new URLSearchParams(parameters).toString();
}

function locationOf(response: { headers: Record<string, unknown> }): URL | null {
  const location = response.headers.location;
  return typeof location === "string" ? new URL(location) : null;
}

async function browserAuthorize(
  testContext: ReturnType<typeof createTestOAuthContext>,
  url = authorizeUrl(),
  username = "alice",
  pass = password,
  formOverrides: Record<string, string> = {},
  html = false,
) {
  const page = await testContext.app.inject({ method: "GET", url });
  expect(page.statusCode).toBe(200);
  expect(page.headers["content-type"]).toContain("text/html");
  expect(page.body).not.toContain("Bearer");
  const cookieHeader = page.headers["set-cookie"];
  expect(typeof cookieHeader).toBe("string");
  const csrfCookie = String(cookieHeader).split(";")[0]!;
  const csrf = csrfCookie.split("=")[1]!;
  const fields = new URLSearchParams(url.split("?")[1]);
  fields.set("csrf_token", csrf);
  fields.set("username", username);
  fields.set("password", pass);
  for (const [key, value] of Object.entries(formOverrides)) fields.set(key, value);
  const response = await testContext.app.inject({
    method: "POST",
    url: "/v1/oauth/authorize",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: csrfCookie,
      ...(html ? { accept: "text/html" } : {}),
    },
    payload: fields.toString(),
  });
  return { page, response, csrfCookie, csrf };
}

describe("OAuth authorization/callback HTTP contract", () => {
  it("returns a browser form without a Bearer and only issues after password + CSRF submit", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);

    const initial = await testContext.app.inject({ method: "GET", url: authorizeUrl() });
    expect(initial.statusCode).toBe(200);
    expect(locationOf(initial)).toBeNull();
    expect(initial.body).toContain('method="post"');
    expect(initial.body).toContain('<html lang="zh-CN">');
    expect(initial.body).toContain("登录并授权");
    expect(initial.body).toContain("授权 Mira Desktop");
    expect(initial.body).toContain('name="username"');
    expect(initial.body).toContain('name="password"');
    expect(initial.body).toContain('name="csrf_token"');
    expect(initial.body).toContain("focus-visible");
    expect(initial.body).not.toContain("#31359d");
    expect(initial.body).not.toContain("<script");
    expect(initial.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(initial.body).not.toContain(password);
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get())
      .toMatchObject({ count: 0 });

    const { response } = await browserAuthorize(testContext);
    expect(response.statusCode).toBe(303);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    const location = locationOf(response);
    expect(location?.protocol).toBe("mira-desktop:");
    expect(location?.host).toBe("oauth");
    expect(location?.pathname).toBe("/callback");
    expect(location?.searchParams.get("state")).toBe(state);
    const code = location?.searchParams.get("code") ?? "";
    expect(oauthAuthorizationCodeSchema.parse(code)).toBe(code);
    expect(response.body).not.toContain(password);
    expect(response.body).not.toContain(code);

    const parsed = parseAuthorizationCode(code);
    expect(parsed).not.toBeNull();
    const record = testContext.oauthRepository.findAuthorizationCode(parsed!.id);
    expect(record).toMatchObject({
      clientId: MIRA_DESKTOP_OAUTH_CLIENT_ID,
      redirectUri: MIRA_DESKTOP_OAUTH_REDIRECT_URI,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      consumedAt: null,
      consumedBySessionId: null,
      consumeReason: null,
    });
    expect(record?.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record?.secretHash).not.toBe(code);
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM sessions").get())
      .toMatchObject({ count: 0 });

    await testContext.app.close();
    testContext.db.close();
  });

  it("issues only to the fixed Mobile callback", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);
    const { page, response } = await browserAuthorize(testContext, authorizeUrl({
      client_id: MIRA_MOBILE_OAUTH_CLIENT_ID,
      redirect_uri: MIRA_MOBILE_OAUTH_REDIRECT_URI,
    }));
    expect(page.body).toContain("授权 Mira Mobile");
    expect(page.body).toContain('method="post"');
    expect(response.statusCode).toBe(303);
    const location = locationOf(response);
    expect(location?.protocol).toBe("mira-mobile:");
    expect(location?.searchParams.get("state")).toBe(state);
    expect(oauthAuthorizationCodeSchema.safeParse(location?.searchParams.get("code")).success).toBe(true);
    await testContext.app.close();
    testContext.db.close();
  });

  it("labels native clients exactly and rejects the retired Who You Web callback", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);
    const clients = [
      {
        clientId: MIRA_DESKTOP_OAUTH_CLIENT_ID,
        redirectUri: MIRA_DESKTOP_OAUTH_REDIRECT_URI,
        label: "Mira Desktop",
      },
      {
        clientId: MIRA_MOBILE_OAUTH_CLIENT_ID,
        redirectUri: MIRA_MOBILE_OAUTH_REDIRECT_URI,
        label: "Mira Mobile",
      },
    ] as const;

    for (const client of clients) {
      const url = authorizeUrl({
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
      });
      const page = await testContext.app.inject({ method: "GET", url });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain("<title>授权 " + client.label + " — Mira ID</title>");
      expect(page.body).toContain("使用 Mira ID 连接 <strong>" + client.label + "</strong>。");
      expect(page.body).toContain('<button type="submit">授权 ' + client.label + "</button>");
      expect(page.body).toContain("最终登录状态以应用完成会话兑换为准");
    }

    const response = await testContext.app.inject({ method: "GET", url: authorizeUrl({
      client_id: WHO_YOU_WEB_OAUTH_CLIENT_ID,
      redirect_uri: WHO_YOU_WEB_OAUTH_REDIRECT_URI,
    }) });
    expect(response.statusCode).toBe(400);
    expect(response.headers.location).toBeUndefined();
    await testContext.app.close();
    testContext.db.close();
  });

  it("cannot issue through a Cloud Session Bearer, missing CSRF or forged cookies", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);
    const token = (await testContext.service.login("alice", password, "127.0.0.1")).sessionToken;
    const page = await testContext.app.inject({
      method: "GET",
      url: authorizeUrl(),
      headers: { authorization: "Bearer " + token },
    });
    expect(page.statusCode).toBe(200);
    expect(locationOf(page)).toBeNull();
    const fields = new URLSearchParams(authorizeUrl().split("?")[1]);
    fields.set("username", "alice");
    fields.set("password", password);
    const headers = { "content-type": "application/x-www-form-urlencoded" };

    const noCsrf = await testContext.app.inject({
      method: "POST", url: "/v1/oauth/authorize", headers, payload: fields.toString(),
    });
    expect(noCsrf.statusCode).toBe(403);
    fields.set("csrf_token", "A".repeat(43));
    const forged = await testContext.app.inject({
      method: "POST", url: "/v1/oauth/authorize",
      headers: { ...headers, cookie: "mira_oauth_csrf=" + "B".repeat(43) },
      payload: fields.toString(),
    });
    expect(forged.statusCode).toBe(403);
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get())
      .toMatchObject({ count: 0 });
    await testContext.app.close();
    testContext.db.close();
  });

  it("denies wrong credentials and accounts disabled or denied after the form GET", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);
    const wrong = await browserAuthorize(testContext, authorizeUrl(), "alice", "wrong-password");
    expect(wrong.response.statusCode).toBe(401);
    expect(wrong.response.body).toContain("Invalid account or password");
    expect(wrong.response.body).not.toContain("wrong-password");

    const page = await testContext.app.inject({ method: "GET", url: authorizeUrl() });
    const cookie = String(page.headers["set-cookie"]).split(";")[0]!;
    const fields = new URLSearchParams(authorizeUrl().split("?")[1]);
    fields.set("csrf_token", cookie.split("=")[1]!);
    fields.set("username", "alice");
    fields.set("password", password);
    testContext.service.setDisabled("alice", true);
    const disabled = await testContext.app.inject({
      method: "POST", url: "/v1/oauth/authorize",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      payload: fields.toString(),
    });
    expect(disabled.statusCode).toBe(401);
    testContext.service.setDisabled("alice", false);
    testContext.service.setAllowed("alice", false);
    const denied = await testContext.app.inject({
      method: "POST", url: "/v1/oauth/authorize",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      payload: fields.toString(),
    });
    expect(denied.statusCode).toBe(401);
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get())
      .toMatchObject({ count: 0 });
    await testContext.app.close();
    testContext.db.close();
  });

  it("rejects forged POST clients, changed callback, duplicate fields and unknown fields", async () => {
    const testContext = context();
    await testContext.service.provisionAccount("alice", password);
    for (const overrides of [
      { redirect_uri: "https://evil.example/x" },
      { client_id: "third-party" },
      { code_challenge_method: "plain" },
      { code_challenge: "invalid" },
    ]) {
      const { response } = await browserAuthorize(testContext, authorizeUrl(), "alice", password, overrides);
      expect(response.statusCode).toBe(400);
      expect(locationOf(response)).toBeNull();
    }

    const page = await testContext.app.inject({ method: "GET", url: authorizeUrl() });
    const cookie = String(page.headers["set-cookie"]).split(";")[0]!;
    const fields = new URLSearchParams(authorizeUrl().split("?")[1]);
    fields.set("csrf_token", cookie.split("=")[1]!);
    fields.set("username", "alice");
    fields.set("password", password);
    const headers = { "content-type": "application/x-www-form-urlencoded", cookie };
    for (const extra of ["&client_id=mira-desktop", "&consent=true"]) {
      const duplicate = await testContext.app.inject({
        method: "POST", url: "/v1/oauth/authorize", headers,
        payload: fields.toString() + extra,
      });
      expect(duplicate.statusCode).toBe(400);
    }
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get())
      .toMatchObject({ count: 0 });
    await testContext.app.close();
    testContext.db.close();
  });

  it("rejects unregistered GET clients/callbacks and duplicate query keys before any redirect", async () => {
    const testContext = context();
    for (const url of [
      authorizeUrl({ client_id: null }),
      authorizeUrl({ redirect_uri: null }),
      authorizeUrl({ client_id: "third-party" }),
      authorizeUrl({ redirect_uri: "https://evil.example/callback" }),
      authorizeUrl({ redirect_uri: "javascript:alert(1)" }),
      authorizeUrl({ client_id: MIRA_DESKTOP_OAUTH_CLIENT_ID, redirect_uri: MIRA_MOBILE_OAUTH_REDIRECT_URI }),
      authorizeUrl() + "&client_id=mira-desktop",
      authorizeUrl() + "&redirect_uri=" + encodeURIComponent(MIRA_DESKTOP_OAUTH_REDIRECT_URI),
    ]) {
      const response = await testContext.app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(400);
      expect(locationOf(response)).toBeNull();
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(oauthApiErrorEnvelopeSchema.safeParse(response.json()).success).toBe(true);
      expect(response.body).not.toContain("evil.example");
    }
    await testContext.app.close();
    testContext.db.close();
  });

  it("returns bounded errors for unsupported and malformed GET parameters", async () => {
    const testContext = context();
    const cases: Array<{ url: string; error: string; state?: string }> = [
      { url: authorizeUrl({ response_type: "token", state: null }), error: "unsupported_response_type" },
      { url: authorizeUrl({ response_type: "id_token" }), error: "unsupported_response_type", state },
      { url: authorizeUrl({ response_type: null }), error: "invalid_request", state },
      { url: authorizeUrl({ code_challenge: null }), error: "invalid_request", state },
      { url: authorizeUrl({ code_challenge: "short" }), error: "invalid_request", state },
      { url: authorizeUrl({ code_challenge: "a".repeat(43) }), error: "invalid_request", state },
      { url: authorizeUrl({ code_challenge_method: "plain" }), error: "invalid_request", state },
      { url: authorizeUrl({ state: null }), error: "invalid_request" },
      { url: authorizeUrl({ state: "short" }), error: "invalid_request" },
      { url: authorizeUrl({ state: state + "&code=injected" }), error: "invalid_request" },
      { url: authorizeUrl({ state: state + "\r\nlocation: https://evil.example" }), error: "invalid_request" },
      { url: authorizeUrl() + "&username=attacker", error: "invalid_request", state },
      { url: authorizeUrl() + "&device_id=attacker-device", error: "invalid_request", state },
      { url: authorizeUrl() + "&account_id=attacker-account", error: "invalid_request", state },
    ];
    for (const testCase of cases) {
      const response = await testContext.app.inject({ method: "GET", url: testCase.url });
      expect(response.statusCode).toBe(302);
      const location = locationOf(response);
      expect(location?.protocol).toBe("mira-desktop:");
      expect(location?.searchParams.get("code")).toBeNull();
      const error = oauthAuthorizationCallbackErrorSchema.parse(location?.searchParams.get("error"));
      expect(error).toBe(testCase.error);
      expect(location?.searchParams.get("state")).toBe(testCase.state ?? null);
      expect(response.body).not.toContain("\r");
      expect(response.body).not.toContain("\n");
    }
    expect(testContext.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get())
      .toMatchObject({ count: 0 });
    await testContext.app.close();
    testContext.db.close();
  });
});

describe("OAuth browser result presentation", () => {
  it.each([
    [MIRA_DESKTOP_OAUTH_CLIENT_ID, MIRA_DESKTOP_OAUTH_REDIRECT_URI],
    [MIRA_MOBILE_OAUTH_CLIENT_ID, MIRA_MOBILE_OAUTH_REDIRECT_URI],
  ])("offers a safe automatic and manual handoff for %s", async (client_id, redirect_uri) => {
    const ctx = context();
    try {
      await ctx.service.provisionAccount("alice", password);
      const url = authorizeUrl({ client_id, redirect_uri });
      const { page, response, csrf } = await browserAuthorize(ctx, url, "alice", password, {}, true);
      expect(page.body).toContain("/brand/mira-id/svg/mira-id-app.svg");
      expect(page.body).toContain("/brand/mira-id/console-tokens.css");
      expect(page.body).toContain("/brand/mira-logo-mark.png");
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
      expect(response.body).toContain("授权成功");
      expect(response.body).toContain("完成会话兑换后才算登录成功");
      expect(response.body).not.toContain(password);
      expect(response.body).not.toContain(csrf);
      const href = response.body.match(/id="return-app" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
      const returned = new URL(href!);
      expect(returned.protocol + "//" + returned.host + returned.pathname).toBe(redirect_uri);
      expect(returned.searchParams.get("state")).toBe(state);
      const code = returned.searchParams.get("code");
      expect(oauthAuthorizationCodeSchema.safeParse(code).success).toBe(true);
      expect(response.body.split(code!).length).toBe(2);
      const nonce = response.body.match(/<script nonce="([^"]+)"/)?.[1];
      expect(nonce).toBeTruthy();
      expect(response.headers["content-security-policy"]).toContain("script-src 'nonce-" + nonce + "'");
      expect(response.body).toContain("window.location.replace(link.href)");
      const script = response.body.match(/<script nonce="[^"]+">([^<]+)<\/script>/)?.[1];
      expect(script).toBeTruthy();
      for (const automaticFirst of [true, false]) {
        const navigations: string[] = [];
        let tick: (() => void) | undefined;
        let click: ((event: { preventDefault(): void }) => void) | undefined;
        const link = { href, protocol: returned.protocol, addEventListener: (_: string, listener: typeof click) => { click = listener; } };
        const window = {
          location: { replace: (url: string) => navigations.push(url) },
          addEventListener: () => undefined,
        };
        new Function("document", "window", "setTimeout", "clearTimeout", script!)(
          { getElementById: () => link }, window,
          (callback: () => void) => { tick = callback; return 1; }, () => undefined,
        );
        let prevented = 0;
        const event = { preventDefault: () => { prevented++; } };
        if (automaticFirst) tick!();
        click!(event);
        tick!(); // even an already queued timer must be harmless
        click!(event);
        // If the native automatic launch did not leave the page, a user gesture may retry once.
        expect(navigations).toEqual(automaticFirst ? [href, href] : [href]);
        expect(prevented).toBe(2);
      }

      const fields = new URLSearchParams(url.split("?")[1]);
      fields.set("csrf_token", csrf);
      fields.set("username", "alice");
      fields.set("password", password);
      const resubmit = await ctx.app.inject({ method: "POST", url: "/v1/oauth/authorize", headers: {
        "content-type": "application/x-www-form-urlencoded", accept: "text/html",
      }, payload: fields.toString() });
      expect(resubmit.statusCode).toBe(403);
      expect(resubmit.body).toContain("连接未完成");
      expect(resubmit.body).not.toContain('id="return-app"');
      expect(ctx.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get()).toMatchObject({ count: 1 });
    } finally {
      await ctx.app.close();
      ctx.db.close();
    }
  });

  it("renders a terminal error without untrusted navigation and returns protocol errors only to a validated callback", async () => {
    const ctx = context();
    try {
      const headers = { accept: "text/html" };
      const unknown = await ctx.app.inject({ method: "GET", url: authorizeUrl({ redirect_uri: "https://evil.example/callback" }), headers });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.body).toContain("连接未完成");
      expect(unknown.body).toContain("OAUTH_UNAUTHORIZED_CLIENT");
      expect(unknown.body).not.toContain("evil.example");
      expect(unknown.body).not.toContain('id="return-app"');
      expect(unknown.body).not.toContain("<script");
      const malformed = await ctx.app.inject({ method: "GET", url: authorizeUrl({ response_type: "token" }), headers });
      expect(malformed.statusCode).toBe(400);
      expect(malformed.body).toContain("unsupported_response_type");
      const href = malformed.body.match(/id="return-app" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
      const callback = new URL(href!);
      expect(callback.protocol + "//" + callback.host + callback.pathname).toBe(MIRA_DESKTOP_OAUTH_REDIRECT_URI);
      expect(callback.searchParams.get("error")).toBe("unsupported_response_type");
      expect(callback.searchParams.get("state")).toBe(state);
      expect(callback.searchParams.get("code")).toBeNull();
    } finally {
      await ctx.app.close();
      ctx.db.close();
    }
  });
});

describe("OAuth form CSRF isolation", () => {
  it("keeps repeated loads and independent native flows valid; expires only the submitted cookie", async () => {
    const ctx = context();
    try {
      await ctx.service.provisionAccount("alice", password);
      const urls = [authorizeUrl(), authorizeUrl(), authorizeUrl({
        client_id: MIRA_MOBILE_OAUTH_CLIENT_ID, redirect_uri: MIRA_MOBILE_OAUTH_REDIRECT_URI,
        state: state + "-mobile",
      })];
      const pages = await Promise.all(urls.map(url => ctx.app.inject({ method: "GET", url })));
      const cookies = pages.map(page => String(page.headers["set-cookie"]).split(";")[0]!);
      const names = cookies.map(cookie => cookie.split("=")[0]!);
      expect(new Set(names).size).toBe(3);
      expect(pages.every(page => page.statusCode === 200)).toBe(true);
      for (const page of pages) {
        expect(page.headers["set-cookie"]).toContain("HttpOnly; SameSite=Lax; Max-Age=300");
      }
      const submit = (index: number, cookie: string, pass = password) => {
        const fields = new URLSearchParams(urls[index]!.split("?")[1]);
        fields.set("csrf_token", cookies[index]!.split("=")[1]!);
        fields.set("username", "alice");
        fields.set("password", pass);
        return ctx.app.inject({ method: "POST", url: "/v1/oauth/authorize",
          headers: { cookie, accept: "text/html", "content-type": "application/x-www-form-urlencoded" },
          payload: fields.toString() });
      };
      const jar = cookies.join("; ");
      const wrong = await submit(0, jar, "wrong-password");
      expect(wrong.statusCode).toBe(401);
      expect(String(wrong.headers["set-cookie"]).split(";")[0]).toBe(cookies[0]);
      for (let index = 0; index < cookies.length; index++) {
        const response = await submit(index, cookies.slice(index).join("; "));
        expect(response.statusCode).toBe(200);
        expect(response.body).toContain("授权成功");
        expect(String(response.headers["set-cookie"]).split(";")[0]).toBe(names[index] + "=");
        expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
      }
      for (const cookie of [cookies[1]!, cookies[0] + "; " + cookies[0], names[0] + "=" + cookies[1]!.split("=")[1]]) {
        const rejected = await submit(0, cookie);
        expect(rejected.statusCode).toBe(403);
        expect(rejected.body).toContain("登录表单的安全校验未通过");
        expect(rejected.body).toContain("OAUTH_INVALID_REQUEST");
        expect(rejected.body).not.toContain('id="return-app"');
        expect(rejected.body).not.toContain(cookies[0]!.split("=")[1]!);
      }
      expect(ctx.db.prepare("SELECT COUNT(*) AS count FROM oauth_authorization_codes").get()).toMatchObject({ count: 3 });
    } finally {
      await ctx.app.close();
      ctx.db.close();
    }
  });
});
