import { z } from "zod";
import { applicationIdSchema } from "./application-instance.js";
import {
  oauthAuthorizationCodeSchema, oauthClientIdSchema, oauthRedirectUriSchema,
  oauthPkceCodeVerifierSchema,
} from "./oauth.js";

export const applicationOAuthTokenRequestSchema = z.object({
  grant_type: z.literal("authorization_code"),
  client_id: oauthClientIdSchema,
  redirect_uri: oauthRedirectUriSchema,
  code: oauthAuthorizationCodeSchema,
  code_verifier: oauthPkceCodeVerifierSchema,
}).strict();

export const applicationOAuthIdentitySchema = z.object({
  issuer: z.literal("mira:cloud-auth"),
  subject: z.string().min(1),
  audience: oauthClientIdSchema,
  appId: applicationIdSchema,
  expiresAt: z.iso.datetime(),
}).strict();

// Display data is separate from the strict V1 identity and token contracts.
export const applicationOAuthProfileSchema = z.object({
  subject: z.string().min(1),
  preferred_username: z.string().min(1),
  name: z.string().min(1).optional(),
  picture: z.url().optional(),
}).strict();

export type ApplicationOAuthProfile = z.infer<typeof applicationOAuthProfileSchema>;

export const applicationOAuthTokenResponseSchema = applicationOAuthIdentitySchema.extend({
  access_token: z.string().regex(/^mas_v1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int().positive().max(3600),
}).strict();

export const applicationOAuthRefreshTokenSchema = z.string().regex(/^mar_v1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
export const applicationOAuthRefreshRequestSchema = z.object({
  grant_type: z.literal("refresh_token"),
  client_id: oauthClientIdSchema,
  refresh_token: applicationOAuthRefreshTokenSchema,
}).strict();

export const applicationOAuthLongTokenResponseSchema = applicationOAuthTokenResponseSchema.extend({
  scope: z.literal("offline_access"),
  refresh_token: applicationOAuthRefreshTokenSchema,
  refreshExpiresAt: z.iso.datetime(),
  refreshAbsoluteExpiresAt: z.iso.datetime(),
}).strict();

export const applicationOAuthRevokeRequestSchema = z.object({
  client_id: oauthClientIdSchema,
  token: z.string().min(1).max(512),
  token_type_hint: z.enum(["refresh_token", "access_token"]).optional(),
}).strict();

export type ApplicationOAuthRefreshRequest = z.infer<typeof applicationOAuthRefreshRequestSchema>;
export type ApplicationOAuthLongTokenResponse = z.infer<typeof applicationOAuthLongTokenResponseSchema>;
export type ApplicationOAuthRevokeRequest = z.infer<typeof applicationOAuthRevokeRequestSchema>;

export type ApplicationOAuthTokenRequest = z.infer<typeof applicationOAuthTokenRequestSchema>;
export type ApplicationOAuthIdentity = z.infer<typeof applicationOAuthIdentitySchema>;
export type ApplicationOAuthTokenResponse = z.infer<typeof applicationOAuthTokenResponseSchema>;
