import { describe, expect, it } from "vitest";
import {
  cloudCredentialRequestSchema, cloudIdentitySchema, cloudTokenResponseSchema, cloudRefreshRequestSchema,
  applicationOAuthRefreshRequestSchema, applicationOAuthTokenResponseSchema, ownedTerminalListSchema,
} from "@uichat-mira/cloud-auth-contracts";
import { readCloudPolicy } from "../../src/cloud-terminal/policy.js";

const client = {
  clientId: "mira-cloud:fixture", deploymentId: "test-a", displayName: "Fixture",
  redirectUri: "https://cloud.example/callback", keySha256: "a".repeat(64),
};
const configure = (clients: unknown[]) => readCloudPolicy(JSON.stringify({ clients }));
const session = {
  issuer: "mira:cloud-auth", subject: "fixture", audience: client.clientId,
  terminalId: "946a9575-781d-4fad-b339-fdd01d129f80", deploymentId: client.deploymentId,
  purpose: "interactive", expiresAt: "2027-01-01T00:00:00.000Z",
};
const input = {
  resource: "https://service.example/mcp", expectedRevision: 1, expectedCompatibilityRevision: "a".repeat(64),
};

describe("first-party cloud boundary", () => {
  it("disables unconfigured clients and rejects ambiguous or insecure deployments", () => {
    expect(readCloudPolicy().resolve(client.clientId, client.redirectUri)).toBeNull();
    expect(configure([client]).resolve(client.clientId, client.redirectUri + "/")).toBeNull();
    for (const redirectUri of ["http://cloud.example/cb", "https://x.example/*", "https://x.example/cb?to=a"]) {
      expect(() => configure([{ ...client, redirectUri }])).toThrow();
    }
    expect(() => configure([{ ...client, secret: "do-not-print-me" }])).toThrow(/^Invalid MIRA_AUTH_CLOUD_TERMINALS/);
    expect(() => configure([client, { ...client, clientId: "mira-cloud:other",
      redirectUri: "https://cloud.example/other", deploymentId: "test-b" }])).toThrow();
  });

  it("keeps identity, access, refresh, native, application and owner responses distinct", () => {
    const token = { ...session, token_type: "Bearer", access_token: "mta_v1." + "a".repeat(43), expires_in: 3600 };
    const refresh = { client_id: client.clientId, grant_type: "refresh_token", refresh_token: "mtr_v1." + "x".repeat(43) };
    expect(cloudTokenResponseSchema.safeParse(token).success).toBe(true);
    expect(cloudRefreshRequestSchema.safeParse(refresh).success).toBe(true);
    expect(applicationOAuthRefreshRequestSchema.safeParse(refresh).success).toBe(false);
    expect(applicationOAuthTokenResponseSchema.safeParse(token).success).toBe(false);
    expect(cloudTokenResponseSchema.safeParse({ ...token, refresh_token: refresh.refresh_token }).success).toBe(false);
    expect(cloudTokenResponseSchema.safeParse({ ...token, purpose: "offline" }).success).toBe(false);
    expect(cloudIdentitySchema.safeParse(token).success).toBe(false);
    expect(ownedTerminalListSchema.safeParse({ terminals: [token] }).success).toBe(false);
  });

  it("accepts only an exact resource and the two current revisions", () => {
    expect(cloudCredentialRequestSchema.safeParse(input).success).toBe(true);
    for (const field of ["resource", "expectedRevision", "expectedCompatibilityRevision"]) {
      expect(cloudCredentialRequestSchema.safeParse({ ...input, [field]: undefined }).success).toBe(false);
    }
    for (const field of ["accountId", "deviceId", "audience", "scopes", "appId", "terminalId"]) {
      expect(cloudCredentialRequestSchema.safeParse({ ...input, [field]: "untrusted" }).success).toBe(false);
    }
  });
});
