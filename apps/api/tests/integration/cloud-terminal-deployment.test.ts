import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { checkTerminalDeployment } from "../../src/cloud-terminal/deployment.js";
import { readCloudPolicy } from "../../src/cloud-terminal/policy.js";

const disabled = readCloudPolicy();
const enabled = readCloudPolicy(JSON.stringify({
  clients: [{
    clientId: "mira-cloud:example", deploymentId: "example-one", displayName: "Example",
    redirectUri: "https://example.test/callback", keySha256: "a".repeat(64),
  }],
}));

function snapshot(clientId: string, digest?: string) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE application_instances(manifest_json TEXT)");
  db.prepare("INSERT INTO application_instances VALUES (?)").run(JSON.stringify({ oauth: { clientId } }));
  if (digest) {
    db.exec("CREATE TABLE cloud_terminal_config(singleton INTEGER PRIMARY KEY, digest TEXT)");
    db.prepare("INSERT INTO cloud_terminal_config VALUES (1,?)").run(digest);
  }
  db.exec("PRAGMA query_only=ON");
  return db;
}

it("accepts pre-021 snapshots and blocks any historical reserved-prefix registration", () => {
  const old = snapshot("ordinary");
  const conflict = snapshot("mira-cloud:unrelated");
  try {
    expect(() => checkTerminalDeployment(old, enabled, "host")).not.toThrow();
    expect(() => checkTerminalDeployment(old, enabled, "release")).not.toThrow();
    expect(() => checkTerminalDeployment(old, enabled, "live", enabled.digest)).toThrow();
    expect(() => checkTerminalDeployment(conflict, enabled, "release")).toThrow(/prefix/);
  } finally {
    old.close();
    conflict.close();
  }
});

it("refuses implicit policy loss and checks both the live environment and the database", () => {
  const db = snapshot("ordinary", enabled.digest);
  try {
    expect(() => checkTerminalDeployment(db, enabled, "host")).not.toThrow();
    expect(() => checkTerminalDeployment(db, disabled, "host")).toThrow(/Missing explicit/);
    expect(() => checkTerminalDeployment(db, disabled, "release")).not.toThrow();
    expect(() => checkTerminalDeployment(db, enabled, "live", disabled.digest)).toThrow();
    expect(() => checkTerminalDeployment(db, disabled, "live", disabled.digest)).toThrow();
    expect(() => checkTerminalDeployment(db, enabled, "live", enabled.digest)).not.toThrow();
  } finally {
    db.close();
  }
});
