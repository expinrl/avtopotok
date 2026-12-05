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
  RateLimitWaitError,
  RobotsDisallowedError,
  SourceBlockedError,
  errorMessage,
} from './http';
import { parseAutoRuDetail } from './autoru-detail';
import { MIN_CATALOG_ENTRIES, catalogFetchedAt, loadMakeCatalog, loadRegionCatalog, parseMakeCatalog, parseRegionCatalog, saveCatalog } from './catalog';
import { browserAvailable } from './browser';
import { autoruMakeSlug, AUTORU_CITIES, DEFAULT_BRANDS } from './brands';
import {
  absoluteUrl,
  cleanText,
  extractJsonLd,
  extractWindowJson,
  findObjects,
  loadHtml,
  pickLargestFromSrcset,
} from './html';
import { listingsFromJsonLd, toIsoDate, toNumber } from './schemaorg';
import {
  normalizeBodyType,
  normalizeBrand,
  normalizeColor,
  normalizeDrive,
  normalizeFuel,
  normalizeModel,
  normalizeRegion,
  normalizeTransmission,
  parseIntStrict,
  parseMileage,
  parsePrice,
  parseRelativeDate,
  parseSpecText,
  regionFromCity,
  splitBrandModel,
} from './normalize';

const BASE = 'https://auto.ru';

/**
 * Собственный разбор вёрстки списков Авто.ру. Проверен на снимке страницы списка 2026 года
 * (tests/fixtures/autoru-search.html). Авто.ру отвечает SmartCaptcha на запросы с зарубежных
 * и дата-центровых IP: страница открывается в браузере (Chromium), который сам нажимает
 * чекбокс капчи, и через российский прокси. Страницы объявлений в этом режиме не разбираются.
 */

const BROWSER_REQUIRED =
  'Для сбора нужен браузер: выполните `npx playwright install chromium` и перезапустите сервер';

async function requireBrowser(): Promise<void> {
  if (!(await browserAvailable())) throw new SourceBlockedError(BROWSER_REQUIRED);
}

function availability(_cfg: SourceConfig): SourceAvailability {
  return {
    ok: true,
    reason: null,
    hint: 'Страница открывается в браузере (Chromium), чекбокс SmartCaptcha нажимается автоматически. Собственный парсер разбирает вёрстку списков; страницы объявлений не открываются, пагинация запрещена robots.txt — только первая страница по марке и городу.',
  };
}

/** Курсор ротации марок в прямом режиме (берётся из конфигурации при первом использовании). */
let brandCursor: number | null = null;

/**
 * Адреса страниц списков для прямого режима. robots.txt Авто.ру запрещает обход адресов
 * с параметрами (`Disallow: /*?`), поэтому пагинация `?page=N` не используется: за запуск
 * берётся первая страница нескольких марок в нескольких городах.
 */
/**
 * Список марок для обхода. `brands: ['all']` (или пусто при `maxBrandsPerRun: 0`) — весь каталог
 * площадки: марки берутся из справочника, собранного парсером (server/parsers/catalog.ts).
 */
/** Нужен ли справочник марок: в настройках «все марки» (или обход всего каталога за запуск). */
export function shouldUseCatalog(cfg: SourceConfig): boolean {
  const raw = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).toLowerCase()) : [];
  return raw.includes('all') || raw.filter((b) => b && b !== 'all').length === 0 || Number(cfg.maxBrandsPerRun ?? 1) <= 0;
}

/**
 * Марки для обхода — из каталога самой площадки (`CATALOG_URL` → таблица make_catalog).
 * Явный список в настройках имеет приоритет. Встроенный DEFAULT_BRANDS — только запасной
 * вариант, когда каталог ещё не собран (первый запуск без браузера или площадка закрыта).
 */
export function brandList(cfg: SourceConfig): string[] {
  const raw = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).trim().toLowerCase()) : [];
  const configured = raw.filter((b) => b && b !== 'all');
  if (raw.includes('all') || configured.length === 0) {
    const catalog = loadMakeCatalog('autoru').map((m) => m.slug);
    if (catalog.length > 0) return catalog;
    return DEFAULT_BRANDS;
  }
  return configured;
}

