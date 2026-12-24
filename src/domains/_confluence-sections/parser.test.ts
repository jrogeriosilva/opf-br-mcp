import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSections } from "./parser.js";

const html = readFileSync(
  new URL("../../../test/fixtures/pcm-business-rules-page.html", import.meta.url),
  "utf8"
);

describe("parseSections", () => {
  it("cria uma seção intro para o conteúdo antes do primeiro heading", () => {
    const [intro] = parseSections(html);
    expect(intro.heading).toBe("intro");
    expect(intro.level).toBe(0);
    expect(intro.content).toBe("Introdução geral antes de qualquer heading.");
  });

  it("extrai uma seção por heading com nível correto", () => {
    const sections = parseSections(html);
    const headings = sections.map((s) => `${s.level}:${s.heading}`);
    expect(headings).toEqual([
      "0:intro",
      "2:Reporte",
      "2:Processamento",
      "3:PAIRED",
      "2:Processamento",
    ]);
  });

  it("achata tabelas em texto legível dentro do content da seção", () => {
    const reporte = parseSections(html).find((s) => s.heading === "Reporte")!;
    expect(reporte.content).toContain("Um reporte representa uma chamada entre instituições.");
    expect(reporte.content).toContain("Campo | Descrição");
    expect(reporte.content).toContain("reportId | Identificador do reporte");
  });

  it("limita cada seção ao conteúdo até o próximo heading", () => {
    const paired = parseSections(html).find((s) => s.heading === "PAIRED")!;
    expect(paired.content).toBe("Reporte conciliado com sucesso.");
  });

  it("descarta CSS e scripts embutidos na página", () => {
    const withStyle =
      "<style>[data-colorid=abc]{color:#0747a6}</style><p>Texto útil.</p>" +
      "<h2>Seção</h2><script>window.x=1</script><p>Conteúdo da seção.</p>";
    const sections = parseSections(withStyle);
    expect(sections[0].content).toBe("Texto útil.");
    expect(sections[1].content).toBe("Conteúdo da seção.");
  });

  it("mantém as etapas da Jornada Otimizada na seção anterior ao mudar de coluna", () => {
    const sections = parseSections(`
      <div class="contentLayout2">
        <div class="columnLayout fixed-width">
          <div class="cell normal"><div class="innerCell">
            <p>Introdução</p><h2>Renovação</h2><p>Fluxo</p>
          </div></div>
        </div>
        <div class="columnLayout two-equal">
          <div class="cell normal"><div class="innerCell"><span><img src="fluxo.png"></span></div></div>
          <div class="cell normal"><div class="innerCell">
            <ol><li><p>Chamar POST /token.</p></li><li><p>Validar consentimento.</p></li></ol>
          </div></div>
        </div>
        <div class="columnLayout fixed-width">
          <div class="cell normal"><div class="innerCell"><h2>Gestão</h2><p>Revogar.</p></div></div>
        </div>
      </div>`);
    expect(sections.map((s) => s.content)).toEqual([
      "Introdução",
      "Fluxo\n\nChamar POST /token.\nValidar consentimento.",
      "Revogar.",
    ]);
  });
});
