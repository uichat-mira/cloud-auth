import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  cloudIdentitySchema, cloudTokenResponseSchema,
  type ApplicationOAuthTokenRequest, type OAuthAuthorizationRequest,
} from "@uichat-mira/cloud-auth-contracts";
import { issueAuthorizationCode } from "../oauth/authorization-code.js";
import { OAuthError } from "../oauth/errors.js";
import { verifyPkceS256 } from "../oauth/pkce.js";
import { registrationHash, sha256, type CloudClient, type CloudPolicy } from "./policy.js";

const DAY = 86400;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const opaque = (prefix: string) => prefix + "." + randomBytes(32).toString("base64url");
const invalid = () => new OAuthError("OAUTH_INVALID_GRANT", 400, "Invalid cloud grant");
export const expired = () => new OAuthError("OAUTH_REAUTH_REQUIRED", 401, "Cloud sign-in required");

interface Terminal {
  id: string;
  account_id: string;
  purpose: "interactive" | "offline";
  access_until: number;
  absolute_until: number;
}

function identity(row: Terminal, client: CloudClient) {
  return cloudIdentitySchema.parse({
    issuer: "mira:cloud-auth", subject: row.account_id, terminalId: row.id, purpose: row.purpose,
    audience: client.clientId, deploymentId: client.deploymentId, expiresAt: iso(row.access_until),
  });
}

export class CloudRepository {
  constructor(
    private readonly db: DatabaseSync,
    readonly policy: CloudPolicy,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.transaction(false, now => {
      for (const client of policy.config.clients) {
        if (db.prepare("SELECT 1 FROM application_instances WHERE json_extract(manifest_json, '$.oauth.clientId') = ?")
          .get(client.clientId)) throw new Error("Cloud client conflicts with an application");
      }
      const previous = db.prepare("SELECT digest FROM cloud_terminal_config").get();
      if (previous?.digest === policy.digest) return;
      // Fence workers still running an old configuration. Reverting a deployment must
      // never restore its old codes or sessions. Compatibility changes preserve both.
      const active = JSON.stringify(policy.config.clients.map(registrationHash));
      db.prepare("DELETE FROM cloud_terminal_codes WHERE client_hash NOT IN (SELECT value FROM json_each(?))").run(active);
      db.prepare(`UPDATE cloud_terminals SET revoked_at=?, revoke_reason='deployment'
        WHERE revoked_at IS NULL AND client_hash NOT IN (SELECT value FROM json_each(?))`).run(now, active);
      db.prepare("INSERT OR REPLACE INTO cloud_terminal_config VALUES (1, ?)").run(policy.digest);
    }, true);
  }

