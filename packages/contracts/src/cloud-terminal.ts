import { z } from "zod";
import {
  applicationIdSchema, applicationOriginSchema, applicationServiceResourceSchema, serviceIdSchema,
} from "./application-instance.js";
import { applicationServiceBindingRequestSchema, applicationServiceCatalogSchema } from "./application-service.js";

export const cloudClientIdSchema = z.string().regex(/^mira-cloud:[a-z0-9][a-z0-9.-]{0,95}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().positive();

export const cloudTerminalConfigSchema = z.object({
  clients: z.array(z.object({
    clientId: cloudClientIdSchema,
    deploymentId: serviceIdSchema,
    displayName: z.string().trim().min(1).max(80),
    redirectUri: applicationServiceResourceSchema.refine(value =>
      !/[?#]/.test(value) && new URL(value).href === value),
    keySha256: digest,
  }).strict()),
  approvals: z.array(z.object({
    origin: applicationOriginSchema, appId: applicationIdSchema, projectId: serviceIdSchema,
    serviceId: serviceIdSchema, resource: applicationServiceResourceSchema,
    manifestRevision: revision, definitionSha256: digest, revision,
    expiresAt: z.iso.datetime(), enabled: z.boolean(),
  }).strict()).default([]),
}).strict();
export type CloudTerminalConfig = z.infer<typeof cloudTerminalConfigSchema>;

export const cloudIdentitySchema = z.object({
  issuer: z.literal("mira:cloud-auth"), subject: z.string().min(1),
  audience: cloudClientIdSchema, deploymentId: serviceIdSchema,
  terminalId: z.uuid(), purpose: z.enum(["interactive", "offline"]), expiresAt: z.iso.datetime(),
}).strict();

const refresh = z.string().regex(/^mtr_v1\.[A-Za-z0-9_-]{43}$/);
export const cloudRefreshRequestSchema = z.object({
  client_id: cloudClientIdSchema, grant_type: z.literal("refresh_token"), refresh_token: refresh,
}).strict();
const access = cloudIdentitySchema.extend({
  access_token: z.string().regex(/^mta_v1\.[A-Za-z0-9_-]{43}$/),
  token_type: z.literal("Bearer"), expires_in: z.number().int().positive().max(3600),
});
export const cloudTokenResponseSchema = z.discriminatedUnion("purpose", [
  access.extend({ purpose: z.literal("interactive") }),
  access.extend({
    purpose: z.literal("offline"), scope: z.literal("offline_access"), refresh_token: refresh,
    refreshExpiresAt: z.iso.datetime(), refreshAbsoluteExpiresAt: z.iso.datetime(),
  }),
]);

export const cloudCompatibilitySchema = z.object({
  appId: applicationIdSchema, serviceId: serviceIdSchema, resource: applicationServiceResourceSchema,
  revision, manifestRevision: revision, compatibilityRevision: digest,
  validUntil: z.iso.datetime().optional(),
  status: z.enum(["available", "unsupported"]),
  reason: z.enum(["unrestricted", "verified", "target_restricted", "unsupported_protocol"]),
}).strict();
export const cloudCatalogSchema = applicationServiceCatalogSchema.extend({
  compatibility: z.array(cloudCompatibilitySchema),
});
export const cloudCredentialRequestSchema = applicationServiceBindingRequestSchema.extend({
  expectedCompatibilityRevision: digest,
});
export type CloudCredentialRequest = z.infer<typeof cloudCredentialRequestSchema>;

export const ownedTerminalListSchema = z.object({
  terminals: z.array(z.object({
    terminalId: z.uuid(), clientId: cloudClientIdSchema,
    displayName: z.string().min(1).max(80), purpose: cloudIdentitySchema.shape.purpose,
    createdAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
  }).strict()),
}).strict();
export type OwnedTerminal = z.infer<typeof ownedTerminalListSchema>["terminals"][number];
