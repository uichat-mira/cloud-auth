import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { createTestAuth } from "../helpers/auth.js";

describe("persistent browser identity", () => {
  it("rejects a browser login verification invalidated by a password reset", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mira-browser-stale-"));
    const context = createTestAuth(join(dir, "auth.sqlite"));
    try {
      const password = randomBytes(24).toString("base64url");
      await context.service.provisionAccount("ResetUser", password);
      const verified = await context.service.authenticate("ResetUser", password, "127.0.0.1");
      await context.service.resetPassword("ResetUser", randomBytes(24).toString("base64url"));
      expect(() => context.service.createBrowserSession(verified)).toThrow();
      expect(context.db.prepare("SELECT COUNT(*) AS n FROM browser_sessions").get()).toMatchObject({ n: 0 });
    } finally {
      context.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exchanges a single-use native handoff code for a browser identity session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mira-browser-handoff-"));
    const context = createTestAuth(join(dir, "auth.sqlite"));
    const app = buildApp({ db: context.db, authService: context.service });
    const username = "HandoffUser";
    const password = randomBytes(24).toString("base64url");
    try {
      await context.service.provisionAccount(username, password);
      const native = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { username: "HandoffUser", password },
      });
      expect(native.statusCode).toBe(200);
      const nativeToken = native.json().sessionToken as string;

      const host = "localhost:80";
      const origin = "http://localhost:80";
      const issue = () => app.inject({
        method: "POST",
        url: "/v1/auth/browser/handoff",
        headers: { authorization: "Bearer " + nativeToken },
      });
      const exchange = (handoff: string, requestOrigin = origin) => app.inject({
        method: "POST",
        url: "/v1/auth/browser/handoff/exchange",
        headers: { host, origin: requestOrigin },
        payload: { code: handoff },
      });
      expect((await app.inject({ method: "POST", url: "/v1/auth/browser/handoff" })).statusCode).toBe(401);
      const issued = await issue();
      expect(issued.statusCode).toBe(200);
      expect(issued.headers["cache-control"]).toBe("no-store");
      const { code, expiresAt } = issued.json() as { code: string; expiresAt: string };
      expect(code).toMatch(/^mbh_v1\./);
      expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
      expect((await exchange(code, "https://other.invalid")).statusCode).toBe(403);

      const exchanged = await exchange(code);
      expect(exchanged.statusCode).toBe(200);
      const portalToken = exchanged.json().sessionToken as string;
      expect(portalToken).not.toBe(nativeToken);
      expect(exchanged.cookies.find((cookie) => cookie.name === "mira_browser_session")?.httpOnly).toBe(true);
      expect(exchanged.cookies.find((cookie) => cookie.name === "mira_browser_csrf")).toBeDefined();
      const sessionCheck = await app.inject({
        method: "GET",
        url: "/v1/auth/session",
        headers: { authorization: "Bearer " + portalToken },
      });
      expect(sessionCheck.statusCode).toBe(200);
      expect((await exchange(code)).statusCode).toBe(401);

      const secondCode = (await issue()).json().code as string;
      context.db.prepare("UPDATE browser_login_handoffs SET expires_at = ?")
        .run(new Date(Date.now() - 1_000).toISOString());
      expect((await exchange(secondCode)).statusCode).toBe(401);
    } finally {
      await app.close();
      context.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("slides idle expiry and both cookies on Portal renewal, preserves the bearer, and enforces the absolute cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mira-browser-renew-"));
    const context = createTestAuth(join(dir, "auth.sqlite"));
    const app = buildApp({ db: context.db, authService: context.service });
    try {
      const password = randomBytes(24).toString("base64url");
      await context.service.provisionAccount("RenewUser", password);
      const host = "localhost:80";
      const origin = "http://localhost:80";
      const login = await app.inject({ method: "POST", url: "/v1/auth/browser/login", headers: { host, origin }, payload: { username: "RenewUser", password } });
      expect(login.statusCode).toBe(200);
      const bearer = login.json().sessionToken as string;
      const cookie = login.cookies.map(c => c.name + "=" + c.value).join("; ");
      const csrf = login.cookies.find(c => c.name === "mira_browser_csrf")!.value;
      const headers = { host, origin, cookie, "x-mira-csrf": csrf, authorization: "Bearer " + bearer };
      const nearExpiry = new Date(Date.now() + 120_000).toISOString();
      const absoluteExpiry = new Date(Date.now() + 1_800_000).toISOString();
      context.db.prepare("UPDATE browser_sessions SET expires_at = ?, absolute_expires_at = ?").run(nearExpiry, absoluteExpiry);
      const renewed = await app.inject({ method: "POST", url: "/v1/auth/browser/session", headers });
      expect(renewed.statusCode).toBe(200);
      expect(renewed.json()).toMatchObject({ sessionToken: bearer, expiresAt: absoluteExpiry });
      expect(context.db.prepare("SELECT expires_at, absolute_expires_at FROM browser_sessions").get()).toMatchObject({
        expires_at: absoluteExpiry, absolute_expires_at: absoluteExpiry,
      });
      expect(renewed.cookies).toHaveLength(2);
      for (const c of renewed.cookies) {
        expect(c.maxAge).toBeGreaterThan(1700);
        expect(c.maxAge).toBeLessThanOrEqual(1800);
      }
      expect(context.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toMatchObject({ n: 1 });
      const native = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { username: "RenewUser", password } });
      expect(native.statusCode).toBe(200);
      const nativeToken = native.json().sessionToken as string;
      const other = await app.inject({ method: "POST", url: "/v1/auth/browser/session", headers: { ...headers, authorization: "Bearer " + nativeToken } });
      expect(other.statusCode).toBe(200);
      expect(other.json().sessionToken).not.toBe(nativeToken);
      expect((await app.inject({ method: "GET", url: "/v1/auth/session", headers: { authorization: "Bearer " + nativeToken } })).statusCode).toBe(200);
      const past = new Date(Date.now() - 1_000).toISOString();
      context.db.prepare("UPDATE browser_sessions SET expires_at = ?, absolute_expires_at = ?").run(past, past);
      expect((await app.inject({ method: "POST", url: "/v1/auth/browser/session", headers })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/v1/auth/session", headers })).statusCode).toBe(401);
    } finally {
      await app.close();
      context.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses an independent cookie, requires same-origin CSRF, persists across restart and does not revive revoked sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mira-browser-contract-"));
    const path = join(dir, "auth.sqlite");
    const password = randomBytes(24).toString("base64url");
    let context = createTestAuth(path);
    let app = buildApp({ db: context.db, authService: context.service });
    const origin = "http://localhost:80";
    try {
      await context.service.provisionAccount("BrowserUser", password);
      const payload = { username: "BrowserUser", password };
      const host = "localhost:80";
      const login = await app.inject({ method: "POST", url: "/v1/auth/browser/login", headers: { host, origin }, payload });
      expect(login.statusCode).toBe(200);
      const cookies = login.cookies;
      const identity = cookies.find((entry) => entry.name === "mira_browser_session")!;
      const csrf = cookies.find((entry) => entry.name === "mira_browser_csrf")!;
      expect(identity.httpOnly).toBe(true);
      expect(identity.sameSite).toBe("Lax");
      expect(identity.maxAge).toBeGreaterThan(0);
      const cookie = identity.name + "=" + identity.value + "; " + csrf.name + "=" + csrf.value;
      const headers = { host, origin, cookie, "x-mira-csrf": csrf.value };
      const request = { method: "POST" as const, url: "/v1/auth/browser/session", headers };
      const native = await app.inject({ method: "POST", url: "/v1/auth/login", payload });
      expect(native.statusCode).toBe(200);
      expect(native.headers["set-cookie"]).toBeUndefined();
      expect((await app.inject({ ...request, headers: { ...headers, origin: "https://other.invalid" } })).statusCode).toBe(403);
      expect((await app.inject({ ...request, headers: { ...headers, "x-mira-csrf": "wrong" } })).statusCode).toBe(401);
      await app.close();
      context.db.close();
      context = createTestAuth(path);
      app = buildApp({ db: context.db, authService: context.service });
      const restored = await app.inject(request);
      expect(restored.statusCode).toBe(200);
      const portalToken = restored.json().sessionToken as string;
      const bearer = { authorization: "Bearer " + portalToken };
      expect((await app.inject({ method: "GET", url: "/v1/auth/session", headers: bearer })).statusCode).toBe(200);
      expect((await app.inject({ ...request, url: "/v1/auth/browser/logout" })).statusCode).toBe(204);
      expect((await app.inject({ method: "GET", url: "/v1/auth/session", headers: bearer })).statusCode).toBe(401);
      expect((await app.inject(request)).statusCode).toBe(401);
      const secondLogin = await app.inject({ method: "POST", url: "/v1/auth/browser/login", headers: { host, origin }, payload });
      expect(secondLogin.statusCode).toBe(200);
      const secondCookies = secondLogin.cookies.map((c) => c.name + "=" + c.value).join("; ");
      const secondCsrf = secondLogin.cookies.find((c) => c.name === "mira_browser_csrf")!.value;
      const secondRequest = { ...request, headers: { host, origin, cookie: secondCookies, "x-mira-csrf": secondCsrf } };
      context.service.setDisabled("BrowserUser", true);
      context.service.setDisabled("BrowserUser", false);
      expect((await app.inject(secondRequest)).statusCode).toBe(401);
    } finally {
      await app.close();
      context.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
