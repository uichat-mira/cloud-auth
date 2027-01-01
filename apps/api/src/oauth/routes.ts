import {
  findFirstPartyOAuthClient,
  MIRA_DESKTOP_OAUTH_CLIENT_ID,
  MIRA_MOBILE_OAUTH_CLIENT_ID,
  OAUTH_AUTHORIZATION_CODE_GRANT_TYPE,
  oauthAuthorizationCallbackErrorSchema,
  oauthAuthorizationRequestSchema,
  oauthStateSchema,
  oauthTokenRequestSchema,
  applicationOAuthTokenRequestSchema,
  applicationOAuthRefreshRequestSchema,
  applicationOAuthRevokeRequestSchema,
  type OAuthAuthorizationRequest,
  type OAuthAuthorizationCallbackError,
  type OAuthApiErrorCode,
} from "@uichat-mira/cloud-auth-contracts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AuthError, type AuthService, type ResolvedBrowserSession } from "../auth/auth-service.js";
import {
  BROWSER_CSRF_COOKIE,
  browserCsrfCookie,
  browserSessionCookie,
  readBrowserSessionToken,
  readCookie,
  setCookies,
} from "../auth/browser-cookies.js";
import { accessNotice, cloudForm, validCloudForm } from "../cloud-terminal/consent.js";
import { cloudToken } from "../cloud-terminal/oauth.js";
import { OAuthError } from "./errors.js";
import { authorizationStyles } from "./authorization-styles.js";
import type { OAuthService } from "./oauth-service.js";
import type { LoginClient } from "../trusted-applications/login-catalog.js";

const AUTHORIZATION_QUERY_KEYS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "scope",
] as const;

type QueryKey = (typeof AUTHORIZATION_QUERY_KEYS)[number];

interface RawAuthorizationQuery {
  values: Partial<Record<QueryKey, string>>;
  hasDuplicate: boolean;
  hasUnknown: boolean;
}

function readRawAuthorizationQuery(rawUrl: string): RawAuthorizationQuery {
  const url = new URL(rawUrl, "https://cloud-auth.invalid");
  const values: Partial<Record<QueryKey, string>> = {};
  const seen = new Set<string>();
  let hasDuplicate = false;
  let hasUnknown = false;

  for (const [key, value] of url.searchParams) {
    if (!AUTHORIZATION_QUERY_KEYS.includes(key as QueryKey)) {
      hasUnknown = true;
      continue;
    }
    if (seen.has(key)) {
      hasDuplicate = true;
      continue;
    }
    seen.add(key);
    values[key as QueryKey] = value;
  }

  return { values, hasDuplicate, hasUnknown };
}

function callbackErrorCode(
  query: RawAuthorizationQuery,
): OAuthAuthorizationCallbackError {
  const responseType = query.values.response_type;
  if (responseType !== undefined && responseType !== "code") {
    return "unsupported_response_type";
  }
  return "invalid_request";
}

function buildCallbackUrl(
  redirectUri: string,
  parameters: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply
    .header("cache-control", "no-store")
    .header("pragma", "no-cache")
    .header("referrer-policy", "no-referrer");
}

function redirect(reply: FastifyReply, location: string): FastifyReply {
  return noStore(reply).code(302).header("location", location).send();
}

function sendApiError(
  reply: FastifyReply,
  statusCode: number,
  code: OAuthApiErrorCode,
  message: string,
): FastifyReply {
  return noStore(reply).code(statusCode).send({
    error: { code, message },
  });
}


const CSRF_COOKIE_PREFIX = "mira_oauth_csrf_";
const CSRF_FIELD_NAME = "csrf_token";
const FORM_FIELDS = new Set<string>([
  ...AUTHORIZATION_QUERY_KEYS,
  "username",
  "password",
  CSRF_FIELD_NAME,
  "manifest_revision",
  "cloud_proof",
  "decision",
  "browser_session_id",
]);
const TOKEN_FORM_FIELDS = new Set<string>([
  "grant_type",
  "client_id",
  "code",
  "redirect_uri",
  "code_verifier",
  "installation_id",
  "platform",
  "refresh_token",
]);
const REVOCATION_FORM_FIELDS = new Set(["client_id", "token", "token_type_hint"]);

