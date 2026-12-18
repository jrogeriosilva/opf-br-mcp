import { isFresh, readCache, writeCache } from "./cache.js";
import type { DomainData, ExtractContext, ExtractedDomain } from "./types.js";
import { PACKAGE_VERSION } from "./version.js";

export interface DomainDataResult {
  data: DomainData;
  extractedAt: string;
  /** true = a atualização falhou e estamos servindo o cache anterior. */
  stale: boolean;
}

export async function getDomainData(
  domain: ExtractedDomain,
  force = false,
  ctx?: ExtractContext
): Promise<DomainDataResult> {
  const previous = readCache(domain.id);
  const cached = previous?.data.items.length ? previous : null;
  if (
    !force &&
    cached &&
    cached.packageVersion === PACKAGE_VERSION &&
    isFresh(cached, domain.ttlHours)
  ) {
    return { data: cached.data, extractedAt: cached.extractedAt, stale: false };
  }
  try {
    const data = await domain.extract(ctx);
    if (data.items.length === 0) {
      throw new Error(`A extração do domínio ${domain.id} não retornou itens`);
    }
    const entry = writeCache(domain.id, data, PACKAGE_VERSION);
    return { data, extractedAt: entry.extractedAt, stale: false };
  } catch (err) {
    if (cached) {
      return { data: cached.data, extractedAt: cached.extractedAt, stale: true };
    }
    throw err;
  }
}
