import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { AuthService } from "./auth/auth-service.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { registerApplicationOAuthRoutes } from "./application-oauth/routes.js";
import type { DeviceService } from "./devices/device-service.js";
import { registerDeviceRoutes } from "./devices/routes.js";
import type { HostGrantService } from "./grants/host-grant-service.js";
import { registerHostGrantRoutes } from "./grants/routes.js";
import type { HostService } from "./hosts/host-service.js";
import { registerHostRoutes } from "./hosts/routes.js";
import type { OAuthService } from "./oauth/oauth-service.js";
import { registerCloudRoutes } from "./cloud-terminal/routes.js";
import { registerOAuthRoutes } from "./oauth/routes.js";
import { registerServiceCredentialRoutes } from "./service-credentials/routes.js";
import type { ServiceCredentialService } from "./service-credentials/service.js";
import type { MobileAgentPolicy } from "./application-services/mobile-agent-policy.js";
import { ApplicationServiceRepository } from "./application-services/repository.js";
import { ApplicationServiceService } from "./application-services/service.js";
import { registerApplicationServiceRoutes } from "./application-services/routes.js";
import { ApplicationInstanceService } from "./application-instances/service.js";
import { registerApplicationInstanceRoutes } from "./application-instances/routes.js";
import { registerApplicationBrandRoutes } from "./application-instances/brand-routes.js";
import {
  HttpsApplicationRegistrationTransport,
  HttpsApplicationIconTransport,
  type ApplicationIconTransport,
  type ApplicationRegistrationTransport,
} from "./application-instances/transport.js";


export interface BuildAppOptions {
  db: DatabaseSync;
  authService?: AuthService;
  deviceService?: DeviceService;
  hostService?: HostService;
  hostGrantService?: HostGrantService;
  oauthService?: OAuthService;
  serviceCredentialService?: ServiceCredentialService;
  mobileAgentPolicy?: MobileAgentPolicy;
  applicationRegistrationTransport?: ApplicationRegistrationTransport;
  applicationIconTransport?: ApplicationIconTransport;
  logger?: boolean | object;
  trustProxy?: boolean;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: options.trustProxy ?? false,
  });

  app.get("/health", async () => ({
    status: "ok",
    service: "mira-cloud-auth",
  }));

  app.get("/ready", async (_request, reply) => {
    try {
      const result = options.db.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
      if (result?.ok !== 1) throw new Error("database readiness query failed");
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  if (options.authService) {
    registerAuthRoutes(app, options.authService);
    registerApplicationBrandRoutes(app, options.db, options.applicationIconTransport ?? new HttpsApplicationIconTransport());
    registerApplicationOAuthRoutes(app, options.db, options.authService);
    registerApplicationServiceRoutes(
      app,
      options.authService,
      new ApplicationServiceService(
        new ApplicationServiceRepository(options.db, options.mobileAgentPolicy),
        options.serviceCredentialService,
      ),
    );
    registerApplicationInstanceRoutes(
      app,
      options.authService,
      new ApplicationInstanceService(
        options.db,
        options.applicationRegistrationTransport ?? new HttpsApplicationRegistrationTransport(),
      ),
    );
  }
  if (options.deviceService) registerDeviceRoutes(app, options.deviceService);
  if (options.hostService) registerHostRoutes(app, options.hostService);
  if (options.hostGrantService) registerHostGrantRoutes(app, options.hostGrantService);
  if (options.oauthService) {
    if (!options.authService) {
      throw new Error("OAuth routes require the shared AuthService");
    }
    registerOAuthRoutes(app, options.oauthService, options.authService);
    const cloud = options.oauthService.cloud;
    if (cloud) {
      registerCloudRoutes(app, cloud, options.authService,
        new ApplicationServiceRepository(options.db), options.serviceCredentialService);
    }
  }
  if (options.serviceCredentialService) {
    registerServiceCredentialRoutes(app, options.serviceCredentialService);
  }

  return app;
}