/** Consent copy is keyed by exact client ID so a new client cannot inherit another name. */
const OAUTH_CLIENT_LABELS: Record<string, string> = {
  [MIRA_DESKTOP_OAUTH_CLIENT_ID]: "Mira Desktop",
  [MIRA_MOBILE_OAUTH_CLIENT_ID]: "Mira Mobile",
};

function oauthClientLabel(client: LoginClient): string {
  return client.displayName ?? OAUTH_CLIENT_LABELS[client.clientId] ?? client.clientId;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

// Each rendered form owns a short-lived cookie, even when the same OAuth
// request is loaded twice. The digest avoids exposing the form token in
// cookie names (including the deletion header).
function csrfCookieName(token: string): string {
  return CSRF_COOKIE_PREFIX + createHash("sha256").update(token).digest("hex").slice(0, 32);
}

function csrfCookie(request: FastifyRequest, token: string, maxAge = 300): string {
  const secure = request.protocol === "https" ? "; Secure" : "";
  return csrfCookieName(token) + "=" + (maxAge === 0 ? "" : token) +
    "; Path=/v1/oauth/authorize; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + secure;
}

function validCsrf(request: FastifyRequest, posted: string | undefined): posted is string {
  if (!posted || !/^[A-Za-z0-9_-]{43}$/.test(posted)) return false;
  const prefix = csrfCookieName(posted) + "=";
  const values = (request.headers.cookie ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(prefix))
    .map((cookie) => cookie.slice(prefix.length));
  if (values.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(values[0] ?? "")) return false;
  const received = Buffer.from(posted, "utf8");
  const expected = Buffer.from(values[0]!, "utf8");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const MIRA_ID_LOGO = "/brand/mira-id/svg/mira-id-app.svg";
const NATIVE_MIRA_LOGO = "/brand/mira-logo-mark.png";

function browserWantsHtml(request: FastifyRequest): boolean {
  return (request.headers.accept ?? "").split(",").some(part => {
    const [type, ...parameters] = part.trim().toLowerCase().split(";");
    const quality = parameters.find(value => value.trim().startsWith("q="));
    return type === "text/html" && (quality === undefined || Number(quality.trim().slice(2)) > 0);
  });
}

function clientIcon(client: LoginClient): string | undefined {
  if (client.appId && client.iconUrl) return "/v1/application-brand/" + encodeURIComponent(client.appId);
  if (client.clientId === MIRA_DESKTOP_OAUTH_CLIENT_ID || client.clientId === MIRA_MOBILE_OAUTH_CLIENT_ID) return NATIVE_MIRA_LOGO;
  return undefined;
}

function connectionMarks(client: LoginClient): string {
  const label = oauthClientLabel(client);
  const icon = clientIcon(client);
  return '<div class="connection" aria-hidden="true"><span class="mark"><img src="' + MIRA_ID_LOGO + '" alt=""></span>' +
    '<span class="bridge"><svg viewBox="0 0 24 24"><path d="M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2"/></svg></span>' +
    '<span class="app-mark">' + escapeHtml(Array.from(label)[0] ?? "?") +
    (icon ? '<img src="' + escapeHtml(icon) + '" alt="" referrerpolicy="no-referrer">' : "") + "</span></div>";
}

function renderPage(reply: FastifyReply, status: number, title: string, content: string, callback?: string, delay = 1200): FastifyReply {
  const nonce = callback ? randomBytes(18).toString("base64") : undefined;
  // The code/state are only in the verified callback link. No external resources,
  // referrer, cache, raw interpolation into script, or form re-submission.
  // HTTPS navigation is single-flight. A native deep link may be blocked by
  // browser policy; if the page never leaves, permit one explicit manual retry.
  const script = nonce ? '<script nonce="' + nonce + '">(function(){const link=document.getElementById("return-app");if(!link)return;let returning=false,manualTried=false,leaving=false;const native=link.protocol!=="https:";function go(manual){if(leaving||(returning&&(!native||!manual||manualTried)))return;returning=true;if(manual)manualTried=true;clearTimeout(timer);window.location.replace(link.href)}const timer=setTimeout(function(){go(false)},' + delay + ');link.addEventListener("click",function(event){event.preventDefault();go(true)});window.addEventListener("pagehide",function(){clearTimeout(timer);leaving=true});})();</script>' : "";
  const page = [
    "<!doctype html>", '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light"><meta name="referrer" content="no-referrer">',
    "<title>" + escapeHtml(title) + " — Mira ID</title>",
    '<link rel="icon" href="/brand/mira-id/favicon/favicon-32.png">',
    '<link rel="stylesheet" href="/brand/mira-id/console-tokens.css">',
    "<style>" + authorizationStyles + "</style></head><body><main>",
    '<header class="brand"><img src="' + MIRA_ID_LOGO + '" alt=""><span>Mira ID</span></header>',
    content, "</main>" + script + "</body></html>",
  ].join("\n");
  return noStore(reply).code(status)
    .header("content-type", "text/html; charset=utf-8")
    .header("vary", "Accept")
    .header("content-security-policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'" + (nonce ? "; script-src 'nonce-" + nonce + "'" : ""))
    .header("x-content-type-options", "nosniff")
    .send(page);
}

function renderLoginForm(
  reply: FastifyReply,
  request: FastifyRequest,
  client: LoginClient,
  parameters: OAuthAuthorizationRequest,
  status = 200,
  error?: string,
  csrf = randomBytes(32).toString("base64url"),
): FastifyReply {
  const hidden = AUTHORIZATION_QUERY_KEYS.flatMap((key) => {
    const value = parameters[key];
    return value === undefined ? [] : ['<input type="hidden" name="' + key + '" value="' + escapeHtml(value) + '">'];
  }).join("\n");
  const clientLabel = escapeHtml(oauthClientLabel(client));
  const cancel = buildCallbackUrl(parameters.redirect_uri, {
    error: "access_denied",
    state: parameters.state,
  });
  const context = [
    client.origin ? '<p>应用地址：' + escapeHtml(client.origin) + "</p>" : "",
    client.serviceLabels?.length ? '<p>本次登录将关联：' + escapeHtml(client.serviceLabels.join("；")) + "</p>" : "",
    accessNotice(client, parameters),
  ].filter(Boolean).join("");
  const content = [
    connectionMarks(client),
    "<h1>登录并授权</h1>",
    '<p class="lead">使用 Mira ID 连接 <strong>' + clientLabel + '</strong>。</p>',
    context ? '<div class="context">' + context + "</div>" : "",
    error ? '<p class="error" role="alert">' + escapeHtml(error) + "</p>" : "",
    '<form method="post" action="/v1/oauth/authorize" autocomplete="on">',
    hidden,
    cloudForm(client, parameters, csrf),
    client.manifestRevision !== undefined ? '<input type="hidden" name="manifest_revision" value="' + client.manifestRevision + '">' : "",
    '<input type="hidden" name="' + CSRF_FIELD_NAME + '" value="' + csrf + '">',
    '<div class="field"><label for="oauth-username">账号</label>',
    '<input id="oauth-username" name="username" autocomplete="username" required maxlength="128"></div>',
    '<div class="field"><label for="oauth-password">密码</label>',
    '<input id="oauth-password" type="password" name="password" autocomplete="current-password" required maxlength="1024"></div>',
    '<button type="submit">授权 ' + clientLabel + "</button>",
    "</form>",
    '<a class="cancel" href="' + escapeHtml(cancel) + '">取消并返回应用</a>',
    '<p class="note">密码仅提交给 Mira ID，不会提供给应用。登录即授权；最终登录状态以应用完成会话兑换为准。</p>',
  ].join("\n");
  reply.header("set-cookie", csrfCookie(request, csrf));
  return renderPage(reply, status, "授权 " + oauthClientLabel(client), content);
}

function renderConsentForm(
  reply: FastifyReply,
  request: FastifyRequest,
  client: LoginClient,
  parameters: OAuthAuthorizationRequest,
  browser: ResolvedBrowserSession,
  csrf = randomBytes(32).toString("base64url"),
): FastifyReply {
  const hidden = AUTHORIZATION_QUERY_KEYS.flatMap((key) => {
    const value = parameters[key];
    return value === undefined ? [] : ['<input type="hidden" name="' + key + '" value="' + escapeHtml(value) + '">'];
  }).join("\n");
  const clientLabel = escapeHtml(oauthClientLabel(client));
  const cancel = buildCallbackUrl(parameters.redirect_uri, {
    error: "access_denied",
    state: parameters.state,
  });
  const context = [
    client.origin ? '<p>应用地址：' + escapeHtml(client.origin) + "</p>" : "",
    client.serviceLabels?.length ? '<p>本次登录将关联：' + escapeHtml(client.serviceLabels.join("；")) + "</p>" : "",
    accessNotice(client, parameters),
  ].filter(Boolean).join("");
  const content = [
    connectionMarks(client),
    "<h1>确认授权</h1>",
    '<p class="lead">已登录 Mira ID 账号 <strong>' + escapeHtml(browser.account.username) + '</strong>，继续连接 <strong>' + clientLabel + "</strong>。</p>",
    context ? '<div class="context">' + context + "</div>" : "",
    '<form method="post" action="/v1/oauth/authorize">',
    hidden,
    cloudForm(client, parameters, csrf, browser.sessionId),
    client.manifestRevision !== undefined ? '<input type="hidden" name="manifest_revision" value="' + client.manifestRevision + '">' : "",
    '<input type="hidden" name="' + CSRF_FIELD_NAME + '" value="' + csrf + '">',
    '<input type="hidden" name="decision" value="authorize">',
    '<input type="hidden" name="browser_session_id" value="' + escapeHtml(browser.sessionId) + '">',
    '<button type="submit">继续授权 ' + clientLabel + "</button>",
    "</form>",
    '<a class="cancel" href="' + escapeHtml(cancel) + '">取消并返回应用</a>',
    '<p class="note">身份登录与应用授权分离：只有本次确认才会为该应用签发授权码。</p>',
  ].join("\n");
  const maxAge = Math.max(
    0,
    Math.floor((Date.parse(browser.expiresAt) - Date.now()) / 1000),
  );
  const csrfCookieValue = readCookie(request, BROWSER_CSRF_COOKIE);
  setCookies(reply, [
    csrfCookie(request, csrf),
    browserSessionCookie(request, browser.sessionToken, maxAge),
    ...(csrfCookieValue
      ? [browserCsrfCookie(request, csrfCookieValue, maxAge)]
      : []),
  ]);
  return renderPage(reply, 200, "授权 " + oauthClientLabel(client), content);
}

function resolveBrowserIdentity(
  request: FastifyRequest,
  authService: AuthService,
): ResolvedBrowserSession | null {
  const token = readBrowserSessionToken(request);
  if (!token) return null;
  try {
    return authService.resolveBrowserSession(token);
  } catch (error) {
    if (error instanceof AuthError) return null;
    throw error;
  }
}

function browserSsoCookies(
  request: FastifyRequest,
  browser: { sessionToken: string; csrfToken: string; expiresAt: string },
): string[] {
  const maxAge = Math.max(
    0,
    Math.floor((Date.parse(browser.expiresAt) - Date.now()) / 1000),
  );
  return [
    browserSessionCookie(request, browser.sessionToken, maxAge),
    browserCsrfCookie(request, browser.csrfToken, maxAge),
  ];
}

function refreshBrowserIdentityCookies(
  request: FastifyRequest,
  browser: ResolvedBrowserSession,
): string[] {
  const maxAge = Math.max(
    0,
    Math.floor((Date.parse(browser.expiresAt) - Date.now()) / 1000),
  );
  const csrfToken = readCookie(request, BROWSER_CSRF_COOKIE);
  return [
    browserSessionCookie(request, browser.sessionToken, maxAge),
    ...(csrfToken ? [browserCsrfCookie(request, csrfToken, maxAge)] : []),
  ];
}

function renderResultPage(reply: FastifyReply, status: number, success: boolean, options: {
  client?: LoginClient;
  callback?: string;
  errorCode?: string;
  message?: string;
}): FastifyReply {
  const title = success ? "授权成功" : "连接未完成";
  const icon = success ? '<path d="m6 12 4 4 8-8"/>' : '<path d="M12 6v7m0 4h.01"/>';
  const label = options.client ? escapeHtml(oauthClientLabel(options.client)) : "应用";
  const detail = options.errorCode ? '<details><summary>查看错误详情</summary><p><code>' + escapeHtml(options.errorCode) + '</code></p></details>' : "";
  const content = [
    options.client ? connectionMarks(options.client) : "",
    '<div class="result-mark ' + (success ? "success" : "failure") + '" aria-hidden="true"><svg viewBox="0 0 24 24">' + icon + "</svg></div>",
    "<h1>" + title + "</h1>",
    '<p class="lead">' + (success
      ? 'Mira ID 已验证身份并签发授权码，正在返回 <strong>' + label + '</strong>。应用完成会话兑换后才算登录成功。'
      : escapeHtml(options.message ?? "请从应用重新发起连接。")) + "</p>",
    detail,
    options.callback
      ? '<a class="action" id="return-app" href="' + escapeHtml(options.callback) + '" rel="noreferrer">返回应用</a><p class="note">如果没有自动返回，请点击上方按钮。</p>'
      : '<a class="action" href="/">返回 Mira ID</a><p class="note">请从原应用重新发起连接。</p>',
  ].join("\n");
  return renderPage(reply, status, title, content, options.callback, success ? 1200 : 4000);
}

function sendAuthorizationError(request: FastifyRequest, reply: FastifyReply, status: number, code: OAuthApiErrorCode, message: string, browserMessage?: string): FastifyReply {
  if (!browserWantsHtml(request)) return sendApiError(reply, status, code, message);
  const safeMessage = browserMessage ?? (code === "OAUTH_UNAUTHORIZED_CLIENT"
    ? "应用尚未登记、已停用，或回调地址不符合登记声明。"
    : code === "OAUTH_INTERNAL_ERROR"
      ? "身份服务暂时无法完成连接，请稍后重试。"
      : "授权请求已失效或不符合要求，请从应用重新发起连接。");
  return renderResultPage(reply, status, false, { errorCode: code, message: safeMessage });
}

function parseForm(
  request: FastifyRequest,
  allowedFields: ReadonlySet<string> = FORM_FIELDS,
): Record<string, string> | null {
  if (typeof request.body !== "string") return null;
  const values: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of new URLSearchParams(request.body)) {
    if (!allowedFields.has(key) || seen.has(key)) return null;
    seen.add(key);
    values[key] = value;
  }
  return values;
}

/**
 * OAuth token requests are canonically form-encoded. Native clients may submit
 * the same bounded field set as a flat JSON object; every value must still be
 * a string and every unknown field is rejected.
 */
function parseTokenBody(request: FastifyRequest, allowedFields: ReadonlySet<string> = TOKEN_FORM_FIELDS): Record<string, string> | null {
  if (typeof request.body === "string") return parseForm(request, allowedFields);
  if (
    !request.body ||
    typeof request.body !== "object" ||
    Array.isArray(request.body)
  ) {
    return null;
  }

  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.body as Record<string, unknown>)) {
    if (!allowedFields.has(key) || typeof value !== "string") return null;
    values[key] = value;
  }
  return values;
}

