import { normalize } from "./text.js";
import type { Item } from "./types.js";

export function pageItemId(pageId: string, label: string): string {
  const slug = normalize(label).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${pageId}:${slug}`;
}

/** Reserva os ids naturais antes de numerar repetições, inclusive se "Regra 2" vier depois. */
export function disambiguatePageIds(items: Item[]): void {
  const reserved = new Set(items.map((item) => item.id));
  const counts = new Map<string, number>();
  for (const item of items) {
    const base = item.id;
    let count = (counts.get(base) ?? 0) + 1;
    if (count > 1) {
      while (reserved.has(`${base}-${count}`)) count++;
      item.id = `${base}-${count}`;
    }
    counts.set(base, count);
  }
}
