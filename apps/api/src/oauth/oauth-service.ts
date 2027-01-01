import {
  MIRA_DESKTOP_OAUTH_CLIENT_ID,
  MIRA_MOBILE_OAUTH_CLIENT_ID,
  type IssuedCloudSession,
  type ApplicationOAuthTokenRequest,
  type ApplicationOAuthRefreshRequest,
  type ApplicationOAuthRevokeRequest,
  type OAuthAuthorizationRequest,
  type OAuthTokenRequest,
} from "@uichat-mira/cloud-auth-contracts";
import type { AuthService, VerifiedBrowserAccount } from "../auth/auth-service.js";
import { issueSessionToken } from "../security/session-token.js";
import { issueAuthorizationCode, parseAuthorizationCode } from "./authorization-code.js";
import { OAuthError } from "./errors.js";
import type { OAuthRepository } from "./oauth-repository.js";
import type { LoginClient } from "../trusted-applications/login-catalog.js";
import type { CloudRepository } from "../cloud-terminal/repository.js";

export interface OAuthServiceOptions {
  cloud?: CloudRepository;
  codeTtlSeconds: number;
  sessionTtlSeconds: number;
  now?: () => Date;
}

export interface IssuedAuthorizationGrant {
  code: string;
  redirectUri: string;
  state: string;
  expiresAt: string;
}

export class OAuthService {
  private readonly now: () => Date;

  constructor(
    private readonly repository: OAuthRepository,
    private readonly authService: AuthService,
    private readonly options: OAuthServiceOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  get cloud() { return this.options.cloud; }

  resolveRegisteredClient(
    clientId: string | undefined,
    redirectUri: string | undefined,
  ): LoginClient | null {
    if (!clientId || !redirectUri) return null;
    if (clientId.startsWith("mira-cloud:")) return this.cloud?.policy.resolve(clientId, redirectUri) ?? null;
    return this.repository.resolveRegisteredClient(clientId, redirectUri) ??
      this.repository.applicationOAuth.resolveClient(clientId, redirectUri);
  }

  /**
   * Only a successful, rate-limited account/password verification performed
   * through the first-party browser form may issue a code. A caller-supplied
   * Cloud Session bearer is not an OAuth authorization decision.
   */
  async authorizeWithPassword(
    username: string,
    password: string,
    ip: string,
    request: OAuthAuthorizationRequest,
    expectedManifestRevision?: number,
  ): Promise<IssuedAuthorizationGrant> {
    return (
      await this.authorizeWithPasswordIdentity(
        username,
        password,
        ip,
        request,
        expectedManifestRevision,
      )
    ).grant;
  }

  /**
   * Password verification plus code issuance, returning the verified account
   * so the browser route can establish its SSO identity session without
   * re-verifying the password.
   */
  async authorizeWithPasswordIdentity(
    username: string,
    password: string,
    ip: string,
    request: OAuthAuthorizationRequest,
    expectedManifestRevision?: number,
  ): Promise<{ grant: IssuedAuthorizationGrant; account: VerifiedBrowserAccount }> {
    const client = this.resolveRegisteredClient(request.client_id, request.redirect_uri);
    if (!client) {
      throw new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 400, "OAuth client or redirect URI is not registered");
    }
    const account = await this.authService.authenticate(username, password, ip);
    return {
      account,
      grant: this.issueForClient(client, account.id, request, expectedManifestRevision, account.passwordVersion),
    };
  }

