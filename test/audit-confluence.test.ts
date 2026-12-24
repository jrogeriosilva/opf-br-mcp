import { describe, expect, it, vi } from "vitest";
import { auditConfluence } from "../scripts/audit/confluence.js";
import { accountsV2BusinessRulesConfig as accounts } from "../src/domains/accounts-v2-business-rules/config.js";
import { automaticPaymentsV2BusinessRulesConfig as automatic } from "../src/domains/automatic-payments-v2-business-rules/config.js";
import { enrollmentsV2BusinessRulesConfig as enrollments } from "../src/domains/enrollments-v2-business-rules/config.js";
import { paymentsV5BusinessRulesConfig as payments } from "../src/domains/payments-v5-business-rules/config.js";
import { resourcesV3BusinessRulesConfig as resources } from "../src/domains/resources-v3-business-rules/config.js";

const base = payments.confluenceBaseUrl;
const rules = "<h2>Escopo</h2><p>Regras publicadas para a edição.</p>" +
  "<table><tr><td>Primeira regra.<br>Segunda regra.</td></tr></table>";
const index = '<ul class="childpages-macro"><li><a href="/filha">Página filha</a></li></ul>';
const node = (id: string, parentId: string, depth: number, title: string) =>
  ({ id, parentId, depth, title, type: "page", status: "current" });
type TreeNode = ReturnType<typeof node>;
const descend = (root: string) => `/wiki/api/v2/pages/${root}/descendants?depth=10&limit=100`;

function source(root: string, batches: TreeNode[][], bodies: Record<string, string> = {}, space = "OF") {
  return vi.fn(async (value: string) => {
    const url = new URL(value);
    if (url.origin !== base) throw new Error(`Origem inesperada ${url.origin}`);
    const pageId = url.pathname.split("/").at(-1)!;
    const webui = `/spaces/${space}/pages/${pageId}/Pagina`;
    const metadata = { id: pageId, status: "current", _links: { webui } };
    if (url.pathname === `/wiki/api/v2/pages/${root}`) return JSON.stringify(metadata);
    if (url.pathname === `/wiki/api/v2/pages/${root}/descendants`) {
      const part = Number(url.searchParams.get("cursor") ?? 0);
      if (!batches[part]) throw new Error("Falha de paginação");
      return JSON.stringify({
        results: batches[part],
        _links: part < batches.length - 1 ? { next: `${descend(root)}&cursor=${part + 1}` } : {},
      });
    }
    if (url.pathname.startsWith("/wiki/rest/api/content/") && Object.hasOwn(bodies, pageId)) {
      return JSON.stringify({ ...metadata, body: { view: { value: bodies[pageId] } } });
    }
    throw new Error(`Fonte sem fixture ${url.pathname}`);
  });
}

function paymentPages(edition: string) {
  return payments.pages.map(({ pageId, title }) => node(pageId, edition, 2, title));
}