/**
 * Города Авто.ру, по которым ходим, пока справочник не собрался.
 *
 * Страница `/geo/` открывается только из России и под антиботом, поэтому справочник может
 * остаться пустым надолго: тогда сбор шёл по «всей России» — то есть по регионам, а в базе
 * висело три города. Встроенный список — это настоящие адреса Авто.ру (`/<город>/cars/…`),
 * он покрывает города-миллионники и соседние с ними.
 */
export const AUTORU_FALLBACK_CITIES = [
  'moskva', 'sankt-peterburg', 'novosibirsk', 'ekaterinburg', 'kazan', 'nizhniy-novgorod',
  'chelyabinsk', 'samara', 'omsk', 'rostov-na-donu', 'ufa', 'krasnoyarsk', 'perm', 'voronezh',
  'volgograd', 'krasnodar', 'saratov', 'tyumen', 'tolyatti', 'izhevsk', 'barnaul', 'ulyanovsk',
  'irkutsk', 'habarovsk', 'yaroslavl', 'vladivostok', 'mahachkala', 'tomsk', 'orenburg',
  'kemerovo', 'novokuznetsk', 'ryazan', 'astrahan', 'naberezhnye-chelny', 'penza', 'lipetsk',
  'kirov', 'cheboksary', 'tula', 'kaliningrad', 'kursk', 'stavropol', 'ulan-ude', 'tver',
  'magnitogorsk', 'sochi', 'bryansk', 'ivanovo', 'belgorod', 'surgut', 'vladimir',
  'nizhniy-tagil', 'arhangelsk', 'chita', 'kaluga', 'smolensk', 'kurgan', 'orel', 'vologda',
  'saransk', 'yakutsk', 'murmansk', 'tambov', 'sterlitamak', 'groznyy', 'kostroma',
  'petrozavodsk', 'nizhnevartovsk', 'yoshkar-ola', 'novorossiysk',
];

/**
 * Города для обхода. Порядок: явный список в настройках → справочник городов площадки
 * (снятый со страницы «города») → встроенный список → регион источника (`region`).
 */
export function cityList(cfg: SourceConfig): string[] {
  const configured = (Array.isArray(cfg.cities) ? (cfg.cities as string[]) : [])
    .map((c) => String(c).replace(/[^a-z0-9_-]/gi, '').toLowerCase())
    .filter(Boolean);
  // Явный список городов — это выбор пользователя, его не расширяем.
  if (configured.length > 0 && !configured.includes('all')) return configured;
  const catalog = loadRegionCatalog('autoru').map((r) => r.slug);
  if (catalog.length > 0) return catalog;
  // Справочник со страницы собирается не всегда (Авто.ру показывает её только из России),
  // поэтому пока его нет, идём по встроенному списку городов, а не по «всей России»:
  // адрес `/<город>/cars/…` — это города, а `rossiya` — регионы.
  if (AUTORU_FALLBACK_CITIES.length > 0) return AUTORU_FALLBACK_CITIES;
  return [String(cfg.region ?? 'rossiya').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'rossiya'];
}

export function buildSearchUrls(cfg: SourceConfig, advance = true): string[] {
  const brands = brandList(cfg);
  const cities = cityList(cfg);
  if (brands.length === 0 || cities.length === 0) return [];
  const slug = (brand: string) => autoruMakeSlug(brand);
  // С осени 2026 года адрес марки — `/cars/<марка>/used/` (раньше было `/cars/used/<марка>/`).
  const url = (city: string, brand: string) => `${BASE}/${city}/cars/${slug(brand)}/used/`;

  const saved = Number(cfg.brandCursor ?? 0);
  if (brandCursor == null) brandCursor = Number.isFinite(saved) && saved > 0 ? Math.floor(saved) : 0;
  const limit = Number(cfg.maxBrandsPerRun ?? 1);
  if (!Number.isFinite(limit) || limit <= 0 || limit >= brands.length) {
    return cities.flatMap((city) => brands.map((brand) => url(city, brand)));
  }
  const start = brandCursor % brands.length;
  const selected = Array.from({ length: limit }, (_, i) => brands[(start + i) % brands.length]);
  if (advance) {
    brandCursor = (start + limit) % brands.length;
    cfg.brandCursor = brandCursor;
  }
  return cities.flatMap((city) => selected.map((brand) => url(city, brand)));
}

