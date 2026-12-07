import { fetchWithRetry } from "../../core/http.js";
import { FILTER_SETS } from "../../core/filter-sets.js";
import type { DomainData, ExtractedDomain, Item } from "../../core/types.js";
import { matchesQuery, normalize } from "../../core/text.js";
import { parseOpenApiSpec } from "./parser.js";

export interface OpenApiDomainConfig {
  id: string;
  title: string;
  description: string;
  /** Exemplo interpolado no filters[0].description (ex.: "/pix/payments"). */
  pathExample: string;
  specName: string;
  specVersion: string;
  url: string;
  retryDelaysMs: number[];
}

function summarize(item: Item): Item {
  const { detail: _detail, refs: _refs, ...rest } = item as Record<string, unknown> & { id: string };
  return rest as Item;
}

/**
 * Extrai apenas identificadores estruturais de um nó de schema/componente
 * (nomes de chaves em `properties` e valores de `enum`), evitando descrições
 * e exemplos internos para não poluir a busca com falsos positivos.
 */
function collectDetailTokens(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectDetailTokens(child, out);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)) {
    for (const [propName, propSchema] of Object.entries(obj.properties as Record<string, unknown>)) {
      out.push(propName);
      collectDetailTokens(propSchema, out);
    }
  }
  if (Array.isArray(obj.enum)) {
    for (const val of obj.enum) {
      if (typeof val === "string" || typeof val === "number") out.push(String(val));
    }
  }
  if (obj.items) collectDetailTokens(obj.items, out);
  for (const key of ["allOf", "oneOf", "anyOf"] as const) {
    if (Array.isArray(obj[key])) collectDetailTokens(obj[key], out);
  }
  if (obj.additionalProperties && typeof obj.additionalProperties === "object") {
    collectDetailTokens(obj.additionalProperties, out);
  }
  if (obj.schema && typeof obj.schema === "object") {
    collectDetailTokens(obj.schema, out);
  }
}

/**
 * Pontua a aderência de um item à `query` (menor = mais relevante; null = não casa).
 * 0: match exato em identificador principal (name, paramName, path, "METHOD path", operationId)
 * 1: todos os termos nos identificadores principais
 * 2: todos os termos em identificadores principais + estruturais (tags, properties, enum)
 * 3: todos os termos incluindo prosa (summary, description)
 */
function queryRank(item: Item, query: string): number | null {
  const detail = item.detail as Record<string, unknown> | undefined;
  const operationId = typeof detail?.operationId === "string" ? detail.operationId : "";
  const methodPath = item.method && item.path ? `${item.method} ${item.path}` : "";
  const primaryParts = [item.method, item.path, item.name, item.paramName, operationId]
    .map((v) => String(v ?? ""))
    .filter(Boolean);

  const normalizedQuery = normalize(query.trim().replace(/\s+/g, " "));
  const exactTargets = [item.name, item.paramName, item.path, methodPath, operationId]
    .map((v) => normalize(String(v ?? "").trim()))
    .filter(Boolean);
  if (exactTargets.includes(normalizedQuery)) return 0;

  const primaryText = primaryParts.join(" ");
  if (matchesQuery(primaryText, query)) return 1;

  const structuralTokens: string[] = [];
  if (Array.isArray(item.tags)) {
    for (const tag of item.tags) structuralTokens.push(String(tag));
  }
  if (item.type !== "operation" && detail) {
    collectDetailTokens(detail, structuralTokens);
  }
  const structuralText = `${primaryText} ${structuralTokens.join(" ")}`;
  if (matchesQuery(structuralText, query)) return 2;

  const fullText = `${structuralText} ${String(item.summary ?? "")} ${String(item.description ?? "")}`;
  if (matchesQuery(fullText, query)) return 3;

  return null;
}

export function createOpenApiDomain(config: OpenApiDomainConfig): ExtractedDomain {
  return {
    id: config.id,
    title: config.title,
    description: config.description,
    specVersion: config.specVersion,
    ttlHours: 72,
    filterSet: "openapi",
    filters: [
      { name: "path", description: `Substring no path do endpoint (ex.: ${config.pathExample})` },
      ...FILTER_SETS.openapi,
    ],
    async extract(ctx): Promise<DomainData> {
      if (ctx?.signal?.aborted) throw new Error("Extração cancelada pelo cliente");
      ctx?.onProgress?.(0, 1, `Baixando spec ${config.specName} ${config.specVersion}`);
      const response = await fetchWithRetry(config.url, {
        retryDelaysMs: config.retryDelaysMs,
        signal: ctx?.signal,
      });
      const yamlText = await response.text();
      ctx?.onProgress?.(1, 1);
      return { items: parseOpenApiSpec(yamlText, config.specName) };
    },
    search(data, query, filters = {}) {
      const path = filters.path ? normalize(filters.path) : undefined;
      const method = filters.method?.toUpperCase();
      const trimmedQuery = query?.trim();

      const matched: { item: Item; rank: number }[] = [];
      for (const item of data.items) {
        if (path && !normalize(String(item.path ?? "")).includes(path)) continue;
        if (method && item.method !== method) continue;
        let componentMismatch = false;
        for (const type of ["schema", "response", "parameter", "header"] as const) {
          const name = filters[type];
          if (!name) continue;
          if (item.type !== type || !normalize(String(item.name ?? "")).includes(normalize(name))) {
            componentMismatch = true;
            break;
          }
        }
        if (componentMismatch) continue;

        if (trimmedQuery) {
          const rank = queryRank(item, trimmedQuery);
          if (rank === null) continue;
          matched.push({ item, rank });
        } else {
          matched.push({ item, rank: 0 });
        }
      }

      if (trimmedQuery) {
        matched.sort((a, b) => a.rank - b.rank);
      }

      return matched.map((m) => summarize(m.item));
    },
    getItem(data, id) {
      return data.items.find((i) => i.id === id) ?? null;
    },
  };
}
