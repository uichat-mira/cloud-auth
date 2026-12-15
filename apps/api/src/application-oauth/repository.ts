import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  applicationManifestSchema, oauthClientIdSchema, findFirstPartyOAuthClient, WHO_YOU_WEB_OAUTH_CLIENT_ID,
  type ApplicationOAuthIdentity, type ApplicationOAuthProfile, type ApplicationOAuthTokenRequest,
  type ApplicationOAuthTokenResponse, type ApplicationOAuthLongTokenResponse, type ApplicationOAuthRefreshRequest,
  type ApplicationOAuthRevokeRequest, type OAuthAuthorizationRequest,
} from "@uichat-mira/cloud-auth-contracts";
import { ApplicationServiceRepository } from "../application-services/repository.js";
import { issueAuthorizationCode, parseAuthorizationCode, verifyAuthorizationCodeSecret } from "../oauth/authorization-code.js";
import { verifyPkceS256 } from "../oauth/pkce.js";
import { OAuthError } from "../oauth/errors.js";
import type { LoginClient } from "../trusted-applications/login-catalog.js";

type Instance = {
  app_id: string; origin: string; manifest_revision: number; manifest_json: string;
};
type Code = {
  id: string; account_id: string; app_id: string; client_id: string; redirect_uri: string;
  manifest_revision: number; code_challenge: string; secret_hash: string; expires_at: string; consumed_at: string | null;
  offline_access: number;
};
type Session = {
  id: string; account_id: string; app_id: string; client_id: string; manifest_revision: number;
  secret_hash: string; expires_at: string; revoked_at: string | null; refresh_family_id: string | null;
};
type RefreshFamily = { id: string; idle_expires_at: string; absolute_expires_at: string };
type RefreshToken = { id: string; family_id: string; secret_hash: string; consumed_at: string | null };
const REFRESH_IDLE_MS = 90 * 86_400_000;
const REFRESH_ABSOLUTE_MS = 365 * 86_400_000;

const invalid = () => new OAuthError("OAUTH_INVALID_GRANT", 400, "OAuth grant is not active");
const unauthorized = () => new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 400, "OAuth client or redirect URI is not registered");
const reauth = () => new OAuthError("OAUTH_REAUTH_REQUIRED", 401, "Application session is not active");
const hash = (secret: string) => createHash("sha256").update("mira-application-session:").update(secret).digest("hex");
const refreshHash = (secret: string) => createHash("sha256").update("mira-application-refresh:").update(secret).digest("hex");

