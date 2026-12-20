import {
  browserHandoffExchangeRequestJsonSchema,
  changePasswordRequestJsonSchema,
  loginRequestJsonSchema,
  type BrowserHandoffExchangeRequest,
  type ChangePasswordRequest,
  type LoginRequest,
} from "@uichat-mira/cloud-auth-contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readBearerToken } from "../http/bearer.js";
import { sendAuthError } from "../http/errors.js";
import { AuthError, type AuthService } from "./auth-service.js";
import { BROWSER_CSRF_COOKIE, browserCsrfCookie, browserSessionCookie, readBrowserSessionToken, readCookie, setCookies } from "./browser-cookies.js";

function requireSameOrigin(request: FastifyRequest): void {
  const origin = request.headers.origin;
  if (origin !== `${request.protocol}://${request.host}`) {
    throw new AuthError("AUTH_REAUTH_REQUIRED", 403, "Same-origin browser request required");
  }
}

function requireBrowserCsrf(request: FastifyRequest): { token: string; csrfToken: string } {
  requireSameOrigin(request);
  const token = readBrowserSessionToken(request);
  const csrfToken = readCookie(request, BROWSER_CSRF_COOKIE);
  if (!token || !csrfToken || request.headers["x-mira-csrf"] !== csrfToken) {
    throw new AuthError("AUTH_REAUTH_REQUIRED", 401, "Re-authentication is required");
  }
  return { token, csrfToken };
}

function writeBrowserCookies(request: FastifyRequest, reply: FastifyReply, session: { sessionToken: string; expiresAt: string }, csrfToken: string): void {
  const maxAge = Math.max(0, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000));
  setCookies(reply, [browserSessionCookie(request, session.sessionToken, maxAge), browserCsrfCookie(request, csrfToken, maxAge)]);
}

function clearBrowserCookies(request: FastifyRequest, reply: FastifyReply): void {
  setCookies(reply, [browserSessionCookie(request, "", 0), browserCsrfCookie(request, "", 0)]);
}


export function registerAuthRoutes(app: FastifyInstance, authService: AuthService): void {
  app.post<{ Body: LoginRequest }>("/v1/auth/browser/login", {
    schema: { body: loginRequestJsonSchema },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      requireSameOrigin(request);
      if (request.body.device) throw new AuthError("AUTH_REAUTH_REQUIRED", 400, "Browser login cannot bind a native device");
      const account = await authService.authenticate(request.body.username, request.body.password, request.ip);
      const browser = authService.createBrowserSession(account);
      const issued = authService.issueSessionForBrowser(browser);
      const previous = readBrowserSessionToken(request);
      if (previous) authService.revokeBrowserSession(previous, "replaced");
      writeBrowserCookies(request, reply, browser, browser.csrfToken);
      return reply.code(200).send(issued);
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post("/v1/auth/browser/handoff", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      return reply.code(200).send(authService.createBrowserHandoff(readBearerToken(request)));
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post<{ Body: BrowserHandoffExchangeRequest }>(
    "/v1/auth/browser/handoff/exchange",
    {
      schema: { body: browserHandoffExchangeRequestJsonSchema },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        requireSameOrigin(request);
        const browser = authService.exchangeBrowserHandoff(request.body.code);
        const issued = authService.issueSessionForBrowser(browser);
        const previous = readBrowserSessionToken(request);
        if (previous) authService.revokeBrowserSession(previous, "replaced");
        writeBrowserCookies(request, reply, browser, browser.csrfToken);
        return reply.code(200).send(issued);
      } catch (error) {
        return sendAuthError(reply, error);
      }
    },
  );

  app.post("/v1/auth/browser/session", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const { token, csrfToken } = requireBrowserCsrf(request);
      const browser = authService.resolveBrowserSession(token, { csrfToken });
      const existingToken = request.headers.authorization ? readBearerToken(request) : undefined;
      const issued = authService.issueSessionForBrowser(browser, existingToken);
      writeBrowserCookies(request, reply, browser, csrfToken);
      return reply.code(200).send(issued);
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post("/v1/auth/browser/logout", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      requireSameOrigin(request);
      const token = readBrowserSessionToken(request);
      if (token) {
        const { csrfToken } = requireBrowserCsrf(request);
        try {
          authService.resolveBrowserSession(token, { csrfToken });
          authService.revokeBrowserSession(token);
        } catch (error) {
          if (!(error instanceof AuthError) || error.code !== "AUTH_REAUTH_REQUIRED") throw error;
        }
      }
      clearBrowserCookies(request, reply);
      return reply.code(204).send();
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post<{ Body: LoginRequest }>(
    "/v1/auth/login",
    {
      schema: {
        body: loginRequestJsonSchema,
      },
    },
    async (request, reply) => {
      try {
        const result = await authService.login(
          request.body.username,
          request.body.password,
          request.ip,
          request.body.device,
        );
        return reply.code(200).send(result);
      } catch (error) {
        return sendAuthError(reply, error);
      }
    },
  );

  app.get("/v1/auth/session", async (request, reply) => {
    try {
      return reply.code(200).send(authService.getSession(readBearerToken(request)));
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post("/v1/auth/session/renew", async (request, reply) => {
    try {
      return reply.code(200).send(authService.renewSession(readBearerToken(request)));
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post("/v1/auth/logout", async (request, reply) => {
    try {
      authService.logout(readBearerToken(request));
      return reply.code(204).send();
    } catch (error) {
      return sendAuthError(reply, error);
    }
  });

  app.post<{ Body: ChangePasswordRequest }>(
    "/v1/auth/password",
    {
      schema: {
        body: changePasswordRequestJsonSchema,
      },
    },
    async (request, reply) => {
      try {
        await authService.changePassword(
          readBearerToken(request),
          request.body.currentPassword,
          request.body.newPassword,
          request.ip,
        );
        return reply.code(204).send();
      } catch (error) {
        return sendAuthError(reply, error);
      }
    },
  );
}
