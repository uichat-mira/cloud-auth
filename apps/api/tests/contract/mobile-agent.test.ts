import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applicationDeclaredServiceSchema,
  applicationServiceCatalogSchema,
  cloudAgentCatalogSchema,
  mobileAgentDeclarationKind,
} from "@uichat-mira/cloud-auth-contracts";

const samples = JSON.parse(readFileSync(
  new URL("../../../../docs/examples/mobile-agent-services-v1.json", import.meta.url), "utf8",
));
const agent = applicationDeclaredServiceSchema.parse(samples.agentA);
const binding = {
  appId: "app-sample-a", appName: "A", projectId: "sample", revision: 3, manifestRevision: 8,
};

describe("mobile cloud-agent declarations", () => {
  it("keeps the protocol independent of the local service ID, scopes and MCP", () => {
    for (const sample of [samples.agentA, samples.agentB]) {
      const service = applicationDeclaredServiceSchema.parse(sample);
      expect(mobileAgentDeclarationKind(service)).toBe("agent");
      expect(cloudAgentCatalogSchema.parse({ agents: [{ ...binding, ...service }] }).agents[0])
        .toMatchObject({ serviceId: "inbox", protocol: { name: "dialog" }, scopes: ["chat.send"] });
    }
    expect(mobileAgentDeclarationKind(applicationDeclaredServiceSchema.parse(samples.legacy)))
      .toBe("http-v1");
    // The wire shape cannot distinguish an HTTP calendar from a grandfathered agent.
    expect(mobileAgentDeclarationKind(applicationDeclaredServiceSchema.parse(samples.calendar)))
      .toBe("http-v1");
  });

  it("leaves ordinary registrations valid while enforcing the mobile response contract", () => {
    const { targets: _targets, ...withoutTargets } = agent;
    for (const service of [
      samples.desktop, samples.mcp, withoutTargets, { ...agent, targets: [] },
      { ...agent, type: "mcp" }, { ...agent, protocol: { ...agent.protocol, name: "mcp" } },
      { ...agent, protocol: { ...agent.protocol, version: " " } },
      { ...agent, protocol: { ...agent.protocol, version: "1 " } },
      { ...samples.legacy, protocol: { ...samples.legacy.protocol, version: "2" } },
    ]) {
      const entry = { ...binding, ...service };
      expect(applicationServiceCatalogSchema.safeParse({ services: [entry] }).success).toBe(true);
      expect(cloudAgentCatalogSchema.safeParse({ agents: [entry] }).success).toBe(false);
    }
  });
});
