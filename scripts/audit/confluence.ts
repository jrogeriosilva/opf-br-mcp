import * as cheerio from "cheerio";
import { parseSections } from "../../src/domains/_confluence-sections/parser.js";
import { accountsV2BusinessRulesConfig } from "../../src/domains/accounts-v2-business-rules/config.js";
import { automaticPaymentsV2BusinessRulesConfig } from "../../src/domains/automatic-payments-v2-business-rules/config.js";
import { enrollmentsV2BusinessRulesConfig } from "../../src/domains/enrollments-v2-business-rules/config.js";
import { paymentsV5BusinessRulesConfig } from "../../src/domains/payments-v5-business-rules/config.js";
import { resourcesV3BusinessRulesConfig } from "../../src/domains/resources-v3-business-rules/config.js";
import type { Finding } from "./types.js";

// IDs das raízes de cada API em spaces/OF. Os IDs de edição vêm da árvore atual.
const sources = [
  { config: accountsV2BusinessRulesConfig, root: "17371726" },
  { config: automaticPaymentsV2BusinessRulesConfig, root: "198410569" },
  { config: enrollmentsV2BusinessRulesConfig, root: "141557761" },
  { config: paymentsV5BusinessRulesConfig, root: "17375943" },
  { config: resourcesV3BusinessRulesConfig, root: "17369706" },
];

type Get = (url: string) => Promise<string>;

interface Node {
  id: string;
  parentId: string;
  title: string;
  type: string;
  status: string;
  depth: number;
}

interface Edition {
  version: string;
  major: number;
  pre: string;
  page: Node;
}

type TreeNode = Node & { edition?: Edition; excluded?: string };
type PageContent = { excluded?: string; loss?: string };

