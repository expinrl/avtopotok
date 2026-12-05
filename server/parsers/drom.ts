import type { CheerioAPI } from 'cheerio';
import { config } from '../config';
import type { CheckStatus } from '../../shared/types';
import type { DetailContext, ParseContext, ParsedListing, ProbeResult, RawVinReportItem, SourceAdapter, SourceConfig } from './types';
import {
  fetchText,
  HttpStatusError,
  RateLimitWaitError,
  RobotsDisallowedError,
  SourceBlockedError,
  describePacing,
  errorMessage,
  type RateLimitOptions,
} from './http';
import { getKnownListingUrls } from '../db/repo';
import { MIN_CATALOG_ENTRIES, SERVICE_SLUGS, catalogFetchedAt, loadMakeCatalog, loadRegionCatalog, parseCityIndex, parseMakeCatalog, parseRegionCatalog, saveCatalog } from './catalog';
import { dromMakeSlug, DEFAULT_BRANDS } from './brands';
import { cleanText, extractJsonLd, loadHtml, pickLargestFromSrcset, textWithBreaks } from './html';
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
  parseLocation,
  parseMileage,
  parsePrice,
  parseRelativeDate,
  slugToModel,
  splitBrandModel,
} from './normalize';

const BASE = 'https://auto.drom.ru';


interface LdCar {
  url: string;
  price: number | null;
  year: number | null;
  mileage: number | null;
  brand: string | null;
  model: string | null;
  image: string | null;
  vin: string | null;
}

function collectLdCars($: CheerioAPI): Map<string, LdCar> {
  const map = new Map<string, LdCar>();
  const upsert = (url: string, patch: Partial<LdCar>) => {
    const prev = map.get(url) ?? {
      url, price: null, year: null, mileage: null, brand: null, model: null, image: null, vin: null,
    };
    map.set(url, { ...prev, ...patch });
  };

  for (const node of extractJsonLd($)) {
    if (!node || typeof node !== 'object') continue;

    // Отдельные объекты Car.
    if (node['@type'] === 'Car' && node.offers?.url) {
      upsert(String(node.offers.url), {
        price: Number(node.offers.price) || null,
        year: Number(node.vehicleModelDate) || null,
        mileage: Number(node.mileageFromOdometer?.value ?? node.mileageFromOdometer) || null,
        brand: typeof node.brand === 'string' ? node.brand : node.brand?.name ?? null,
        model: typeof node.model === 'string' ? node.model : node.model?.name ?? null,
        image: typeof node.image === 'string' ? node.image : node.image?.url ?? null,
        vin: node.vehicleIdentificationNumber ?? null,
      });
    }

    // Агрегированные предложения (Product → AggregateOffer → offers[]).
    const offers = Array.isArray(node.offers?.offers) ? node.offers.offers : [];
    for (const offer of offers) {
      if (offer?.url && offer.price) upsert(String(offer.url), { price: Number(offer.price) || null });
    }
  }
  return map;
}

/** Приводит URL изображения Дрома к размеру 600px. */
export function normalizeDromPhoto(url: string): string {
  return url.replace(/\/gen\d+[a-z]*\d*\.(jpg|jpeg|png|webp)$/i, '/gen600.$1');
}

function brandModelFromUrl(url: string): { brand: string; model: string } | null {
  const m = /\/([^/]+)\/([^/]+)\/\d+\.html/.exec(url);
  if (!m) return null;
  return { brand: normalizeBrand(m[1]), model: normalizeModel(slugToModel(m[2])) };
}

function parseDescriptionItems(items: string[]): Partial<ParsedListing> {
  const out: Partial<ParsedListing> = {};
  for (const raw of items) {
    const item = cleanText(raw).replace(/,$/, '');
    if (!item) continue;

    if (out.engineVolume == null || out.enginePower == null) {
      const engine = parseEngine(item);
      if (engine.volume != null) out.engineVolume = engine.volume;
      if (engine.power != null) out.enginePower = engine.power;
    }
    if (out.engineType == null) {
      const fuel = normalizeFuel(item);
      if (fuel && item.length < 20) out.engineType = fuel;
    }
    if (out.transmission == null) {
      const tr = normalizeTransmission(item);
      if (tr && item.length < 20) out.transmission = tr;
    }
    if (out.drive == null) {
      const drive = normalizeDrive(item);
      if (drive && item.length < 20) out.drive = drive;
    }
    if (out.color == null) {
      const color = normalizeColor(item);
      if (color && item.length < 25) out.color = color;
    }
    if (out.mileage == null && /км|km/i.test(item)) {
      const mileage = parseMileage(item);
      if (mileage != null) out.mileage = mileage;
    }
    if (out.bodyType == null) {
      const body = normalizeBodyType(item);
      if (body && item.length < 25) out.bodyType = body;
    }
  }
  return out;
}

