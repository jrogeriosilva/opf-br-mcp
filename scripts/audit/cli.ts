import { auditConfluence } from "./confluence.js";
import { auditOpenApi } from "./openapi.js";
import { runAudit } from "./run.js";

try {
  const domains = await runAudit(process.argv.slice(2), auditOpenApi, auditConfluence);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), domains }, null, 2));
  if (domains.some((d) => d.findings.some((f) => f.status === "inconclusivo"))) {
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
