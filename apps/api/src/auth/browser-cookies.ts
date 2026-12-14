import type { FastifyReply, FastifyRequest } from "fastify";

export const BROWSER_CSRF_COOKIE = "mira_browser_csrf";
const SESSION_COOKIE = "mira_browser_session";

function sessionName(request: FastifyRequest): string {
  return request.protocol === "https" ? "__Host-" + SESSION_COOKIE : SESSION_COOKIE;
}

export function readCookie(request: FastifyRequest, name: string): string | null {
  const prefix = name + "=";
  const matches = (request.headers.cookie ?? "").split(";").map((value) => value.trim())
    .filter((value) => value.startsWith(prefix)).map((value) => value.slice(prefix.length));
  return matches.length === 1 && matches[0] ? matches[0] : null;
}

export function readBrowserSessionToken(request: FastifyRequest): string | null {
  return readCookie(request, sessionName(request));
}

function cookie(request: FastifyRequest, name: string, value: string, maxAge: number, httpOnly: boolean): string {
  return `${name}=${value}; Path=/; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}` +
    (httpOnly ? "; HttpOnly" : "") + (request.protocol === "https" ? "; Secure" : "");
}

export function browserSessionCookie(request: FastifyRequest, token: string, maxAge: number): string {
  return cookie(request, sessionName(request), token, maxAge, true);
}

export function browserCsrfCookie(request: FastifyRequest, token: string, maxAge: number): string {
  return cookie(request, BROWSER_CSRF_COOKIE, token, maxAge, false);
}

export function setCookies(reply: FastifyReply, cookies: string[]): void {
  reply.header("set-cookie", cookies);
}
