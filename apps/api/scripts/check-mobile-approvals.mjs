// Read-only release check. The directory HTTP route would establish grants.
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../dist/config.js";
import { ApplicationServiceRepository } from "../dist/application-services/repository.js";

const config = loadConfig();
const db = new DatabaseSync(config.databasePath, { readOnly: true });
try {
  const inventory = new ApplicationServiceRepository(db, config.mobileAgentPolicy).inspectMobileApprovals();
  console.log("Mobile contract preflight", inventory);
  if (inventory.matched !== inventory.expected) {
    throw new Error("Approved service does not match an enabled registration");
  }
} finally {
  db.close();
}
