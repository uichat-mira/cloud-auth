import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  applicationIdSchema, ownedTerminalListSchema, cloudCatalogSchema, cloudCredentialRequestSchema, serviceIdSchema,
} from "@uichat-mira/cloud-auth-contracts";
import { ApplicationServiceError, type ApplicationServiceRepository } from "../application-services/repository.js";
import { AuthError, type AuthService } from "../auth/auth-service.js";
import { readBearerToken } from "../http/bearer.js";
import { OAuthError } from "../oauth/errors.js";
import { ServiceCredentialRequestError } from "../service-credentials/errors.js";
import type { ServiceCredentialService } from "../service-credentials/service.js";
import type { CloudRepository } from "./repository.js";

class CloudError extends Error {
  constructor(readonly code: string, readonly statusCode: number) { super(code); }
}

function respond(request: FastifyRequest, reply: FastifyReply, work: () => unknown) {
  reply.header("cache-control", "no-store");
  try {
    if (Object.keys(request.query as object).length) throw new CloudError("CLOUD_INVALID_REQUEST", 400);
    return reply.send(work());
  } catch (error) {
    if (error instanceof AuthError || error instanceof OAuthError || error instanceof CloudError ||
        error instanceof ApplicationServiceError || error instanceof ServiceCredentialRequestError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    return reply.code(500).send({ error: { code: "CLOUD_INTERNAL_ERROR", message: "Cloud request failed" } });
  }
}

export function registerCloudRoutes(
  app: FastifyInstance, cloud: CloudRepository, auth: AuthService,
  grants: ApplicationServiceRepository, credentials?: ServiceCredentialService,
) {
  const authenticate = (request: FastifyRequest) => cloud.policy.authenticate(
    request.headers["x-mira-cloud-client"], request.headers["x-mira-cloud-key"],
  );
  app.get("/v1/cloud-terminal/session", (req, reply) => respond(req, reply, () =>
    cloud.withSession(authenticate(req), readBearerToken(req), true, session => session)));

  app.get("/v1/cloud-terminal/services", (req, reply) => respond(req, reply, () =>
    cloud.withSession(authenticate(req), readBearerToken(req), true, (session, now) => {
      const services = grants.list(session.subject);
      return cloudCatalogSchema.parse({ services,
        compatibility: services.map(entry => cloud.policy.compatibility(entry, now)) });
    })));

  app.post<{ Params: { appId: string; serviceId: string } }>(
    "/v1/cloud-terminal/services/:appId/:serviceId/credential", (req, reply) => respond(req, reply, () => {
      const client = authenticate(req);
      const access = readBearerToken(req);
      const { appId, serviceId } = req.params;
      const body = cloudCredentialRequestSchema.safeParse(req.body);
      if (!applicationIdSchema.safeParse(appId).success || !serviceIdSchema.safeParse(serviceId).success ||
          !body.success) throw new CloudError("CLOUD_INVALID_REQUEST", 400);
      const { resource, expectedRevision, expectedCompatibilityRevision } = body.data;
      if (!credentials) throw new CloudError("SERVICE_CREDENTIAL_UNAVAILABLE", 503);
      return credentials.issueCloudApplicationService(cloud, client, access, (accountId, now) => {
        const entry = grants.requireEntry(accountId, appId, serviceId, resource, expectedRevision);
        const compatibility = cloud.policy.compatibility(entry, now);
        if (compatibility.compatibilityRevision !== expectedCompatibilityRevision) {
          throw new CloudError("CLOUD_COMPATIBILITY_CHANGED", 409);
        }
        if (compatibility.status !== "available") throw new CloudError("CLOUD_UNSUPPORTED", 403);
        return { entry, validUntil: compatibility.validUntil };
      });
    }));

  // Only existing account management sessions can administer the owner's terminal list.
  app.get("/v1/account/cloud-terminals", (req, reply) => respond(req, reply, () =>
    ownedTerminalListSchema.parse({ terminals: cloud.listOwned(auth.requireAccountIdentity(readBearerToken(req)).id) })));
  app.post<{ Params: { id: string } }>("/v1/account/cloud-terminals/:id/revoke", (req, reply) =>
    respond(req, reply, () => {
      cloud.revokeOwned(auth.requireAccountIdentity(readBearerToken(req)).id, req.params.id);
      return { ok: true };
    }));
}