  private transaction<T>(readOnly: boolean, work: (now: number) => T, initialize = false): T {
    this.db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      if (!initialize && this.db.prepare("SELECT digest FROM cloud_terminal_config").get()?.digest !== this.policy.digest) {
        throw expired();
      }
      const result = work(Math.floor(this.clock().getTime() / 1000));
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  authorize(accountId: string, request: OAuthAuthorizationRequest, ttl: number, version?: number) {
    const client = this.policy.resolve(request.client_id, request.redirect_uri);
    if (!client?.registration) throw invalid();
    const fingerprint = client.registration;
    return this.transaction(false, now => {
      const account = this.db.prepare(`SELECT password_version FROM accounts
        WHERE id=? AND is_allowed=1 AND disabled_at IS NULL`).get(accountId);
      if (!account || (version !== undefined && version !== account.password_version)) throw expired();
      const { code } = issueAuthorizationCode();
      this.db.prepare("DELETE FROM cloud_terminal_codes WHERE expires_at<=?").run(now);
      this.db.prepare("DELETE FROM cloud_terminals WHERE idle_until<=?").run(now);
      this.db.prepare(`INSERT INTO cloud_terminal_codes
        (code_hash,account_id,client_hash,challenge,purpose,expires_at) VALUES (?,?,?,?,?,?)`)
        .run(sha256(code), accountId, fingerprint, request.code_challenge,
          request.scope === "offline_access" ? "offline" : "interactive", now + ttl);
      return { code, redirectUri: request.redirect_uri, state: request.state, expiresAt: iso(now + ttl) };
    });
  }

  exchange(client: CloudClient, request: ApplicationOAuthTokenRequest) {
    if (client.clientId !== request.client_id || client.redirectUri !== request.redirect_uri) throw invalid();
    return this.transaction(false, now => {
      const code = this.db.prepare(`SELECT account_id,purpose,challenge FROM cloud_terminal_codes c
        JOIN accounts a ON a.id=c.account_id WHERE code_hash=? AND client_hash=? AND expires_at>?
        AND a.is_allowed=1 AND a.disabled_at IS NULL`)
        .get(sha256(request.code), registrationHash(client), now) as
        { account_id: string; purpose: Terminal["purpose"]; challenge: string } | undefined;
      if (!code || !verifyPkceS256(request.code_verifier, code.challenge)) throw invalid();
      this.db.prepare("DELETE FROM cloud_terminal_codes WHERE code_hash=?").run(sha256(request.code));
      const family = { id: randomUUID(), account_id: code.account_id, purpose: code.purpose,
        absolute_until: now + (code.purpose === "offline" ? 365 * DAY : 3600), access_until: now + 3600 };
      return this.issue(client, family, now, true);
    });
  }

  private issue(client: CloudClient, family: Terminal, now: number, create: boolean) {
    const access = opaque("mta_v1");
    const until = Math.min(family.absolute_until, now + 3600);
    const idle = Math.min(family.absolute_until, now + 90 * DAY);
    if (create) {
      this.db.prepare(`INSERT INTO cloud_terminals
        (id,account_id,client_id,client_hash,purpose,created_at,access_hash,access_until,idle_until,absolute_until)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(family.id, family.account_id, client.clientId, registrationHash(client),
          family.purpose, now, sha256(access), until, idle, family.absolute_until);
    } else {
      this.db.prepare("UPDATE cloud_terminals SET access_hash=?,access_until=?,idle_until=? WHERE id=?")
        .run(sha256(access), until, idle, family.id);
    }
    const token = { ...identity({ ...family, access_until: until }, client),
      access_token: access, token_type: "Bearer", expires_in: until - now };
    if (family.purpose === "interactive") return cloudTokenResponseSchema.parse(token);
    const refresh = opaque("mtr_v1");
    this.db.prepare("INSERT INTO cloud_terminal_refresh (terminal_id,token_hash) VALUES (?,?)")
      .run(family.id, sha256(refresh));
    return cloudTokenResponseSchema.parse({ ...token, scope: "offline_access", refresh_token: refresh,
      refreshExpiresAt: iso(idle), refreshAbsoluteExpiresAt: iso(family.absolute_until) });
  }

  refresh(client: CloudClient, refresh: string) {
    const token = this.transaction(false, now => {
      const row = this.db.prepare(`SELECT t.*, r.consumed_at FROM cloud_terminal_refresh r
        JOIN cloud_terminals t ON t.id=r.terminal_id JOIN accounts a ON a.id=t.account_id
        WHERE r.token_hash=? AND t.client_hash=? AND t.revoked_at IS NULL AND t.purpose='offline'
        AND t.idle_until>? AND t.absolute_until>? AND a.is_allowed=1 AND a.disabled_at IS NULL`)
        .get(sha256(refresh), registrationHash(client), now, now) as (Terminal & { consumed_at: number | null }) | undefined;
      if (!row) throw invalid();
      if (row.consumed_at !== null) {
        this.db.prepare("UPDATE cloud_terminals SET revoked_at=?,revoke_reason='replay' WHERE id=?").run(now, row.id);
        return null; // Commit the revocation before reporting invalid_grant.
      }
      this.db.prepare("UPDATE cloud_terminal_refresh SET consumed_at=? WHERE token_hash=?").run(now, sha256(refresh));
      return this.issue(client, row, now, false);
    });
    if (!token) throw invalid();
    return token;
  }

  withSession<T>(client: CloudClient, access: string, readOnly: boolean,
    work: (session: ReturnType<typeof identity>, now: number) => T): T {
    return this.transaction(readOnly, now => {
      const row = this.db.prepare(`SELECT t.* FROM cloud_terminals t JOIN accounts a ON a.id=t.account_id
        WHERE t.access_hash=? AND t.client_hash=? AND t.revoked_at IS NULL AND t.access_until>?
        AND t.idle_until>? AND t.absolute_until>? AND a.is_allowed=1 AND a.disabled_at IS NULL`)
        .get(sha256(access), registrationHash(client), now, now, now) as Terminal | undefined;
      if (!row) throw expired();
      return work(identity(row, client), now);
    });
  }

  revoke(client: CloudClient, token: string) {
    this.transaction(false, now => {
      this.db.prepare(`UPDATE cloud_terminals SET revoked_at=?,revoke_reason='client'
        WHERE client_hash=? AND revoked_at IS NULL AND (access_hash=? OR
          id IN (SELECT terminal_id FROM cloud_terminal_refresh WHERE token_hash=?))`)
        .run(now, registrationHash(client), sha256(token), sha256(token));
    });
  }

  listOwned(accountId: string) {
    return this.transaction(true, now => this.db.prepare(`SELECT id AS terminalId,client_id AS clientId,purpose,
      created_at AS createdAt,idle_until AS expiresAt FROM cloud_terminals
      WHERE account_id=? AND revoked_at IS NULL AND idle_until>? ORDER BY created_at DESC`).all(accountId, now)
      .map(row => ({
        ...row, displayName: this.policy.config.clients.find(c => c.clientId === row.clientId)?.displayName,
        createdAt: iso(Number(row.createdAt)), expiresAt: iso(Number(row.expiresAt)),
      })));
  }

  revokeOwned(accountId: string, terminalId: string) {
    this.transaction(false, now => {
      this.db.prepare(`UPDATE cloud_terminals SET revoked_at=?, revoke_reason='owner'
        WHERE account_id=? AND id=? AND revoked_at IS NULL`).run(now, accountId, terminalId);
    });
  }
}
