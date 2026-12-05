import type { CheerioAPI } from 'cheerio';
import type {
  DetailContext,
  ParseContext,
  ParsedListing,
  ProbeResult,
  SourceAdapter,
  SourceAvailability,
  SourceConfig,
} from './types';
import {
  DetailsUnavailableError,
  fetchText,
  HttpStatusError,
  RateLimitWaitError,
  RobotsDisallowedError,
  SourceBlockedError,
  errorMessage,
} from './http';
import { hasHttpProxy } from './net';
import { browserAvailable } from './browser';
import { avitoMakeSlug, DEFAULT_BRANDS } from './brands';
import { absoluteUrl, cleanText, extractJsonLd, extractWindowJson, findObjects, loadHtml, pickLargestFromSrcset } from './html';
import { MIN_CATALOG_ENTRIES, catalogFetchedAt, loadMakeCatalog, loadRegionCatalog, parseCityIndex, parseMakeCatalog, parseRegionCatalog, saveCatalog } from './catalog';
import { listingsFromJsonLd, listingFromSchemaOrg, toImages, toIsoDate, toNumber } from './schemaorg';
import {
  normalizeBodyType,
  normalizeBrand,
  normalizeColor,
  normalizeDrive,
  normalizeFuel,
  normalizeModel,
  normalizeTransmission,
  parseEngine,
  parseIntStrict,
  parseMileage,
  parsePrice,
  parseRelativeDate,
  parseSpecText,
  regionFromCity,
  normalizeRegion,
  splitBrandModel,
} from './normalize';

const BASE = 'https://www.avito.ru';

/**
 * Прямой режим разбора вёрстки Авито: страница открывается в настоящем браузере (Chromium),
 * потому что обычные HTTP-запросы площадка отклоняет (429 «проблема с IP»), а браузеру
 * с российским IP отдаёт список. Нужен рабочий российский прокси (HTTPS_PROXY_LIST или
 * выходы VPN-менеджера) и установленный Chromium (npx playwright install chromium).
 */

const BROWSER_REQUIRED =
  'Для прямого режима нужен браузер: выполните `npx playwright install chromium` и перезапустите сервер';

async function requireBrowser(): Promise<void> {
  if (!(await browserAvailable())) throw new SourceBlockedError(BROWSER_REQUIRED);
}

function availability(_cfg: SourceConfig): SourceAvailability {
  return {
    ok: true,
    reason: null,
    hint: hasHttpProxy()
      ? 'Страницы открываются в браузере (Chromium) через российский прокси. Если прокси перестал работать, Авито ответит «проблема с IP» — обновите HTTPS_PROXY_LIST или дождитесь пересборки VPN-выходов.'
      : 'Прокси не задан: Авито отвечает 429 на запросы с зарубежных и дата-центровых IP. Нужен российский адрес в HTTPS_PROXY_LIST (или подписка VPN_SUBSCRIPTIONS) и браузер: npx playwright install chromium.',
  };
}

let brandCursor: number | null = null;

/**
 * Адреса списков «Автомобили с пробегом»: `/all/avtomobili/s_probegom[/<марка>][?p=N]`.
 * Марки перебираются по кругу (maxBrandsPerRun за запуск), курсор хранится в конфигурации.
 */
// ---------------------------------------------------------------------------
// Справочники Авито: марки и города снимаются со страниц самой площадки
// ---------------------------------------------------------------------------

/** Каталог марок Авито: страница выбора марки в разделе «Автомобили с пробегом». */
export const CATALOG_URL = `${BASE}/all/avtomobili/s_probegom`;

/**
 * Ссылка на марку в каталоге: `/all/avtomobili/s_probegom/bmw-ASgBAgICAkSGFMjmAeC2DeSXKA`.
 * Число после дефиса — внутренний идентификатор категории Авито; в справочник он не нужен,
 * иначе марка записывалась как `bmw-asgbagicak-sgfmjmaec2ddesxka` и не совпадала ни с чем.
 */
