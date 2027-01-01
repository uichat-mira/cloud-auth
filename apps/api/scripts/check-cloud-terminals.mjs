// Validate the same canonical policy as the API. Do not log the configuration.
import { DatabaseSync } from "node:sqlite";
import { checkTerminalDeployment } from "../dist/cloud-terminal/deployment.js";
import { readCloudPolicy } from "../dist/cloud-terminal/policy.js";

const [mode, expected] = process.argv.slice(2);
const policy = readCloudPolicy(process.env.MIRA_AUTH_CLOUD_TERMINALS);
if (mode !== "initial") {
  if (!["host", "release", "live"].includes(mode)) throw new Error("Invalid terminal check mode");
  const db = new DatabaseSync(process.env.MIRA_AUTH_DB_PATH, { readOnly: true });
  try {
    checkTerminalDeployment(db, policy, mode, expected);
  } finally {
    db.close();
  }
}
if (mode === "live") console.log("Cloud terminal policy verified");
else process.stdout.write(policy.digest);
