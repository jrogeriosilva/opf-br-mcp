import { parse } from "yaml";
import { parseOpenApiSpec } from "../../src/domains/_openapi/parser.js";
import { accountsV2Config } from "../../src/domains/accounts-v2-openapi/config.js";
import { automaticPaymentsV2Config } from "../../src/domains/automatic-payments-v2-openapi/config.js";
import { consentsV3Config } from "../../src/domains/consents-v3-openapi/config.js";
import { enrollmentsV2Config } from "../../src/domains/enrollments-v2-openapi/config.js";
import { paymentsV5Config } from "../../src/domains/payments-v5-openapi/config.js";
import { resourcesV3Config } from "../../src/domains/resources-v3-openapi/config.js";
import { webhookConfig } from "../../src/domains/webhook-v1-openapi/config.js";
import { auditPcmOpenApi } from "./pcm.js";
import type { Finding } from "./types.js";

const configs = [
  accountsV2Config, automaticPaymentsV2Config, consentsV3Config, enrollmentsV2Config,
  paymentsV5Config, resourcesV3Config, webhookConfig,
];

type Get = (url: string) => Promise<string>;

function versionOf(text: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(beta|rc)\.?(\d+(?:\.\d+)*))?$/i.exec(text);
  if (!match) return undefined;
  return {
    text,
    major: Number(match[1]),
    stage: match[4]?.toLowerCase() ?? "stable",
    order: [Number(match[1]), Number(match[2]), Number(match[3]),
      match[4] ? (match[4].toLowerCase() === "rc" ? 1 : 0) : 2,
      ...((match[5] ?? "").split(".").map(Number))],
  };
}

type Version = NonNullable<ReturnType<typeof versionOf>>;

function compare(a: Version, b: Version) {
  for (let i = 0; i < Math.max(a.order.length, b.order.length); i++) {
    const difference = (a.order[i] ?? -1) - (b.order[i] ?? -1);
    if (difference) return difference;
  }
  return 0;
}

function sourceOf(url: string) {
  const directory = url.slice(0, url.lastIndexOf("/") + 1);
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/refs\/heads\/([^/]+)\/(.+)\/$/.exec(directory);
  if (raw) {
    return { directory, listing: `https://api.github.com/repos/${raw[1]}/contents/${raw[3]}?ref=${raw[2]}` };
  }
  const pages = /^https:\/\/openbanking-brasil\.github\.io\/openapi\/(.+)\/$/.exec(directory);
  if (pages) {
    return { directory, listing: `https://api.github.com/repos/OpenBanking-Brasil/openapi/contents/${pages[1]}?ref=main` };
  }
  throw new Error("URL configurada sem catálogo GitHub reconhecido");
}

function inspect(text: string, specName: string, expected: Version, pathExample?: string) {
  const doc = parse(text);
  const actual = typeof doc?.info?.version === "string" && versionOf(doc.info.version);
  if (typeof doc?.openapi !== "string" || !/^3\.\d+\.\d+$/.test(doc.openapi) ||
      !actual || compare(actual, expected) !== 0) {
    throw new Error(`esperado OpenAPI 3.x com info.version ${expected.text}; encontrado ${doc?.info?.version ?? "ausente"}`);
  }
  const items = parseOpenApiSpec(text, specName);
  const operations = items.filter(item => item.type === "operation");
  const declared = Object.entries(doc.paths ?? {}).flatMap(([path, methods]) =>
    Object.keys(methods ?? {}).filter(method => /^(get|post|put|patch|delete|options|head|trace)$/.test(method))
      .map(method => `${specName}:${method.toUpperCase()} ${path}`));
  const ids = new Set(operations.map(item => item.id));
  const missing = declared.filter(id => !ids.has(id));
  const gap = missing.length ? `operações não extraídas: ${missing.join(", ")}` :
    operations.length === 0 ? "nenhuma operação extraída" :
    pathExample && !operations.some(item => item.path === pathExample) ? `rota esperada ausente: ${pathExample}` : undefined;
  return { gap, summary: `info.version ${doc.info.version}; ${operations.length} operações e ${items.length - operations.length} componentes extraídos` };
}

export async function auditOpenApi(id: string, get: Get): Promise<Finding[]> {
  if (id === "pcm-openapi") return auditPcmOpenApi(get);
  const config = configs.find(entry => entry.id === id);
  if (!config) return [{ status: "inconclusivo", evidence: `Domínio OpenAPI sem fonte cadastrada: ${id}`, url: "" }];

  const { directory, listing } = sourceOf(config.url);
  const configured = versionOf(config.specVersion)!;
  const { specName, pathExample } = config;
  const findings: Finding[] = [];
  async function verify(url: string, version: Version, status: Finding["status"], current = false) {
    try {
      const result = inspect(await get(url), specName, version, current ? pathExample : undefined);
      findings.push({
        status: result.gap ? "cobertura incompleta" : status,
        url,
        evidence: `Configurada ${configured.text}; documento ${version.text} (${version.stage === "stable" ? "estável" : version.stage}): ${result.summary}` +
          (result.gap ? `; ${result.gap}` : "") + `. Catálogo: ${listing}`,
      });
    } catch (error) {
      findings.push({ status: "inconclusivo", url, evidence: `Falha ao verificar ${version.text}: ${String(error)}` });
    }
  }

  await verify(config.url, configured, "atualizado", true);
  try {
    const entries: unknown = JSON.parse(await get(listing));
    // Contents é limitado a 1000 entradas por diretório.
    if (!Array.isArray(entries) || entries.length >= 1000) throw new Error("catálogo inválido ou possivelmente truncado");
    const versions = entries.flatMap(entry => {
      if (entry?.type !== "file" || typeof entry.name !== "string") return [];
      const match = /^(.+)\.ya?ml$/i.exec(entry.name);
      const version = match && versionOf(match[1]);
      return version ? [{ ...version, file: entry.name }] : [];
    }).sort((a, b) => compare(b, a));
    if (!versions.length) throw new Error("catálogo sem versões reconhecidas");
    const stable = versions.find(v => v.major === configured.major && v.stage === "stable");
    const newMajor = versions.find(v => v.major > configured.major && v.stage === "stable");
    const rc = versions.find(v => v.stage === "rc" && compare(v, configured) > 0 &&
      !versions.some(release => release.stage === "stable" && release.major === v.major && compare(release, v) > 0));
    const beta = versions.find(v => v.stage === "beta" && compare(v, configured) > 0 &&
      !versions.some(release => release.stage !== "beta" && release.major === v.major && compare(release, v) > 0));

    const current = findings[0];
    if (!versions.some(v => v.file === config.url.slice(directory.length))) {
      if (current.status === "atualizado") current.status = "revisar";
      current.evidence += ". O arquivo configurado não consta no catálogo consultado.";
    } else if (current.status === "atualizado" && stable && compare(stable, configured) > 0) {
      findings.shift();
    }

    if (stable && compare(stable, configured) > 0) await verify(directory + stable.file, stable, "atualização disponível");
    if (newMajor) await verify(directory + newMajor.file, newMajor, "novo major disponível");
    if (rc) await verify(directory + rc.file, rc, "RC disponível");
    if (beta) await verify(directory + beta.file, beta, "revisar");
  } catch (error) {
    if (findings[0]?.status === "atualizado") findings.shift();
    findings.push({ status: "inconclusivo", url: listing, evidence: `Falha ao enumerar versões: ${String(error)}` });
  }
  return findings;
}