const MAKE_LINK = /\/avtomobili\/s_probegom\/([a-z0-9_-]+?)(?:-ASg[A-Za-z0-9]{2,})?(?:[/?#]|$)/i;

/**
 * Список городов Авито — страница «Список городов Авито» (`/regions`): в ней ссылки вида
 * `https://www.avito.ru/moskva` с человеческим названием рядом. Раньше здесь был адрес
 * `/sitemap/geo` — его больше нет, и города не собирались ни разу.
 */
export const REGIONS_URL = `${BASE}/regions`;

/** Ссылка на город: `/moskva`, `/sankt-peterburg` — первый сегмент адреса. */
const REGION_LINK = /^https?:\/\/(?:www\.)?avito\.ru\/([a-z0-9_-]+)\/?(?:[?#]|$)/i;

/** Ссылка на город без домена (в разметке Авито пути часто относительные). */
const REGION_LINK_RELATIVE = /^\/([a-z0-9_-]+)\/avtomobili\//i;

/** Сколько часов справочник Авито считается свежим. */
export const CATALOG_TTL_HOURS = 24;

async function loadPage(url: string, waitFor: string): Promise<string> {
  const { browserFetch } = await import('./browser');
  const res = await browserFetch(url, { timeoutMs: 60_000, waitFor, waitTimeoutMs: 25_000 });
  return res.text;
}

/**
 * Снимает каталог марок Авито и сохраняет его в базу. Страницы открываются браузером
 * через российский прокси — обычные запросы площадка отклоняет.
 */
export async function refreshMakeCatalog(): Promise<number> {
  const html = await loadPage(CATALOG_URL, 'a[href*="/avtomobili/"]');
  const entries = parseMakeCatalog(html, MAKE_LINK);
  if (entries.length === 0) throw new Error('В каталоге Авито не нашлось марок');
  return saveCatalog('avito', 'make', entries);
}

/** Снимает список городов Авито (город — первый сегмент адреса списка). */
export async function refreshRegionCatalog(): Promise<number> {
  const html = await loadPage(REGIONS_URL, 'a[href*="avito.ru"]');
  // У страницы «Список городов» ссылки относительные (`/moskva`) и абсолютные
  // (`https://www.avito.ru/moskva`): приводим их к одному виду, затем разбираем по названию.
  const normalized = html.replace(/href="\//g, `href="${BASE}/`);
  const bySlug = new Map<string, { slug: string; name: string }>();
  for (const entry of parseCityIndex(normalized, REGION_LINK)) bySlug.set(entry.slug, entry);
  for (const entry of parseRegionCatalog(normalized, REGION_LINK)) if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
  const entries = [...bySlug.values()].filter((e) => !AVITO_NOT_A_CITY.has(e.slug));
  if (entries.length === 0) throw new Error('В справочнике городов Авито не нашлось городов');
  // Неполный разбор не должен затирать рабочий справочник (сохранение — полная замена).
  const saved = loadRegionCatalog('avito').length;
  if (entries.length < MIN_CATALOG_ENTRIES && saved > entries.length) {
    throw new Error(`страница отдала ${entries.length} городов — справочник не перезаписан`);
  }
  return saveCatalog('avito', 'region', entries);
}

/** Ссылки страницы `/regions`, которые городами не являются (разделы самого сайта). */
const AVITO_NOT_A_CITY = new Set([
  'all', 'regions', 'rossiya', 'catalog', 'links', 'popular', 'help', 'business', 'brands',
  'favorites', 'order', 'support', 'legal', 'company', 'blog', 'journal', 'apps', 'vakansii',
]);

/** Пора ли пересобрать справочник марок (или городов) Авито. */
export function catalogStale(kind: 'make' | 'region' = 'make', ttlHours = CATALOG_TTL_HOURS): boolean {
  const at = catalogFetchedAt('avito', kind);
  if (!at) return true;
  return Date.now() - new Date(at).getTime() > ttlHours * 3_600_000;
}

/**
 * Снимает справочники площадки перед обходом. Если каталог собрать не удалось,
 * работаем по сохранённому, а при его отсутствии — по встроенному списку (пишем в журнал).
 */
async function prepareCatalogs(ctx: ParseContext): Promise<void> {
  const cfg = ctx.config;
  const rawBrands = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).trim().toLowerCase()) : [];
  const wholeCatalog = rawBrands.includes('all') || rawBrands.filter((b) => b && b !== 'all').length === 0;
  const region = String(cfg.region ?? 'all').toLowerCase();
  const wholeCountry = region === 'all' || region === 'rossiya' || region === '';

  if (wholeCatalog) {
    const saved = loadMakeCatalog('avito').length;
    if (saved === 0 || catalogStale()) {
      try {
        const count = await refreshMakeCatalog();
        ctx.log(`Каталог марок Авито: ${count}`);
      } catch (err) {
        ctx.log(
          saved > 0
            ? `Каталог марок Авито не обновлён (${errorMessage(err)}), используем сохранённый: ${saved}`
            : `Каталог марок Авито недоступен (${errorMessage(err)}), временно работаем по встроенному списку`,
        );
      }
    } else {
      ctx.log(`Каталог марок Авито из базы: ${saved}`);
    }
  }

  if (wholeCountry) {
    const saved = loadRegionCatalog('avito').length;
    // Города пересобираются не только при пустом справочнике: старый список мог быть собран
    // с несуществующей страницы, и тогда в нём остаются одни slug'и без названий.
    if (saved === 0 || catalogStale('region')) {
      try {
        const count = await refreshRegionCatalog();
        ctx.log(`Справочник городов Авито: ${count}`);
      } catch (err) {
        ctx.log(
          saved > 0
            ? `Справочник городов Авито не обновлён (${errorMessage(err)}), используем сохранённый: ${saved}`
            : `Справочник городов Авито недоступен (${errorMessage(err)}), обходим всю Россию`,
        );
      }
    } else {
      ctx.log(`Справочник городов Авито из базы: ${saved}`);
    }
  }
}

/**
 * Города для обхода. Порядок: явный `region` в настройках → справочник городов площадки
 * (снятый со страницы «города») → вся Россия (`all`, один общий список).
 */
export function regionList(cfg: SourceConfig): string[] {
  const configured = String(cfg.region ?? 'all').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  if (configured && configured !== 'all' && configured !== 'rossiya') return [configured];
  const catalog = loadRegionCatalog('avito').map((r) => r.slug);
  if (catalog.length > 0) return catalog;
  return ['all'];
}

export function buildSearchUrls(cfg: SourceConfig, advance = true): string[] {
  const pages = Math.min(Math.max(Number(cfg.pages ?? 1), 1), 10);
  // `brands: ['all']` (или пустой список) — обход всего каталога марок Авито: список марок
  // снимается со страницы самой площадки (prepareCatalogs). Встроенный DEFAULT_BRANDS
  // используется только как запасной вариант, когда каталог собрать не удалось.
  const rawBrands = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).trim().toLowerCase()) : [];
  const wholeCatalog = rawBrands.includes('all') || rawBrands.filter((b) => b && b !== 'all').length === 0;
  const catalog = wholeCatalog ? loadMakeCatalog('avito').map((m) => m.slug) : [];
  const brands = [...rawBrands, ...(catalog.length > 0 ? catalog : wholeCatalog ? DEFAULT_BRANDS : [])]
    .filter((b) => b && b !== 'all')
    .map((b) => avitoMakeSlug(b))
    .filter((b, i, all) => all.indexOf(b) === i);
  const regions = regionList(cfg);

  let selected: string[] = [''];
  if (brands.length > 0) {
    const saved = Number(cfg.brandCursor ?? 0);
    if (brandCursor == null) brandCursor = Number.isFinite(saved) && saved > 0 ? Math.floor(saved) : 0;
    const limit = Number(cfg.maxBrandsPerRun ?? 1);
    const start = brandCursor % brands.length;
    const count = !Number.isFinite(limit) || limit <= 0 || limit >= brands.length ? brands.length : Math.floor(limit);
    selected = Array.from({ length: count }, (_, i) => brands[(start + i) % brands.length]);
    if (advance) {
      brandCursor = (start + count) % brands.length;
      cfg.brandCursor = brandCursor;
    }
  }

  // Город стоит первым сегментом адреса: /<город>/avtomobili/s_probegom[/<марка>][?p=N].
  const urls: string[] = [];
  for (const region of regions) {
    const base = `${BASE}/${region}/avtomobili/s_probegom`;
    for (const brand of selected) {
      for (let p = 1; p <= pages; p++) urls.push(`${base}${brand ? `/${brand}` : ''}${p > 1 ? `?p=${p}` : ''}`);
    }
  }
  return urls;
}

function requestDelay(cfg: SourceConfig): number | undefined {
  const value = Number(cfg.requestDelayMs);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function avitoId(url: string): string | null {
  return /_(\d{6,})(?:[/?#]|$)/.exec(url)?.[1] ?? /\/(\d{6,})(?:[/?#]|$)/.exec(url)?.[1] ?? null;
}

function looksLikeListing(node: any): boolean {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const hasId = node.id != null || node.itemId != null || node.offerId != null;
  const hasPrice = node.price != null || node.priceFormatted != null || node.priceValue != null;
  const hasTitle = typeof (node.title ?? node.name) === 'string';
  const hasUrl = typeof (node.url ?? node.uri ?? node.link ?? node.itemUrl) === 'string';
  return hasId && hasPrice && hasTitle && hasUrl;
}

function fromGenericState(node: any): ParsedListing | null {
  const rawUrl = node.url ?? node.uri ?? node.link ?? node.itemUrl;
  if (typeof rawUrl !== 'string') return null;
  const url = absoluteUrl(rawUrl, BASE);
  const sourceId = avitoId(url) ?? String(node.id ?? node.itemId ?? node.offerId ?? '');
  if (!sourceId) return null;

  const price = toNumber(node.price?.value ?? node.price ?? node.priceValue ?? node.priceFormatted);
  if (!price) return null;

  const { brand, model, year } = parseAvitoTitle(cleanText(node.title ?? node.name ?? ''));
  if (!brand || !model || !year) return null;

  const specific = cleanText(
    [node.specifics, node.characteristics, node.params, node.subtitle, node.description]
      .filter((v) => typeof v === 'string')
      .join(', '),
  );
  const specs = parseSpecText(specific);

  const city = cleanText(
    node.location?.name ?? node.address ?? node.city ?? node.geo?.name ?? node.location?.cityName ?? '',
  );
  const region = normalizeRegionSafe(node.location?.region ?? node.region ?? node.location?.regionName) ?? regionFromCity(city);

  return {
    source: 'avito',
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: null,
    year,
    price,
    mileage: specs.mileage,
    engineType: specs.engineType,
    engineVolume: specs.engineVolume,
    enginePower: specs.enginePower,
    transmission: specs.transmission,
    drive: specs.drive,
    bodyType: specs.bodyType,
    color: specs.color,
    region,
    city: city || null,
    sellerType: null,
    sellerName: null,
    description: typeof node.description === 'string' ? node.description : null,
    photos: toImages(node.images ?? node.image ?? node.photos),
    vin: null,
    owners: null,
    publishedAt: toIsoDate(node.startTime ?? node.date ?? node.publishedAt ?? node.createdAt),
  };
}

function normalizeRegionSafe(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const TRANSMISSION_TOKEN = '(?:AT|MT|AMT|CVT|DSG|АКПП|МКПП|РКПП|автомат|механика|вариатор|робот)';
const ENGINE_SUFFIX = new RegExp(`\\s+\\d[.,]\\d(?:\\s*л)?(?:\\s+${TRANSMISSION_TOKEN})?$`, 'i');
const TRANSMISSION_SUFFIX = new RegExp(`\\s+${TRANSMISSION_TOKEN}$`, 'i');

/**
 * Заголовок карточки Авито: «Volkswagen Touareg 3.0 AT, 2014, 179 500 км»,
 * «BMW X7 4.4 AT, 2021, битый, 180 000 км», «Porsche 911 Turbo S 3.6 AMT, 2026».
 * Год и пробег идут после первой запятой; объём двигателя и коробка из названия модели
 * отбрасываются, чтобы модель совпадала с моделями на других площадках.
 */
export function parseAvitoTitle(raw: string): { brand: string; model: string; year: number | null; mileage: number | null } {
  const cleaned = cleanText(raw);
  const comma = cleaned.indexOf(',');
  const head = (comma >= 0 ? cleaned.slice(0, comma) : cleaned).trim();
  const tail = comma >= 0 ? cleaned.slice(comma + 1) : '';
  const year = /\b(19\d{2}|20\d{2})\b/.exec(tail)?.[1] ?? null;
  const mileage = parseMileage(tail);
  if (!year) return { brand: '', model: '', year: null, mileage };
  const modelPart = head
    .replace(ENGINE_SUFFIX, '')
    .replace(TRANSMISSION_SUFFIX, '')
    .replace(/\s+(?:19|20)\d{2}$/, '')
    .trim();
  const split = splitBrandModel(`${modelPart}, ${year}`);
  return { ...split, mileage };
}

const REGION_RE = /(?:обл\.?|область|республика|край|автономный|округ)/i;
const SETTLEMENT_PREFIX = /^(?:г\.|пгт\.|пос\.|п\.|с\.|д\.|ст\.|мкр\.|кп\.)\s*/i;
const DISTRICT_RE = /(?:муниципальн|район|р-н|г\.о\.|округ|поселение|сельсовет|волость)/i;

function normalizeRegionName(value: string): string {
  const expanded = value
    .replace(/\s*\(.*\)\s*$/, '')
    .replace(/\s+обл\.?$/i, ' область')
    .trim();
  return normalizeRegion(expanded) ?? expanded;
}

/**
 * Адрес в карточке: «Москва, р-н Центральный» → Москва;
 * «Московская обл., Одинцовский г.о., пгт. Новоивановское» → Московская область, Новоивановское;
 * «Багратионовская, 6–10 мин.» (станция метро) → неизвестно.
 */
export function parseAvitoLocation(text: string): { region: string | null; city: string | null } {
  const parts = text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { region: null, city: null };
  if (/\d+\s*[–-]\s*\d+\s*мин/.test(text) && /ская$/.test(parts[0])) return { region: null, city: null };
  if (parts.length === 1) return { region: regionFromCity(parts[0]), city: parts[0] };
  if (REGION_RE.test(parts[0])) {
    // Город — последний сегмент, который не является районом или типом поселения.
    let city: string | null = null;
    for (let i = parts.length - 1; i >= 1; i--) {
      if (DISTRICT_RE.test(parts[i])) continue;
      city = parts[i].replace(SETTLEMENT_PREFIX, '').trim() || null;
      break;
    }
    return { region: normalizeRegionName(parts[0]), city };
  }
  return { region: regionFromCity(parts[0]), city: parts[0] };
}

const TRANSMISSION_NAMES: Record<string, string> = {
  AT: 'АКПП',
  MT: 'МКПП',
  AMT: 'робот',
  CVT: 'вариатор',
  DSG: 'робот',
};

/** «179 500 км, 3.0 AT (245 л.с.), внедорожник, полный, дизель» → «…, 3.0 л, АКПП, (245 л.с.), …». */
function normalizeSpecific(text: string): string {
  return text.replace(/(\d[.,]\d)\s*(AT|MT|AMT|CVT|DSG)\b/gi, (_, volume: string, box: string) => {
    return `${volume} л, ${TRANSMISSION_NAMES[box.toUpperCase()] ?? box}`;
  });
}

/** Все изображения карточки (слайдер), без дублей. */
function cardPhotos(card: ReturnType<CheerioAPI>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  card.find('img').each((_, img) => {
    const el = card.find(img);
    const src = pickLargestFromSrcset(el.attr('srcset')) ?? el.attr('src');
    if (!src || !/^https?:/.test(src)) return;
    const key = src.split('?')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push(src);
  });
  return out.slice(0, 10);
}

function fromDom($: CheerioAPI, now: Date): ParsedListing[] {
  const out: ParsedListing[] = [];
  const seen = new Set<string>();

  $('[data-marker="item"]').each((_, el) => {
    const card = $(el);
    // Карусель рекомендаций внутри сетки использует те же маркеры — её карточки пропускаем.
    if (card.closest('[data-marker="itemsCarousel"]').length > 0) return;
    const titleEl = card.find('[data-marker="item-title"]').first();
    // В разные годы маркер стоит то на ссылке, то на заголовке вокруг неё.
    const link = titleEl.is('a') ? titleEl : titleEl.find('a').first();
    const href = link.attr('href') ?? card.find('a[itemprop="url"]').first().attr('href');
    if (!href) return;
    // Параметр context нужен только для навигации внутри сайта.
    const url = absoluteUrl(href.split('?')[0], BASE);
    const sourceId = card.attr('data-item-id') ?? avitoId(url);
    if (!sourceId || seen.has(sourceId)) return;

    const title = cleanText(titleEl.text() || card.find('[itemprop="name"]').first().text());
    const { brand, model, year, mileage: titleMileage } = parseAvitoTitle(title);
    if (!brand || !model || !year) return;

    // Цена, которую видит покупатель, есть и в тексте карточки, и в микроразметке.
    const price =
      parsePrice(card.find('[data-marker="item-price"]').first().text()) ??
      parsePrice(card.find('[itemprop="price"]').first().attr('content'));
    if (!price) return;
    seen.add(sourceId);

    const specific = normalizeSpecific(
      cleanText(
        card
          .find('[data-marker="item-specific-params"], [data-marker="item-specific-list"], [data-marker="item-specific"]')
          .first()
          .text(),
      ),
    );
    const specs = parseSpecText(specific);
    const { region, city } = parseAvitoLocation(
      cleanText(card.find('[data-marker="item-location"], [data-marker="item-address"]').first().text()),
    );
    const dateText = cleanText(card.find('[data-marker="item-date"]').first().text());
    const photos = cardPhotos(card);

    out.push({
      source: 'avito',
      sourceId,
      url,
      title: `${brand} ${model}, ${year}`,
      brand,
      model,
      generation: null,
      year,
      price,
      mileage: specs.mileage ?? titleMileage,
      engineType: specs.engineType,
      engineVolume: specs.engineVolume,
      enginePower: specs.enginePower,
      transmission: specs.transmission,
      drive: specs.drive,
      bodyType: specs.bodyType,
      color: specs.color,
      region,
      city,
      sellerType: null,
      sellerName: null,
      description: null,
      photos,
      vin: null,
      owners: null,
      publishedAt: parseRelativeDate(dateText, now),
    });
  });

  return out;
}

/** Разбирает страницу списка объявлений Авито. */
/** Дополнительные сведения об объявлении из встроенного состояния страницы. */
interface AvitoStateExtra {
  photos: string[];
  dealer: boolean;
  /** Время публикации с площадки: в состоянии страницы оно есть всегда, в DOM — не у всех карточек. */
  publishedAt: string | null;
}

const AVITO_STATE_IMAGE_SIZES = ['636x636', '472x472', '416x416', '318x318', '236x236', '208x208'];

/**
 * Фотографии и тип продавца из встроенного состояния страницы (`data-mfe-state`).
 * Картинки в DOM подгружаются лениво, поэтому у карточек ниже первого экрана их может не быть,
 * а в состоянии есть сразу пять снимков для каждого объявления.
 */
function avitoStateExtras(html: string): Map<string, AvitoStateExtra> {
  const result = new Map<string, AvitoStateExtra>();
  const match = /<script[^>]*data-mfe-state="true"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) return result;
  try {
    const state = JSON.parse(match[1]);
    const items = state?.loaderData?.data?.catalog?.items;
    if (!Array.isArray(items)) return result;
    for (const item of items) {
      if (!item || typeof item.id !== 'number') continue;
      const rawPhotos = Array.isArray(item.images) ? item.images : [];
      const photos: string[] = [];
      for (const image of rawPhotos) {
        if (!image || typeof image !== 'object') continue;
        for (const size of AVITO_STATE_IMAGE_SIZES) {
          const url = (image as Record<string, unknown>)[size];
          if (typeof url === 'string' && /^https?:/.test(url)) {
            photos.push(url);
            break;
          }
        }
      }
      const logo = item.userLogo;
      const dealer = Boolean(logo && typeof logo.link === 'string' && logo.link.startsWith('/brands/'));
      // В разных сборках поле называется по-разному; всё это — дата размещения на Авито.
      const publishedAt = toIsoDate(
        item.sortTimeStamp ?? item.time ?? item.date ?? item.publishedAt ?? item.createdAt ?? item.sortDate,
      );
      if (photos.length > 0 || dealer || publishedAt) {
        result.set(String(item.id), { photos, dealer, publishedAt });
      }
    }
  } catch {
    // Некорректный JSON — просто без дополнений.
  }
  return result;
}

export function parseAvitoSearch(html: string, now: Date = new Date()): ParsedListing[] {
  const $ = loadHtml(html);
  const out: ParsedListing[] = [];
  const seen = new Set<string>();
  const push = (items: ParsedListing[]) => {
    for (const item of items) {
      if (seen.has(item.sourceId)) continue;
      seen.add(item.sourceId);
      out.push(item);
    }
  };

  // 1. JSON-LD (если площадка его отдаёт).
  push(listingsFromJsonLd(extractJsonLd($), 'avito', BASE));

  // 2. Встроенное состояние страницы (data-mfe-state): в нём есть поля, которых нет в DOM.
  $('script[data-mfe-state]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      const state = JSON.parse(raw);
      const items = state?.loaderData?.data?.catalog?.items;
      const nodes = Array.isArray(items) ? items.filter(looksLikeListing) : findObjects(state, looksLikeListing);
      push(nodes.map(fromGenericState).filter((x): x is ParsedListing => x != null));
    } catch {
      // Игнорируем некорректный JSON.
    }
  });

  $('script').each((_, el) => {
    const content = $(el).contents().text();
    if (!content || content.length < 200) return;
    const state = extractWindowJson(content, [
      'window.__initialData__',
      'window.__INITIAL_STATE__',
      'window.__data__',
      'window.__mfeState__',
    ]);
    if (!state) return;
    const nodes = findObjects(state, looksLikeListing);
    push(nodes.map(fromGenericState).filter((x): x is ParsedListing => x != null));
  });

  // 3. DOM-разметка карточек.
  push(fromDom($, now));

  // 4. Дополняем фотографиями и типом продавца из состояния страницы.
  const extras = avitoStateExtras(html);
  for (const item of out) {
    const extra = extras.get(item.sourceId);
    if (!extra) continue;
    if (extra.photos.length > (item.photos?.length ?? 0)) item.photos = extra.photos;
    if (extra.dealer && !item.sellerType) item.sellerType = 'dealer';
    // Дата размещения — только с площадки: наше время сбора в неё не подставляем.
    if (!item.publishedAt && extra.publishedAt) item.publishedAt = extra.publishedAt;
  }

  return out;
}

const PARAM_KEYS: Record<string, string> = {
  марка: 'brand',
  модель: 'model',
  'год выпуска': 'year',
  год: 'year',
  поколение: 'generation',
  пробег: 'mileage',
  'тип кузова': 'bodyType',
  кузов: 'bodyType',
  цвет: 'color',
  двигатель: 'engine',
  'объём двигателя': 'volume',
  'объем двигателя': 'volume',
  'тип двигателя': 'fuel',
  мощность: 'power',
  модификация: 'modification',
  'коробка передач': 'transmission',
  коробка: 'transmission',
  привод: 'drive',
  владельцев: 'owners',
  'количество владельцев': 'owners',
  'владельцев по птс': 'owners',
  vin: 'vin',
  'vin-код': 'vin',
  'vin или номер кузова': 'vin',
};

/** Разбирает страницу конкретного объявления Авито. */
export function parseAvitoDetail(html: string): Partial<ParsedListing> {
  const $ = loadHtml(html);
  const out: Partial<ParsedListing> = {};

  const ld = listingsFromJsonLd(extractJsonLd($), 'avito', BASE)[0];
  if (ld) Object.assign(out, ld);

  const params: Record<string, string> = {};
  $(
    '[data-marker="item-view/item-params"] li, [data-marker="item-view/params-list"] li, [data-marker="item-view/params-list"] div',
  ).each((_, el) => {
    const text = cleanText($(el).text());
    const idx = text.indexOf(':');
    if (idx <= 0) return;
    const key = PARAM_KEYS[text.slice(0, idx).trim().toLowerCase()];
    if (key && !params[key]) params[key] = text.slice(idx + 1).trim();
  });

  if (params.brand) out.brand = normalizeBrand(params.brand);
  if (params.model) out.model = normalizeModel(params.model);
  if (params.year) out.year = parseIntStrict(params.year) ?? undefined;
  if (params.mileage) out.mileage = parseMileage(params.mileage) ?? undefined;
  if (params.bodyType) out.bodyType = normalizeBodyType(params.bodyType);
  if (params.color) out.color = normalizeColor(params.color);
  if (params.generation) out.generation = params.generation;
  if (params.engine) {
    // «2.0 л, 184 л.с., бензин» — мощность может быть указана прямо здесь.
    const engine = parseEngine(params.engine);
    out.engineType = normalizeFuel(params.engine);
    out.engineVolume = engine.volume ?? undefined;
    out.enginePower = engine.power ?? undefined;
  }
  if (params.fuel) out.engineType = normalizeFuel(params.fuel) ?? undefined;
  if (params.volume) out.engineVolume = parseEngine(params.volume).volume ?? undefined;
  if (params.power) out.enginePower = parseEngine(params.power).power ?? undefined;
  if (params.modification) {
    // «3.0 TDI 4Motion AT (245 л.с.)»
    const engine = parseEngine(params.modification);
    out.engineVolume = out.engineVolume ?? engine.volume ?? undefined;
    out.enginePower = out.enginePower ?? engine.power ?? undefined;
  }
  if (params.transmission) out.transmission = normalizeTransmission(params.transmission);
  if (params.drive) out.drive = normalizeDrive(params.drive);
  if (params.owners) out.owners = parseIntStrict(params.owners);
  // VIN на Авито показан частично скрытым — для сверки объявлений он не годится.
  if (params.vin && !/[*•]/.test(params.vin)) out.vin = params.vin;

  const description = cleanText($('[data-marker="item-view/item-description"]').first().text());
  if (description && !out.description) out.description = description;

  const priceEl = $('[data-marker="item-view/item-price"]').first();
  const price = parsePrice(priceEl.text()) ?? parsePrice(priceEl.attr('content'));
  if (price) out.price = price;

  const address = cleanText($('[data-marker="item-view/item-address"]').first().text());
  if (address) {
    const loc = parseAvitoLocation(address);
    out.city = loc.city;
    out.region = loc.region;
  }

  const sellerName = cleanText($('[data-marker="seller-info/name"], [data-marker="item-view/seller-info"] a').first().text());
  if (sellerName) out.sellerName = sellerName;
  const sellerText = cleanText(
    $('[data-marker="seller-info/label"], [data-marker="item-view/seller-info"]').first().text(),
  ).toLowerCase();
  if (/профессиональный продавец|автодилер|дилер|автосалон|компания/.test(sellerText)) out.sellerType = 'dealer';
  else if (sellerText) out.sellerType = 'private';

  const dateText = cleanText($('[data-marker="item-view/item-date"]').first().text()).replace(/^[^а-яёa-z]+/i, '');
  // Дата размещения — с площадки. Если её не оказалось, поле не трогаем:
  // наше время в дату объявления не подставляем.
  if (dateText) {
    const publishedAt = parseRelativeDate(dateText);
    if (publishedAt) out.publishedAt = publishedAt;
  }

  const photos = new Set<string>(out.photos ?? []);
  $(
    '[data-marker="image-frame/gallery"] img, [data-marker="image-preview/preview-image"], [data-marker="item-view/main-gallery"] img',
  ).each((_, img) => {
    const src = pickLargestFromSrcset($(img).attr('srcset')) ?? $(img).attr('src');
    if (src && /^https?:/.test(src)) photos.add(src);
  });
  if (photos.size > 0) out.photos = [...photos];

  for (const key of Object.keys(out) as (keyof ParsedListing)[]) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

export const avitoAdapter: SourceAdapter = {
  id: 'avito',
  name: 'Авито',
  siteUrl: BASE,
  note: 'Авито закрыт для автоматизированного доступа обычными HTTP-запросами (429 «проблема с IP»). Собственный парсер открывает страницы в браузере Chromium через российский прокси.',
  defaultConfig: {
    // Включается, когда есть рабочий российский прокси (HTTPS_PROXY_LIST или VPN-выходы).
    enabled: false,
    intervalMinutes: 1440,
    fetchDetails: true,
    // Карточка стоит один запрос в браузере через прокси (десятки секунд), поэтому берём
    // пачкой, а не по 20: иначе 100 объявлений за запуск догонялись бы пятью запусками.
    maxDetailsPerRun: 100,
    staleHours: 72,
    region: 'all',
    pages: 1,
    requestDelayMs: 8000,
    brands: DEFAULT_BRANDS,
    maxBrandsPerRun: 1,
    maxItemsPerRun: 100,
  },

  availability,

  async probe(cfg, log): Promise<ProbeResult> {
    try {
      log?.('Проверяю браузер (Chromium)…');
      await requireBrowser();
      log?.('Браузер есть. Снимаю справочник марок, если его нет…');
      // Проверка доступности идёт по адресу из каталога площадки; если каталога ещё нет,
      // собираем его здесь же (ошибки не мешают проверке — адрес возьмётся из настроек).
      await prepareCatalogs({ config: cfg, log: (m) => log?.(m), signal: AbortSignal.timeout(120_000) }).catch(() => undefined);
      const url = buildSearchUrls(cfg, false)[0];
      if (!url) return { ok: false, status: 'error', message: 'Не удалось построить адрес списка: пустой каталог марок' };
      const { text } = await fetchText(url, { delayMs: requestDelay(cfg), log, viaProxy: cfg.viaProxy === true });
      const items = parseAvitoSearch(text);
      if (items.length === 0) {
        return { ok: false, status: 'empty', message: 'Страница загружена, но объявления не найдены (структура могла измениться)' };
      }
      return { ok: true, status: 'ok', message: `Найдено объявлений: ${items.length}`, itemsFound: items.length, sample: items[0] };
    } catch (err) {
      if (err instanceof SourceBlockedError) return { ok: false, status: 'blocked', message: err.message, httpStatus: err.httpStatus };
      if (err instanceof RobotsDisallowedError) return { ok: false, status: 'disallowed', message: err.message };
      return { ok: false, status: 'error', message: errorMessage(err) };
    }
  },

  async fetchListings(ctx: ParseContext) {
    await requireBrowser();
    // Сначала справочники площадки (марки и города), затем запросы объявлений по ним.
    await prepareCatalogs(ctx);
    const urls = buildSearchUrls(ctx.config);
    const listings: ParsedListing[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();
    let pages = 0;
    const maxItems = Number(ctx.config.maxItemsPerRun ?? 0);
    const delayMs = requestDelay(ctx.config);

    for (const url of urls) {
      if (ctx.signal.aborted) break;
      if (maxItems > 0 && listings.length >= maxItems) break;
      try {
        const { text } = await fetchText(url, { signal: ctx.signal, delayMs, log: ctx.log, viaProxy: ctx.config.viaProxy === true });
        const items = parseAvitoSearch(text);
        pages++;
        for (const item of items) {
          if (seen.has(item.sourceId)) continue;
          seen.add(item.sourceId);
          listings.push(item);
          if (maxItems > 0 && listings.length >= maxItems) break;
        }
        ctx.log(`${url}: ${items.length} объявлений`);
      } catch (err) {
        // Пауза после 429: адрес отложен, идём к следующему — обход не встаёт на минуты.
        if (err instanceof RateLimitWaitError) {
          ctx.log(`${url}: ${err.message}`);
          errors.push(`${url}: ${err.message}`);
          continue;
        }
        if (err instanceof SourceBlockedError) throw err;
        // Пауза после 429: адрес отложен, идём к следующему — обход не встаёт на минуты.
        if (err instanceof RateLimitWaitError) {
          ctx.log(`${url}: ${err.message}`);
          errors.push(`${url}: ${err.message}`);
          continue;
        }
        errors.push(`${url}: ${errorMessage(err)}`);
      }
    }

    return { listings, pages, errors };
  },

  async fetchDetails(ctx: DetailContext): Promise<Partial<ParsedListing> | null> {
    try {
      await requireBrowser();
      const { text } = await fetchText(ctx.url, { signal: ctx.signal, delayMs: requestDelay(ctx.config), log: ctx.log, viaProxy: ctx.config.viaProxy === true });
      return parseAvitoDetail(text);
    } catch (err) {
      if (err instanceof HttpStatusError && (err.status === 404 || err.status === 410)) return null;
      // Страницы объявлений Авито закрыты строже списков: «проблема с IP» не должна портить сбор.
      if (err instanceof SourceBlockedError) throw new DetailsUnavailableError(err.message);
      throw err;
    }
  },
};
