// Справочники площадок: каталог марок и список городов, снятые со страниц самих площадок.
//
// Зашитых списков марок в обходе нет: перед сбором объявлений адаптер узнаёт у площадки её
// собственный каталог (марки со страницы «все марки») и список городов, сохраняет их в таблицу
// `make_catalog` и дальше запрашивает объявления только по этим спискам.
//
// Встроенные списки (brands.ts) используются лишь как запасной вариант, когда каталог
// собрать не удалось: площадка закрыта антиботом, браузер не установлен и т. п.
import { getDb } from '../db';
import type { MakeEntry, RegionEntry } from './types';
import { loadHtml } from './html';

export type { MakeEntry, RegionEntry };

/** Сколько моделей у марки: «Lada 43 модели» → 43. */
function modelsCount(text: string): number | null {
  const match = /(\d+)\s*(?:модел|model)/i.exec(text);
  return match ? Number(match[1]) : null;
}

/** Название без счётчика моделей: «Lada 43 модели» → «Lada». */
function cleanName(text: string, maxLength = 40): string | null {
  const name = text
    .replace(/\s*\d[\d\s]*\s*(?:модел\w*|model\w*).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || name.length > maxLength) return null;
  return name;
}

// ---------------------------------------------------------------------------
// Марки
// ---------------------------------------------------------------------------

/**
 * Разбирает страницу каталога марок. Поддерживает и карточки-ссылки, и встроенное
 * состояние страницы (если площадка отдаёт список марок в JSON).
 *
 * `linkPattern` — как выглядит ссылка на марку в каталоге конкретной площадки;
 * группа 1 в регулярном выражении — slug марки.
 */
