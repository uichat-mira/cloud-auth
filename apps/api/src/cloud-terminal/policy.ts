import { createHash, timingSafeEqual } from "node:crypto";
import {
  cloudTerminalConfigSchema, type ApplicationServiceCatalogEntry, type CloudTerminalConfig,
} from "@uichat-mira/cloud-auth-contracts";
import { OAuthError } from "../oauth/errors.js";
import type { LoginClient } from "../trusted-applications/login-catalog.js";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const registrationHash = (client: CloudClient) => sha256(JSON.stringify(client));
export type CloudClient = CloudTerminalConfig["clients"][number];

export function readCloudPolicy(raw?: string): CloudPolicy {
  try {
    return new CloudPolicy(raw ? JSON.parse(raw) : { clients: [] });
  } catch {
    throw new Error("Invalid MIRA_AUTH_CLOUD_TERMINALS configuration");
  }
}

// The platform review covers the complete normalized V1 declaration, not display metadata
// from the catalog, a consumer's grant revision, or a brand name.
export function definitionHash(entry: ApplicationServiceCatalogEntry): string {
  const { appId, projectId, appName, appIconUrl, revision, manifestRevision, ...service } = entry;
  return sha256(JSON.stringify({ ...service, scopes: [...service.scopes].sort() }));
}

export class CloudPolicy {
  readonly config: CloudTerminalConfig;
  readonly digest: string;
  private readonly clients = new Map<string, CloudClient>();

  constructor(input: unknown) {
    const config = cloudTerminalConfigSchema.parse(input);
    const unique = (values: string[]) => {
      if (new Set(values).size !== values.length) throw new Error("Duplicate cloud registration");
    };
    for (const field of ["clientId", "deploymentId", "keySha256", "redirectUri"] as const) {
      unique(config.clients.map(client => client[field]));
    }
    unique(config.approvals.map(a => JSON.stringify([a.appId, a.serviceId])));
    for (const client of config.clients) this.clients.set(client.clientId, Object.freeze(client));
    for (const approval of config.approvals) Object.freeze(approval);
    Object.freeze(config.clients);
    Object.freeze(config.approvals);
    this.config = Object.freeze(config);
    this.digest = sha256(JSON.stringify(config));
  }

  resolve(clientId: string, redirect: string): LoginClient | null {
    const client = this.clients.get(clientId);
    if (!client || client.redirectUri !== redirect) return null;
    return {
      platform: "cloud", clientId, redirectUris: [redirect], displayName: client.displayName,
      origin: new URL(redirect).origin, registration: registrationHash(client),
    };
  }

  authenticate(clientId: unknown, secret: unknown): CloudClient {
    const client = typeof clientId === "string" && this.clients.get(clientId);
    if (!client || typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
        !timingSafeEqual(Buffer.from(client.keySha256, "hex"), Buffer.from(sha256(secret), "hex"))) {
      throw new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 401, "Deployment authentication required");
    }
    return client;
  }

  compatibility(entry: ApplicationServiceCatalogEntry, now: number) {
    const { appId, serviceId, resource, revision, manifestRevision, protocol } = entry;
    const origin = new URL(resource).origin;
    const hash = definitionHash(entry);
    const review = this.config.approvals.find(a =>
      a.appId === appId && a.serviceId === serviceId && a.projectId === entry.projectId &&
      a.resource === resource && a.origin === origin && a.manifestRevision === manifestRevision &&
      a.definitionSha256 === hash);
    const supported = entry.type === "mcp" && protocol.name === "mcp" &&
      protocol.version === "2026-07-28" && new URL(protocol.endpoint).origin === origin;
    const validUntil = review && Math.floor(Date.parse(review.expiresAt) / 1000);
    const reason = !supported ? "unsupported_protocol" : entry.targets === undefined ? "unrestricted" :
      review?.enabled && validUntil !== undefined && validUntil > now ? "verified" : "target_restricted";
    const status = reason === "unrestricted" || reason === "verified" ? "available" : "unsupported";
    const compatibilityRevision = sha256(JSON.stringify([
      appId, entry.projectId, serviceId, resource, manifestRevision, hash, reason, review,
    ]));
    return { appId, serviceId, resource, revision, manifestRevision, status, reason, compatibilityRevision,
      ...(reason === "verified" && validUntil !== undefined ? { validUntil: new Date(validUntil * 1000).toISOString() } : {}) };
  }
}