describe("auditoria Confluence versionada", () => {
  it.each([
    { config: payments, root: "17375943", edition: "1767146118" },
    { config: automatic, root: "198410569", edition: "2114125830" },
    { config: enrollments, root: "141557761", edition: "2147418115" },
    { config: accounts, root: "17371726", edition: "1738965008" },
    { config: resources, root: "17369706", edition: "1267990529" },
  ])("compara os IDs locais de $config.id com a raiz OF $root", async ({ config, root, edition }) => {
    const nodes = config.pages
      .filter(({ pageId }) => pageId !== edition)
      .map(({ pageId, title }) => node(pageId, edition, 2, title));
    const get = source(root, [[node(edition, root, 1, `v${config.specVersion} - API`), ...nodes]],
      { [edition]: index, ...Object.fromEntries(config.pages.map(({ pageId }) => [pageId, rules])) });

    expect(await auditConfluence(config.id, get)).toEqual([{
      status: "atualizado",
      evidence: expect.stringContaining(`v${config.specVersion}`),
      url: `${base}/wiki/spaces/OF/pages/${edition}`,
    }]);
  });

  it("distingue a atualização no major, a RC paginada e a publicação de um novo major", async () => {
    const root = "17375943";
    const get = source(root, [
      [
        node("10", root, 1, "v5.0.0 - Pagamentos"),
        ...paymentPages("10"),
        node("20", root, 1, "v5.12.0 - Pagamentos"),
        node("21", "20", 2, "Regras novas de pagamentos"),
        node("22", "20", 2, "Changelog v5.12.0 - v6.0.0-rc.1"),
        node("30", root, 1, "Histórico de Especificações - Pagamentos"),
      ],
      [
        node("31", "30", 2, "v9.0.0 - Pagamentos"),
        node("32", "31", 3, "Regras arquivadas"),
        node("41", root, 1, "v5.13.0 - RC 2"),
        node("42", root, 1, "v5.13.0-rc.10 - Pagamentos"),
        node("43", "42", 2, "Regras da candidata"),
        node("50", root, 1, "v6.0.0 - Pagamentos"),
        node("51", "50", 2, "Regras do major novo"),
      ],
    ], {
      "20": index, "21": rules, "42": index, "43": rules, "50": index, "51": rules,
      ...Object.fromEntries(payments.pages.map(({ pageId }) => [pageId, rules])),
    });
    const findings = await auditConfluence(payments.id, get);

    expect(findings.map(({ status }) => status)).toEqual([
      "atualização disponível", "novo major disponível", "RC disponível",
    ]);
    expect(findings[0]?.evidence).toContain("21 (Regras novas de pagamentos)");
    expect(findings[0]?.evidence).toContain("fora da edição selecionada");
    expect(findings[0]?.evidence).toContain("subárvore de histórico");
    expect(findings[0]?.evidence).not.toContain("v9.0.0");
    expect(findings[2]?.evidence).toContain("v5.13.0-rc.10");
    expect(get).toHaveBeenCalledWith(`${base}${descend(root)}&cursor=1`);
    expect(get.mock.calls.some(([url]) => /\/content\/(22|31|32|41)\?/.test(url))).toBe(false);
  });

  it("confirma o PRD fora do contêiner e exclui páginas técnicas, imagens e índices pelo corpo", async () => {
    const root = "17371726";
    const [prd, guidance] = accounts.pages;
    const get = source(root, [[
      node("80", root, 1, "Documentação Negocial - API de Contas"),
      node(prd.pageId, "80", 2, prd.title),
      node(guidance.pageId, root, 1, guidance.title),
      node("81", root, 1, "Swagger - API Contas v2.5.1"),
      node("82", root, 1, "Diagrama de sequência"),
      node("83", root, 1, "Índice"),
    ]], {
      [prd.pageId]: rules, [guidance.pageId]: rules,
      "80": "<h2>Contexto</h2><p>Contexto com novas regras de Conta.</p>",
      "81": '<h2>Especificação</h2><p><a href="/swagger.yaml">Download</a></p>',
      "82": '<h2>Sequência</h2><img src="/diagrama.png">',
      "83": index,
    });

    const findings = await auditConfluence(accounts.id, get);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.status).toBe("cobertura incompleta");
    expect(findings[0]?.evidence).toContain("Páginas fora da configuração: 80 (Documentação Negocial");
    expect(findings[0]?.evidence).toContain("[página de Swagger/download]");
    expect(findings[0]?.evidence).toContain("[página apenas com imagens e títulos]");
    expect(findings[0]?.evidence).toContain("[índice de links]");
  });

  it("distingue RC e beta da edição estável que permanece atual", async () => {
    const root = "17375943";
    const present = paymentPages("10");
    const get = source(root, [[
      node("10", root, 1, "v5.0.0 - Pagamentos"),
      ...present,
      node("11", root, 1, "v5.0.0-rc.1 - Pagamentos"),
      node("12", root, 1, "v5.1.0 - RC 2"),
      node("13", "12", 2, "Regras da RC"),
      node("14", root, 1, "v5.2.0-beta.1 - Pagamentos"),
    ]], { "10": index, "12": index, "13": rules, ...Object.fromEntries(present.map(({ id }) => [id, rules])) });

    const findings = await auditConfluence(payments.id, get);
    expect(findings.map(({ status }) => status)).toEqual(["atualizado", "RC disponível"]);
    expect(findings[0]?.evidence).toContain("v5.2.0-beta.1");
    expect(findings[1]?.evidence).toContain("v5.1.0-rc.2");
  });

  it("registra ID ausente e uma tabela descartada mesmo com outras seções extraídas", async () => {
    const root = "17375943";
    const [missing, ...present] = paymentPages("10");
    const get = source(root, [[node("10", root, 1, "v5.0.0 - Pagamentos"),
      ...present, node("11", "10", 2, "Informações Técnicas - regras adicionais")]], {
      "10": index,
      "11": '<div><h2>Escopo</h2><p>Outra seção extraída.</p></div><table><tr><td>Célula perdida</td></tr></table>',
      ...Object.fromEntries(present.map(({ id }) => [id, rules])),
    });
    const findings = await auditConfluence(payments.id, get);
    expect(findings.map(({ status }) => status)).toEqual(["cobertura incompleta", "cobertura incompleta"]);
    expect(findings[0]?.evidence).toContain("células no HTML ausentes");
    expect(findings[1]?.evidence).toContain(missing.id);
    expect(findings[1]?.evidence).toContain("ausente da árvore pública consultada");
  });

  it("deixa a conclusão em aberto se falta o HTML de uma página", async () => {
    const root = "17375943";
    const [unavailable, ...present] = paymentPages("10");
    const get = source(root, [[node("10", root, 1, "v5.0.0 - Pagamentos"), ...present, unavailable]],
      { "10": index, ...Object.fromEntries(present.map(({ id }) => [id, rules])) });
    expect(await auditConfluence(payments.id, get)).toEqual([{
      status: "inconclusivo",
      evidence: expect.stringContaining(unavailable.id),
      url: `${base}/wiki/spaces/OF/pages/${unavailable.id}`,
    }]);
  });

  it("rejeita raiz de DraftOF e uma árvore cuja página seguinte falhou", async () => {
    const root = "17375943";
    const draft = source(root, [[]], {}, "DraftOF");
    expect(await auditConfluence(payments.id, draft)).toMatchObject([
      { status: "inconclusivo", evidence: expect.stringContaining("spaces/OF") },
    ]);
    expect(draft).toHaveBeenCalledTimes(1);

    const partial = source(root, [[node("10", root, 1, "v5.0.0 - Pagamentos")], []]);
    await expect(auditConfluence(payments.id, (url) => url.includes("cursor")
      ? Promise.reject(new Error("HTTP 503"))
      : partial(url))).resolves.toMatchObject([
      { status: "inconclusivo", evidence: expect.stringContaining("HTTP 503") },
    ]);
  });
});