export function parseMakeCatalog(
  html: string,
  linkPattern: RegExp = /\/(?:catalog\/)?cars\/([a-z0-9_-]+)\//i,
): MakeEntry[] {
  const $ = loadHtml(html);
  const bySlug = new Map<string, MakeEntry>();
  const skip = new Set(['all', 'used', 'new', 'sale']);

  $('a[href]').each((_, el) => {
    const node = $(el);
    const href = node.attr('href') ?? '';
    const match = linkPattern.exec(href);
    if (!match) return;
    const slug = match[1].toLowerCase();
    if (!slug || skip.has(slug)) return;
    const text = node.text();
    if (!text || text.length > 80) return;
    const name = cleanName(text.split(/\d/)[0] ?? text);
    if (!name) return;
    if (!bySlug.has(slug)) bySlug.set(slug, { slug, name, modelsCount: modelsCount(text) });
  });

  if (bySlug.size === 0) {
    // Запасной путь: состояние страницы (`marks`/`brands` в JSON).
    const state = /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/.exec(html);
    if (state) {
      try {
        collectMarks(JSON.parse(state[1]) as unknown, bySlug, 0);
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

// ---------------------------------------------------------------------------
// Города
// ---------------------------------------------------------------------------

/**
 * Разбирает список городов площадки. Берутся ссылки, в которых город стоит первым
 * сегментом пути (`/<город>/…` для Дрома и Авито, `https://auto.ru/<город>/…` для Авто.ру).
 * Из пути вытаскиваются только известные городу сегменты — `linkPattern` задаёт их форму.
 */
/**
 * Название города по-русски. У Дрома в «гео» кириллица, но часть ссылок — латиницей
 * (`rate_car`, `addbull`): это не города, а разделы. Латиницу среди городов отбрасываем,
 * иначе городом обхода становится `/rate_car/kia/`. Исключение — всем известные написания.
 */
const FOREIGN_CITY = /^(spb|msk|sankt-peterburg|piter|sochi|kazan)$/;

export function parseRegionCatalog(html: string, linkPattern: RegExp, latin = false): RegionEntry[] {
  const $ = loadHtml(html);
  const bySlug = new Map<string, RegionEntry>();

  $('a[href]').each((_, el) => {
    const node = $(el);
    const href = node.attr('href') ?? '';
    const match = linkPattern.exec(href);
    if (!match) return;
    const slug = match[1].toLowerCase();
    if (!slug || slug.length > 40) return;
    const name = cleanName(node.text(), 40) ?? slug;
    if (!latin && !/[а-яё]/i.test(name) && !FOREIGN_CITY.test(slug)) return;
    if (!bySlug.has(slug)) bySlug.set(slug, { slug, name });
  });

  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * Ссылки разделов сайта, которые стоят в меню и подвале рядом с городами и марками:
 * «Оценить автомобиль» (`/rate_car/`), «Другой город» (`/cities/`), «Карта сайта» и т. п.
 * Название у них кириллицей, поэтому отличить их от города можно только по slug.
 */
export const SERVICE_SLUGS = new Set([
  // Дром
  'rate_car', 'addbull', 'cities', 'city', 'geo', 'marks', 'spec', 'water', 'baza', 'premium',
  'topcars', 'stat', 'shina', 'world', 'pdd', 'faq', 'my_region', 'my', 'travel', 'law', 'safe',
  'commerce', 'misc', 'dkp', 'about', 'sell_spare_parts', 'wheel', 'reviews', 'review', 'photo',
  'otzyv', 'info', 'news', 'forum', 'sitemap', 'catalog', 'brands', 'auto', 'cars', 'parts',
  'credit', 'insurance', 'vin', 'check', 'dealers', 'salon', 'magazine', 'zhurnal', 'video',
  'electro', 'china', 'chinese', 'lcv', 'moto', 'truck', 'bus', 'super', 'used', 'new', 'sale',
  // Авито и общие
  'all', 'regions', 'region', 'rossiya', 'links', 'favorites', 'order', 'business', 'help',
  'support', 'legal', 'company', 'blog', 'journal', 'apps', 'vakansii', 'popular', 'profile', 'markets',
  'check', 'trusted', 'premium', 'sale', 'used', 'new',
]);

/**
 * Сколько записей минимум должно прийти со страницы справочника, чтобы им можно было
 * заменить сохранённый. Сохранение — это полная замена, поэтому один неудачный разбор
 * (пустая ссылка, другой шаблон страницы, обрезанный ответ прокси) затирал справочник:
 * у Дрома оставалось 43 записи вместо 152, и сбор шёл по неполному списку.
 */
export const MIN_CATALOG_ENTRIES = 20;

/** Название города в адресе: `moskva` → `Москва`. */
function titleCaseCity(slug: string): string {
  return slug.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Хранилище
// ---------------------------------------------------------------------------

/**
 * Сохраняет справочник площадки — полная замена справочника этого вида.
 *
 * Раньше здесь был только upsert, и справочник мог лишь расти: марки и города, которых
 * площадка больше не отдаёт (или которые попали туда по ошибке разбора), оставались в нём
 * навсегда. Дром из-за этого запрашивал `/audi/toyota/` и получал 404. Поэтому записи,
 * которых нет в новом списке, удаляются.
 */
export function saveCatalog(source: string, kind: 'make' | 'region', entries: { slug: string; name: string; modelsCount?: number | null }[]): number {
  const db = getDb();
  // Один и тот же slug не может быть и маркой, и городом: если такое случилось, план обхода
  // получается вида `/audi/kia/` и площадка отвечает 404. Мусорные ссылки со страницы выдачи
  // (города, фильтры `suv`/`gbo`) раньше попадали в марки именно так.
  const otherKind = kind === 'make' ? 'region' : 'make';
  const other = db
    .prepare('SELECT slug, name FROM make_catalog WHERE source = ? AND kind = ?')
    .all(source, otherKind) as { slug: string; name: string }[];
  // При сохранении городов `other` — это марки: город с их slug'ом не сохраняем.
  // При сохранении марок `other` — города: марку не сохраняем, только если это настоящий город.
  const conflicts = new Set(
    (kind === 'region' ? other : other.filter((row) => /[а-яё]/i.test(row.name))).map((row) => row.slug),
  );
  // Городом марка быть не может никогда. Марку городом тоже не записываем, но только если
  // в справочнике городов это действительно город (название кириллицей): там могли остаться
  // марки с прошлой версии разбора, и выбрасывать из-за них настоящую марку нельзя.
  entries = entries.filter((row) => !conflicts.has(row.slug));
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO make_catalog (source, slug, name, models_count, fetched_at, kind)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, kind, slug) DO UPDATE SET
       name = excluded.name,
       models_count = excluded.models_count,
       fetched_at = excluded.fetched_at,
       kind = excluded.kind`,
  );
  const remove = db.prepare(
    `DELETE FROM make_catalog WHERE source = ? AND kind = ? AND slug NOT IN (SELECT value FROM json_each(?))`,
  );
  const tx = db.transaction((rows: typeof entries) => {
    for (const row of rows) insert.run(source, row.slug, row.name, row.modelsCount ?? null, now, kind);
    remove.run(source, kind, JSON.stringify(rows.map((row) => row.slug)));
  });
  tx(entries);
  return entries.length;
}

/** Марки площадки из её каталога. */
export function loadMakeCatalog(source: string): MakeEntry[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT slug, name, models_count AS modelsCount FROM make_catalog
       WHERE source = ? AND kind = 'make' ORDER BY name`,
    )
    .all(source) as MakeEntry[];
}

/** Города площадки из её справочника. */
export function loadRegionCatalog(source: string): RegionEntry[] {
  const db = getDb();
  return db
    .prepare(`SELECT slug, name FROM make_catalog WHERE source = ? AND kind = 'region' ORDER BY name`)
    .all(source) as RegionEntry[];
}

/** Когда справочник площадки обновлялся в последний раз. */
export function catalogFetchedAt(source: string, kind: 'make' | 'region' = 'make'): string | null {
  const db = getDb();
  const row = db
    .prepare('SELECT MAX(fetched_at) AS at FROM make_catalog WHERE source = ? AND kind = ?')
    .get(source, kind) as { at: string | null } | undefined;
  return row?.at ?? null;
}

/**
 * Был ли у записи человеческое название на странице площадки.
 *
 * У Дрома в справочнике городов все подписи русские («Ярославская область»), и запись
 * с названием, равным slug'у (`moscow`), — это не «плохой разбор», а нормальный город,
 * название которого площадка подписала латиницей. Панель же считала такие записи
 * «снятыми не со страницы каталога» и показывала оранжевое предупреждение на 84 записи.
 */
export function hasReadableName(entry: { slug: string; name: string }): boolean {
  const name = entry.name.trim();
  if (!name) return false;
  if (/[а-яё]/i.test(name)) return true;
  // Латиница — только если число слов совпадает со slug'ом: тогда это подпись вида
  // «Alfa Romeo» для `alfa_romeo`. Просто `moscow` названием не считается...
  // ...но и ошибкой разбора — тоже: так подписаны короткие адреса Москвы и Петербурга.
  return name.toLowerCase().replace(/[-_]/g, ' ') === entry.slug.toLowerCase().replace(/[-_]/g, ' ');
}

/**
 * Сколько записей справочника остались без человеческого названия — но только те,
 * в которых это действительно потеря: латиница без совпадения со slug'ом
 * (`moskva` → `Mos2`). Такие записи и правда снимаются не со страницы каталога.
 */
export function unnamedEntries(entries: { slug: string; name: string }[]): { slug: string; name: string }[] {
  return entries.filter((entry) => !hasReadableName(entry) && !/[а-яё]/i.test(entry.name));
}

/**
 * Список городов по разметке «название → ссылка» (так устроены страницы выбора города
 * у Авито и Дрома): ссылка вида `/moskva`, рядом человеческое название. Ссылка с той же
 * подписью, что и slug, названием не считается — иначе в справочник попадёт `moskva`.
 */
export function parseCityIndex(html: string, linkPattern: RegExp, latin = false): RegionEntry[] {
  const $ = loadHtml(html);
  const bySlug = new Map<string, RegionEntry>();

  $('a[href]').each((_, el) => {
    const node = $(el);
    const href = node.attr('href') ?? '';
    const match = linkPattern.exec(href);
    if (!match) return;
    const slug = match[1].toLowerCase();
    if (!slug || slug.length > 40 || SERVICE_SLUGS.has(slug)) return;
    // У Дрома название стоит не в ссылке, а отдельной строкой: `<a href="/region76/"><b>Ярославская
    // область</b></a>` или `<a href="/region76/">Ярославская область</a>` — в обоих случаях текст есть.
    // Но в мобильной разметке ссылка бывает пустой («карточка с числом объявлений»), и тогда
    // название терялось: 43 города вместо 85. Поэтому берём текст ссылки, а если он пуст —
    // соседний текст строки, в которой стоит ссылка.
    const inline = cleanName(node.text(), 60);
    // В строке рядом с подписью стоит число объявлений: «Ярославская область4280».
    const row = cleanName(node.closest('li, tr, div, p').text(), 60)?.replace(/\s*\d+$/, '').trim();
    const text = inline ?? (row || null);
    const cyrillic = text && /[а-яё]/i.test(text);
    const name = cyrillic ? (text as string) : FOREIGN_CITY.test(slug) ? titleCaseCity(slug) : '';
    if (!name) return;
    if (!latin && !cyrillic && !FOREIGN_CITY.test(slug)) return;
    const previous = bySlug.get(slug);
    // Русское название важнее латинского: у Авито часть ссылок подписана slug'ом.
    if (!previous || (!/[а-яё]/i.test(previous.name) && cyrillic)) bySlug.set(slug, { slug, name });
  });

  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}
