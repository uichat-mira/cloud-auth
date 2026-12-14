import { createHash, randomBytes } from "node:crypto";
import { verifySessionSecretHash } from "./session-token.js";

const TOKEN_PREFIX = "mbs_v1";
const ID = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

function hashSecret(value: string): string {
  return createHash("sha256").update("mira-browser-session\0").update(value).digest("hex");
}

export function issueBrowserSessionToken(existingId?: string) {
  const id = existingId ?? randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  return { id, token: `${TOKEN_PREFIX}.${id}.${secret}`, secretHash: hashSecret(secret) };
}

export function parseBrowserSessionToken(token: string): { id: string; secret: string } | null {
  const [prefix, id, secret, ...rest] = token.split(".");
  if (prefix !== TOKEN_PREFIX || !id || !secret || rest.length || !ID.test(id) || !SECRET.test(secret)) return null;
  return { id, secret };
}

export function verifyBrowserSessionSecret(secret: string, hash: string): boolean {
  return SECRET.test(secret) && verifySessionSecretHash(hashSecret(secret), hash);
}

export function issueBrowserCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashBrowserCsrfToken(token: string): string {
  return createHash("sha256").update("mira-browser-csrf\0").update(token).digest("hex");
}

export function verifyBrowserCsrfToken(token: string, hash: string): boolean {
  return SECRET.test(token) && verifySessionSecretHash(hashBrowserCsrfToken(token), hash);
}
