import { describe, expect, it } from "vitest";
import {
  applicationManifestSchema,
  applicationRegistrationRequestSchema,
} from "@uichat-mira/cloud-auth-contracts";

const origin = "https://app.example";
const service = {
  serviceId: "mail",
  name: "Mail",
  type: "mcp",
  protocol: { name: "mcp", version: "2026-07-28", endpoint: origin + "/mcp" },
  resource: origin + "/mcp",
  scopes: ["mail.read"],
  capabilities: [{ id: "mail.read", title: "Mail", toolRefs: ["mail.search"] }],
  toolGovernance: [
    {
      toolRef: "mail.search",
      riskHints: ["sensitive-data-read", "future-risk-dimension"],
      confirmationHint: "recommended",
    },
  ],
};
const manifest = {
  schemaVersion: "1",
  appId: "app_fixture_001",
  projectId: "fixture",
  name: "Fixture",
  homeUrl: origin + "/",
  manifestRevision: 1,
  oauth: {
    clientId: origin + "/oauth-client.json",
    metadataUrl: origin + "/oauth-client.json",
    redirectUris: [origin + "/auth/callback"],
  },
  registrationVerification: { endpoint: origin + "/mira/verify-registration" },
  services: [service],
};

describe("application instance V1 contract", () => {
  it("accepts exactly Origin + APP_ID + AppSecret for registration", () => {
    expect(
      applicationRegistrationRequestSchema.parse({
        origin,
        appId: manifest.appId,
        appSecret: "fixture-secret-0123456789",
      }),
    ).toEqual({
      origin,
      appId: manifest.appId,
      appSecret: "fixture-secret-0123456789",
    });
    expect(
      applicationRegistrationRequestSchema.safeParse({
        origin,
        appId: manifest.appId,
        appSecret: "fixture-secret-0123456789",
        callback: origin + "/auth/callback",
      }).success,
    ).toBe(false);
  });

  it("rejects malformed and non-HTTPS origins without throwing", () => {
    for (const value of ["not-a-url", "http://app.example", "https://app.example/path", "https://app.example#fragment"]) {
      expect(applicationRegistrationRequestSchema.safeParse({
        origin: value, appId: manifest.appId, appSecret: "fixture-secret-0123456789",
      }).success).toBe(false);
    }
  });

  it("preserves unknown risk hints and rejects duplicate service identity", () => {
    expect(applicationManifestSchema.safeParse({ ...manifest, services: [{ ...service, scopes: ["mail.read", "mail.read"] }] }).success).toBe(false);
    const parsed = applicationManifestSchema.parse(manifest);
    expect(parsed.services[0]?.capabilities?.[0]?.id).toBe("mail.read");
    expect(parsed.services[0]?.toolGovernance?.[0]?.riskHints).toEqual([
      "sensitive-data-read",
      "future-risk-dimension",
    ]);
    expect(
      applicationManifestSchema.safeParse({
        ...manifest,
        services: [service, { ...service }],
      }).success,
    ).toBe(false);
  });

  it("accepts and preserves service types beyond mcp without treating them as MCP tools", () => {
    const agent = {
      ...service,
      serviceId: "cloud-pi",
      name: "Cloud Pi",
      type: "agent",
      protocol: { name: "agent-chat", version: "1", endpoint: origin + "/chat" },
      resource: origin + "/chat",
      scopes: ["chat.read"],
      capabilities: undefined,
      toolGovernance: undefined,
    };
    const parsed = applicationManifestSchema.parse({ ...manifest, services: [service, agent] });
    expect(parsed.services.map(({ serviceId, type, protocol }) => [serviceId, type, protocol.name]))
      .toEqual([["mail", "mcp", "mcp"], ["cloud-pi", "agent", "agent-chat"]]);
    expect(parsed.services[1]).toMatchObject({
      protocol: { name: "agent-chat", version: "1", endpoint: origin + "/chat" },
      resource: origin + "/chat",
      scopes: ["chat.read"],
    });

    // Type is a service-type identifier, not a free-form string and not an
    // allowlist of currently implemented protocols.
    for (const type of ["MCP", "agent chat", "", "agent/chat"]) {
      expect(applicationManifestSchema.safeParse({
        ...manifest,
        services: [{ ...service, type }],
      }).success).toBe(false);
    }
    expect(applicationManifestSchema.safeParse({
      ...manifest,
      services: [{ ...service, type: "future-service-type" }],
    }).success).toBe(true);
  });

  it("accepts capability endpoints metadata on non-MCP services while staying strict", () => {
    const conversation = {
      serviceId: "conversation",
      name: "Conversation",
      type: "http",
      protocol: { name: "http", version: "1", endpoint: origin + "/v1/conversations" },
      resource: origin + "/v1",
      scopes: ["conversation"],
      targets: ["mobile"],
      capabilities: [
        {
          id: "conversation",
          title: "Conversation",
          endpoints: [
            { method: "GET", path: "/v1/conversations" },
            { method: "POST", path: "/v1/conversations/:conversationId/messages" },
          ],
        },
      ],
    };
    const parsed = applicationManifestSchema.parse({ ...manifest, services: [conversation] });
    expect(parsed.services[0]?.capabilities?.[0]?.endpoints).toEqual([
      { method: "GET", path: "/v1/conversations" },
      { method: "POST", path: "/v1/conversations/:conversationId/messages" },
    ]);
    expect(applicationManifestSchema.safeParse({
      ...manifest,
      services: [{ ...conversation, capabilities: [{ id: "conversation", title: "Conversation", unknownField: true }] }],
    }).success).toBe(false);
    expect(applicationManifestSchema.safeParse({
      ...manifest,
      services: [{ ...conversation, capabilities: [{ id: "conversation", title: "Conversation", endpoints: [{ method: "FETCH", path: "/v1" }] }] }],
    }).success).toBe(false);
  });
});
