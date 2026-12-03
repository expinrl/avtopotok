// Справочник марок и моделей: снимок страницы авто.ру «все марки» → таблица `make_catalog`.
// Нужен, чтобы обходить площадки по всему каталогу (а не по списку из 53 марок в настройках).
import type { CheerioAPI } from 'cheerio';
import { getDb } from '../db';
import { loadHtml } from './html';

export interface MakeEntry {
  /** Slug марки на авто.ру: `lada`, `mercedes`, `bmw`. */
  slug: string;
  /** Название как на площадке: «Lada», «Mercedes-Benz». */
  name: string;
  /** Сколько моделей у марки (если площадка показывает). */
  modelsCount: number | null;
}

/** Марка из строки каталога: «Lada 43 модели» или «Lada» + отдельный счётчик. */
function parseMake(card: { name: string; href: string; text: string }): MakeEntry | null {
  // `/catalog/cars/bmw/`, `/catalog/cars/bmw/3er/` и `/cars/bmw/used/` — марка в обоих случаях первая.
  const match = /\/cars\/([a-z0-9_]+)\//i.exec(card.href);
  if (!match) return null;
  const slug = match[1].toLowerCase();
  if (!slug || slug === 'all' || slug === 'used' || slug === 'new' || slug === 'sale') return null;
  // «Lada 43 модели» → «Lada»: счётчик моделей отрезаем.
  const name = card.name
    .replace(/\s*\d[\d\s]*\s*(?:модел\w*|model\w*).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || name.length > 40) return null;
  const count = /(\d+)\s*(?:модел|model)/i.exec(card.text);
  return { slug, name, modelsCount: count ? Number(count[1]) : null };
}

/**
 * Разбирает страницу каталога марок. Поддерживает и карточки-ссылки (`a[href*="/cars/"]`),
 * и встроенное состояние страницы (если площадка отдаёт список марок в JSON).
 */
export function parseMakeCatalog(html: string): MakeEntry[] {
  const $ = loadHtml(html);
  const bySlug = new Map<string, MakeEntry>();

  $('a[href*="/cars/"]').each((_, el) => {
    const node = $(el);
    const href = node.attr('href') ?? '';
    // Нам нужны ссылки вида /cars/<марка>/ или /cars/<марка>/all/ — без /used/, /new/, /sale/.
    if (/\/cars\/(used|new|all|sale)\b/i.test(href)) return;
    const text = node.text();
    if (!text || text.length > 80) return;
    const name = text.split(/\d/)[0] ?? text;
    const entry = parseMake({ name, href, text });
    if (entry && !bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
  });

  if (bySlug.size === 0) {
    // Запасной путь: состояние страницы (`marks`/`brands` в JSON).
    const state = /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/.exec(html);
    if (state) {
      try {
        const data = JSON.parse(state[1]) as unknown;
        collectMarks(data, bySlug, 0);
      } catch {
        // структура не та — ничего страшного
      }
    }
  }

  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

function collectMarks(node: unknown, out: Map<string, MakeEntry>, depth: number): void {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) {
    for (const item of node) collectMarks(item, out, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  const slug = record.code ?? record.slug ?? record.id;
  const name = record.name ?? record.title;
  if (typeof slug === 'string' && typeof name === 'string' && /^[a-z0-9_]+$/i.test(slug) && name.length < 40) {
    if (!out.has(slug.toLowerCase())) {
      out.set(slug.toLowerCase(), { slug: slug.toLowerCase(), name, modelsCount: null });
    }
  }
  for (const value of Object.values(record)) collectMarks(value, out, depth + 1);
}

/** Сохраняет каталог марок в базу (полная замена). */
export function saveMakeCatalog(entries: MakeEntry[], source = 'autoru'): number {
  const db = getDb();
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO make_catalog (source, slug, name, models_count, fetched_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (source, slug) DO UPDATE SET name = excluded.name, models_count = excluded.models_count, fetched_at = excluded.fetched_at`,
  );
  const tx = db.transaction((rows: MakeEntry[]) => {
    for (const row of rows) insert.run(source, row.slug, row.name, row.modelsCount ?? null, now);
  });
  tx(entries);
  return entries.length;
}

/** Марки из базы: `slug` для площадки и человекочитаемое имя. */
export function loadMakeCatalog(source = 'autoru'): MakeEntry[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT slug, name, models_count AS modelsCount FROM make_catalog WHERE source = ? ORDER BY name')
    .all(source) as MakeEntry[];
  return rows;
}
