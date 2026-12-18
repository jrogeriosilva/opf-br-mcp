import { describe, expect, it } from "vitest";
import { auditOpenApi } from "../scripts/audit/openapi.js";
import { pcmOpenapiConfig } from "../src/domains/pcm-openapi/config.js";
import { resourcesV3Config } from "../src/domains/resources-v3-openapi/config.js";

const resourcesDirectory = resourcesV3Config.url.replace(/[^/]+$/, "");
const resourcesCatalog = "https://api.github.com/repos/OpenBanking-Brasil/openapi/contents/swagger-apis/resources?ref=main";
const pcmPortal = "https://openfinancebrasil.atlassian.net/wiki/api/v2/pages/1062141953?body-format=storage";
const pcmCommit = "https://api.github.com/repos/OpenBanking-Brasil/pcm-specs/commits/feature%2Fcorrect-paths";
const pcmCandidate = pcmOpenapiConfig.url.replace(/[a-f0-9]{40}/, "a".repeat(40));

const spec = (version: string, path = "/resources", method = "get") =>
  JSON.stringify({ openapi: "3.0.1", info: { version }, paths: { [path]: { [method]: { responses: {} } } } });

const catalog = (...names: string[]) => JSON.stringify(names.map(name => ({ type: "file", name })));

function editions(title: string, edition: string) {
  const value = `<ac:parameter ac:name="title">${edition}</ac:parameter>`;
  return JSON.stringify({ title, status: "current", _links: { webui: "/spaces/OF/pages/123" }, body: { storage: { value } } });
}

function offline(responses: Record<string, string>) {
  responses = {
    [pcmPortal.replace("1062141953", "1118306305")]: editions("Release Notes", "2026D"),
    [pcmPortal.replace("1062141953", "1118470185")]: editions("Release Candidate", "Release 2026D"),
    ...responses,
  };
  return async (url: string) => {
    if (!(url in responses)) throw new Error(`URL sem fixture: ${url}`);
    return responses[url];
  };
}

function resourceAudit(names: string[], candidates: Record<string, string> = {}) {
  return auditOpenApi(resourcesV3Config.id, offline({
    [resourcesCatalog]: catalog("3.1.0.yml", ...names),
    [resourcesV3Config.url]: spec("3.1.0"),
    ...Object.fromEntries(Object.entries(candidates).map(([name, body]) => [resourcesDirectory + name, body])),
  }));
}

function pcmPage(link: string, title = "Informações Técnicas - [PCM] Telemetria - v3.9.3") {
  return JSON.stringify({ title, status: "current", _links: { webui: "/spaces/OF/pages/123" }, body: { storage: { value: `<a href="${link}">Download</a>` } } });
}

