import { isFresh, readCache, writeCache, type CacheEntry } from "./cache.js";
import type { DomainData, ExtractContext, ExtractedDomain } from "./types.js";
import { PACKAGE_VERSION } from "./version.js";

export interface DomainDataResult {
  data: DomainData;
  extractedAt: string;
  /** true = a atualização falhou e estamos servindo o cache anterior. */
  stale: boolean;
  cacheWriteFailed?: true;
}

async function extractAndCache(
  domain: ExtractedDomain,
  cached: CacheEntry | null,
  ctx: ExtractContext
): Promise<DomainDataResult> {
  let data: DomainData;
  try {
    data = await domain.extract(ctx);
    if (data.items.length === 0) {
      throw new Error(`A extração do domínio ${domain.id} não retornou itens`);
    }
  } catch (err) {
    if (!cached || ctx.signal?.aborted) throw err;
    return { data: cached.data, extractedAt: cached.extractedAt, stale: true };
  }
  ctx.signal?.throwIfAborted();
  try {
    const entry = writeCache(domain.id, data, PACKAGE_VERSION);
    return { data, extractedAt: entry.extractedAt, stale: false };
  } catch (err) {
    console.error(`[opf-br-mcp] Falha ao gravar o cache de ${domain.id}`, err);
    return { data, extractedAt: new Date().toISOString(), stale: false, cacheWriteFailed: true };
  }
}

interface PendingExtraction {
  controller: AbortController;
  clients: Set<ExtractContext>;
  result: Promise<DomainDataResult>;
}

const pending = new Map<string, PendingExtraction>();

export async function getDomainData(
  domain: ExtractedDomain,
  force = false,
  ctx: ExtractContext = {}
): Promise<DomainDataResult> {
  ctx.signal?.throwIfAborted();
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

  // Cada chamada tem sua própria inscrição, mesmo quando reutiliza o contexto.
  const client = { ...ctx };
  let job = pending.get(domain.id);
  if (!job) {
    const controller = new AbortController();
    const clients = new Set([client]);
    const result = extractAndCache(domain, cached, {
      signal: controller.signal,
      onProgress: (...args) => {
        for (const listener of clients) {
          try {
            listener.onProgress?.(...args);
          } catch {
            // Uma falha de notificação não deve interromper a extração compartilhada.
          }
        }
      },
    }).finally(() => {
      if (pending.get(domain.id)?.controller === controller) pending.delete(domain.id);
    });
    job = { controller, clients, result };
    pending.set(domain.id, job);
  } else {
    job.clients.add(client);
  }

  const { signal } = client;
  if (!signal) return job.result;
  const { clients, controller, result } = job;
  return new Promise<DomainDataResult>((resolve, reject) => {
    const abort = () => {
      clients.delete(client);
      if (!clients.size && pending.get(domain.id) === job) {
        pending.delete(domain.id);
        controller.abort();
      }
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
