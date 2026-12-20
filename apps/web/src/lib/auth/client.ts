import {
  cloudSessionSchema,
  issuedCloudSessionSchema,
  type ChangePasswordRequest,
  type CloudSession,
  type IssuedCloudSession,
  type LoginRequest,
} from "@uichat-mira/cloud-auth-contracts";
import {
  authenticatedRequest,
  bearerHeaders,
  createHttpTransport,
  type FailedResponse,
} from "@/lib/http/transport";
import {
  CloudAuthError,
  createAuthFailure,
  failureFromErrorResponse,
  parseRetryAfterSeconds,
} from "./errors";

export interface CloudAuthClient {
  login(request: LoginRequest): Promise<IssuedCloudSession>;
  exchangeBrowserHandoff(code: string): Promise<IssuedCloudSession>;
  getSession(sessionToken: string): Promise<CloudSession>;
  hasBrowserSession(): boolean;
  restoreBrowserSession(sessionToken?: string): Promise<IssuedCloudSession>;
  renewSession(sessionToken: string): Promise<IssuedCloudSession>;
  changePassword(sessionToken: string, request: ChangePasswordRequest): Promise<void>;
  logout(sessionToken: string): Promise<void>;
  logoutBrowserSession(): Promise<void>;
}

export interface CreateCloudAuthClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

export function createCloudAuthClient(options: CreateCloudAuthClientOptions = {}): CloudAuthClient {
  const transport = createHttpTransport({
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    hooks: {
      networkUnavailable: () => new CloudAuthError(createAuthFailure("network_unavailable")),
      malformedResponse: (status) =>
        new CloudAuthError(createAuthFailure("malformed_response", { status })),
      responseFailed: failedResponseToError,
    },
  });

  function login(request: LoginRequest): Promise<IssuedCloudSession> {
    return transport.json(
      "/v1/auth/browser/login",
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
      },
      issuedCloudSessionSchema,
    );
  }

  function exchangeBrowserHandoff(code: string): Promise<IssuedCloudSession> {
    return transport.json(
      "/v1/auth/browser/handoff/exchange",
      {
        method: "POST",
        credentials: "include",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ code }),
      },
      issuedCloudSessionSchema,
    );
  }

  function getSession(sessionToken: string): Promise<CloudSession> {
    return transport.json(
      "/v1/auth/session",
      authenticatedRequest("GET", sessionToken),
      cloudSessionSchema,
    );
  }

  function hasBrowserSession(): boolean {
    return readBrowserCsrfCookie() !== null;
  }

  /**
   * The browser SSO identity is an HttpOnly cookie. Restore asks the service to
   * renew that identity and mint the Portal's normal Cloud Session bearer.
   */
  function restoreBrowserSession(sessionToken?: string): Promise<IssuedCloudSession> {
    const csrfToken = readBrowserCsrfCookie();
    if (!csrfToken) {
      return Promise.reject(new CloudAuthError(createAuthFailure("reauth_required")));
    }
    return transport.json(
      "/v1/auth/browser/session",
      browserRequest(csrfToken, sessionToken),
      issuedCloudSessionSchema,
    );
  }

  function logoutBrowserSession(): Promise<void> {
    const csrfToken = readBrowserCsrfCookie();
    if (!csrfToken) return Promise.resolve();
    return transport.empty("/v1/auth/browser/logout", browserRequest(csrfToken), 204);
  }

  function renewSession(sessionToken: string): Promise<IssuedCloudSession> {
    return transport.json(
      "/v1/auth/session/renew",
      authenticatedRequest("POST", sessionToken),
      issuedCloudSessionSchema,
    );
  }

  function logout(sessionToken: string): Promise<void> {
    return transport.empty("/v1/auth/logout", authenticatedRequest("POST", sessionToken), 204);
  }

  function changePassword(sessionToken: string, request: ChangePasswordRequest): Promise<void> {
    return transport.empty(
      "/v1/auth/password",
      {
        method: "POST",
        headers: {
          ...bearerHeaders(sessionToken),
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
      },
      204,
    );
  }

  return {
    login,
    exchangeBrowserHandoff,
    getSession,
    hasBrowserSession,
    restoreBrowserSession,
    renewSession,
    changePassword,
    logout,
    logoutBrowserSession,
  };
}

function browserRequest(csrfToken: string, sessionToken?: string): RequestInit {
  return {
    method: "POST",
    credentials: "include",
    headers: {
      accept: "application/json",
      "x-mira-csrf": csrfToken,
      ...(sessionToken ? bearerHeaders(sessionToken) : {}),
    },
  };
}

function readBrowserCsrfCookie(): string | null {
  if (typeof document === "undefined") return null;
  const prefix = "mira_browser_csrf=";
  const values = document.cookie
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(prefix))
    .map((cookie) => cookie.slice(prefix.length));
  if (values.length !== 1) return null;
  const token = values[0];
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/**
 * Auth failures are classified from the canonical `AUTH_*` envelope; the
 * `Retry-After` header is kept so the UI can count down a rate limit. A
 * non-JSON body cannot carry that envelope, which is itself a malformed
 * response rather than a policy decision.
 */
function failedResponseToError(response: FailedResponse): CloudAuthError {
  if (!response.bodyParsed) {
    return new CloudAuthError(createAuthFailure("malformed_response", { status: response.status }));
  }

  return new CloudAuthError(
    failureFromErrorResponse(
      response.status,
      response.body,
      parseRetryAfterSeconds(response.headers.get("retry-after")),
    ),
  );
}