/** Разбирает страницу списка объявлений Дрома. */
export function parseDromSearch(html: string, now: Date = new Date()): ParsedListing[] {
  const $ = loadHtml(html);
  const ldCars = collectLdCars($);
  const out: ParsedListing[] = [];
  const seen = new Set<string>();

  $('[data-ftid="bulls-list_bull"]').each((_, el) => {
    const card = $(el);
    const titleEl = card.find('[data-ftid="bull_title"]').first();
    const href = titleEl.attr('href');
    if (!href) return;

    const url = new URL(href, BASE).toString();
    const sourceId = /\/(\d+)\.html/.exec(url)?.[1];
    if (!sourceId || seen.has(sourceId)) return;
    seen.add(sourceId);

    const ld = ldCars.get(url);
    const titleText = cleanText(titleEl.text());
    const fromTitle = splitBrandModel(titleText);
    const fromUrl = brandModelFromUrl(url);

    const brand = normalizeBrand(ld?.brand ?? fromUrl?.brand ?? fromTitle.brand);
    const model = normalizeModel(ld?.model ?? fromUrl?.model ?? fromTitle.model);
    const year = ld?.year ?? fromTitle.year ?? parseIntStrict(titleText);
    if (!brand || !model || !year) return;

    const price = parsePrice(card.find('[data-ftid="bull_price"]').first().text()) ?? ld?.price ?? null;
    if (!price) return;

    const descItems = card
      .find('[data-ftid="bull_description-item"]')
      .map((__, node) => cleanText($(node).text()))
      .get();
    const desc = parseDescriptionItems(descItems);

    const locationText = cleanText(card.find('[data-ftid="bull_location"]').first().text());
    const { region, city } = parseLocation(locationText);
    const dateText = cleanText(card.find('[data-ftid="bull_date"]').first().text());
    const subtitle = cleanText(card.find('[data-ftid="bull_subtitle"]').first().text());

    const img = card.find('[data-ftid="bull_image"] img').first();
    const rawPhoto = pickLargestFromSrcset(img.attr('srcset')) ?? img.attr('src') ?? ld?.image ?? null;
    const photo = rawPhoto ? normalizeDromPhoto(rawPhoto) : null;

    out.push({
      source: 'drom',
      sourceId,
      url,
      title: `${brand} ${model}, ${year}`,
      brand,
      model,
      generation: subtitle || null,
      year,
      price,
      mileage: desc.mileage ?? ld?.mileage ?? null,
      engineType: desc.engineType ?? null,
      engineVolume: desc.engineVolume ?? null,
      enginePower: desc.enginePower ?? null,
      transmission: desc.transmission ?? null,
      drive: desc.drive ?? null,
      bodyType: desc.bodyType ?? null,
      color: desc.color ?? null,
      region,
      city,
      publishedAt: parseRelativeDate(dateText, now),
      photos: photo ? [photo] : [],
      vin: ld?.vin ?? null,
    });
  });

  return out;
}

function statusFromColor(color: string | undefined): CheckStatus {
  if (!color) return 'unknown';
  if (/green|success|ok/i.test(color)) return 'ok';
  if (/red|error|danger/i.test(color)) return 'bad';
  if (/yellow|orange|warning/i.test(color)) return 'warn';
  return 'unknown';
}