function looksLikeOffer(node: any): boolean {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const hasId = node.saleId != null || (node.id != null && typeof node.id !== 'object');
  const hasPrice = node.priceInfo != null || node.price != null;
  const hasVehicle = node.vehicleInfo != null || node.markInfo != null || typeof node.title === 'string';
  return hasId && hasPrice && hasVehicle;
}

function imageUrls(images: unknown): string[] {
  if (!Array.isArray(images)) return [];
  const out: string[] = [];
  for (const img of images) {
    if (typeof img === 'string') {
      out.push(img);
      continue;
    }
    const url = img?.sizes?.orig?.url ?? img?.sizes?.big?.url ?? img?.sizes?.medium?.url ?? img?.url;
    if (typeof url === 'string') out.push(url);
  }
  return out;
}

/** Маппинг объекта объявления из внутреннего состояния Авто.ру (старая вёрстка). */
export function fromOffer(o: any): ParsedListing | null {
  const sourceId = String(o.saleId ?? o.id ?? o.offerId ?? '');
  if (!sourceId) return null;

  const price = toNumber(o.priceInfo?.price ?? o.price?.price ?? o.price ?? o.priceInfo?.value);
  if (!price) return null;

  const v = o.vehicleInfo ?? o;
  const title = cleanText(o.title ?? v.title ?? '');
  const fromTitle = splitBrandModel(title);

  const brand = normalizeBrand(v.markInfo?.name ?? v.mark?.name ?? v.brand?.name ?? v.brand ?? fromTitle.brand);
  const model = normalizeModel(v.modelInfo?.name ?? v.model?.name ?? v.model ?? fromTitle.model);
  const year = toNumber(v.year ?? o.year) ?? fromTitle.year;
  if (!brand || !model || !year) return null;

  const rawVolume = toNumber(v.engineInfo?.displacement ?? v.engineInfo?.volume ?? v.engineVolume);
  const engineVolume = rawVolume == null ? null : rawVolume > 50 ? Math.round(rawVolume / 100) / 10 : rawVolume;

  const seller = o.sellerInfo ?? o.seller ?? {};
  const sellerTypeRaw = String(seller.userType ?? seller.type ?? '').toLowerCase();
  const sellerType = /dealer|agency|commercial|company/.test(sellerTypeRaw)
    ? 'dealer'
    : sellerTypeRaw
      ? 'private'
      : null;

  const loc = o.locationInfo ?? o.location ?? {};
  const city = cleanText(loc.cityName ?? loc.city?.name ?? loc.city ?? '');
  const region =
    normalizeRegion(loc.regionName ?? loc.region?.name ?? loc.region ?? null) ?? regionFromCity(city || null);

  const rawUrl = typeof o.url === 'string' ? o.url : `/cars/used/sale/${sourceId}/`;
  const url = absoluteUrl(rawUrl, BASE);

  return {
    source: 'autoru',
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: cleanText(v.generationInfo?.name ?? v.superGeneration?.name ?? v.generation?.name ?? '') || null,
    year,
    price,
    mileage: parseIntStrict(String(v.mileage ?? o.mileage ?? '')) ?? parseMileage(String(v.mileage ?? '')),
    engineType: normalizeFuel(v.engineInfo?.type ?? v.engineType ?? v.engineInfo?.name),
    engineVolume,
    enginePower: toNumber(v.engineInfo?.power ?? v.power ?? v.engineInfo?.powerHp),
    transmission: normalizeTransmission(v.transmissionInfo?.name ?? v.transmission ?? v.transmissionInfo?.code),
    drive: normalizeDrive(v.driveType ?? v.drive ?? v.driveTypeInfo?.name),
    bodyType: normalizeBodyType(v.bodyType ?? v.bodyTypeInfo?.name),
    color: normalizeColor(v.color ?? v.colorInfo?.name),
    region,
    city: city || null,
    sellerType,
    sellerName: cleanText(seller.name ?? seller.companyName ?? '') || null,
    description: typeof o.description === 'string' ? o.description : null,
    photos: imageUrls(o.images ?? o.photos),
    vin: typeof o.vin === 'string' ? o.vin : null,
    owners: toNumber(v.ownersCount ?? o.ownersCount),
    publishedAt: toIsoDate(o.createdAt ?? o.publishedAt ?? o.addedAt ?? o.updateDate),
  };
}

type Card = ReturnType<CheerioAPI>;

