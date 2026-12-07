export const enrollmentsV2BusinessRulesConfig = {
  id: "enrollments-v2-business-rules",
  title: "API de Vínculo de Dispositivo v2 — Regras de negócio (SV)",
  specVersion: "2.3.0",
  description:
    "Regras de negócio da API de Vínculo de Dispositivo (Enrollments / Jornada Sem Redirecionamento) versão 2.3.0 " +
    "do Open Finance Brasil, extraídas das páginas Confluence de Serviços (SV): Informações Gerais, " +
    "Máquina de estados (vinculação de conta, autorização de consentimento e do consentimento recorrente), " +
    "Edição do vínculo de dispositivo (campos editáveis e condições) e FAQ - JSR (perguntas e respostas por categoria). " +
    "Complementa enrollments-v2-openapi, que traz a spec (endpoints e schemas) da mesma versão. " +
    "Cada item é uma seção (heading) da página. " +
    "search devolve um snippet do conteúdo; use get_item para o texto completo da seção.",
  confluenceBaseUrl: "https://openfinancebrasil.atlassian.net",
  interRequestDelayMs: 2000,
  retryDelaysMs: [2000, 4000, 8000, 16000],
  // O Diagrama de Sequência (2147418225) só contém títulos e imagens.
  pages: [
    { pageId: "2147418132", title: "Informações Gerais - [SV] Vínculo de dispositivo - v2.3.0" },
    { pageId: "2147418165", title: "Máquina de estados - v2.3.0- [SV] Vínculo de dispositivo" },
    { pageId: "2147418360", title: "Edição do vínculo de dispositivo - v2.3.0 - [SV] Vínculo de dispositivo" },
    { pageId: "2147418333", title: "FAQ - JSR - v2.3.0 - [SV] Vínculo de dispositivo" },
  ],
};
