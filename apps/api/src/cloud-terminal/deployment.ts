import type { DatabaseSync } from "node:sqlite";
import type { CloudPolicy } from "./policy.js";

// Never construct CloudRepository in the release check. Its constructor
// activates the policy and can invalidate outstanding codes and sessions.
export function checkTerminalDeployment(
  db: DatabaseSync,
  policy: CloudPolicy,
  mode: "host" | "release" | "live",
  expected?: string,
) {
  const conflict = db.prepare(`SELECT 1 FROM application_instances
    WHERE json_extract(manifest_json, '$.oauth.clientId') GLOB 'mira-cloud:*' LIMIT 1`).get();
  if (conflict) throw new Error("Cloud client prefix already used by an application");

  // The first upgrade runs against the previous release's pre-021 snapshot.
  const initialized = db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cloud_terminal_config'",
  ).get();
  const saved = initialized
    ? db.prepare("SELECT digest FROM cloud_terminal_config WHERE singleton=1").get()?.digest
    : undefined;
  if (mode === "host" && initialized && saved !== policy.digest) {
    throw new Error("Missing explicit cloud terminal policy: host fallback would change the active policy");
  }
  if (mode === "live" && (expected !== policy.digest || saved !== policy.digest)) {
    throw new Error("Cloud terminal deployment does not match the preflight policy");
  }
}
