import { applicationIdSchema, applicationManifestSchema } from "@uichat-mira/cloud-auth-contracts";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { ApplicationIconResponse, ApplicationIconTransport } from "./transport.js";

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 32;

/**
 * Browser presentation only. Accepts a registered APP_ID, never a caller URL.
 * Source of truth stays the verified manifest; no ownership or session data is returned.
 * Keep the public image response isolated even when opened as a top-level SVG.
 */
export function registerApplicationBrandRoutes(app: FastifyInstance, db: DatabaseSync, transport: ApplicationIconTransport) {
  const cache = new Map<string, { until: number; image: ApplicationIconResponse }>();
  const inFlight = new Map<string, Promise<ApplicationIconResponse>>();
  async function load(url: string): Promise<ApplicationIconResponse> {
    const hit = cache.get(url);
    if (hit && hit.until > Date.now()) return hit.image;
    const pending = inFlight.get(url);
    if (pending) return pending;
    const request = transport.get(url).then(image => {
      cache.delete(url);
      if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(url, { until: Date.now() + CACHE_TTL_MS, image });
      return image;
    }).finally(() => inFlight.delete(url));
    inFlight.set(url, request);
    return request;
  }
  app.get<{ Params: { appId: string } }>("/v1/application-brand/:appId", async (request, reply) => {
    reply.header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("cross-origin-resource-policy", "same-origin")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    const parsed = applicationIdSchema.safeParse(request.params.appId);
    if (!parsed.success) return reply.code(404).send();
    const row = db.prepare("SELECT origin, manifest_json FROM application_instances WHERE app_id = ?").get(parsed.data) as { origin: string; manifest_json: string } | undefined;
    if (!row) return reply.code(404).send();
    try {
      const manifest = applicationManifestSchema.safeParse(JSON.parse(row.manifest_json));
      if (!manifest.success || manifest.data.appId !== parsed.data || !manifest.data.iconUrl) return reply.code(404).send();
      const url = new URL(manifest.data.iconUrl);
      if (url.origin !== row.origin) return reply.code(404).send();
      const image = await load(url.href);
      return reply.type(image.contentType).send(image.bytes);
    } catch {
      return reply.code(404).send();
    }
  });
}