  /**
   * Issue for an already-verified first-party browser identity. This is an
   * authorization decision only after the user explicitly confirms it; an
   * existing cookie alone must not create a code.
   */
  authorizeWithAccount(
    accountId: string,
    request: OAuthAuthorizationRequest,
    expectedManifestRevision?: number,
  ): IssuedAuthorizationGrant {
    const client = this.resolveRegisteredClient(request.client_id, request.redirect_uri);
    if (!client) {
      throw new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 400, "OAuth client or redirect URI is not registered");
    }
    return this.issueForClient(client, accountId, request, expectedManifestRevision);
  }

  private issueForClient(
    client: LoginClient,
    accountId: string,
    request: OAuthAuthorizationRequest,
    expectedManifestRevision?: number,
    passwordVersion?: number,
  ): IssuedAuthorizationGrant {
    if (client.platform === "cloud") {
      if (!this.cloud) throw invalidGrant();
      return this.cloud.authorize(accountId, request, this.options.codeTtlSeconds, passwordVersion);
    }
    if (client.platform === "web") {
      return this.repository.applicationOAuth.issue(
        accountId, request, this.now(), this.options.codeTtlSeconds,
        expectedManifestRevision ?? client.manifestRevision,
      );
    }
    return this.issueForAccount(accountId, request);
  }

  /**
   * Redeem one authorization code as the receiving installation. The returned
   * value is the existing Cloud Session authority, not a separate access or
   * refresh token: renew, logout, device revoke and service credentials work
   * through the same session/repository checks as password login.
   *
   * Invalid grants share a response. A verified native-client grant can distinguish
   * a revoked installation in its own account so the owner can re-enroll it.
   */
  exchangeAuthorizationCode(request: OAuthTokenRequest): IssuedCloudSession {
    const parsed = parseAuthorizationCode(request.code);
    if (!parsed) throw invalidGrant();

    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + this.options.sessionTtlSeconds * 1000,
    ).toISOString();
    const issued = issueSessionToken();

    const exchanged = this.repository.exchangeAuthorizationCode({
      codeId: parsed.id,
      codeSecret: parsed.secret,
      clientId: request.client_id,
      redirectUri: request.redirect_uri,
      codeVerifier: request.code_verifier,
      installationId: request.installation_id.toLowerCase(),
      platform: request.platform,
      now: nowIso,
      sessionId: issued.id,
      sessionSecretHash: issued.secretHash,
      sessionExpiresAt: expiresAt,
    });
    if (!exchanged.ok) {
      if (exchanged.reason === "device_revoked" &&
          (request.client_id === MIRA_DESKTOP_OAUTH_CLIENT_ID ||
           request.client_id === MIRA_MOBILE_OAUTH_CLIENT_ID)) {
        throw new OAuthError("OAUTH_DEVICE_REVOKED", 400, "This Mira installation has been revoked");
      }
      throw invalidGrant();
    }

    return {
      sessionToken: issued.token,
      account: {
        id: exchanged.value.accountId,
        username: exchanged.value.accountUsername,
      },
      expiresAt,
      deviceId: exchanged.value.deviceId,
    };
  }

  exchangeApplicationCode(request: ApplicationOAuthTokenRequest) {
    return this.repository.applicationOAuth.exchange(request, this.now(), this.options.sessionTtlSeconds);
  }

  refreshApplicationToken(request: ApplicationOAuthRefreshRequest) {
    return this.repository.applicationOAuth.refresh(request, this.now(), this.options.sessionTtlSeconds);
  }

  revokeApplicationToken(request: ApplicationOAuthRevokeRequest) {
    this.repository.applicationOAuth.revokeToken(request, this.now());
  }

  private issueForAccount(accountId: string, request: OAuthAuthorizationRequest): IssuedAuthorizationGrant {
    const client = this.resolveRegisteredClient(
      request.client_id,
      request.redirect_uri,
    );
    if (!client) {
      throw new OAuthError(
        "OAUTH_UNAUTHORIZED_CLIENT",
        400,
        "OAuth client or redirect URI is not registered",
      );
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + this.options.codeTtlSeconds * 1000,
    ).toISOString();
    const issued = issueAuthorizationCode();

    const created = this.repository.createAuthorizationCodeIfAccountActive({
      id: issued.id,
      accountId,
      clientId: client.clientId,
      redirectUri: request.redirect_uri,
      codeChallenge: request.code_challenge,
      codeChallengeMethod: "S256",
      secretHash: issued.secretHash,
      expiresAt,
      now: nowIso,
    });
    if (!created) {
      throw new OAuthError(
        "OAUTH_REAUTH_REQUIRED",
        401,
        "Re-authentication is required",
      );
    }

    return {
      code: issued.code,
      redirectUri: request.redirect_uri,
      state: request.state,
      expiresAt,
    };
  }
}

function invalidGrant(): OAuthError {
  return new OAuthError(
    "OAUTH_INVALID_GRANT",
    400,
    "Authorization code cannot be exchanged",
  );
}
