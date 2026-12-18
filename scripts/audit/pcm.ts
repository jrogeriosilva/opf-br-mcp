import { isDeepStrictEqual } from "node:util";
import { load } from "cheerio";
import { parse } from "yaml";
import { parseOpenApiSpec } from "../../src/domains/_openapi/parser.js";
import { pcmOpenapiConfig } from "../../src/domains/pcm-openapi/config.js";
import type { Finding } from "./types.js";

const pageUrl = (id: string) => `https://openfinancebrasil.atlassian.net/wiki/api/v2/pages/${id}?body-format=storage`;
const portal = pageUrl("1062141953");

function publishedPage(text: string) {
  const page = JSON.parse(text);
  if (page.status !== "current" || !/^\/(?:wiki\/)?spaces\/OF\/pages\//.test(page._links?.webui) ||
      typeof page.title !== "string" || typeof page.body?.storage?.value !== "string") {
    throw new Error("página da PCM sem conteúdo publicado em spaces/OF");
  }
  return { title: page.title, $: load(page.body.storage.value) };
}

const rawRepository = "https://raw.githubusercontent.com/OpenBanking-Brasil/pcm-specs/";
const githubRepository = "https://api.github.com/repos/OpenBanking-Brasil/pcm-specs";
const filename = "PCM-current.openapi.yaml";
const shaPattern = /^[\da-f]{40}$/i;

function inspect(text: string) {
  const doc = parse(text);
  if (typeof doc?.openapi !== "string" || !/^3\.\d+\.\d+$/.test(doc.openapi) ||
      typeof doc?.info?.version !== "string") throw new Error("metadados OpenAPI da PCM inválidos");
  const operations = parseOpenApiSpec(text, pcmOpenapiConfig.specName).filter(item => item.type === "operation");
  return { doc, operations };
}

async function auditDocument(get: (url: string) => Promise<string>): Promise<Finding[]> {
  let source = portal;
  try {
    const { title, $ } = publishedPage(await get(portal));
    const links = [...new Set($("a[href]").map((_, link) => $(link).attr("href")!).get().filter(
      href => href.startsWith(rawRepository) && href.endsWith("/" + filename),
    ))];
    if (links.length !== 1) throw new Error("a página técnica não indica um único arquivo oficial da PCM");

    const ref = links[0].slice(rawRepository.length, -(filename.length + 1));
    let sha = ref;
    const isPinned = shaPattern.test(ref);
    if (!isPinned) {
      source = `${githubRepository}/commits/${encodeURIComponent(ref.replace(/^refs\/heads\//, ""))}`;
      const commit = JSON.parse(await get(source));
      if (typeof commit.sha !== "string" || !shaPattern.test(commit.sha)) {
        throw new Error("referência do Portal sem SHA verificável");
      }
      sha = commit.sha;
    }

    source = pcmOpenapiConfig.url;
    const current = inspect(await get(source));
    const candidateUrl = `${rawRepository}${sha}/${filename}`;
    source = candidateUrl;
    const candidate = candidateUrl === pcmOpenapiConfig.url ? current : inspect(await get(candidateUrl));
    const evidence = `Configurada ${pcmOpenapiConfig.specVersion}; Portal «${title}» (${portal}) aponta para ${ref}, resolvido em ${sha}. ` +
      `O documento tem info.version ${candidate.doc.info.version} e ${candidate.operations.length} operações extraídas.`;
    if (!current.operations.length || !candidate.operations.length) {
      return [{ status: "cobertura incompleta", evidence: `${evidence} Uma das specs não gerou operações.`, url: source }];
    }

    if (isDeepStrictEqual(current.doc, candidate.doc)) {
      return [{ status: "atualizado", evidence: `${evidence} O conteúdo da spec coincide com o configurado.`, url: source }];
    }
    return [{ status: "revisar", url: source,
      evidence: `${evidence} Confirme a correspondência entre a edição do calendário e o commit antes de alterar a referência configurada.` }];
  } catch (error) {
    return [{ status: "inconclusivo", url: source, evidence: `Falha ao verificar a publicação da PCM: ${String(error)}` }];
  }
}

// As edições do calendário aparecem nos títulos das macros do Portal, separadas da versão da telemetria.
export async function auditPcmOpenApi(get: (url: string) => Promise<string>): Promise<Finding[]> {
  const findings = await auditDocument(get);
  const configured = pcmOpenapiConfig.specVersion.split(" ")[0];
  let stable = "";
  for (const [id, title] of [["1118306305", "Release Notes"], ["1118470185", "Release Candidate"]]) {
    const url = pageUrl(id);
    try {
      const { title: actual, $ } = publishedPage(await get(url));
      if (actual !== title) throw new Error("página de edições inválida");
      const latest = $('[ac\\:name="title"]').toArray()
        .map(node => /^(?:Release )?(20\d{2}[A-Z])$/.exec($(node).text().trim())?.[1])
        .filter((value): value is string => !!value).sort().at(-1);
      if (!latest) throw new Error("nenhuma edição identificada");
      if (title === "Release Notes") {
        stable = latest;
        findings.push({
          status: latest > configured ? "atualização disponível" : latest === configured ? "atualizado" : "revisar",
          evidence: `Edição publicada: ${latest}. Configurada: ${configured}. A edição por si só não identifica o commit.`,
          url,
        });
      } else if (latest > configured && latest > stable) {
        findings.push({ status: "RC disponível", evidence: `Edição candidata: ${latest}.`, url });
      }
    } catch (error) {
      findings.push({ status: "inconclusivo", evidence: `${title}: ${String(error)}`, url });
    }
  }
  return findings;
}