function matchesHash(actualHash: string, expectedHash: string): boolean {
  const actual = Buffer.from(actualHash, "hex"), expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class ApplicationOAuthRepository {
  constructor(private readonly db: DatabaseSync) {}

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = work(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private activeAccount(accountId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM accounts WHERE id = ? AND is_allowed = 1 AND disabled_at IS NULL").get(accountId);
  }

  private instance(clientId: string): Instance | null {
    if (findFirstPartyOAuthClient(clientId) || clientId === WHO_YOU_WEB_OAUTH_CLIENT_ID ||
        !oauthClientIdSchema.safeParse(clientId).success) return null;
    const rows = this.db.prepare(
      "SELECT app_id, origin, manifest_revision, manifest_json FROM application_instances WHERE disabled_at IS NULL AND json_extract(manifest_json, '$.oauth.clientId') = ? LIMIT 2",
    ).all(clientId) as Instance[];
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    if (clientId.startsWith("https:") && new URL(clientId).origin !== row.origin) return null;
    return row;
  }

  private resolve(clientId: string, redirectUri: string): { row: Instance; client: LoginClient } | null {
    const row = this.instance(clientId);
    if (!row) return null;
    const manifest = applicationManifestSchema.parse(JSON.parse(row.manifest_json));
    if (manifest.appId !== row.app_id || manifest.manifestRevision !== row.manifest_revision ||
        !manifest.oauth.redirectUris.includes(redirectUri) || new URL(redirectUri).origin !== row.origin) return null;
    return { row, client: { clientId, platform: "web", redirectUris: manifest.oauth.redirectUris,
      displayName: manifest.name, appId: row.app_id, origin: row.origin, manifestRevision: row.manifest_revision,
      ...(manifest.iconUrl ? { iconUrl: manifest.iconUrl } : {}),
      serviceLabels: manifest.services.map(service => service.name + (service.scopes.length ? " (" + service.scopes.join(", ") + ")" : "")) } };
  }

  resolveClient(clientId: string, redirectUri: string): LoginClient | null {
    return this.resolve(clientId, redirectUri)?.client ?? null;
  }

  issue(accountId: string, request: OAuthAuthorizationRequest, now: Date, ttl: number, expectedRevision: number | undefined) {
    return this.transaction(() => {
      const binding = this.resolve(request.client_id, request.redirect_uri);
      if (!binding || binding.row.manifest_revision !== expectedRevision) throw unauthorized();
      if (!this.activeAccount(accountId)) throw reauth();
      const issued = issueAuthorizationCode();
      const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();
      this.db.prepare("INSERT INTO application_oauth_codes (id, account_id, app_id, client_id, redirect_uri, manifest_revision, code_challenge, secret_hash, expires_at, offline_access) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        issued.id, accountId, binding.row.app_id, request.client_id, request.redirect_uri,
        binding.row.manifest_revision, request.code_challenge, issued.secretHash, expiresAt, request.scope === "offline_access" ? 1 : 0,
      );
      return { code: issued.code, redirectUri: request.redirect_uri, state: request.state, expiresAt };
    });
  }

  exchange(request: ApplicationOAuthTokenRequest, now: Date, ttl: number): ApplicationOAuthTokenResponse | ApplicationOAuthLongTokenResponse {
    const parsed = parseAuthorizationCode(request.code);
    if (!parsed) throw invalid();
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM application_oauth_codes WHERE id = ?").get(parsed.id) as Code | undefined;
      const binding = this.resolve(request.client_id, request.redirect_uri);
      const current = now.toISOString();
      if (!row || !binding || row.consumed_at !== null || row.expires_at <= current ||
          row.app_id !== binding.row.app_id || row.manifest_revision !== binding.row.manifest_revision ||
          row.client_id !== request.client_id || row.redirect_uri !== request.redirect_uri ||
          !this.activeAccount(row.account_id) ||
          !verifyAuthorizationCodeSecret(parsed.secret, row.secret_hash) ||
          !verifyPkceS256(request.code_verifier, row.code_challenge)) throw invalid();

      if (this.db.prepare("UPDATE application_oauth_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL")
        .run(current, row.id).changes !== 1) throw invalid();
      // Only an explicit authorization code exchange may establish service grants.
      new ApplicationServiceRepository(this.db).establishLoginGrants(
        row.account_id, row.app_id, row.manifest_revision, current,
      );
      const access = this.issueAccess(row, now, ttl);
      if (!row.offline_access) return access;
      this.pruneRefreshHistory(current);
      const id = access.access_token.split(".")[1]!;
      const absolute = new Date(now.getTime() + REFRESH_ABSOLUTE_MS).toISOString();
      const idle = new Date(now.getTime() + REFRESH_IDLE_MS).toISOString();
      // The initial access session is the family anchor. Existing application,
      // account and password revocation transactions already revoke this row,
      // even after its access token expires. No parallel grant authority.
      this.db.prepare("INSERT INTO application_oauth_refresh_families (id, idle_expires_at, absolute_expires_at) VALUES (?, ?, ?)").run(id, idle, absolute);
      this.db.prepare("UPDATE application_oauth_sessions SET refresh_family_id = ? WHERE id = ?").run(id, id);
      return this.withRefresh(access, { id, idle_expires_at: idle, absolute_expires_at: absolute });
    });
  }

  private issueAccess(
    binding: Pick<Session, "account_id" | "app_id" | "client_id" | "manifest_revision">,
    now: Date, ttl: number, family?: RefreshFamily,
  ): ApplicationOAuthTokenResponse {
    const id = randomBytes(16).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    const lifetime = Math.min(ttl, 3600, family ? Math.floor((Date.parse(family.idle_expires_at) - now.getTime()) / 1000) : 3600);
    if (lifetime <= 0) throw invalid();
    const expiresAt = new Date(now.getTime() + lifetime * 1000).toISOString();
    this.db.prepare("INSERT INTO application_oauth_sessions (id, account_id, app_id, client_id, manifest_revision, secret_hash, expires_at, refresh_family_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, binding.account_id, binding.app_id, binding.client_id, binding.manifest_revision, hash(secret), expiresAt, family?.id ?? null);
    return { access_token: "mas_v1." + id + "." + secret, token_type: "Bearer",
      expires_in: lifetime, expiresAt, issuer: "mira:cloud-auth", subject: binding.account_id,
      audience: binding.client_id, appId: binding.app_id };
  }

  private withRefresh(access: ApplicationOAuthTokenResponse, family: RefreshFamily): ApplicationOAuthLongTokenResponse {
    const id = randomBytes(16).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT INTO application_oauth_refresh_tokens (id, family_id, secret_hash) VALUES (?, ?, ?)").run(id, family.id, refreshHash(secret));
    return { ...access, scope: "offline_access", refresh_token: "mar_v1." + id + "." + secret,
      refreshExpiresAt: family.idle_expires_at, refreshAbsoluteExpiresAt: family.absolute_expires_at };
  }

  private refreshRecord(token: string): RefreshToken | undefined {
    const match = /^mar_v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match) return;
    const row = this.db.prepare("SELECT * FROM application_oauth_refresh_tokens WHERE id = ?").get(match[1]!) as RefreshToken | undefined;
    if (row && matchesHash(refreshHash(match[2]!), row.secret_hash)) return row;
  }

  private familyAnchor(id: string): Session | undefined {
    return this.db.prepare("SELECT * FROM application_oauth_sessions WHERE id = ? AND refresh_family_id = ?").get(id, id) as Session | undefined;
  }

  private activeFamily(id: string, now: string): { family: RefreshFamily; anchor: Session } | null {
    const anchor = this.familyAnchor(id);
    const family = this.db.prepare("SELECT * FROM application_oauth_refresh_families WHERE id = ?").get(id) as RefreshFamily | undefined;
    if (!anchor || !family || anchor.revoked_at !== null ||
        family.idle_expires_at <= now || family.absolute_expires_at <= now ||
        !this.activeAccount(anchor.account_id)) return null;
    const instance = this.instance(anchor.client_id);
    if (!instance || instance.app_id !== anchor.app_id || instance.manifest_revision !== anchor.manifest_revision) return null;
    return { family, anchor };
  }

  private revokeFamily(id: string, now: string): void {
    this.db.prepare("UPDATE application_oauth_sessions SET revoked_at = ? WHERE refresh_family_id = ? AND revoked_at IS NULL").run(now, id);
  }

  private pruneRefreshHistory(now: string): void {
    // Keep all digests of a live family for replay detection. Expired or revoked
    // families can no longer mint access tokens; their history is dispensable.
    this.db.prepare(`DELETE FROM application_oauth_refresh_tokens WHERE family_id IN (
      SELECT f.id FROM application_oauth_refresh_families f JOIN application_oauth_sessions a ON a.id = f.id
       WHERE f.absolute_expires_at <= ? OR f.idle_expires_at <= ? OR a.revoked_at IS NOT NULL)`).run(now, now);
  }

  refresh(request: ApplicationOAuthRefreshRequest, now: Date, ttl: number): ApplicationOAuthLongTokenResponse {
    const current = now.toISOString();
    const result = this.transaction(() => {
      const token = this.refreshRecord(request.refresh_token);
      if (!token) throw invalid();
      const active = this.activeFamily(token.family_id, current);
      if (!active || active.anchor.client_id !== request.client_id) throw invalid();
      if (token.consumed_at !== null) {
        // Commit revocation before returning the invalid_grant response.
        // Throwing inside the transaction would undo the replay response.
        this.revokeFamily(token.family_id, current);
        return null;
      }
      if (this.db.prepare("UPDATE application_oauth_refresh_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL").run(current, token.id).changes !== 1) throw invalid();
      const family = { ...active.family, idle_expires_at: new Date(Math.min(now.getTime() + REFRESH_IDLE_MS, Date.parse(active.family.absolute_expires_at))).toISOString() };
      this.db.prepare("UPDATE application_oauth_refresh_families SET idle_expires_at = ? WHERE id = ?").run(family.idle_expires_at, family.id);
      // Refresh is identity renewal, never a service grant establishment.
      const access = this.issueAccess(active.anchor, now, ttl, family);
      this.pruneRefreshHistory(current);
      return this.withRefresh(access, family);
    });
    if (!result) throw invalid();
    return result;
  }

  revokeToken(request: ApplicationOAuthRevokeRequest, now: Date): void {
    this.transaction(() => {
      const token = this.refreshRecord(request.token);
      if (token) {
        const anchor = this.familyAnchor(token.family_id);
        if (anchor?.client_id === request.client_id) this.revokeFamily(token.family_id, now.toISOString());
        return;
      }
      const match = /^mas_v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(request.token);
      if (!match) return;
      const row = this.db.prepare("SELECT * FROM application_oauth_sessions WHERE id = ?").get(match[1]!) as Session | undefined;
      if (!row || row.client_id !== request.client_id || !matchesHash(hash(match[2]!), row.secret_hash)) return;
      if (row.refresh_family_id) this.revokeFamily(row.refresh_family_id, now.toISOString());
      else this.db.prepare("UPDATE application_oauth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now.toISOString(), row.id);
    });
  }

  private session(token: string, now: Date): Session {
    const match = /^mas_v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match) throw reauth();
    const row = this.db.prepare("SELECT * FROM application_oauth_sessions WHERE id = ?").get(match[1]!) as Session | undefined;
    if (!row || row.revoked_at !== null || row.expires_at <= now.toISOString() ||
        !this.activeAccount(row.account_id)) throw reauth();
    if (!matchesHash(hash(match[2]!), row.secret_hash)) throw reauth();
    if (row.refresh_family_id && !this.activeFamily(row.refresh_family_id, now.toISOString())) throw reauth();
    const instance = this.instance(row.client_id);
    if (!instance || instance.app_id !== row.app_id || instance.manifest_revision !== row.manifest_revision) throw reauth();
    return row;
  }

  identity(token: string, now: Date): ApplicationOAuthIdentity {
    const row = this.session(token, now);
    return { issuer: "mira:cloud-auth", subject: row.account_id, audience: row.client_id,
      appId: row.app_id, expiresAt: row.expires_at };
  }

  profile(token: string, now: Date): ApplicationOAuthProfile {
    const row = this.session(token, now);
    const account = this.db.prepare("SELECT username FROM accounts WHERE id = ? AND is_allowed = 1 AND disabled_at IS NULL")
      .get(row.account_id) as { username: string } | undefined;
    if (!account) throw reauth();
    return { subject: row.account_id, preferred_username: account.username };
  }

  logout(token: string, now: Date): void {
    this.transaction(() => {
      const row = this.session(token, now);
      if (row.refresh_family_id) this.revokeFamily(row.refresh_family_id, now.toISOString());
      else this.db.prepare("UPDATE application_oauth_sessions SET revoked_at = ? WHERE id = ?").run(now.toISOString(), row.id);
    });
  }

  revoke(accountId: string, appId: string, now: Date): void {
    this.transaction(() => {
      const time = now.toISOString();
      this.db.prepare("UPDATE application_oauth_codes SET consumed_at = ? WHERE account_id = ? AND app_id = ? AND consumed_at IS NULL").run(time, accountId, appId);
      this.db.prepare("UPDATE application_oauth_sessions SET revoked_at = ? WHERE account_id = ? AND app_id = ? AND revoked_at IS NULL").run(time, accountId, appId);
      this.db.prepare("UPDATE application_service_grants SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND app_id = ? AND revoked_at IS NULL").run(time, time, accountId, appId);
    });
  }

  setDisabled(ownerId: string, appId: string, disabled: boolean, now: Date): void {
    this.transaction(() => {
      const time = now.toISOString();
      if (this.db.prepare("UPDATE application_instances SET disabled_at = ?, updated_at = ? WHERE app_id = ? AND owner_account_id = ?")
        .run(disabled ? time : null, time, appId, ownerId).changes !== 1) throw unauthorized();
      if (!disabled) return;
      this.db.prepare("UPDATE application_oauth_codes SET consumed_at = ? WHERE app_id = ? AND consumed_at IS NULL").run(time, appId);
      this.db.prepare("UPDATE application_oauth_sessions SET revoked_at = ? WHERE app_id = ? AND revoked_at IS NULL").run(time, appId);
      this.db.prepare("UPDATE application_service_grants SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE app_id = ? AND revoked_at IS NULL").run(time, time, appId);
    });
  }
}