describe("auditoria dos domínios OpenAPI", () => {
  it("consulta a publicação Pages de Resources e ignora RCS superadas", async () => {
    const findings = await resourceAudit(["3.1.0-rc.2.yml", "3.0.0.yml"]);
    expect(findings).toMatchObject([{ status: "atualizado", url: resourcesV3Config.url }]);
  });

  it("distingue estável do mesmo major, RC e novo major", async () => {
    const findings = await resourceAudit(
      ["3.9.0.yml", "3.10.0.yml", "4.0.0.yml", "4.0.0-rc.12.yml", "4.1.0-RC1.0.yml", "4.1.0-rc2.0.yml"],
      { "3.10.0.yml": spec("3.10.0"), "4.0.0.yml": spec("4.0.0"), "4.1.0-rc2.0.yml": spec("4.1.0-rc.2.0") },
    );
    expect(findings.map(({ status }) => status)).toEqual([
      "atualização disponível", "novo major disponível", "RC disponível",
    ]);
    expect(findings[2].url).toBe(resourcesDirectory + "4.1.0-rc2.0.yml");
  });

  it("mantém a situação do major configurado quando há só um major novo", async () => {
    const findings = await resourceAudit(["4.0.0.yml"], { "4.0.0.yml": spec("4.0.0") });
    expect(findings.map(({ status }) => status)).toEqual(["atualizado", "novo major disponível"]);
  });

  it("reporta beta para revisão", async () => {
    const findings = await resourceAudit(["4.0.0-beta.1.yml"], { "4.0.0-beta.1.yml": spec("4.0.0-beta.1") });
    expect(findings.map(({ status }) => status)).toEqual(["atualizado", "revisar"]);
  });

  it("verifica versão declarada e cobertura do parser no documento candidato", async () => {
    const findings = await resourceAudit(
      ["3.1.1.yml", "4.0.0.yml"],
      { "3.1.1.yml": spec("3.1.0"), "4.0.0.yml": spec("4.0.0", "/resources", "head") },
    );
    expect(findings.map(({ status }) => status)).toEqual(["inconclusivo", "cobertura incompleta"]);
    expect(findings[1].evidence).toContain("HEAD /resources");
  });

  it("não confirma atualidade quando o catálogo não contém versões reconhecidas", async () => {
    const findings = await auditOpenApi(resourcesV3Config.id, offline({
      [resourcesV3Config.url]: spec("3.1.0"),
      [resourcesCatalog]: catalog("README.md"),
    }));
    expect(findings).toMatchObject([{ status: "inconclusivo", url: resourcesCatalog }]);
  });

  it("não confirma atualidade quando falta o catálogo", async () => {
    const findings = await auditOpenApi(resourcesV3Config.id, offline({
      [resourcesV3Config.url]: spec("3.1.0"),
    }));
    expect(findings).toMatchObject([{ status: "inconclusivo", url: resourcesCatalog }]);
  });

  it("consulta o catálogo all-services-repo a partir da configuração", async () => {
    const directory = "https://raw.githubusercontent.com/OpenBanking-Brasil/all-services-repo/refs/heads/main/api_accounts_-_open_finance_brasil/";
    const findings = await auditOpenApi("accounts-v2-openapi", offline({
      "https://api.github.com/repos/OpenBanking-Brasil/all-services-repo/contents/api_accounts_-_open_finance_brasil?ref=main": catalog("2.5.1.yaml"),
      [directory + "2.5.1.yaml"]: spec("2.5.1", "/accounts/{accountId}/transactions"),
    }));
    expect(findings).toMatchObject([{ status: "atualizado", url: directory + "2.5.1.yaml" }]);
  });
});

describe("auditoria da PCM", () => {
  const branch = pcmCandidate.replace(/a{40}/, "refs/heads/feature/correct-paths");
  const current = spec("1.0.0", "/report");
  const different = spec("1.0.0", "/new-report");

  it("confere o conteúdo mesmo quando o SHA da branch mudou", async () => {
    const findings = await auditOpenApi("pcm-openapi", offline({
      [pcmPortal]: pcmPage(branch),
      [pcmCommit]: JSON.stringify({ sha: "a".repeat(40) }),
      [pcmOpenapiConfig.url]: current,
      [pcmCandidate]: current,
    }));
    expect(findings[0]).toMatchObject({ status: "atualizado", url: pcmCandidate });
  });

  it("pede revisão se a branch divergir sem publicação de edição vinculada", async () => {
    const findings = await auditOpenApi("pcm-openapi", offline({
      [pcmPortal]: pcmPage(branch, "Release 2027A"),
      [pcmCommit]: JSON.stringify({ sha: "a".repeat(40) }),
      [pcmOpenapiConfig.url]: current,
      [pcmCandidate]: different,
    }));
    expect(findings[0]).toMatchObject({ status: "revisar", url: pcmCandidate });
  });

  it("confere edição e RC separadamente da versão de telemetria e do SHA", async () => {
    const findings = await auditOpenApi("pcm-openapi", offline({
      [pcmPortal]: pcmPage(pcmCandidate),
      [pcmOpenapiConfig.url]: current,
      [pcmCandidate]: different,
      [pcmPortal.replace("1062141953", "1118306305")]: editions("Release Notes", "2027A"),
      [pcmPortal.replace("1062141953", "1118470185")]: editions("Release Candidate", "Release 2027B"),
    }));
    expect(findings.map(f => f.status)).toEqual(["revisar", "atualização disponível", "RC disponível"]);
  });

  it("não considera uma edição do espaço de rascunho como publicada", async () => {
    const findings = await auditOpenApi("pcm-openapi", offline({
      [pcmPortal.replace("1062141953", "1118306305")]: editions("Release Notes", "2027B").replace("/OF/", "/DraftOF/"),
    }));
    expect(findings[1].status).toBe("inconclusivo");
  });

  it("rejeita Portal sem vínculo PCM verificável", async () => {
    const findings = await auditOpenApi("pcm-openapi", offline({
      [pcmPortal]: pcmPage("https://www.example.org/PCM-current.openapi.yaml"),
    }));
    expect(findings[0]).toMatchObject({ status: "inconclusivo", url: pcmPortal });
  });
});
