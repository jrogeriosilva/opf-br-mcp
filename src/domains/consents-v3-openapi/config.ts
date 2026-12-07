import type { OpenApiDomainConfig } from "../_openapi/domain.js";

export const consentsV3Config: OpenApiDomainConfig = {
  id: "consents-v3-openapi",
  title: "API de Consentimentos — spec OpenAPI 3.4.0",
  description:
    "Spec OpenAPI oficial da API de Consentimentos de compartilhamento de dados (Dados Cadastrais e Transacionais) do Open Finance Brasil, versão 3.4.0. " +
    "É o consentimento de dados — não cobre consentimento de pagamento, que fica em payments-v5-openapi (/consents) e automatic-payments-v2-openapi (/recurring-consents). " +
    "Cobre criação (POST /consents), consulta (GET /consents/{consentId}), revogação (DELETE /consents/{consentId}), " +
    "renovação (POST /consents/{consentId}/extends) e histórico de renovações (GET /consents/{consentId}/extensions). " +
    "Itens type=operation (um por método+path), type=schema (payloads, ex.: CreateConsent, ResponseConsent, LoggedUser, BusinessEntity) " +
    "e os components reutilizáveis alvos dos $ref: type=response (BadRequest, UnprocessableEntity, ...) e type=parameter (Authorization, xFapiInteractionId, ...). " +
    "search devolve resumos; use get_item para o nó completo da spec — nas operações o campo " +
    "`refs` traz os ids dos components referenciados, prontos para get_item.",
  pathExample: "/consents/{consentId}",
  specName: "consents",
  specVersion: "3.4.0",
  url: "https://raw.githubusercontent.com/OpenBanking-Brasil/all-services-repo/refs/heads/main/api_consents_-_open_finance_brasil/3.4.0.yaml",
  retryDelaysMs: [2000, 4000, 8000, 16000],
};
