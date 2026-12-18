import { describe, expect, it, vi } from "vitest";
import { domains } from "../src/core/registry.js";
import { runAudit, selectDomains } from "../scripts/audit/run.js";

describe("auditoria local", () => {
  it("percorre o registro e verifica as regras mesmo quando a spec falha", async () => {
    const openapi = vi.fn(async () => { throw new Error("fonte indisponível"); });
    const confluence = vi.fn(async () => [
      { status: "revisar" as const, evidence: "página nova", url: "https://example.org" },
    ]);
    const report = await runAudit([], openapi, confluence);
    expect(report.map((r) => r.id)).toEqual(domains.filter((d) => d.specVersion).map((d) => d.id));
    expect(report.find((r) => r.id === "accounts-v2-openapi")?.findings[0]).toMatchObject({
      status: "inconclusivo", evidence: "fonte indisponível",
    });
    expect(report.find((r) => r.id === "accounts-v2-business-rules")?.findings[0].status).toBe("revisar");
  });

  it("restringe o relatório ao domínio pedido e não aceita ausência de evidência", async () => {
    const report = await runAudit(["--domain", "pcm-openapi"], async () => [], vi.fn());
    expect(report).toMatchObject([{ id: "pcm-openapi", findings: [{ status: "inconclusivo" }] }]);
  });

  it("rejeita filtros inválidos antes de consultar a rede", () => {
    expect(() => selectDomains(["--domain", "portal"])).toThrow(/sem versão/);
    expect(() => selectDomains(["--dominio"])).toThrow(/Uso/);
  });
});

it("registra a URL consultada quando a fonte falha", async () => {
  const url = "https://api.github.com/repos/OpenBanking-Brasil/all-services-repo/contents";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  try {
    const report = await runAudit(["--domain", "accounts-v2-openapi"], async (_, get) => {
      await get(url);
      return [];
    }, vi.fn());
    expect(report[0].findings).toEqual([
      { status: "inconclusivo", evidence: expect.stringContaining("HTTP 404"), url },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
