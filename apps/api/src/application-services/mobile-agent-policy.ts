import {
  applicationDeclaredServiceSchema,
  applicationManifestSchema,
  mobileAgentDeclarationKind,
  type ApplicationManifest,
  type ApplicationServiceCatalogEntry,
} from "@uichat-mira/cloud-auth-contracts";

type Service = ApplicationManifest["services"][number];
type Instance = Pick<ApplicationManifest, "appId" | "projectId">;

// Compare the authority, never branding, capability descriptions or optional UI metadata.
const authoritySchema = applicationDeclaredServiceSchema.pick({
  serviceId: true, resource: true, type: true, protocol: true, targets: true,
}).extend({
  // Operators must state the complete scope set even when it is empty.
  scopes: applicationDeclaredServiceSchema.shape.scopes.removeDefault(),
});
const approvalsSchema = applicationManifestSchema.pick({ appId: true, projectId: true })
  .extend({ service: authoritySchema }).strict().array();

type Authority = ReturnType<typeof authoritySchema.parse>;

// Exact identifiers need a stable order independent of the host locale.
function compareIdentifiers(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function fingerprint(projectId: string, service: Authority): string {
  const { serviceId, resource, scopes, type, protocol, targets } = service;
  return JSON.stringify([
    projectId, serviceId, resource, scopes.toSorted(compareIdentifiers), type, protocol.name, protocol.version,
    protocol.endpoint, targets?.toSorted(compareIdentifiers),
  ]);
}

/** Independent of self-registration and of any individual account's grant ledger. */
export class MobileAgentPolicy {
  private readonly approved = new Map<string, Map<string, string>>();

  readonly size: number;

  constructor(input: unknown = []) {
    const approvals = approvalsSchema.parse(input);
    this.size = approvals.length;
    for (const { appId, projectId, service } of approvals) {
      if (!mobileAgentDeclarationKind(service) ||
          new URL(service.resource).origin !== new URL(service.protocol.endpoint).origin) {
        throw new Error("Invalid mobile agent approval");
      }
      const byService = this.approved.get(appId) ?? new Map<string, string>();
      if (byService.has(service.serviceId)) throw new Error("Duplicate mobile agent approval");
      byService.set(service.serviceId, fingerprint(projectId, service));
      this.approved.set(appId, byService);
    }
  }

  approvedApps() {
    return this.approved.keys();
  }

  allowsAutomaticGrant(instance: Instance, service: Service): boolean {
    return this.approved.get(instance.appId)?.get(service.serviceId) ===
      fingerprint(instance.projectId, service);
  }

  canList(entry: ApplicationServiceCatalogEntry): boolean {
    const kind = mobileAgentDeclarationKind(entry);
    return kind === "agent" || (kind === "http-v1" && this.allowsAutomaticGrant(entry, entry));
  }
}
