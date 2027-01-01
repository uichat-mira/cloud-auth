import {
  applicationOAuthTokenRequestSchema, cloudRefreshRequestSchema,
} from "@uichat-mira/cloud-auth-contracts";
import { OAuthError } from "../oauth/errors.js";
import type { CloudRepository } from "./repository.js";

export function cloudToken(cloud: CloudRepository | undefined, form: Record<string, string>, secret: unknown) {
  if (!cloud) throw new OAuthError("OAUTH_UNAUTHORIZED_CLIENT", 401, "Cloud sign-in disabled");
  const client = cloud.policy.authenticate(form.client_id, secret);
  if (form.grant_type === "refresh_token") {
    const refresh = cloudRefreshRequestSchema.safeParse(form);
    if (refresh.success) return cloud.refresh(client, refresh.data.refresh_token);
  } else {
    const exchange = applicationOAuthTokenRequestSchema.safeParse(form);
    if (exchange.success) return cloud.exchange(client, exchange.data);
  }
  throw new OAuthError("OAUTH_INVALID_REQUEST", 400, "Invalid cloud token request");
}
