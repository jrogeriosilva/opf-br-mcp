import { sleep } from "../../core/http.js";
import { fetchConfluencePage } from "../../core/confluence.js";
import { FILTER_SETS } from "../../core/filter-sets.js";
import type { DomainData, ExtractedDomain, Item } from "../../core/types.js";
import { matchesQuery, normalize } from "../../core/text.js";
import { parseSections, type ConfluenceSection } from "./parser.js";

const SNIPPET_LEN = 200;

export interface ConfluenceSectionsConfig {
  id: string;
  title: string;
  description: string;
  /**
   * Versão das páginas de regras, quando são versionadas. Costuma ficar atrás da
   * spec pareada (o Confluence demora a acompanhar patches), mas o major precisa
   * bater — é o que o id do domínio codifica. Omitir em conteúdo atemporal.
   */
  specVersion?: string;
  confluenceBaseUrl: string;
  interRequestDelayMs: number;
  retryDelaysMs: number[];
  pages: { pageId: string; title: string }[];
}

export interface ConfluencePageSections {
  pageId: string;
  title: string;
  url: string;
  sections: ConfluenceSection[];
}

interface ConfluenceSectionItem extends Item {
  heading: string;
  level: number;
  content: string;
  page: { pageId: string; title: string; url: string };
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function buildItems(pages: ConfluencePageSections[]): Item[] {
  const items: Item[] = [];
  const seen = new Map<string, number>();
  for (const page of pages) {
    for (const section of page.sections) {
      const base = `${page.pageId}:${slugify(section.heading)}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      const id = count > 1 ? `${base}-${count}` : base;
      items.push({
        id,
        heading: section.heading,
        level: section.level,
        content: section.content,
        page: { pageId: page.pageId, title: page.title, url: page.url },
      });
    }
  }
  return items;
}

function summarize(item: ConfluenceSectionItem): Item {
  const { content, ...rest } = item;
  const snippet = content.length > SNIPPET_LEN ? `${content.slice(0, SNIPPET_LEN)}…` : content;
  return { ...rest, snippet };
}

export function createConfluenceSectionsDomain(config: ConfluenceSectionsConfig): ExtractedDomain {
  return {
    id: config.id,
    title: config.title,
    description: config.description,
    specVersion: config.specVersion,
    ttlHours: 72,
    filterSet: "sections",
    filters: [...FILTER_SETS.sections],
    async extract(ctx): Promise<DomainData> {
      const total = config.pages.length;
      const pages: ConfluencePageSections[] = [];
      for (const [i, page] of config.pages.entries()) {
        // Espera antes de checar: assim o cancelamento durante o intervalo entre
        // páginas é percebido aqui, e não só depois de disparar a próxima página.
        if (i > 0) await sleep(config.interRequestDelayMs, ctx?.signal);
        if (ctx?.signal?.aborted) throw new Error("Extração cancelada pelo cliente");
        ctx?.onProgress?.(i, total, `Extraindo "${page.title}"`);
        const { html, url } = await fetchConfluencePage(
          config.confluenceBaseUrl,
          page.pageId,
          config.retryDelaysMs,
          ctx?.signal
        );
        const sections = parseSections(html);
        if (!sections.some((section) => section.content.trim())) {
          throw new Error(`A página ${page.pageId} ("${page.title}") não retornou conteúdo textual`);
        }
        pages.push({ pageId: page.pageId, title: page.title, url, sections });
      }
      ctx?.onProgress?.(total, total);
      return { items: buildItems(pages) };
    },
    search(data, query, filters = {}) {
      const page = filters.page ? normalize(filters.page) : undefined;
      const heading = filters.heading ? normalize(filters.heading) : undefined;
      const contains = filters.contains ? normalize(filters.contains) : undefined;

      return (data.items as ConfluenceSectionItem[])
        .filter((item) => {
          if (page && !normalize(item.page.title).includes(page)) return false;
          if (heading && !normalize(item.heading).includes(heading)) return false;
          if (contains && !normalize(item.content).includes(contains)) return false;
          if (query?.trim()) {
            if (!matchesQuery(`${item.heading} ${item.content}`, query)) return false;
          }
          return true;
        })
        .map(summarize);
    },
    getItem(data, id) {
      return data.items.find((i) => i.id === id) ?? null;
    },
  };
}
