import { createHash, randomBytes } from "node:crypto";
import { verifySessionSecretHash } from "./session-token.js";

const PREFIX = "mbh_v1";
const ID = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

function hashSecret(value: string): string {
  return createHash("sha256").update("mira-browser-handoff\0").update(value).digest("hex");
}

/**
 * One-time native-to-portal login handoff code. The browser receives only the
 * code; the server keeps the hash and consumes it once before minting a normal
 * browser identity session.
 */
export function issueBrowserHandoffCode() {
  const id = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  return { id, code: `${PREFIX}.${id}.${secret}`, secretHash: hashSecret(secret) };
}

export function parseBrowserHandoffCode(code: string): { id: string; secret: string } | null {
  const [prefix, id, secret, ...rest] = code.split(".");
  if (prefix !== PREFIX || !id || !secret || rest.length || !ID.test(id) || !SECRET.test(secret)) return null;
  return { id, secret };
}

export function verifyBrowserHandoffSecret(secret: string, hash: string): boolean {
  return SECRET.test(secret) && verifySessionSecretHash(hashSecret(secret), hash);
}