export function registerOAuthRoutes(
  app: FastifyInstance,
  oauthService: OAuthService,
  authService: AuthService,
): void {
  // A standards-based HTML form posts urlencoded data. Fastify parses it as a
  // bounded string; URLSearchParams and duplicate-key checks are authoritative.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 8192 },
    (_request, body, done) => done(null, body),
  );

  app.get("/v1/oauth/authorize", async (request, reply) => {
    const query = readRawAuthorizationQuery(request.raw.url ?? "/");

    if (query.hasDuplicate) {
      return sendAuthorizationError(
        request, reply,
        400,
        "OAUTH_INVALID_REQUEST",
        "Authorization request must not repeat parameters",
      );
    }

    const client = oauthService.resolveRegisteredClient(
      query.values.client_id,
      query.values.redirect_uri,
    );
    if (!client) {
      return sendAuthorizationError(
        request, reply,
        400,
        "OAUTH_UNAUTHORIZED_CLIENT",
        "OAuth client or redirect URI is not registered",
      );
    }

    const redirectUri = client.redirectUris.find(
      (candidate) => candidate === query.values.redirect_uri,
    );
    if (!redirectUri) {
      return sendAuthorizationError(
        request, reply,
        400,
        "OAUTH_UNAUTHORIZED_CLIENT",
        "OAuth client or redirect URI is not registered",
      );
    }

    const errorState = oauthStateSchema.safeParse(query.values.state);
    const parsed = oauthAuthorizationRequestSchema.safeParse(query.values);
    if (!parsed.success || query.hasUnknown) {
      const error = oauthAuthorizationCallbackErrorSchema.parse(
        callbackErrorCode(query),
      );
      const callback = buildCallbackUrl(redirectUri, {
        error,
        ...(errorState.success ? { state: errorState.data } : {}),
      });
      if (browserWantsHtml(request)) {
        return renderResultPage(reply, 400, false, {
          client, callback, errorCode: error,
          message: "应用授权请求不符合要求，请返回应用重新发起连接。",
        });
      }
      return redirect(reply, callback);
    }

    const browser = resolveBrowserIdentity(request, authService);
    if (browser) {
      return renderConsentForm(reply, request, client, parsed.data, browser);
    }
    return renderLoginForm(reply, request, client, parsed.data);
  });

  app.post("/v1/oauth/authorize", async (request, reply) => {
    const form = parseForm(request);
    if (!form) {
      return sendAuthorizationError(request, reply, 400, "OAUTH_INVALID_REQUEST", "Malformed authorization form", "提交的授权表单格式无效，请从原应用重新发起连接。");
    }
    if (!validCsrf(request, form.csrf_token)) {
      return sendAuthorizationError(request, reply, 403, "OAUTH_INVALID_REQUEST", "Authorization form validation failed", "登录表单的安全校验未通过。可能是表单已过期或浏览器未保留 Cookie，请从原应用重新发起连接。");
    }

    const client = oauthService.resolveRegisteredClient(form.client_id, form.redirect_uri);
    if (!client) {
      return sendAuthorizationError(request, reply, 400, "OAUTH_UNAUTHORIZED_CLIENT", "OAuth client or redirect URI is not registered");
    }

    if (client.manifestRevision !== undefined
      ? form.manifest_revision !== String(client.manifestRevision)
      : form.manifest_revision !== undefined) {
      return sendAuthorizationError(request, reply, 400, "OAUTH_INVALID_REQUEST", "Application declaration changed; restart authorization", "应用声明已更新，请从原应用重新发起连接。");
    }
    const parsed = oauthAuthorizationRequestSchema.safeParse({
      response_type: form.response_type,
      client_id: form.client_id,
      redirect_uri: form.redirect_uri,
      state: form.state,
      code_challenge: form.code_challenge,
      code_challenge_method: form.code_challenge_method,
      ...(form.scope === undefined ? {} : { scope: form.scope }),
    });
    if (!parsed.success) {
      return sendAuthorizationError(request, reply, 400, "OAUTH_INVALID_REQUEST", "Malformed authorization request", "授权参数无效，请从原应用重新发起连接。");
    }

    if (!validCloudForm(client, parsed.data, form.csrf_token, form)) {
      return sendAuthorizationError(request, reply, 403, "OAUTH_INVALID_REQUEST", "Authorization context changed", "登录请求已变化，请重新发起。");
    }
    if (form.decision !== undefined && form.decision !== "authorize" && form.decision !== "deny") {
      return sendAuthorizationError(request, reply, 400, "OAUTH_INVALID_REQUEST", "Invalid authorization decision", "授权确认无效，请从原应用重新发起连接。");
    }

    if (form.decision === "deny") {
      const callback = buildCallbackUrl(parsed.data.redirect_uri, {
        error: "access_denied",
        state: parsed.data.state,
      });
      setCookies(reply, [csrfCookie(request, form.csrf_token, 0)]);
      if (browserWantsHtml(request)) {
        return renderResultPage(reply, 200, false, {
          client,
          callback,
          errorCode: "access_denied",
          message: "你已取消本次授权，应用不会获得登录凭据。",
        });
      }
      return redirect(reply, callback);
    }

    if (form.decision === "authorize") {
      const browser = resolveBrowserIdentity(request, authService);
      if (!browser || form.browser_session_id !== browser.sessionId) {
        return renderLoginForm(reply, request, client, parsed.data, 401,
          "登录状态已失效，请重新登录", form.csrf_token);
      }
      try {
        const grant = oauthService.authorizeWithAccount(
          browser.account.id,
          parsed.data,
          client.manifestRevision,
        );
        const callback = buildCallbackUrl(grant.redirectUri, { code: grant.code, state: grant.state });
        setCookies(reply, [
          csrfCookie(request, form.csrf_token, 0),
          ...refreshBrowserIdentityCookies(request, browser),
        ]);
        if (browserWantsHtml(request)) return renderResultPage(reply, 200, true, { client, callback });
        return noStore(reply).code(303).header("location", callback).send();
      } catch (error) {
        if (error instanceof AuthError) {
          return renderLoginForm(reply, request, client, parsed.data, error.statusCode,
            "登录状态已失效，请重新登录", form.csrf_token);
        }
        if (error instanceof OAuthError) {
          return sendAuthorizationError(request, reply, error.statusCode, error.code, error.message);
        }
        reply.log.error({ err: error }, "oauth browser consent failed");
        return sendAuthorizationError(request, reply, 500, "OAUTH_INTERNAL_ERROR", "Authorization request failed");
      }
    }

    if (
      !form.username || form.username.length > 128 ||
      !form.password || form.password.length > 1024
    ) {
      return renderLoginForm(reply, request, client, parsed.data, 401, "Invalid account or password", form.csrf_token);
    }

    try {
      const { grant, account } = await oauthService.authorizeWithPasswordIdentity(
        form.username,
        form.password,
        request.ip,
        parsed.data,
        client.manifestRevision,
      );
      const callback = buildCallbackUrl(grant.redirectUri, { code: grant.code, state: grant.state });
      // Expire the form cookie so browser resubmission after success fails closed.
      const cookies = [csrfCookie(request, form.csrf_token, 0)];
      const browser = authService.createBrowserSession(account);
      const previous = readBrowserSessionToken(request);
      if (previous) authService.revokeBrowserSession(previous, "replaced");
      cookies.push(...browserSsoCookies(request, browser));
      setCookies(reply, cookies);
      if (browserWantsHtml(request)) return renderResultPage(reply, 200, true, { client, callback });
      return noStore(reply).code(303).header("location", callback).send();
    } catch (error) {
      if (error instanceof AuthError) {
        if (error.retryAfterSeconds) reply.header("retry-after", String(error.retryAfterSeconds));
        return renderLoginForm(reply, request, client, parsed.data, error.statusCode,
          error.code === "AUTH_RATE_LIMITED" || error.code === "AUTH_BUSY"
            ? "Too many sign-in attempts. Please try again later."
            : "Invalid account or password", form.csrf_token);
      }
      if (error instanceof OAuthError) {
        return sendAuthorizationError(request, reply, error.statusCode, error.code, error.message);
      }
      reply.log.error({ err: error }, "oauth browser authorization failed");
      return sendAuthorizationError(request, reply, 500, "OAUTH_INTERNAL_ERROR", "Authorization request failed");
    }
  });

  app.post("/v1/oauth/revoke", async (request, reply) => {
    const parsed = applicationOAuthRevokeRequestSchema.safeParse(parseTokenBody(request, REVOCATION_FORM_FIELDS));
    if (!parsed.success) return sendApiError(reply, 400, "OAUTH_INVALID_REQUEST", "Invalid token revocation request");
    try {
      if (parsed.data.client_id.startsWith("mira-cloud:")) {
        const cloud = oauthService.cloud;
        if (!cloud) throw new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 401, "Cloud sign-in disabled");
        cloud.revoke(cloud.policy.authenticate(parsed.data.client_id, request.headers["x-mira-cloud-key"]), parsed.data.token);
      } else {
        oauthService.revokeApplicationToken(parsed.data);
      }
      return noStore(reply).code(200).send();
    } catch (error) {
      if (error instanceof OAuthError) return sendApiError(reply, error.statusCode, error.code, error.message);
      reply.log.error({ err: error }, "application token revocation failed");
      return sendApiError(reply, 500, "OAUTH_INTERNAL_ERROR", "Token revocation failed");
    }
  });

  app.post("/v1/oauth/token", async (request, reply) => {
    const form = parseTokenBody(request);
    if (!form) {
      return sendApiError(
        reply,
        400,
        "OAUTH_INVALID_REQUEST",
        "Malformed token request",
      );
    }

    if (form.client_id?.startsWith("mira-cloud:")) {
      try {
        return noStore(reply).send(cloudToken(oauthService.cloud, form, request.headers["x-mira-cloud-key"]));
      } catch (error) {
        if (error instanceof OAuthError) return sendApiError(reply, error.statusCode, error.code, error.message);
        return sendApiError(reply, 500, "OAUTH_INTERNAL_ERROR", "Cloud token exchange failed");
      }
    }
    if (form.grant_type === "refresh_token") {
      const refresh = applicationOAuthRefreshRequestSchema.safeParse(form);
      if (!refresh.success) return sendApiError(reply, 400, "OAUTH_INVALID_REQUEST", "Invalid refresh request");
      try {
        return noStore(reply).code(200).send(oauthService.refreshApplicationToken(refresh.data));
      } catch (error) {
        if (error instanceof OAuthError) return sendApiError(reply, error.statusCode, error.code, error.message);
        reply.log.error({ err: error }, "application token refresh failed");
        return sendApiError(reply, 500, "OAUTH_INTERNAL_ERROR", "Token refresh failed");
      }
    }

    if (form.grant_type !== OAUTH_AUTHORIZATION_CODE_GRANT_TYPE) {
      return form.grant_type === undefined
        ? sendApiError(
            reply,
            400,
            "OAUTH_INVALID_REQUEST",
            "Token request is missing grant_type",
          )
        : sendApiError(
            reply,
            400,
            "OAUTH_UNSUPPORTED_GRANT_TYPE",
            "Unsupported OAuth grant type",
          );
    }

    const native = form.client_id === MIRA_DESKTOP_OAUTH_CLIENT_ID || form.client_id === MIRA_MOBILE_OAUTH_CLIENT_ID;
    if (!native) {
      const application = applicationOAuthTokenRequestSchema.safeParse(form);
      if (!application.success) {
        return sendApiError(reply, 400, "OAUTH_INVALID_REQUEST", "Invalid application token request");
      }
      try {
        return noStore(reply).code(200).send(oauthService.exchangeApplicationCode(application.data));
      } catch (error) {
        if (error instanceof OAuthError) return sendApiError(reply, error.statusCode, error.code, error.message);
        reply.log.error({ err: error }, "application token exchange failed");
        return sendApiError(reply, 500, "OAUTH_INTERNAL_ERROR", "Token exchange failed");
      }
    }
    const parsed = oauthTokenRequestSchema.safeParse(form);
    if (!parsed.success) {
      return sendApiError(reply, 400, "OAUTH_INVALID_REQUEST", "Invalid token request");
    }

    if (!findFirstPartyOAuthClient(parsed.data.client_id) &&
        !oauthService.resolveRegisteredClient(parsed.data.client_id, parsed.data.redirect_uri)) {
      return sendApiError(reply, 400, "OAUTH_INVALID_REQUEST", "Invalid token request");
    }
    try {
      return noStore(reply).code(200).send(
        oauthService.exchangeAuthorizationCode(parsed.data),
      );
    } catch (error) {
      if (error instanceof OAuthError) {
        return sendApiError(reply, error.statusCode, error.code, error.message);
      }
      reply.log.error({ err: error }, "oauth token exchange failed");
      return sendApiError(reply, 500, "OAUTH_INTERNAL_ERROR", "Token exchange failed");
    }
  });
}
