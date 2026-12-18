import { fetchWithRetry, sleep } from "../../src/core/http.js";
import { domains } from "../../src/core/registry.js";
import { paymentsV5BusinessRulesConfig as portal } from "../../src/domains/payments-v5-business-rules/config.js";
import { paymentsV5Config as github } from "../../src/domains/payments-v5-openapi/config.js";
import type { Finding } from "./types.js";

export function selectDomains(args: string[]) {
  const versioned = domains.filter((domain) => domain.specVersion);
  if (!args.length) return versioned;
  if (args.length !== 2 || args[0] !== "--domain") {
    throw new Error("Uso: npm run audit:domains -- [--domain <id>]");
  }
  const selected = versioned.find((domain) => domain.id === args[1]);
  if (!selected) throw new Error(`Domínio desconhecido ou sem versão configurada: ${args[1]}`);
  return [selected];
}

type Check = (id: string, get: (url: string) => Promise<string>) => Promise<Finding[]>;

export async function runAudit(args: string[], openapi: Check, confluence: Check) {
  const report = [];
  let nextPortalRequest = 0;
  for (const { id, specVersion } of selectDomains(args)) {
    let source = "";
    const get = async (url: string) => {
      source = url;
      const { origin } = new URL(url);
      const isPortal = origin === portal.confluenceBaseUrl;
      if (isPortal) {
        const now = Date.now();
        const slot = Math.max(now, nextPortalRequest);
        nextPortalRequest = slot + portal.interRequestDelayMs;
        if (slot > now) await sleep(slot - now);
      }
      const response = await fetchWithRetry(url, {
        retryDelaysMs: isPortal ? portal.retryDelaysMs : github.retryDelaysMs,
      });
      return response.text();
    };

    let findings: Finding[];
    try {
      const check = id.endsWith("-openapi") ? openapi : confluence;
      findings = await check(id, get);
      if (!findings.length) throw new Error("A consulta não produziu evidências");
    } catch (error) {
      const evidence = error instanceof Error ? error.message : String(error);
      findings = [{ status: "inconclusivo", evidence, url: source }];
    }
    report.push({ id, specVersion, findings });
  }
  return report;
}
