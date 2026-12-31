import type { DatabaseSync } from "node:sqlite";
import {
  applicationDeclaredServiceSchema,
  applicationManifestSchema,
  mobileAgentDeclarationKind,
  applicationServiceCatalogEntrySchema,
  applicationServiceScopeSchema,
  type ApplicationManifest,
  type ApplicationServiceCatalogEntry,
  type ApplicationServiceErrorCode,
} from "@uichat-mira/cloud-auth-contracts";
import { MobileAgentPolicy } from "./mobile-agent-policy.js";

export class ApplicationServiceError extends Error {
  constructor(readonly code: ApplicationServiceErrorCode, readonly statusCode: number) {
    super(code);
  }
}

type InstanceRow = {
  app_id: string;
  origin: string;
  project_id: string;
  manifest_revision: number;
  manifest_json: string;
};

type GrantRow = {
  account_id: string;
  app_id: string;
  service_id: string;
  project_id: string;
  resource: string;
  definition_json: string;
  manifest_revision: number;
  revision: number;
  granted_at: string;
  updated_at: string;
  revoked_at: string | null;
};

export interface ApplicationServiceBinding {
  appId: string;
  serviceId: string;
  resource: string;
  revision: number;
  manifestRevision: number;
  scopes: string[];
}

const failure = (code: ApplicationServiceErrorCode, statusCode: number) =>
  new ApplicationServiceError(code, statusCode);

