import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OAuthAuthorizationRequest } from "@uichat-mira/cloud-auth-contracts";
import type { LoginClient } from "../trusted-applications/login-catalog.js";

// A paused browser form must not be repurposed as an offline authorization,
// used with another PKCE transaction, or submitted as a different SSO identity.
// A restart deliberately requires a fresh form.
const formKey = randomBytes(32);
function proof(client: LoginClient, request: OAuthAuthorizationRequest, csrf: string, sessionId?: string) {
  return createHmac("sha256", formKey)
    .update(JSON.stringify([client.registration, request, csrf, sessionId])).digest("base64url");
}

export function cloudForm(client: LoginClient, request: OAuthAuthorizationRequest, csrf: string, sessionId?: string) {
  if (client.platform !== "cloud") return "";
  return '<input type="hidden" name="cloud_proof" value="' + proof(client, request, csrf, sessionId) + '">';
}

export function validCloudForm(client: LoginClient, request: OAuthAuthorizationRequest, csrf: string,
  form: Record<string, string>) {
  if (client.platform !== "cloud") return form.cloud_proof === undefined;
  const supplied = form.cloud_proof;
  if (!supplied || !/^[A-Za-z0-9_-]{43}$/.test(supplied)) return false;
  if (form.decision === "authorize" && !form.browser_session_id) return false;
  const expected = proof(client, request, csrf, form.decision ? form.browser_session_id : undefined);
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

export function accessNotice(client: LoginClient, request: OAuthAuthorizationRequest) {
  const offline = request.scope === "offline_access";
  if (client.platform !== "cloud") {
    return offline ? "<p>此应用请求持续访问：即使关闭浏览器也可自动续期，直至授权失效或被撤销。</p>" : "";
  }
  return "<p>这是 Mira 第一方云端终端，可使用你已在 Mira ID 授权的兼容服务。不会新增服务授权。</p>" +
    (offline ? "<p>确认离线托管后，即使关闭浏览器或退出登录，委托仍可继续。连续 90 天未续期或满 365 天后到期。你可以单独撤销托管。</p>"
      : "<p>仅用于本次交互，有效期一小时。</p>");
}