/** Разбирает страницу конкретного объявления Дрома. */
export function parseDromDetail(html: string): Partial<ParsedListing> {
  const $ = loadHtml(html);
  const out: Partial<ParsedListing> = {};

  const specs: Record<string, string> = {};
  $('tr[data-ftid^="specification-"]').each((_, tr) => {
    const key = cleanText($(tr).find('[data-ftid="property"]').text()).toLowerCase();
    const value = cleanText($(tr).find('[data-ftid="value"]').text());
    if (key) specs[key] = value;
  });

  if (specs['год выпуска']) out.year = parseIntStrict(specs['год выпуска']) ?? undefined;
  if (specs['двигатель']) {
    out.engineType = normalizeFuel(specs['двигатель']);
    out.engineVolume = parseEngine(specs['двигатель']).volume;
  }
  if (specs['мощность']) out.enginePower = parseEngine(specs['мощность']).power;
  if (specs['коробка передач']) out.transmission = normalizeTransmission(specs['коробка передач']);
  if (specs['привод']) out.drive = normalizeDrive(specs['привод']);
  if (specs['тип кузова']) out.bodyType = normalizeBodyType(specs['тип кузова']);
  if (specs['цвет']) out.color = normalizeColor(specs['цвет']);
  if (specs['пробег']) out.mileage = parseMileage(specs['пробег']);
  if (specs['владельцы']) out.owners = parseIntStrict(specs['владельцы']);
  if (specs['поколение']) out.generation = specs['поколение'];

  const descEl = $('[data-ftid="bulletin-description"] [data-ftid="info-full"]').first();
  const descFallback = $('[data-ftid="bulletin-description"] [data-ftid="info-short"]').first();
  const description = textWithBreaks($, descEl.length ? descEl : descFallback)
    .replace(/^Дополнительно:\s*/i, '')
    .trim();
  if (description) out.description = description;

  const cityText = cleanText($('[data-ftid="city"] [data-ftid="value"]').first().text());
  if (cityText) {
    const loc = parseLocation(cityText);
    out.city = loc.city;
    out.region = loc.region;
  }

  const dealerCard = $('[data-ftid="bulletin-card_dealer"]');
  const sellerName = cleanText($('[data-ftid="bulletin-card_title"]').first().text());
  out.sellerType = dealerCard.length > 0 ? 'dealer' : 'private';
  out.sellerName = sellerName || null;

  const photos = new Set<string>();
  $('[data-ftid="bull-page_bull-gallery_thumbnails"] a[href]').each((_, a) => {
    const href = $(a).attr('href');
    if (href && /\.(jpe?g|png|webp)$/i.test(href)) photos.add(normalizeDromPhoto(href));
  });
  if (photos.size === 0) {
    for (const node of extractJsonLd($)) {
      const image = typeof node?.image === 'string' ? node.image : node?.image?.url;
      if (image) photos.add(normalizeDromPhoto(image));
    }
  }
  if (photos.size > 0) out.photos = [...photos];

  // Предпросмотр отчёта по VIN, который Дром показывает бесплатно.
  const reportItems: RawVinReportItem[] = [];
  const report = $('[data-ga-stats-name="gibdd_report"]').first();
  report.find('button').each((_, button) => {
    const text = cleanText($(button).text());
    if (!text) return;
    const color = $(button).prev('svg').attr('color') ?? $(button).find('svg').attr('color');
    reportItems.push({ text, status: statusFromColor(color) });
  });
  if (reportItems.length > 0) out.vinReport = reportItems;

  let vin: string | null = null;
  for (const node of extractJsonLd($)) {
    if (node?.vehicleIdentificationNumber) vin = String(node.vehicleIdentificationNumber);
  }
  if (!vin) {
    const reportText = cleanText(report.text());
    vin = /([A-ZА-Я0-9]{3}\*{4,}[A-ZА-Я0-9]{2,})/.exec(reportText)?.[1] ?? null;
  }
  if (vin) out.vin = vin;

  const price = parsePrice($('[data-ftid="bulletin-price"]').first().text());
  if (price) out.price = price;

  // Удаляем undefined-значения, чтобы не затирать данные из списка.
  for (const key of Object.keys(out) as (keyof ParsedListing)[]) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

/** Курсор ротации марок: за один запуск обрабатывается ограниченное число марок. */
/** Курсор ротации марок; при первом использовании берётся из конфигурации источника. */
let brandCursor: number | null = null;
/** Курсор ротации страниц моделей. */
let modelCursor: number | null = null;

const MAX_RATE_LIMIT_RETRIES = 3;

function requestDelay(cfg: SourceConfig): number {
  const value = Number(cfg.requestDelayMs);
  return Number.isFinite(value) && value > 0 ? value : config.requestDelayMs;
}

/**
 * Ограничение частоты запросов. Дром (QRATOR) отвечает 429, если за 10 минут приходит
 * больше ~40 запросов, и держит блокировку около 20 минут. Поэтому запросы равномерно
 * распределяются по окну, а после 429 выдерживается пауза.
 */
function rateLimit(cfg: SourceConfig): RateLimitOptions {
  const maxPerWindow = Number(cfg.maxRequestsPerWindow ?? 0);
  const minutes = Number(cfg.rateWindowMinutes ?? 10);
  const cooldown = Number(cfg.cooldownMinutes ?? 20);
  return {
    maxPerWindow: Number.isFinite(maxPerWindow) && maxPerWindow > 0 ? maxPerWindow : 0,
    windowMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60_000,
    cooldownMs: (Number.isFinite(cooldown) && cooldown > 0 ? cooldown : 20) * 60_000,
    adaptive: true,
    viaProxy: cfg.viaProxy === true,
  };
}

// ---------------------------------------------------------------------------
// Справочники Дрома: марки и города со страниц самой площадки
// ---------------------------------------------------------------------------

/** Каталог марок Дрома. */
/**
 * Каталог марок Дрома — страница технического каталога `www.drom.ru/catalog/`, а не список
 * объявлений. Раньше здесь был адрес `auto.drom.ru/all/`: это выдача «все объявления», и всё,
 * что в ней есть — города из меню, фильтры и разделы — попадало в справочник марок.
 * Так в журнале появлялись «марки» ufa, chita, omsk, sochi, suv, gbo.
 */
export const CATALOG_URL = 'https://www.drom.ru/catalog/';

/** Ссылка на марку в каталоге: `https://www.drom.ru/catalog/toyota/`, `/catalog/mercedes-benz/`. */
const MAKE_LINK = /^https?:\/\/(?:www\.)?drom\.ru\/catalog\/([a-z0-9_-]+)\/?(?:[?#]|$)/i;

/**
 * Полный список марок есть только на карте сайта: в каталоге `www.drom.ru/catalog/` показаны
 * двадцать популярных и ссылка «Показать все». Карта сайта отдаёт все марки одним списком,
 * поэтому марки снимаются с обеих страниц и объединяются.
 */
export const CATALOG_SITEMAP_URL = 'https://www.drom.ru/sitemap/';

/** Ссылка на марку на карте сайта: `https://auto.drom.ru/toyota/`. */
const SITEMAP_MAKE_LINK = /^https?:\/\/(?:www\.)?auto\.drom\.ru\/([a-z0-9_-]+)\/?(?:[?#]|$)/i;

/** Список регионов Дрома. */
export const REGIONS_URL = `${BASE}/cities/`;

/**
 * Ссылка на регион: `/moscow/`, `/spb/`, `/region22/`. Список городов Дрома — это области
 * (`region22` — Алтайский край), а не отдельные населённые пункты: `/barnaul/` в нём не
 * встречается, зато встречается в каждом объявлении. Поэтому города ищутся только в «гео».
 */
const REGION_LINK = /^https?:\/\/(?:www\.)?auto\.drom\.ru\/((?:region\d+)|[a-z0-9_-]+)\/?(?:[?#]|$)/i;

/** Сколько часов справочник Дрома считается свежим. */
export const CATALOG_TTL_HOURS = 24;

/** Служебные фильтры выдачи: ссылки вида `?f=...` и `/suv/`, `/gbo/` — не марки и не города. */
const FILTER_SLUGS = new Set([
  'suv', 'gbo', 'elektro', 'gibrid', 'dizel', 'benzin', 'avtomat', 'variator', 'robot', 'mehanika',
  'polnyj', 'perednij', 'zadnij', 's-probegom', 'novye', 'bez-probega', 's-foto', 'neprodannye',
]);

/** Служебные пути каталога: не марки (города, новости, справочники и т. п.). */
const NOT_A_MAKE = new Set([
  'all', 'geo', 'super', 'info', 'news', 'sale', 'used', 'new', 'auto', 'cars', 'sitemap',
  'brands', 'catalog', 'photo', 'review', 'otzyv', 'china', 'moto', 'truck', 'bus', 'parts',
  // Разделы и страны, ссылки на которые есть в каталоге, но марками они не являются.
  // Городов здесь быть не должно: Москва и Петербург — настоящие адреса обхода (`/moscow/`,
  // `/spb/`), и, попав в этот список, они вычёркивались ещё и из справочника городов.
  'rossiya', 'japan', 'korea', 'germany', 'usa',
  'credit', 'insurance', 'strahovka', 'kasko', 'osago', 'vin', 'proverka', 'check',
  'dealers', 'salon', 'salons', 'magazine', 'zhurnal', 'forum', 'reviews', 'video', 'markets',
]);

/**
 * Разбирает каталог Дрома. Марки — ссылки вида `/toyota/` в каталоге, города — ссылки
 * вида `/moscow/` в «гео». У Дрома обе ссылки выглядят одинаково (`/слово/`), поэтому
 * город, попавший в каталог марок, отделяется по уже собранному справочнику городов.
 * Служебные пути отсекаются списком NOT_A_MAKE.
 */
export function parseDromCatalog(
  html: string,
  kind: 'make' | 'region',
  // Справочники можно передать снаружи (тесты): иначе функция читает базу.
  deps: { makes?: Set<string>; cities?: Set<string> } = {},
) {
  const makes = deps.makes ?? new Set(loadMakeCatalog('drom').map((m) => m.slug));
  if (kind === 'region') {
    // Первый путь — список регионов (`/cities/`): у каждой ссылки русское название,
    // а не только slug. Второй — запасной, если разметка поменялась.
    const indexed = parseCityIndex(html, REGION_LINK);
    const regions = indexed.length > 0 ? indexed : parseRegionCatalog(html, REGION_LINK);
    // У Дрома и марки, и города — ссылки вида `/слово/`. Если марка попала в города,
    // план обхода получается `/audi/kia/` и площадка отвечает 404 — так и было.
    return regions.filter((e) => isDromRegion(e, makes));
  }
  // В каталоге `www.drom.ru/catalog/` ссылка на марку — `/catalog/<марка>/`; служебные
  // (`/catalog/chinese/`, `/catalog/lcv/`) отсекаются списком.
  const cities = deps.cities ?? new Set(loadRegionCatalog('drom').map((r) => r.slug));
  return parseMakeCatalog(html, MAKE_LINK).filter(
    (e) => !NOT_A_MAKE.has(e.slug) && !SERVICE_SLUGS.has(e.slug) && !cities.has(e.slug),
  );
}

/**
 * Марка, попавшая в справочник городов, — это `/moscow/kia/`: площадка такого адреса не знает.
 * Проверка по названию: город у Дрома подписан кириллицей («Алтайский край»), марка — латиницей.
 * Раньше здесь не было проверки для записей, у которых название = slug (`ufa`, `chita`).
 */
const CITY_NAME = /[а-яё]/i;

/** Настоящий город/регион Дрома, а не марка, фильтр или раздел. */
function isDromRegion(entry: { slug: string; name: string }, makes: Set<string>): boolean {
  if (!entry.slug || NOT_A_MAKE.has(entry.slug) || makes.has(entry.slug)) return false;
  // `region22` — область России. Номера 5xx — Казахстан, 7xx — Беларусь: в списке регионов
  // Дрома они есть, но собирать их объявления в российский обход незачем.
  const region = /^region(\d+)$/.exec(entry.slug);
  if (region) return Number(region[1]) <= 200;
  if (!CITY_NAME.test(entry.name)) return false;
  // Фильтры выдачи живут отдельными ссылками и кириллицей не подписаны, но на всякий случай.
  if (FILTER_SLUGS.has(entry.slug)) return false;
  return true;
}

async function loadDromPage(url: string): Promise<string> {
  const { text } = await fetchText(url, { skipRobots: false });
  return text;
}

/** Снимает каталог марок Дрома и сохраняет его в базу. */
export async function refreshMakeCatalog(): Promise<number> {
  const catalog = await loadDromPage(CATALOG_URL);
  const entries = parseDromCatalog(catalog, 'make') as { slug: string; name: string; modelsCount: number | null }[];
  // Полный список марок — на карте сайта; каталог даёт только популярные. Если карта сайта
  // не открылась, работаем с тем, что есть: это лучше, чем ничего.
  const bySlug = new Map(entries.map((entry) => [entry.slug, entry]));
  try {
    const sitemap = await loadDromPage(CATALOG_SITEMAP_URL);
    const cities = new Set(loadRegionCatalog('drom').map((r) => r.slug));
    for (const make of parseMakeCatalog(sitemap, SITEMAP_MAKE_LINK)) {
      if (NOT_A_MAKE.has(make.slug) || SERVICE_SLUGS.has(make.slug) || cities.has(make.slug)) continue;
      if (!bySlug.has(make.slug)) bySlug.set(make.slug, { ...make, modelsCount: null });
    }
  } catch {
    // карта сайта недоступна — остаются марки из каталога
  }
  const merged = [...bySlug.values()];
  if (merged.length === 0) throw new Error('В каталоге Дрома не нашлось марок');
  return saveCatalog('drom', 'make', merged);
}

/** Снимает список городов Дрома. */
export async function refreshRegionCatalog(): Promise<number> {
  const html = await loadDromPage(REGIONS_URL);
  const entries = parseDromCatalog(html, 'region') as { slug: string; name: string }[];
  if (entries.length === 0) throw new Error('В справочнике городов Дрома не нашлось городов');
  // Частично разобранная страница не должна затирать рабочий справочник: сохранение —
  // это полная замена, и один неудачный разбор оставлял в базе 43 записи вместо 85.
  if (entries.length < MIN_CATALOG_ENTRIES) {
    throw new Error(`Страница городов Дрома отдала ${entries.length} записей — справочник не перезаписан`);
  }
  return saveCatalog('drom', 'region', entries);
}

/** Пора ли пересобрать каталог марок Дрома. */
export function catalogStale(ttlHours = CATALOG_TTL_HOURS): boolean {
  const at = catalogFetchedAt('drom', 'make');
  if (!at) return true;
  return Date.now() - new Date(at).getTime() > ttlHours * 3_600_000;
}

/** Пора ли пересобрать справочник городов Дрома (тот же срок, что и у марок). */
export function regionCatalogStale(ttlHours = CATALOG_TTL_HOURS): boolean {
  const at = catalogFetchedAt('drom', 'region');
  if (!at) return true;
  return Date.now() - new Date(at).getTime() > ttlHours * 3_600_000;
}

/**
 * Выбирает марки для запуска. Чтобы не перегружать площадку, за один запуск берётся
 * не больше maxBrandsPerRun марок; при следующих запусках список продолжается по кругу.
 */
function selectBrands(cfg: SourceConfig, advance: boolean): string[] {
  const configured = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).trim().toLowerCase()) : [];
  // `brands: ['all']` — обход всего каталога марок, снятого со страниц Дрома.
  const wholeCatalog = configured.includes('all') || configured.filter((b) => b && b !== 'all').length === 0;
  const catalog = wholeCatalog ? loadMakeCatalog('drom').map((m) => m.slug) : [];
  // Справочник площадки важнее сохранённого списка настроек: список марок мог остаться
  // от прежней версии (там были и города), а справочник — это то, что площадка отдаёт сейчас.
  const all =
    catalog.length > 0
      ? catalog
      : configured.filter((b) => b && b !== 'all').length > 0
        ? configured.filter((b) => b && b !== 'all')
        : DEFAULT_BRANDS;
  const limit = Number(cfg.maxBrandsPerRun ?? 0);
  // Курсор хранится в конфигурации источника, поэтому ротация переживает перезапуск сервера.
  const saved = Number(cfg.brandCursor ?? 0);
  if (brandCursor == null) brandCursor = Number.isFinite(saved) && saved > 0 ? Math.floor(saved) : 0;
  if (!Number.isFinite(limit) || limit <= 0 || limit >= all.length) {
    if (advance) {
      brandCursor = 0;
      cfg.brandCursor = 0;
    }
    return all;
  }
  const start = brandCursor % all.length;
  const selected = Array.from({ length: limit }, (_, i) => all[(start + i) % all.length]);
  if (advance) {
    brandCursor = (start + limit) % all.length;
    cfg.brandCursor = brandCursor;
  }
  return selected;
}

/** Slug'и моделей и число уже собранных объявлений: /moscow/kia/sportage/123.html → { brand: 'kia', model: 'sportage', count }. */
export function modelCountsFromUrls(urls: string[]): { brand: string; model: string; count: number }[] {
  const counts = new Map<string, { brand: string; model: string; count: number }>();
  for (const url of urls) {
    // URL бывает с регионом и без: /moscow/kia/sportage/123.html и /kia/sportage/123.html.
    const m = /^https?:\/\/auto\.drom\.ru\/(?:[a-z0-9_-]+\/)?([a-z0-9_-]+)\/([a-z0-9_-]+)\/\d+\.html/i.exec(url);
    if (!m) continue;
    const brand = m[1].toLowerCase();
    const model = m[2].toLowerCase();
    if (model === 'all') continue;
    const key = `${brand}/${model}`;
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { brand, model, count: 1 });
  }
  return [...counts.values()];
}

/** Модели, отсортированные по числу уже собранных объявлений (сначала популярные). */
export function modelSlugsFromUrls(urls: string[]): [string, string][] {
  return modelCountsFromUrls(urls)
    .sort((a, b) => b.count - a.count || `${a.brand}/${a.model}`.localeCompare(`${b.brand}/${b.model}`))
    .map(({ brand, model }) => [brand, model]);
}

/**
 * С какой страницы модели продолжать сбор. Страница марки содержит 20 самых свежих
 * объявлений модели, поэтому если в базе уже есть count объявлений, начинать с первой
 * страницы бессмысленно — она почти целиком повторит уже собранное.
 */
export function modelStartPage(count: number): number {
  return Math.floor(Math.max(count, 0) / 20) + 1;
}

function knownModels(): { brand: string; model: string; count: number }[] {
  try {
    return modelCountsFromUrls(getKnownListingUrls('drom', 50_000)).sort(
      (a, b) => b.count - a.count || `${a.brand}/${a.model}`.localeCompare(`${b.brand}/${b.model}`),
    );
  } catch {
    return [];
  }
}

/**
 * Страницы моделей дают более глубокую выборку, чем страницы марок (на странице марки
 * не больше 10 страниц). Список моделей берётся из уже собранных объявлений и постепенно
 * расширяется; за запуск обрабатывается не больше modelsPerRun моделей.
 */
function selectModels(cfg: SourceConfig, advance: boolean): { brand: string; model: string; startPage: number }[] {
  const limit = Number(cfg.modelsPerRun ?? 0);
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const configured = Array.isArray(cfg.models) ? (cfg.models as unknown[]).map(String) : [];
  const all: { brand: string; model: string; startPage: number }[] = [];
  if (configured.length > 0) {
    for (const item of configured) {
      // «марка/модель» или «марка/модель/страница» (с какой страницы начать).
      const [brand, model, page] = item.split('/').map((part) => part.trim().toLowerCase());
      if (!brand || !model) continue;
      const startPage = Math.min(Math.max(Number(page) || 1, 1), 10);
      all.push({ brand, model, startPage });
    }
  } else {
    for (const { brand, model, count } of knownModels()) {
      const startPage = modelStartPage(count);
      if (startPage <= 10) all.push({ brand, model, startPage }); // страницы дальше 10 запрещены robots.txt
    }
  }
  if (all.length === 0) return [];
  const saved = Number(cfg.modelCursor ?? 0);
  if (modelCursor == null) modelCursor = Number.isFinite(saved) && saved > 0 ? Math.floor(saved) : 0;
  const start = modelCursor % all.length;
  const count = Math.min(limit, all.length);
  const selected = Array.from({ length: count }, (_, i) => all[(start + i) % all.length]);
  if (advance) {
    modelCursor = (start + count) % all.length;
    cfg.modelCursor = modelCursor;
  }
  return selected;
}

/** Города для обхода: явный `region` в настройках → справочник городов Дрома → вся Россия. */
/** Город у Дрома подписан кириллицей, марка и разделы — латиницей (`rate_car`, `addbull`). */
export function regionList(cfg: SourceConfig): string[] {
  const configured = String(cfg.region ?? 'all').replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  if (configured && configured !== 'all' && configured !== 'rossiya') return [configured];
  const makes = new Set(loadMakeCatalog('drom').map((m) => m.slug));
  const catalog = loadRegionCatalog('drom')
    .filter((r) => isDromRegion(r, makes))
    .map((r) => r.slug);
  if (catalog.length > 0) return catalog;
  // Пустой список городов лучше мусорного: обходим всю страну, а не «город audi».
  return [''];
}

function paginate(region: string, path: string, from: number, count: number): string[] {
  const urls: string[] = [];
  const prefix = region ? `${region}/` : '';
  for (let page = from; page < from + count; page++) {
    // Дром использует пагинацию в пути: /moscow/kia/all/page2/ (параметр ?page= игнорируется).
    urls.push(page <= 1 ? `${BASE}/${prefix}${path}/` : `${BASE}/${prefix}${path}/all/page${page}/`);
  }
  return urls;
}

export /** Сколько времени адрес, отдавший 404, не запрашиваем снова. */
const NOT_FOUND_TTL_MS = 30 * 24 * 3_600_000;
/** Адреса, которые площадка уже не нашла: марка/модель могли исчезнуть из каталога. */
const notFound = new Map<string, number>();

function recentlyNotFound(key: string): boolean {
  const at = notFound.get(key);
  if (!at) return false;
  if (Date.now() - at > NOT_FOUND_TTL_MS) {
    notFound.delete(key);
    return false;
  }
  return true;
}

/**
 * Запоминает 404. Считать это сбоем нельзя: страницы нет, и повторять её бессмысленно.
 * Ключ — путь без страницы: `/audi/toyota/` (битая марка или модель), а не отдельная страница.
 */
export function rememberNotFound(url: string): string | null {
  try {
    const path = new URL(url).pathname.replace(/\/all\/page\d+\/?$/, '/');
    const key = path.replace(/^\/+|\/+$/g, '');
    if (!key) return null;
    notFound.set(key, Date.now());
    return key;
  } catch {
    return null;
  }
}

/**
 * Чистит сохранённый справочник городов: в него могли попасть марки (`audi`, `kia`) —
 * тогда план обхода строился как `/audi/kia/` и площадка отвечала 404.
 * Возвращает число оставшихся городов.
 */
export function cleanRegionCatalog(): number {
  const entries = loadRegionCatalog('drom');
  if (entries.length === 0) return 0;
  const makes = new Set(loadMakeCatalog('drom').map((m) => m.slug));
  // Город у Дрома — кириллическое название («Москва»), у марки — латиница. Плюс сверка со справочником марок.
  const keep = entries.filter((e) => isDromRegion(e, makes));
  if (keep.length === entries.length || keep.length === 0) return entries.length;
  saveCatalog('drom', 'region', keep.map((r) => ({ slug: r.slug, name: r.name })));
  return keep.length;
}

/**
 * Проверяет сохранённый справочник марок и выбрасывает то, что маркой не является:
 * города (`/moskva/`), страницы разделов и прочие пути, попавшие туда при разборе каталога.
 * Возвращает число оставшихся марок.
 */
export function cleanMakeCatalog(): number {
  const entries = loadMakeCatalog('drom');
  if (entries.length === 0) return 0;
  const cities = new Set(loadRegionCatalog('drom').map((r) => r.slug));
  // У марки Дрома в каталоге всегда известен счётчик моделей; у городов и разделов его нет.
  const keep = entries.filter((e) => !NOT_A_MAKE.has(e.slug) && !cities.has(e.slug) && (e.modelsCount ?? 0) > 0);
  if (keep.length === entries.length || keep.length === 0) return entries.length;
  saveCatalog('drom', 'make', keep.map((m) => ({ slug: m.slug, name: m.name, modelsCount: m.modelsCount })));
  return keep.length;
}

/**
 * Забывает справочники и запомненные 404 (для тестов и для случая «справочник пересобран»).
 * module: кэши живут в памяти процесса, поэтому тестам и повторной сборке нужен сброс.
 */
export function resetDromCaches(): void {
  notFound.clear();
  brandCursor = null;
  modelCursor = null;
}

/** Отбрасывает маски/модели, которые площадка уже не отдаёт. */
function dropNotFound(groups: string[][]): string[][] {
  return groups
    .map((group) => group.filter((url) => {
      try {
        const path = new URL(url).pathname.replace(/^\/+|\/+$/g, '').replace(/\/all\/page\d+$/, '');
        return !recentlyNotFound(path);
      } catch {
        return true;
      }
    }))
    .filter((group) => group.length > 0);
}

export function buildSearchUrlGroups(cfg: SourceConfig, advance = false): string[][] {
  const brands = selectBrands(cfg, advance);
  const pages = Math.min(Math.max(Number(cfg.pages ?? 2), 1), 10);
  // Города обходятся по кругу вместе с марками: за запуск берётся один город из справочника
  // площадки (курсор сохраняется в конфигурации), чтобы не раздувать число запросов.
  const regions = regionList(cfg);
  const regionIndex = regions.length > 1 ? Number(cfg.regionCursor ?? 0) % regions.length : 0;
  const region = regions[regionIndex] ?? '';
  if (regions.length > 1 && advance) cfg.regionCursor = (regionIndex + 1) % regions.length;

  const groups: string[][] = [];
  for (const brand of brands) {
    const slug = dromMakeSlug(String(brand));
    if (!slug) continue;
    groups.push(paginate(region, slug, 1, pages));
  }
  const modelPages = Math.min(Math.max(Number(cfg.modelPages ?? 1), 1), 10);
  for (const { brand, model, startPage } of selectModels(cfg, advance)) {
    const count = Math.max(0, Math.min(modelPages, 11 - startPage));
    if (count > 0) groups.push(paginate(region, `${brand}/${model}`, startPage, count));
  }
  return dropNotFound(groups);
}

function buildSearchUrls(cfg: SourceConfig): string[] {
  return buildSearchUrlGroups(cfg).flat();
}

/**
 * Снимает справочники Дрома перед обходом: марки со страницы каталога и города из «гео».
 * Запросов у Дрома мало (жёсткий лимит 429), поэтому каталог обновляется раз в сутки,
 * а при ошибке используется сохранённый, затем встроенный список.
 */
async function prepareCatalogs(ctx: ParseContext): Promise<void> {
  const cfg = ctx.config;
  // В сохранённом справочнике могли остаться города и разделы с прежних версий парсера:
  // из-за них обход запрашивал `/audi/toyota/` и получал 404. Чистим до построения плана.
  const before = loadMakeCatalog('drom').length;
  const after = cleanMakeCatalog();
  if (before > 0 && after < before) {
    ctx.log(`Справочник марок Дрома очищен: было ${before}, осталось ${after} (города и разделы убраны)`);
  }
  const citiesBefore = loadRegionCatalog('drom').length;
  const citiesAfter = cleanRegionCatalog();
  if (citiesBefore > 0 && citiesAfter < citiesBefore) {
    ctx.log(`Справочник городов Дрома очищен: было ${citiesBefore}, осталось ${citiesAfter} (марки и разделы убраны)`);
  }
  const configured = Array.isArray(cfg.brands) ? (cfg.brands as string[]).map((b) => String(b).trim().toLowerCase()) : [];
  const wholeCatalog = configured.includes('all') || configured.filter((b) => b && b !== 'all').length === 0;
  const region = String(cfg.region ?? 'all').toLowerCase();
  const wholeCountry = !region || region === 'all' || region === 'rossiya';

  if (wholeCatalog && catalogStale()) {
    const saved = loadMakeCatalog('drom').length;
    try {
      const count = await refreshMakeCatalog();
      ctx.log(`Каталог марок Дрома: ${count}`);
    } catch (err) {
      ctx.log(
        saved > 0
          ? `Каталог марок Дрома не обновлён (${errorMessage(err)}), используем сохранённый: ${saved}`
          : `Каталог марок Дрома недоступен (${errorMessage(err)}), временно работаем по встроенному списку`,
      );
    }
  }

  // Города пересобираем не только при пустом справочнике: он снимается раз в сутки, как и
  // марки. Иначе список городов, собранный один раз, оставался бы навсегда — а он меняется
  // (области переезжают, города добавляются), и обход ходил бы по устаревшим адресам.
  const citiesSaved = loadRegionCatalog('drom').length;
  if (wholeCountry && (citiesSaved === 0 || regionCatalogStale())) {
    try {
      const count = await refreshRegionCatalog();
      ctx.log(`Справочник городов Дрома: ${count}`);
    } catch (err) {
      ctx.log(
        citiesSaved > 0
          ? `Справочник городов Дрома не обновлён (${errorMessage(err)}), используем сохранённый: ${citiesSaved}`
          : `Справочник городов Дрома недоступен (${errorMessage(err)}), обходим без привязки к городу`,
      );
    }
  }
}

export const dromAdapter: SourceAdapter = {
  id: 'drom',
  name: 'Дром',
  siteUrl: BASE,
  note: 'Парсер работает со страницами списков (без параметров фильтрации, чтобы не нарушать robots.txt) и страницами объявлений. Дром ограничивает частоту запросов (429), поэтому запросы распределяются по окну времени.',
  defaultConfig: {
    enabled: true,
    // Площадка жёстко ограничивает частоту запросов (HTTP 429): не больше ~40 запросов
    // за 10 минут. За запуск берём несколько страниц марок и моделей и немного карточек —
    // остальное догоняем следующими запусками.
    intervalMinutes: 1,
    fetchDetails: true,
    // Детали — отдельные страницы; 60 за запуск лучше, чем 20, но лимит окна Дрома
    // (rateLimit) всё равно растянет их во времени, если площадка начнёт отвечать 429.
    maxDetailsPerRun: 60,
    maxBrandsPerRun: 1,
    modelsPerRun: 4,
    modelPages: 5,
    // После блокировки Дром пропускает с этого IP лишь несколько запросов, поэтому темп —
    // один запрос в три минуты (около 20 страниц в час) и часовая пауза после 429.
    requestDelayMs: 180000,
    maxRequestsPerWindow: 0,
    rateWindowMinutes: 10,
    cooldownMinutes: 60,
    staleHours: 72,
    brands: DEFAULT_BRANDS,
    pages: 10,
  },

  async probe(cfg, log): Promise<ProbeResult> {
    const urls = buildSearchUrls({ ...cfg, pages: 1 });
    const url = urls[0] ?? `${BASE}/toyota/`;
    try {
      const { text } = await fetchText(url, { delayMs: requestDelay(cfg), ...rateLimit(cfg), log });
      const items = parseDromSearch(text);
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
    await prepareCatalogs(ctx);
    const groups = buildSearchUrlGroups(ctx.config, true);
    const listings: ParsedListing[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();
    const limit = rateLimit(ctx.config);
    let pages = 0;
    let blocked: string | null = null;
    let rateLimited = 0;

    // План обхода виден до первого запроса: что именно будем запрашивать и сколько страниц.
    // Если здесь города или «марка/марка» — значит справочник площадки разобрался неверно.
    const words = (count: number, forms: [string, string, string]) => {
      const mod100 = count % 100;
      const mod10 = count % 10;
      if (mod100 >= 11 && mod100 <= 14) return forms[2];
      if (mod10 === 1) return forms[0];
      return mod10 >= 2 && mod10 <= 4 ? forms[1] : forms[2];
    };
    // Без справочника городов обход идёт по всей стране: так и пишем, чтобы адрес без города не пугал.
    const region = regionList(ctx.config);
    ctx.log(region.length === 1 && !region[0] ? 'Город не выбран (справочник не снят) — обход по всей России' : `Город обхода: ${region.join(', ')}`);
    const plan = groups.map((group) => {
      const path = new URL(group[0]).pathname.replace(/^\/+|\/+$/g, '');
      return group.length > 1 ? `${path} (${group.length} ${words(group.length, ['страница', 'страницы', 'страниц'])})` : path;
    });
    ctx.log(
      `План обхода: ${groups.length} ${words(groups.length, ['адрес', 'адреса', 'адресов'])} — ` +
        `${plan.slice(0, 8).join(', ')}${plan.length > 8 ? ` и ещё ${plan.length - 8}` : ''}`,
    );

    outer: for (const group of groups) {
      for (let i = 0; i < group.length; i++) {
        const url = group[i];
        if (ctx.signal.aborted) break outer;
        try {
          const { text } = await fetchText(url, { signal: ctx.signal, delayMs: requestDelay(ctx.config), ...limit, log: ctx.log });
          const items = parseDromSearch(text);
          pages++;
          let added = 0;
          for (const item of items) {
            if (seen.has(item.sourceId)) continue;
            seen.add(item.sourceId);
            listings.push(item);
            added++;
          }
          ctx.log(`${url}: ${items.length} объявлений (уникальных: ${added})`);
          // Ни одного объявления на первой странице марки/модели — такого адреса у площадки нет
          // (например, `/audi/toyota/` из битого справочника). Не запрашиваем его снова.
          if (items.length === 0 && i === 0) {
            const key = rememberNotFound(url);
            if (key) ctx.log(`${url}: объявлений нет — больше этот адрес не запрашиваю (${key})`);
          }
          if (items.length === 0) break; // Дальше страниц нет.
        } catch (err) {
          if (err instanceof RateLimitWaitError) {
            // Площадка на паузе: не ждём здесь, а переходим к следующей марке.
            ctx.log(`${url}: ${err.message}`);
            errors.push(`${url}: ${err.message}`);
            break;
          }
          if (err instanceof SourceBlockedError) {
            if (err.retryable && rateLimited < MAX_RATE_LIMIT_RETRIES) {
              // Лимит частоты: пережидаем паузу и повторяем тот же адрес.
              rateLimited++;
              ctx.log(`Лимит запросов (429) на ${url}: пауза, затем повтор (${describePacing('auto.drom.ru')})`);
              i--;
              continue;
            }
            // Сохраняем то, что успели получить, и помечаем запуск как заблокированный.
            blocked = err.message;
            ctx.log(`Доступ ограничен: ${err.message}. Остановлено на ${url}`);
            break outer;
          }
          if (err instanceof HttpStatusError && err.status === 404) {
            // Страницы нет — это не сбой площадки и не повод ждать. Запоминаем адрес,
            // чтобы следующие запуски не тратили на него запросы и время.
            const key = rememberNotFound(url);
            errors.push(`${url}: страница не найдена (404)${key ? `, больше не запрашиваю (${key})` : ''}`);
            continue;
          }
          errors.push(`${url}: ${errorMessage(err)}`);
          break;
        }
      }
    }

    return { listings, pages, errors, blocked };
  },

  async fetchDetails(ctx: DetailContext): Promise<Partial<ParsedListing> | null> {
    try {
      // Детали не долбят площадку пачкой: fetchText сам выдерживает межстраничный интервал
      // источника и лимит окна (rateLimit), поэтому здесь дополнительная пауза не нужна.
      const { text } = await fetchText(ctx.url, { signal: ctx.signal, delayMs: requestDelay(ctx.config), ...rateLimit(ctx.config), log: ctx.log });
      return parseDromDetail(text);
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 404) return null;
      throw err;
    }
  },
};