// A corrupt historical snapshot must not prevent discovery of unrelated services.
function parseSnapshot(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function normalizeDeclaration(
  definition: ApplicationManifest["services"][number],
): ApplicationManifest["services"][number] {
  const copy = structuredClone(definition);
  copy.scopes.sort();
  return copy;
}

function encodeDeclaration(definition: ApplicationManifest["services"][number]): string {
  return JSON.stringify(normalizeDeclaration(definition));
}

export class ApplicationServiceRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly mobileAgents = new MobileAgentPolicy(),
  ) {}

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private instance(appId: string): InstanceRow | undefined {
    return this.db.prepare(
      "SELECT app_id, origin, project_id, manifest_revision, manifest_json FROM application_instances WHERE app_id = ? AND disabled_at IS NULL",
    ).get(appId) as InstanceRow | undefined;
  }

  private grant(accountId: string, appId: string, serviceId: string): GrantRow | undefined {
    return this.db.prepare(
      `SELECT account_id, app_id, service_id, project_id, resource, definition_json,
              manifest_revision, revision, granted_at, updated_at, revoked_at
         FROM application_service_grants
        WHERE account_id = ? AND app_id = ? AND service_id = ?`,
    ).get(accountId, appId, serviceId) as GrantRow | undefined;
  }

  private manifest(row: InstanceRow): ApplicationManifest {
    const manifest = applicationManifestSchema.parse(JSON.parse(row.manifest_json));
    if (manifest.appId !== row.app_id || manifest.projectId !== row.project_id) {
      throw new Error("Invalid persisted application instance manifest");
    }
    return manifest;
  }

  private mobileManifest(row: InstanceRow): ApplicationManifest | null {
    const { data } = applicationManifestSchema.safeParse(parseSnapshot(row.manifest_json));
    if (!data || data.appId !== row.app_id || data.projectId !== row.project_id ||
        data.manifestRevision !== row.manifest_revision) return null;
    if (data.iconUrl && new URL(data.iconUrl).origin !== row.origin) return null;
    for (const service of data.services) {
      if (new URL(service.resource).origin !== row.origin ||
          new URL(service.protocol.endpoint).origin !== row.origin) return null;
    }
    return data;
  }

  private currentEntry(
    row: GrantRow,
    manifest: ApplicationManifest,
  ): ApplicationServiceCatalogEntry | null {
    const current = manifest.services.find((service) => service.serviceId === row.service_id);
    if (!current || manifest.projectId !== row.project_id || current.resource !== row.resource) return null;
    if (manifest.manifestRevision !== row.manifest_revision || encodeDeclaration(current) !== row.definition_json) return null;
    return applicationServiceCatalogEntrySchema.parse({
      ...normalizeDeclaration(current),
      appId: row.app_id,
      projectId: manifest.projectId,
      appName: manifest.name,
      ...(manifest.iconUrl === undefined ? {} : { appIconUrl: manifest.iconUrl }),
      revision: row.revision,
      manifestRevision: manifest.manifestRevision,
    });
  }

  /**
   * Establishes or refreshes all grants produced by one successful OAuth login
   * for exactly one registered APP_ID. The caller owns the login transaction
   * and passes the manifest revision it validated; this method re-reads the
   * server-owned instance manifest under the same writer lock.
   *
   * A missing or stale revision is rejected rather than granting a declaration
   * the login did not see. Services omitted from the current manifest are not
   * silently retained: their existing grant no longer matches the declaration
   * and therefore stops authorizing new credentials.
   */
  establishLoginGrants(
    accountId: string,
    appId: string,
    manifestRevision: number,
    now = new Date().toISOString(),
  ): void {
    if (!this.db.isTransaction) throw new Error("Application grants require a writer transaction");
    if (!this.db.prepare(
      "SELECT 1 FROM accounts WHERE id = ? AND is_allowed = 1 AND disabled_at IS NULL",
    ).get(accountId)) {
      throw failure("APPLICATION_SERVICE_NOT_FOUND", 404);
    }
    const instance = this.instance(appId);
    if (!instance) throw failure("APPLICATION_SERVICE_NOT_FOUND", 404);
    if (instance.manifest_revision !== manifestRevision) {
      throw failure("APPLICATION_SERVICE_DECLARATION_CHANGED", 409);
    }
    const manifest = this.manifest(instance);

    for (const raw of manifest.services) {
      const definition = normalizeDeclaration(raw);
      const encoded = JSON.stringify(definition);
      const old = this.grant(accountId, appId, definition.serviceId);
      if (old?.revoked_at === null && old.definition_json === encoded && old.manifest_revision === manifestRevision) {
        continue;
      }
      this.writeGrant(accountId, manifest, definition, old, now);
    }
  }

  private writeGrant(
    accountId: string,
    manifest: ApplicationManifest,
    definition: ApplicationManifest["services"][number],
    old: GrantRow | undefined,
    now: string,
  ): void {
    const { appId, manifestRevision } = manifest;
    const encoded = JSON.stringify(definition);
    const revision = (old?.revision ?? 0) + 1;
    this.db.prepare(
      `INSERT INTO application_service_grants(
         account_id, app_id, service_id, project_id, resource, definition_json,
         manifest_revision, revision, granted_at, updated_at, revoked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(account_id, app_id, service_id) DO UPDATE SET
         project_id = excluded.project_id,
         resource = excluded.resource,
         definition_json = excluded.definition_json,
         manifest_revision = excluded.manifest_revision,
         revision = excluded.revision,
         updated_at = excluded.updated_at,
         revoked_at = NULL`,
    ).run(
      accountId,
      appId,
      definition.serviceId,
      manifest.projectId,
      definition.resource,
      encoded,
      manifestRevision,
      revision,
      old?.granted_at ?? now,
      now,
    );
  }

  list(accountId: string): ApplicationServiceCatalogEntry[] {
    return this.listEntries(accountId, "all");
  }

  private listEntries(accountId: string, catalog: "all" | "mobile"): ApplicationServiceCatalogEntry[] {
    const rows = this.db.prepare(
      `SELECT account_id, app_id, service_id, project_id, resource, definition_json,
              manifest_revision, revision, granted_at, updated_at, revoked_at
         FROM application_service_grants
        WHERE account_id = ? AND revoked_at IS NULL
        ORDER BY app_id, service_id`,
    ).all(accountId) as GrantRow[];
    const manifests = new Map<string, ApplicationManifest | null>();
    const entries: ApplicationServiceCatalogEntry[] = [];
    for (const row of rows) {
      let manifest = manifests.get(row.app_id);
      if (manifest === undefined) {
        const instance = this.instance(row.app_id);
        manifest = instance
          ? (catalog === "mobile" ? this.mobileManifest(instance) : this.manifest(instance))
          : null;
        manifests.set(row.app_id, manifest);
      }
      if (!manifest) continue;
      const entry = this.currentEntry(row, manifest);
      if (entry && (catalog === "all" || this.mobileAgents.canList(entry))) entries.push(entry);
    }
    return entries;
  }

  /** The release check runs on a read-only connection, without establishing any account grants. */
  inspectMobileApprovals() {
    const instances = this.db.prepare(
      "SELECT app_id, origin, project_id, manifest_revision, manifest_json FROM application_instances WHERE disabled_at IS NULL",
    ).all() as InstanceRow[];
    const result = { expected: this.mobileAgents.size, matched: 0, otherMobile: 0, unreadable: 0 };
    for (const row of instances) {
      const manifest = this.mobileManifest(row);
      if (!manifest) {
        result.unreadable++;
        continue;
      }
      for (const service of manifest.services) {
        if (this.mobileAgents.allowsAutomaticGrant(manifest, service)) result.matched++;
        else if (mobileAgentDeclarationKind(service)) result.otherMobile++;
      }
    }
    return result;
  }

  listCloudAgents(accountId: string): ApplicationServiceCatalogEntry[] {
    return this.transaction(() => {
      const now = new Date().toISOString();
      for (const appId of this.mobileAgents.approvedApps()) {
        const instance = this.instance(appId);
        if (!instance) continue;
        const manifest = this.mobileManifest(instance);
        if (manifest) this.ensureMobileGrants(accountId, manifest, now);
      }
      return this.listEntries(accountId, "mobile");
    });
  }

  private ensureMobileGrants(accountId: string, manifest: ApplicationManifest, now: string): void {
    for (const service of manifest.services) {
      if (!this.mobileAgents.allowsAutomaticGrant(manifest, service)) continue;
      const old = this.grant(accountId, manifest.appId, service.serviceId);
      // Both snapshots must match the same approval. A new approval cannot
      // replace a prior account decision or rebind a service to a new resource.
      if (old) {
        if (old.revoked_at !== null || old.project_id !== manifest.projectId ||
            old.resource !== service.resource || old.manifest_revision >= manifest.manifestRevision) continue;
        const { data } = applicationDeclaredServiceSchema.safeParse(parseSnapshot(old.definition_json));
        if (!data || data.serviceId !== service.serviceId ||
            !this.mobileAgents.allowsAutomaticGrant(manifest, data)) continue;
      }
      this.writeGrant(accountId, manifest, normalizeDeclaration(service), old, now);
    }
  }

  /**
   * Re-reads the exact grant and current declaration for credential issuance.
   * Revoked, foreign-resource and missing grants share a bounded not-found
   * response; a changed declaration or stale revision fails closed.
   */
  requireBinding(
    accountId: string,
    appId: string,
    serviceId: string,
    resource: string,
    expectedRevision: number,
  ): ApplicationServiceBinding {
    const entry = this.requireEntry(accountId, appId, serviceId, resource, expectedRevision);
    return {
      appId, serviceId, resource, revision: entry.revision, manifestRevision: entry.manifestRevision,
      scopes: entry.scopes.map(scope => applicationServiceScopeSchema.parse(scope)),
    };
  }

  requireEntry(
    accountId: string, appId: string, serviceId: string, resource: string, expectedRevision: number,
  ): ApplicationServiceCatalogEntry {
    const row = this.grant(accountId, appId, serviceId);
    if (!row || row.revoked_at !== null || row.resource !== resource) {
      throw failure("APPLICATION_SERVICE_NOT_FOUND", 404);
    }
    const instance = this.instance(appId);
    if (!instance) throw failure("APPLICATION_SERVICE_NOT_FOUND", 404);
    const manifest = this.manifest(instance);
    const entry = this.currentEntry(row, manifest);
    if (!entry || instance.manifest_revision !== manifest.manifestRevision ||
        new URL(entry.resource).origin !== instance.origin ||
        new URL(entry.protocol.endpoint).origin !== instance.origin) {
      throw failure("APPLICATION_SERVICE_DECLARATION_CHANGED", 409);
    }
    if (row.revision !== expectedRevision) throw failure("APPLICATION_SERVICE_CHANGED", 409);
    return entry;
  }

  revoke(
    accountId: string,
    appId: string,
    serviceId: string,
    resource: string,
    expectedRevision: number,
  ): number {
    return this.transaction(() => {
      const row = this.grant(accountId, appId, serviceId);
      if (!row || row.resource !== resource) {
        throw failure("APPLICATION_SERVICE_NOT_FOUND", 404);
      }
      if (row.revision !== expectedRevision) {
        throw failure("APPLICATION_SERVICE_CHANGED", 409);
      }
      if (row.revoked_at !== null) return row.revision;
      // A code issued before explicit revocation may not restore this grant.
      this.db.prepare("UPDATE application_oauth_codes SET consumed_at = ? WHERE account_id = ? AND app_id = ? AND consumed_at IS NULL")
        .run(new Date().toISOString(), accountId, appId);
      const revision = row.revision + 1;
      this.db.prepare(
        `UPDATE application_service_grants
            SET revision = ?, revoked_at = ?, updated_at = ?
          WHERE account_id = ? AND app_id = ? AND service_id = ?`,
      ).run(revision, new Date().toISOString(), new Date().toISOString(), accountId, appId, serviceId);
      return revision;
    });
  }
}