const depthLimit = 10;
const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z][a-z0-9]*(?:\.[a-z0-9]+)*))?(?=$|\s|[–—])/i;
const detachedPreRelease = /^\s*(?:[-–—(]\s*)?(rc|beta|alpha)\s*\.?\s*(\d+(?:\.\d+)*)?(?=\W|$)/i;

function editionOf(page: Node): Edition | undefined {
  // Em DC, o PRD pode ser publicado fora do contêiner da versão, ou substituí-lo.
  const label = /^Documento de Requisito do Produto\s*\(PRD\)/i.test(page.title)
    ? page.title.match(/\bv\d+\.\d+\.\d+(?:-[a-z0-9.]+)?\s*$/i)?.[0]
    : page.title.trim();
  const match = label?.match(versionPattern);
  if (!match) return;
  const [, major, minor, patch, suffix] = match;
  const detached = label?.slice(match[0].length).match(detachedPreRelease);
  const pre = (suffix ?? detached?.slice(1).filter(Boolean).join(".") ?? "").toLowerCase();
  const version = `${major}.${minor}.${patch}${pre ? `-${pre}` : ""}`;
  return { version, major: Number(major), pre, page };
}

function compare(a: Edition, b: Edition): number {
  const byNumbers = (left: string, right: string) => left.localeCompare(right, "en", { numeric: true });
  return byNumbers(a.version.split("-")[0], b.version.split("-")[0]) ||
    Number(!a.pre) - Number(!b.pre) || byNumbers(a.pre, b.pre);
}

const labelPage = (page: { id: string; title: string }) => `${page.id} (${page.title})`;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const clean = (value: string) => value.replace(/\s+/g, " ").trim();

async function readTree(base: string, root: string, get: Get): Promise<TreeNode[]> {
  const metadata = JSON.parse(await get(`${base}/wiki/api/v2/pages/${root}`));
  const path = metadata?._links?.webui;
  if (metadata?.id !== root || metadata?.status !== "current" || typeof path !== "string" ||
      !new RegExp(`^/(?:wiki/)?spaces/OF/pages/${root}(?:/|$)`).test(path)) {
    throw new Error(`Raiz ${root} sem confirmação de publicação em spaces/OF`);
  }

  const first = new URL(`/wiki/api/v2/pages/${root}/descendants?depth=${depthLimit}&limit=100`, base);
  const nodes = new Map<string, Node>();
  const visited = new Set<string>();
  let url: URL | undefined = first;
  while (url) {
    if (url.origin !== first.origin || url.pathname !== first.pathname || visited.has(url.href)) {
      throw new Error(`Cursor de descendentes inválido ou repetido na raiz ${root}`);
    }
    visited.add(url.href);
    const batch = JSON.parse(await get(url.href));
    const next = batch?._links?.next;
    if (!Array.isArray(batch?.results) || (next != null && typeof next !== "string")) {
      throw new Error(`Resposta de descendentes inválida na raiz ${root}`);
    }
    for (const node of batch.results as Node[]) {
      if (!node || typeof node.id !== "string" || !/^\d+$/.test(node.id) ||
          typeof node.parentId !== "string" || typeof node.title !== "string" ||
          typeof node.type !== "string" || typeof node.status !== "string" ||
          !Number.isInteger(node.depth) || node.depth < 1 || node.depth > depthLimit ||
          node.id === root || nodes.has(node.id)) {
        throw new Error(`Descendente inválido ou duplicado na raiz ${root}`);
      }
      nodes.set(node.id, node);
    }
    url = next ? new URL(next, url) : undefined;
    if (url && url.searchParams.get("depth") !== first.searchParams.get("depth")) {
      throw new Error(`Cursor de descendentes com profundidade divergente na raiz ${root}`);
    }
  }

  const tree = new Map<string, TreeNode>();
  for (const node of [...nodes.values()].sort((a, b) => a.depth - b.depth)) {
    const parent = tree.get(node.parentId);
    if (node.depth === 1 ? node.parentId !== root : parent?.depth !== node.depth - 1) {
      throw new Error(`Árvore incompleta: ancestral de ${labelPage(node)} ausente`);
    }

    const excluded = parent?.excluded ??
      (/^Histórico de Especificações\b/i.test(node.title) ? "subárvore de histórico" :
        /^Changelog\b/i.test(node.title) ? "changelog" :
        node.status !== "current" ? `status ${node.status}` : undefined);
    if (!excluded && node.depth === depthLimit) {
      throw new Error(`Limite de profundidade atingido em ${labelPage(node)}. A árvore pode continuar`);
    }
    const edition = excluded ? undefined : (node.type === "page" ? editionOf(node) : undefined) ?? parent?.edition;
    tree.set(node.id, { ...node, edition, excluded });
  }
  return [...tree.values()];
}

async function inspectPage(base: string, page: Node, get: Get): Promise<PageContent> {
  const data = JSON.parse(await get(`${base}/wiki/rest/api/content/${page.id}?expand=body.view`));
  const html = data?.body?.view?.value;
  if (typeof html !== "string" || data?.id !== page.id || data?.status !== "current" ||
      !new RegExp(`^/(?:wiki/)?spaces/OF/pages/${page.id}(?:/|$)`).test(data?._links?.webui ?? "")) {
    throw new Error("Corpo renderizado ausente ou publicação em spaces/OF não confirmada");
  }

  const $ = cheerio.load(html);
  const hasIndex = $(".childpages-macro").length > 0;
  $("style, script, .toc-macro, .childpages-macro").remove();
  $("br").replaceWith("\n");
  const cells = $("td, th").toArray().map((cell) => clean($(cell).text()));
  const hasImages = $("img, svg").length > 0;
  const hasLinks = $("a[href]").length > 0;
  const technical = /^(Informações? Técnicas?|Swagger)\b/i.test(page.title);
  $("h1, h2, h3, h4, h5, h6").remove();
  // Preserva o texto das células: uma tabela de referências pode ser conteúdo.
  $("a[href]").not("td a, th a").remove();
  const runningText = clean($("body").text());
  if (!runningText || (technical && hasLinks && /^Link alternativo:\s*$/i.test(runningText))) {
    if (technical && hasLinks) return { excluded: "página de Swagger/download" };
    if (hasImages) return { excluded: "página apenas com imagens e títulos" };
    return { excluded: hasLinks || hasIndex ? "índice de links" : "página sem texto além de eventuais títulos" };
  }

  const parsed = clean(parseSections(html).map((section) => section.content).join(" "));
  if (!parsed) return { loss: "texto no HTML sem conteúdo nas seções extraídas" };
  if (cells.some((value) => value && !parsed.includes(value))) {
    return { loss: "há células no HTML ausentes nas seções extraídas" };
  }
  return {};
}

export async function auditConfluence(id: string, get: Get): Promise<Finding[]> {
  const source = sources.find(({ config }) => config.id === id);
  if (!source) return [{
    status: "inconclusivo",
    evidence: `Raiz Confluence de produção não cadastrada para ${id}`,
    url: "https://openfinancebrasil.atlassian.net/wiki/spaces/OF",
  }];

  const { config, root } = source;
  const base = config.confluenceBaseUrl;
  const pageUrl = (pageId: string) => `${base}/wiki/spaces/OF/pages/${pageId}`;
  const findings: Finding[] = [];
  const add = (status: Finding["status"], evidence: string, pageId = root) =>
    findings.push({ status, evidence, url: pageUrl(pageId) });

  let tree: TreeNode[];
  try {
    tree = await readTree(base, root, get);
  } catch (error) {
    add("inconclusivo", `Não foi possível confirmar a árvore de produção ${root}. ${message(error)}`);
    return findings;
  }

  const prefix = `Raiz OF ${root}, configurada v${config.specVersion}.`;
  const major = Number(config.specVersion.split(".")[0]);
  const editions = new Map<string, Edition>();
  const ambiguous: Node[] = [];
  for (const node of tree) {
    if (node.excluded || node.type !== "page") continue;
    if (node.edition) editions.set(node.edition.version, editions.get(node.edition.version) ?? node.edition);
    if (/^v?\d+\.\d/i.test(node.title) && !editionOf(node)) ambiguous.push(node);
  }
  const ordered = [...editions.values()].sort(compare).reverse();
  const stable = ordered.find((edition) => edition.major === major && !edition.pre);
  const newMajor = ordered.find((edition) => edition.major > major && !edition.pre);
  const rc = ordered.filter((edition) => edition.major >= major && /^rc(?:[.0-9]|$)/.test(edition.pre) &&
    !ordered.some((released) => released.major === edition.major && !released.pre && compare(released, edition) >= 0));
  const candidates = new Set([stable, newMajor, ...rc.filter((edition, index) =>
    rc.findIndex((entry) => entry.major === edition.major) === index)]
    .filter((edition): edition is Edition => edition !== undefined));
  const candidateVersions = new Set([...candidates].map((edition) => edition.version));
  const versionSummary = ordered.map((edition) => `v${edition.version} [${edition.page.id}]`).join(", ") || "nenhuma";
  if (ambiguous.length) {
    add("inconclusivo", `${prefix} Títulos de edição sem versão reconhecível: ${ambiguous.map(labelPage).join(", ")}.`);
  }
  const configured = new Set(config.pages.map((page) => page.pageId));
  const content = new Map<string, PageContent>();
  for (const node of tree) {
    if (node.excluded || node.type !== "page" || (node.edition && !candidateVersions.has(node.edition.version) &&
      !configured.has(node.id))) continue;
    try {
      const result = await inspectPage(base, node, get);
      content.set(node.id, result);
      if (result.loss) add("cobertura incompleta", `${labelPage(node)}: ${result.loss}.`, node.id);
    } catch (error) {
      add("inconclusivo", `Não foi possível verificar ${labelPage(node)}. ${message(error)}`, node.id);
    }
  }

  const excludedIds = new Set(tree.filter((node) => node.excluded).map((node) => node.id));
  const excluded = tree.filter((node) => node.excluded && !excludedIds.has(node.parentId));
  const describePages = (pages: TreeNode[]) => pages.map(labelPage).join(", ") || "nenhuma";
  const describeExclusions = (pages: TreeNode[]) => {
    const entries = [...excluded, ...pages.filter((page) => content.get(page.id)?.excluded)];
    return entries.length
      ? ` Excluídas: ${entries.map((page) => `${labelPage(page)} [${page.excluded ?? content.get(page.id)?.excluded}]`).join(", ")}.`
      : "";
  };
  const eligible = (pages: TreeNode[]) => pages.filter((page) => {
    const result = content.get(page.id);
    return result && !result.excluded;
  });

  for (const edition of candidates) {
    const versionPages = tree.filter((node) => !node.excluded && node.type === "page" &&
      node.edition?.version === edition.version);
    const evidence = `${prefix} v${edition.version} em spaces/OF, sem confirmação de vigência.`;
    if (edition !== stable) {
      const status = edition.pre ? "RC disponível" : "novo major disponível";
      add(status, `${evidence} Páginas de regras confirmadas: ${describePages(eligible(versionPages))}.${describeExclusions(versionPages)}`, edition.page.id);
    }
    if (!eligible(versionPages).length) {
      add("inconclusivo", `${evidence} Nenhuma página de regras confirmada na edição.${describeExclusions(versionPages)}`, edition.page.id);
      continue;
    }
    if (edition !== stable) continue;

    const selected = [...versionPages, ...tree.filter((node) => !node.excluded && node.type === "page" && !node.edition)];
    const added = eligible(selected).filter((node) => !configured.has(node.id));
    const outside = config.pages.filter((page) => !selected.some((node) => node.id === page.pageId) ||
      content.get(page.pageId)?.excluded);
    const missing = outside.map((page) => {
      const observed = tree.find((node) => node.id === page.pageId);
      const reason = observed?.excluded ?? content.get(page.pageId)?.excluded ??
        (observed ? "fora da edição selecionada" : "ausente da árvore pública consultada");
      return `${labelPage({ id: page.pageId, title: page.title })} [${reason}]`;
    });
    const matches = selected.filter((page) => configured.has(page.id) && content.has(page.id) &&
      !content.get(page.id)?.excluded);
    const differences = `${matches.length ? ` IDs configurados encontrados: ${matches.map((page) => page.id).join(", ")}.` : ""}` +
      `${added.length ? ` Páginas fora da configuração: ${describePages(added)}.` : ""}` +
      `${missing.length ? ` IDs configurados fora da seleção: ${missing.join(", ")}.` : ""}`;
    const details = `${evidence} Edições identificadas fora do histórico: ${versionSummary}.${differences}${describeExclusions(selected)}`;
    if (edition.version !== config.specVersion) {
      const newer = compare(edition, { ...edition, version: config.specVersion, pre: "" }) > 0;
      add(newer ? "atualização disponível" : "revisar", details, edition.page.id);
    } else if (added.length || missing.length) {
      add(added.length ? "cobertura incompleta" : "revisar", details, edition.page.id);
    } else if (!ambiguous.length && selected.every((node) => content.has(node.id) && !content.get(node.id)?.loss)) {
      add("atualizado", details, edition.page.id);
    }
  }

  if (!stable) add("inconclusivo", `${prefix} Nenhuma edição estável identificada no major ${major}. Edições fora do histórico: ${versionSummary}.`);
  return findings;
}