/**
 * Дата размещения из карточки списка Авто.ру. Отдельного класса под неё нет —
 * дата идёт текстом в подписи карточки («сегодня в 11:30», «3 декабря»).
 */
export function cardPublishedAt(card: ReturnType<CheerioAPI>): string | null {
  const text = cleanText(card.text());
  const match =
    /(сегодня|вчера|\d{1,2}\s+[а-яё]+(?:\s*\d{4})?)(?:\s*в\s*\d{1,2}:\d{2})?/i.exec(text);
  if (!match) return null;
  // Число без месяца («3 дня назад») датой не считаем.
  if (/^\d+$/.test(match[1])) return null;
  return parseRelativeDate(match[0].replace(/\s*в\s*/i, ' '));
}

/** Идентификатор объявления из адреса: /cars/used/sale/volkswagen/golf/1133655660-33749aad/ → 1133655660. */
function autoRuId(url: string): string | null {
  return /\/(\d{6,})(?:-[0-9a-f]+)?\/?(?:[?#]|$)/i.exec(url)?.[1] ?? null;
}

// Поколение в конце названия модели: «Golf IV», «Camry IX (XV80) China Market», «Octavia A7», «Solaris 4».
// Римская цифра может сопровождаться кодом платформы и рынком сбыта; буквенно-цифровой код
// и номер поколения должны быть последним словом («Trumpchi GS4 II» → модель «Trumpchi GS4»).
const GENERATION_RE =
  /^(.+?)\s+((?:[IVXLCDM]+(?:\s*\([^)]*\))?(?:\s+\S.*)?)|(?:[A-Z]{1,3}\d{1,3}[A-Z]?)|(?:\d{1,2}))$/;

/** «Golf IV» → { model: 'Golf', generation: 'IV' }. */
export function splitGeneration(model: string): { model: string; generation: string | null } {
  const trimmed = model.trim();
  const m = GENERATION_RE.exec(trimmed);
  // «Tesla Model 3» и «Tesla Model Y» — название модели, а не поколение.
  if (!m || !m[1].trim() || /^model$/i.test(m[1].trim())) return { model: trimmed, generation: null };
  return { model: m[1].trim(), generation: m[2].trim() };
}

const STREET_RE =
  /(?:улиц[аы]|ул\.|проспект|пр-т|пр-д|шоссе|набережн|пер\.|переулок|бульвар|тракт|проезд|микрорайон|мкр\.|стр\.|корп\.)/i;

/** Тип продавца по карточке списка: явно указан только дилер; иначе тип неизвестен. */
function sellerTypeOf(name: string, address: string): 'dealer' | null {
  if (!name) return null;
  if (/профессиональный продавец/i.test(name)) return 'dealer';
  if (STREET_RE.test(address)) return 'dealer';
  if (/[A-Za-z]{3,}/.test(name) && !/[А-Яа-яЁё]/.test(name)) return 'dealer';
  return null;
}

/** Цены из микроразметки JSON-LD (AggregateOffer) по адресу объявления — запасной источник. */
function jsonLdPrices($: CheerioAPI): Map<string, number> {
  const map = new Map<string, number>();
  for (const node of extractJsonLd($)) {
    const offers = node?.offers?.offers;
    if (!Array.isArray(offers)) continue;
    for (const offer of offers) {
      const url = typeof offer?.url === 'string' ? absoluteUrl(offer.url, BASE) : null;
      const price = toNumber(offer?.price);
      if (url && price) map.set(url, price);
    }
  }
  return map;
}

/**
 * Карточка объявления в текущей вёрстке списка Авто.ру (2026):
 * `data-seo="listing-item"`, заголовок `ListingItemTitle__link`, характеристики
 * `ListingItemUniversalSpecs__spec-*`, цена `ListingItemUniversalPrice__title`,
 * продавец `ListingItemUniversalSeller__sellerName`, город `MetroListPlace__regionName`.
 * Хэши в именах классов меняются между сборками, поэтому используются префиксы.
 */
export function fromDomCard($: CheerioAPI, card: Card, prices: Map<string, number> = new Map()): ParsedListing | null {
  const link = card.find('a[class*="ListingItemTitle__link"]').first();
  const href = link.attr('href');
  if (!href) return null;
  const url = absoluteUrl(href, BASE);
  const sourceId = autoRuId(url);
  if (!sourceId) return null;

  const img = card.find('img').first();
  const alt = cleanText(img.attr('alt'));
  const titleText = cleanText(link.text());
  const statusText = cleanText(card.find('[class*="ListingItemUniversalCondition__status"]').first().text());
  const mileage = parseMileage(titleText) ?? parseMileage(statusText);
  // «Volkswagen Golf IV, 1998, 235 000 км» → «Volkswagen Golf IV, 1998»
  const { brand, model: rawModel, year: titleYear } = splitBrandModel(
    titleText.replace(/,?\s*[\d\s\u00a0]+(?:км|km)\s*$/i, ''),
  );
  if (!brand || !rawModel) return null;
  const { model, generation } = splitGeneration(rawModel);

  const yearText = cleanText(card.find('[class*="ListingItemUniversalCondition"]').first().children().first().text());
  const year = titleYear ?? parseIntStrict(yearText) ?? parseIntStrict(alt);
  if (!year) return null;

  const specTexts = card
    .find('[class*="ListingItemUniversalSpecs__spec-"]')
    .map((_, el) => cleanText($(el).text()))
    .get()
    .filter(Boolean);
  const specs = parseSpecText(specTexts.join(', '));
  const subtitle = cleanText(card.find('[class*="ListingItemUniversalSpecs__subtitle"]').first().text());
  const color = normalizeColor(subtitle) ?? specs.color;

  const priceText = cleanText(card.find('[class*="ListingItemUniversalPrice__title"]').first().text());
  const price =
    parsePrice(priceText) ?? prices.get(url) ?? parsePrice(/([\d\s\u00a0]+)\s*рублей/i.exec(alt)?.[1]);
  if (!price) return null;

  const sellerName = cleanText(card.find('[class*="ListingItemUniversalSeller__sellerName"]').first().text());
  const address = cleanText(card.find('[class*="MetroListPlace__address"]').first().text());
  const city = cleanText(card.find('[class*="MetroListPlace__regionName"]').first().text());
  // В карточке несколько снимков («вид 1», «вид 2», …); берём самый крупный вариант каждого.
  const photos: string[] = [];
  const photoKeys = new Set<string>();
  card.find('img').each((_, el) => {
    const node = $(el);
    const src = pickLargestFromSrcset(node.attr('srcset')) ?? node.attr('src');
    if (!src) return;
    const absolute = absoluteUrl(src, BASE);
    const key = absolute.replace(/\/\d+x\d+$/, '');
    if (photoKeys.has(key)) return;
    photoKeys.add(key);
    photos.push(absolute);
  });

  return {
    source: 'autoru',
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation,
    year,
    price,
    mileage,
    engineType: specs.engineType,
    engineVolume: specs.engineVolume,
    enginePower: specs.enginePower,
    transmission: specs.transmission,
    drive: specs.drive,
    bodyType: specs.bodyType,
    color,
    region: regionFromCity(city) ?? null,
    city: city || null,
    sellerType: sellerTypeOf(sellerName, address),
    sellerName: sellerName || null,
    description: null,
    photos: photos.slice(0, 10),
    vin: null,
    owners: null,
    // Дата размещения — только с площадки. В карточке списка она бывает в подписи
    // («сегодня», «3 декабря»); если её нет, поле остаётся null — наше время не подставляем.
    publishedAt: cardPublishedAt(card),
  };
}

/** Разбирает страницу списка объявлений Авто.ру. */
export function parseAutoRuSearch(html: string): ParsedListing[] {
  const $ = loadHtml(html);
  const out: ParsedListing[] = [];
  const seen = new Set<string>();
  const push = (items: (ParsedListing | null)[]) => {
    for (const item of items) {
      if (!item || seen.has(item.sourceId)) continue;
      seen.add(item.sourceId);
      out.push(item);
    }
  };

  // 1. Карточки в текущей вёрстке (2026).
  const prices = jsonLdPrices($);
  const cards: (ParsedListing | null)[] = [];
  $('[data-seo="listing-item"]').each((_, el) => {
    cards.push(fromDomCard($, $(el) as Card, prices));
  });
  push(cards);

  // 2. JSON-LD и встроенное состояние страницы — для старой вёрстки.
  push(listingsFromJsonLd(extractJsonLd($), 'autoru', BASE));

  const nextData = $('script#__NEXT_DATA__').first().html();
  if (nextData) {
    try {
      const state = JSON.parse(nextData);
      push(findObjects(state, looksLikeOffer).map(fromOffer));
    } catch {
      // Игнорируем некорректный JSON.
    }
  }

  $('script').each((_, el) => {
    const content = $(el).contents().text();
    if (!content || content.length < 200) return;
    const state = extractWindowJson(content, ['window.__INITIAL_STATE__', 'window.__initialState__', 'window.__data__']);
    if (!state) return;
    push(findObjects(state, looksLikeOffer).map(fromOffer));
  });

  return out;
}

function requestDelay(cfg: SourceConfig): number | undefined {
  const value = Number(cfg.requestDelayMs);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Каталог марок Авто.ру: страница «все марки» без привязки к городу.
 * Каталог открыт и без российского адреса, но антибот на нём тоже встречается, поэтому
 * страницу загружает браузер (в нём же нажимается капча, если она появилась).
 */
export const CATALOG_URL = `${BASE}/catalog/cars/`;

/** Ссылка на марку в каталоге: `/catalog/cars/bmw/`. */
const MAKE_LINK = /\/catalog\/cars\/([a-z0-9_-]+)\//i;

/** Страница со списком городов (регионов) Авто.ру. */
export const REGIONS_URL = `${BASE}/geo/`;

/** Ссылка на город: `https://auto.ru/moskva/cars/…`. */
const REGION_LINK = /auto\.ru\/([a-z0-9_-]+)\/cars\//i;

/** Загружает страницу браузером и возвращает HTML (с ожиданием нужного селектора). */
async function loadPage(url: string, waitFor: string): Promise<string> {
  const { browserFetch } = await import('./browser');
  const res = await browserFetch(url, { timeoutMs: 60_000, waitFor, waitTimeoutMs: 25_000 });
  return res.text;
}

/**
 * Снимает у площадки каталог марок и сохраняет его в базу.
 * Возвращает число марок. Если каталог не разобрался — падает с понятной ошибкой,
 * а вызывающая сторона решает, брать ли сохранённый справочник или встроенный список.
 */
export async function refreshMakeCatalog(): Promise<number> {
  const html = await loadPage(CATALOG_URL, 'a[href*="/catalog/cars/"]');
  const entries = parseMakeCatalog(html, MAKE_LINK);
  if (entries.length === 0) throw new Error('В каталоге авто.ру не нашлось марок');
  return saveCatalog('autoru', 'make', entries);
}

/**
 * Снимает у площадки список городов (у Авто.ру один адрес — `/<город>/cars/<марка>/used/`).
 * Без него обход идёт по всей России (`rossiya`), то есть по одной странице на марку.
 */
export async function refreshRegionCatalog(): Promise<number> {
  const html = await loadPage(REGIONS_URL, 'a[href*="/cars/"]');
  const entries = parseRegionCatalog(html, REGION_LINK);
  if (entries.length === 0) throw new Error('В справочнике городов авто.ру не нашлось городов');
  // Неполный разбор не должен затирать рабочий справочник (сохранение — полная замена).
  const saved = loadRegionCatalog('autoru').length;
  if (entries.length < MIN_CATALOG_ENTRIES && saved > entries.length) {
    throw new Error(`страница отдала ${entries.length} городов — справочник не перезаписан`);
  }
  return saveCatalog('autoru', 'region', entries);
}

/** Сколько часов справочник считается свежим, прежде чем снимать его заново. */
export const CATALOG_TTL_HOURS = 24;

/** Пора ли пересобрать справочник площадки. */
export function catalogStale(source: string, ttlHours = CATALOG_TTL_HOURS): boolean {
  const at = catalogFetchedAt(source, 'make');
  if (!at) return true;
  return Date.now() - new Date(at).getTime() > ttlHours * 3_600_000;
}

/**
 * Снимает справочники площадки перед обходом. Каталог марок нужен для «все марки»,
 * города — чтобы ходить по городам площадки, а не по встроенному списку.
 * Ошибки не прерывают сбор: работаем по сохранённому справочнику, а если его нет —
 * по встроенному списку (об этом пишется строка в журнал источника).
 */
async function prepareCatalogs(ctx: ParseContext): Promise<void> {
  const cfg: SourceConfig = ctx.config;
  const wantsCatalog = shouldUseCatalog(cfg);
  const wantsCities = !Array.isArray(cfg.cities) || (cfg.cities as string[]).length === 0
    || (cfg.cities as string[]).includes('all');

  if (wantsCatalog) {
    const saved = loadMakeCatalog('autoru').length;
    if (saved === 0 || catalogStale('autoru')) {
      try {
        const count = await refreshMakeCatalog();
        ctx.log(`Каталог марок Авто.ру: ${count}`);
      } catch (err) {
        ctx.log(
          saved > 0
            ? `Каталог марок Авто.ру не обновлён (${errorMessage(err)}), используем сохранённый: ${saved}`
            : `Каталог марок Авто.ру недоступен (${errorMessage(err)}), временно работаем по встроенному списку`,
        );
      }
    } else {
      ctx.log(`Каталог марок Авто.ру из базы: ${saved}`);
    }
  }

  if (wantsCities) {
    const saved = loadRegionCatalog('autoru').length;
    // Как и у Авито: пересобираем не только пустой справочник, но и устаревший (раз в сутки).
    if (saved === 0 || catalogStale('autoru', 24 * 7)) {
      try {
        const count = await refreshRegionCatalog();
        ctx.log(`Справочник городов Авто.ру: ${count}`);
      } catch (err) {
        ctx.log(
          saved > 0
            ? `Справочник городов Авто.ру не обновлён (${errorMessage(err)}), используем сохранённый: ${saved}`
            : `Справочник городов Авто.ру недоступен (${errorMessage(err)}), идём по встроенному списку городов: ${AUTORU_FALLBACK_CITIES.length}`,
        );
      }
    } else {
      ctx.log(`Справочник городов Авто.ру из базы: ${saved}`);
    }
  }
}

export const autoruAdapter: SourceAdapter = {
  id: 'autoru',
  name: 'Авто.ру',
  siteUrl: BASE,
  note: 'Авто.ру закрыт SmartCaptcha для автоматизированных запросов. Собственный парсер разбирает вёрстку списков, страница открывается в браузере (Chromium) через российский прокси.',
  defaultConfig: {
    // Включается, когда есть рабочий российский прокси (HTTPS_PROXY_LIST или VPN-выходы).
    enabled: false,
    intervalMinutes: 1440,
    fetchDetails: false,
    maxDetailsPerRun: 0,
    staleHours: 72,
    region: 'rossiya',
    pages: 1,
    brands: DEFAULT_BRANDS,
    cities: AUTORU_CITIES,
    maxBrandsPerRun: 1,
    maxItemsPerRun: 50,
  },

  availability,

  async probe(cfg, log): Promise<ProbeResult> {
    const url = buildSearchUrls(cfg, false)[0];
    if (!url) return { ok: false, status: 'error', message: 'Не заданы марки или города' };
    try {
      log?.('Проверяю браузер (Chromium)…');
      await requireBrowser();
      log?.('Браузер есть. Открываю список объявлений (Авто.ру может показать SmartCaptcha — ждём до 45 с)…');
      const { text } = await fetchText(url, { delayMs: requestDelay(cfg), log, viaProxy: cfg.viaProxy === true });
      const items = parseAutoRuSearch(text);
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
    // Сначала справочники площадки, потом запросы объявлений: обход идёт только по тем маркам
    // и городам, которые площадка сама показывает в каталоге.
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
        const items = parseAutoRuSearch(text);
        pages++;
        for (const item of items) {
          if (seen.has(item.sourceId)) continue;
          seen.add(item.sourceId);
          listings.push(item);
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
        errors.push(`${url}: ${errorMessage(err)}`);
      }
    }

    return { listings, pages, errors };
  },

  async fetchDetails(ctx: DetailContext): Promise<Partial<ParsedListing> | null> {
    try {
      // Страницы объявлений открываются тем же браузером, что и список (капча уже пройдена).
      const { text } = await fetchText(ctx.url, { signal: ctx.signal, delayMs: requestDelay(ctx.config), log: ctx.log, viaProxy: ctx.config.viaProxy === true });
      return parseAutoRuDetail(text) as Partial<ParsedListing> | null;
    } catch (err) {
      if (err instanceof SourceBlockedError) {
        // Одна заблокированная карточка не должна останавливать весь сбор: работаем с тем, что есть в списке.
        throw new DetailsUnavailableError(err.message);
      }
      throw err;
    }
  },
};
