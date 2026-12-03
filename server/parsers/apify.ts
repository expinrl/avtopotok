import { config } from '../config';
import type { ParseContext, ParseOutput, ParsedListing, ProbeResult, RawVinReportItem, SourceConfig } from './types';
import { cleanText } from './html';
import { toIsoDate, toNumber } from './schemaorg';
import { errorMessage } from './http';
import {
  normalizeBodyType,
  normalizeBrand,
  normalizeColor,
  normalizeDrive,
  normalizeFuel,
  normalizeModel,
  normalizeRegion,
  normalizeTransmission,
  regionFromCity,
} from './normalize';

/**
 * Сбор объявлений с Авито и Авто.ру через акторы Apify.
 *
 * Обе площадки закрыты для прямого автоматизированного доступа (Авито отвечает 429
 * на запросы с зарубежных и дата-центровых IP, Авто.ру — SmartCaptcha), поэтому
 * объявления собирает сторонний сервис, а сюда приходят уже готовые структурированные
 * записи. Нужен токен Apify (APIFY_TOKEN в .env).
 */

export class ApifyError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ApifyError';
  }
}

// ---------------------------------------------------------------------------
// HTTP-клиент Apify
// ---------------------------------------------------------------------------

interface ActorRun {
  id: string;
  status: string;
  statusMessage?: string | null;
  defaultDatasetId: string;
  usageTotalUsd?: number | null;
}

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  json(): Promise<any>;
  text(): Promise<string>;
}

export type FetchLike = (url: string, init?: any) => Promise<FetchLikeResponse>;

export interface RunActorOptions {
  actor: string;
  input: Record<string, unknown>;
  token?: string | null;
  signal?: AbortSignal;
  log?: (message: string) => void;
  maxWaitMs?: number;
  /** Пауза между опросами статуса (по умолчанию 3 с). */
  pollIntervalMs?: number;
  /** Подмена fetch для тестов. */
  fetchImpl?: FetchLike;
}

export interface ActorResult {
  items: any[];
  runId: string;
  datasetId: string;
  status: string;
  usageUsd: number | null;
}

// Статусы актора: READY, RUNNING, SUCCEEDED, FAILED, TIMING-OUT, TIMED-OUT, ABORTING, ABORTED.
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT', 'TIMED_OUT']);
const WAIT_SECONDS = 60;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Операция прервана'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Операция прервана'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function request(url: string, init: Record<string, unknown>, f: FetchLike, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(120_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await f(url, { ...init, signal: combined });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const detail = cleanText(body).slice(0, 300) || res.statusText || '';
    throw new ApifyError(`Apify API вернул HTTP ${res.status}${detail ? `: ${detail}` : ''}`, res.status);
  }
  return res;
}

/** Запускает актор, дожидается завершения и забирает записи из датасета. */
export async function runActor(opts: RunActorOptions): Promise<ActorResult> {
  const token = opts.token ?? config.apifyToken;
  if (!token) {
    throw new ApifyError('Не задан APIFY_TOKEN: добавьте токен Apify в .env и перезапустите сервер');
  }
  const f: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init) as unknown as Promise<FetchLikeResponse>);
  const base = config.apifyBaseUrl.replace(/\/+$/, '');
  const actor = opts.actor.replace('/', '~');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const log = opts.log ?? (() => {});
  const maxWaitMs = opts.maxWaitMs ?? 20 * 60_000;

  const started = await request(
    `${base}/v2/acts/${actor}/runs?waitForFinish=${WAIT_SECONDS}`,
    { method: 'POST', headers, body: JSON.stringify(opts.input) },
    f,
    opts.signal,
  );
  let run = ((await started.json()) as { data: ActorRun }).data;
  log(`Запущен актор ${opts.actor} (запуск ${run.id}, статус ${run.status})`);

  const deadline = Date.now() + maxWaitMs;
  try {
    while (!TERMINAL.has(run.status)) {
      if (Date.now() > deadline) {
        throw new ApifyError(`Актор ${opts.actor} не завершился за ${Math.round(maxWaitMs / 60_000)} мин`);
      }
      await sleep(opts.pollIntervalMs ?? 3000, opts.signal);
      const res = await request(`${base}/v2/actor-runs/${run.id}?waitForFinish=${WAIT_SECONDS}`, { headers }, f, opts.signal);
      run = ((await res.json()) as { data: ActorRun }).data;
    }
  } catch (err) {
    // Останавливаем актор, чтобы он не работал и не тратил деньги впустую.
    try {
      await f(`${base}/v2/actor-runs/${run.id}/abort`, { method: 'POST', headers });
    } catch {
      // Игнорируем: основная ошибка важнее.
    }
    throw err;
  }

  if (run.status === 'FAILED') {
    throw new ApifyError(`Актор ${opts.actor} завершился с ошибкой: ${run.statusMessage || 'без описания'}`);
  }

  const items: any[] = [];
  const limit = 1000;
  for (let offset = 0; ; offset += limit) {
    const res = await request(
      `${base}/v2/datasets/${run.defaultDatasetId}/items?format=json&clean=true&offset=${offset}&limit=${limit}`,
      { headers },
      f,
      opts.signal,
    );
    const page = (await res.json()) as any;
    if (!Array.isArray(page)) break;
    items.push(...page);
    if (page.length < limit) break;
  }

  log(`Актор ${opts.actor}: ${items.length} записей (статус ${run.status})`);
  return { items, runId: run.id, datasetId: run.defaultDatasetId, status: run.status, usageUsd: run.usageTotalUsd ?? null };
}

// ---------------------------------------------------------------------------
// Общие помощники
// ---------------------------------------------------------------------------

function str(value: unknown): string {
  return typeof value === 'string' ? cleanText(value) : '';
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

const cursors = new Map<string, number>();

/** Выбирает марки для запуска; при следующих запусках список продолжается по кругу. */
export function pickBrands(source: string, cfg: SourceConfig, defaults: string[], advance: boolean): string[] {
  const all =
    Array.isArray(cfg.brands) && cfg.brands.length > 0
      ? (cfg.brands as unknown[]).map((b) => String(b).trim()).filter(Boolean)
      : defaults;
  const limit = Number(cfg.maxBrandsPerRun ?? 0);
  if (!Number.isFinite(limit) || limit <= 0 || limit >= all.length) {
    if (advance) cursors.set(source, 0);
    return all;
  }
  const start = (cursors.get(source) ?? 0) % all.length;
  const selected = Array.from({ length: limit }, (_, i) => all[(start + i) % all.length]);
  if (advance) cursors.set(source, (start + limit) % all.length);
  return selected;
}

function brandCount(cfg: SourceConfig, defaults: string[]): number {
  const all = Array.isArray(cfg.brands) && cfg.brands.length > 0 ? (cfg.brands as unknown[]) : defaults;
  const limit = Number(cfg.maxBrandsPerRun ?? 0);
  return Number.isFinite(limit) && limit > 0 ? Math.min(limit, all.length) : all.length;
}

/** «Москва, Волгоградский пр-т, 41с1» → { city: 'Москва', region: 'Москва' }. */
function locationFromAddress(address: string): { region: string | null; city: string | null } {
  const parts = address
    .split(',')
    .map((p) => p.trim().replace(/^(г|м)\.\s*/i, ''))
    .filter(Boolean);
  if (parts.length === 0) return { region: null, city: null };
  if (parts.length >= 2 && /область|край|республика|округ|автономн/i.test(parts[0])) {
    return { region: normalizeRegion(parts[0]), city: parts[1] };
  }
  return { region: regionFromCity(parts[0]), city: parts[0] };
}

function httpUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));
}

// ---------------------------------------------------------------------------
// Авито: актор zen-studio/avito-auto-scraper
// ---------------------------------------------------------------------------

export const AVITO_ACTOR = 'zen-studio/avito-auto-scraper';
/** Тарифы Free-плана Apify (на платных планах дешевле). */
export const AVITO_PRICE_PER_CAR = 0.00499;
export const AVITO_PRICE_PER_DETAILS = 0.00299;
export const AVITO_PRICE_PER_RUN = 0.005;

export const AVITO_BRANDS = [
  'toyota', 'kia', 'hyundai', 'volkswagen', 'lada', 'renault', 'nissan', 'skoda', 'ford', 'mazda',
  'bmw', 'mercedes-benz', 'audi', 'chevrolet', 'mitsubishi', 'honda', 'geely', 'chery', 'haval', 'omoda',
  'changan', 'lifan', 'ssang_yong', 'lexus', 'infiniti', 'land_rover', 'volvo', 'peugeot', 'citroen', 'opel',
  'suzuki', 'subaru', 'jeep', 'great_wall', 'daewoo', 'uaz', 'gaz', 'moscvitch', 'tesla', 'genesis',
  'porsche', 'mini', 'seat', 'datsun', 'jaguar', 'byd', 'zeekr', 'tank', 'voyah', 'gac',
  'dongfeng', 'faw', 'jac', 'baic', 'belgee', 'jetour', 'kaiyi', 'cheryexeed',
];

/** Марки, которые на Авито называются иначе, чем slug Дрома. */
const AVITO_MAKE_NAMES: Record<string, string> = {
  lada: 'ВАЗ (LADA)',
  uaz: 'УАЗ',
  gaz: 'ГАЗ',
  moscvitch: 'Москвич',
  'mercedes-benz': 'Mercedes-Benz',
  land_rover: 'Land Rover',
  great_wall: 'Great Wall',
  ssang_yong: 'SsangYong',
  mini: 'MINI',
  seat: 'SEAT',
  cheryexeed: 'Exeed',
};

export function avitoMakeName(slug: string): string {
  const key = slug.trim().toLowerCase();
  if (AVITO_MAKE_NAMES[key]) return AVITO_MAKE_NAMES[key];
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function buildAvitoInput(cfg: SourceConfig, brand: string): Record<string, unknown> {
  return {
    make: avitoMakeName(brand),
    location: str(cfg.location) || 'Россия',
    maxResults: clampInt(cfg.maxItemsPerRun, 100, 1, 1000),
    includeDetails: cfg.includeDetails !== false,
    carType: 'used',
  };
}

const AVITO_REPORT_PARAM = /истори|автотек|дтп|авари|юрид|залог|ограничен|розыск|таможн|штраф/i;
const AVITO_REPORT_PROBLEM = /дтп|авари|залог|ограничен|розыск|скрут|бит/i;
const AVITO_REPORT_NEGATION = /(^|\s)(нет|не найден|не обнаружен|отсутств|без)\s/i;

function avitoReport(item: any): RawVinReportItem[] | null {
  const out: RawVinReportItem[] = [];
  const params = Array.isArray(item?.parameters) ? item.parameters : [];
  for (const p of params) {
    if (!p || typeof p !== 'object') continue;
    const name = str(p.name);
    const value = str(p.value);
    if (!name || !value || !AVITO_REPORT_PARAM.test(name)) continue;
    const problem = AVITO_REPORT_PROBLEM.test(value) && !AVITO_REPORT_NEGATION.test(value);
    out.push({ text: `${name}: ${value}`, status: problem ? 'warn' : 'unknown' });
  }

  const history = item?.vehicleHistory;
  const pushHistory = (text: string) => {
    const value = cleanText(text);
    if (!value || out.some((i) => i.text.includes(value))) return;
    const problem = AVITO_REPORT_PROBLEM.test(value) && !AVITO_REPORT_NEGATION.test(value);
    out.push({ text: value, status: problem ? 'warn' : 'unknown' });
  };
  if (typeof history === 'string') pushHistory(history);
  else if (Array.isArray(history)) {
    for (const h of history) {
      if (typeof h === 'string') pushHistory(h);
      else if (h && typeof h === 'object') pushHistory(`${str(h.title ?? h.name ?? h.label)}: ${str(h.value ?? h.status ?? h.description)}`);
    }
  } else if (history && typeof history === 'object') {
    for (const [key, value] of Object.entries(history)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        pushHistory(`${key}: ${String(value)}`);
      }
    }
  }

  return out.length > 0 ? out : null;
}

/** Преобразует запись актора Авито в объявление АвтоПотока. */
export function mapAvitoItem(item: any): ParsedListing | null {
  if (!item || typeof item !== 'object') return null;
  const sourceId = String(item.id ?? '').trim();
  const url = typeof item.url === 'string' ? item.url : '';
  const price = toNumber(item.price);
  if (!sourceId || !url || !price) return null;

  const brand = normalizeBrand(str(item.make));
  const model = normalizeModel(str(item.model));
  const year = toNumber(item.year);
  if (!brand || !model || !year) return null;

  const loc = locationFromAddress(str(item.address));
  const seller = item.seller && typeof item.seller === 'object' ? item.seller : {};
  const isDealer = seller.isShop === true || seller.sellerType === 'shop' || item.sellerAccountType === 'company';
  const hasSeller = isDealer || Boolean(str(seller.name)) || Boolean(str(item.sellerAccountType));

  return {
    source: 'avito',
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: str(item.generation) || null,
    year,
    price,
    mileage: toNumber(item.mileageKm),
    engineType: normalizeFuel(str(item.fuelType)),
    engineVolume: toNumber(item.engineVolumeL),
    enginePower: toNumber(item.enginePowerHp),
    transmission: normalizeTransmission(str(item.transmission)),
    drive: normalizeDrive(str(item.drivetrain)),
    bodyType: normalizeBodyType(str(item.bodyType)),
    color: normalizeColor(str(item.color)),
    region: loc.region,
    city: loc.city,
    sellerType: isDealer ? 'dealer' : hasSeller ? 'private' : null,
    sellerName: str(seller.name) || null,
    description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : null,
    photos: httpUrls(item.images),
    vin: str(item.vin) || null,
    owners: toNumber(item.owners),
    publishedAt: toIsoDate(item.postedTimestamp ?? item.postedAt),
    vinReport: avitoReport(item),
  };
}

// ---------------------------------------------------------------------------
// Авто.ру: актор getascraper/autoru-scraper
// ---------------------------------------------------------------------------

export const AUTORU_ACTOR = 'getascraper/autoru-scraper';
export const AUTORU_PRICE_PER_CAR = 0.0045;
export const AUTORU_PRICE_PER_RUN = 0.00005;

export const AUTORU_BRANDS = [
  'toyota', 'kia', 'hyundai', 'volkswagen', 'lada', 'renault', 'nissan', 'skoda', 'ford', 'mazda',
  'bmw', 'mercedes', 'audi', 'chevrolet', 'mitsubishi', 'honda', 'geely', 'chery', 'haval', 'omoda',
  'changan', 'lifan', 'ssang_yong', 'lexus', 'infiniti', 'land_rover', 'volvo', 'peugeot', 'citroen', 'opel',
  'suzuki', 'subaru', 'jeep', 'great_wall', 'daewoo', 'uaz', 'gaz', 'moskvitch', 'tesla', 'genesis',
  'porsche', 'mini', 'seat', 'datsun', 'jaguar', 'byd', 'zeekr', 'tank', 'voyah', 'gac',
  'dongfeng', 'faw', 'jac', 'baic', 'belgee', 'jetour', 'kaiyi', 'exeed',
];

export const AUTORU_CITIES = ['moskva', 'sankt-peterburg', 'ekaterinburg', 'novosibirsk', 'kazan', 'krasnodar'];

/** Slug'и марок Авто.ру, которые отличаются от slug'ов Дрома. */
const AUTORU_MAKE_SLUGS: Record<string, string> = {
  'mercedes-benz': 'mercedes',
  moscvitch: 'moskvitch',
  cheryexeed: 'exeed',
};

export function autoruMakeSlug(slug: string): string {
  const key = slug.trim().toLowerCase();
  return AUTORU_MAKE_SLUGS[key] ?? key;
}

export function buildAutoRuInput(cfg: SourceConfig, brand: string, city?: string): Record<string, unknown> {
  const input: Record<string, unknown> = {
    makeSlug: autoruMakeSlug(brand),
    maxItems: clampInt(cfg.maxItemsPerRun, 50, 1, 200),
    scrapeDetails: cfg.includeDetails !== false,
  };
  if (city) input.citySlug = city;
  return input;
}

const AUTORU_TRANSMISSION: Record<string, string> = {
  AUTOMATIC: 'АКПП',
  MANUAL: 'МКПП',
  ROBOT: 'робот',
  VARIATOR: 'вариатор',
};

const AUTORU_DRIVE: Record<string, string> = {
  ALL_WHEEL_DRIVE: 'полный',
  PART_TIME_ALL_WHEEL_DRIVE: 'полный',
  FRONT_WHEEL_DRIVE: 'передний',
  REAR_WHEEL_DRIVE: 'задний',
};

const AUTORU_FUEL: Record<string, string> = {
  GASOLINE: 'бензин',
  DIESEL: 'дизель',
  HYBRID: 'гибрид',
  ELECTRIC: 'электро',
  LPG: 'газ',
};

const AUTORU_BODY: Record<string, string> = {
  SEDAN: 'седан',
  HATCHBACK_3_DOORS: 'хэтчбек',
  HATCHBACK_5_DOORS: 'хэтчбек',
  HATCHBACK_4_DOORS: 'лифтбек',
  LIFTBACK: 'лифтбек',
  FASTBACK: 'фастбэк',
  WAGON: 'универсал',
  WAGON_5_DOORS: 'универсал',
  ALLROAD_3_DOORS: 'внедорожник',
  ALLROAD_5_DOORS: 'внедорожник',
  COUPE: 'купе',
  CABRIOLET: 'кабриолет',
  ROADSTER: 'родстер',
  TARGA: 'тарга',
  MINIVAN: 'минивэн',
  MICROVAN: 'минивэн',
  COMPACTVAN: 'минивэн',
  VAN: 'фургон',
  PICKUP: 'пикап',
};

const HEX_COLORS: [string, string][] = [
  ['ffffff', 'белый'], ['000000', 'чёрный'], ['c0c0c0', 'серебристый'], ['808080', 'серый'],
  ['696969', 'серый'], ['a9a9a9', 'серый'], ['d3d3d3', 'светло-серый'], ['2f4f4f', 'тёмно-серый'],
  ['778899', 'графитовый'], ['0000ff', 'синий'], ['00008b', 'тёмно-синий'], ['4169e1', 'синий'],
  ['87ceeb', 'голубой'], ['add8e6', 'голубой'], ['00ffff', 'бирюзовый'], ['40e0d0', 'бирюзовый'],
  ['ff0000', 'красный'], ['b22222', 'красный'], ['dc143c', 'красный'], ['800000', 'бордовый'],
  ['8b0000', 'бордовый'], ['a52a2a', 'коричневый'], ['8b4513', 'коричневый'], ['d2691e', 'коричневый'],
  ['008000', 'зелёный'], ['2e8b57', 'зелёный'], ['006400', 'тёмно-зелёный'], ['90ee90', 'светло-зелёный'],
  ['808000', 'оливковый'], ['556b2f', 'оливковый'], ['f5f5dc', 'бежевый'], ['d2b48c', 'бежевый'],
  ['ffd700', 'золотистый'], ['daa520', 'золотистый'], ['ffff00', 'жёлтый'], ['ffa500', 'оранжевый'],
  ['ff8c00', 'оранжевый'], ['800080', 'фиолетовый'], ['8b008b', 'фиолетовый'], ['9400d3', 'фиолетовый'],
  ['ee82ee', 'сиреневый'], ['ffc0cb', 'розовый'], ['ff69b4', 'розовый'],
];

/** Авто.ру отдаёт цвет HEX-кодом: подбираем ближайшее название. */
export function colorFromHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^#/, '').toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(hex)) return normalizeColor(value);
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [code, name] of HEX_COLORS) {
    const dr = r - Number.parseInt(code.slice(0, 2), 16);
    const dg = g - Number.parseInt(code.slice(2, 4), 16);
    const db = b - Number.parseInt(code.slice(4, 6), 16);
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = name;
    }
  }
  return best;
}

function autoruPriceHistory(item: any): { price: number; date: string }[] | null {
  if (!Array.isArray(item?.priceHistory)) return null;
  const out: { price: number; date: string }[] = [];
  for (const point of item.priceHistory) {
    const price = toNumber(point?.price);
    const date = toIsoDate(point?.date);
    if (price && date) out.push({ price, date });
  }
  return out.length > 0 ? out : null;
}

/** Преобразует запись актора Авто.ру в объявление АвтоПотока. */
export function mapAutoRuItem(item: any): ParsedListing | null {
  if (!item || typeof item !== 'object') return null;
  const sourceId = String(item.listingId ?? '').trim();
  const url = typeof item.url === 'string' ? item.url : '';
  const price = toNumber(item.price);
  if (!sourceId || !url || !price) return null;

  const brand = normalizeBrand(str(item.make));
  const model = normalizeModel(str(item.model));
  const year = toNumber(item.year);
  if (!brand || !model || !year) return null;

  const city = str(item.city);
  const cc = toNumber(item.engineVolumeCc);
  const sellerType = str(item.sellerType).toLowerCase();
  const tags = Array.isArray(item.tags)
    ? item.tags.map((t: unknown) => str(t)).filter(Boolean)
    : [];

  return {
    source: 'autoru',
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: str(item.generation) || null,
    year,
    price,
    mileage: toNumber(item.mileageKm),
    engineType: AUTORU_FUEL[str(item.fuelType).toUpperCase()] ?? normalizeFuel(str(item.fuelType)),
    engineVolume: cc == null ? null : cc >= 100 ? Math.round(cc / 100) / 10 : cc,
    enginePower: toNumber(item.enginePowerHp),
    transmission: AUTORU_TRANSMISSION[str(item.transmission).toUpperCase()] ?? normalizeTransmission(str(item.transmission)),
    drive: AUTORU_DRIVE[str(item.drivetrain).toUpperCase()] ?? normalizeDrive(str(item.drivetrain)),
    bodyType: AUTORU_BODY[str(item.bodyType).toUpperCase()] ?? normalizeBodyType(str(item.bodyType)),
    color: colorFromHex(item.color),
    region: regionFromCity(city || null),
    city: city || null,
    sellerType: sellerType === 'dealer' ? 'dealer' : sellerType === 'private' ? 'private' : null,
    sellerName: str(item.dealerName) || null,
    description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : null,
    photos: httpUrls(item.photos),
    vin: str(item.vinPartial) || null,
    owners: toNumber(item.ownersCount),
    publishedAt: null,
    vinReport: tags.length > 0 ? tags.map((text: string) => ({ text, status: 'unknown' as const })) : null,
    priceHistory: autoruPriceHistory(item),
  };
}

// ---------------------------------------------------------------------------
// Запуск сбора и проверка доступности
// ---------------------------------------------------------------------------

export interface ApifySourceSpec {
  id: 'avito' | 'autoru';
  actor: string;
  brands: string[];
  cities(cfg: SourceConfig): string[];
  buildInput(cfg: SourceConfig, brand: string, city?: string): Record<string, unknown>;
  mapItem(item: any): ParsedListing | null;
  costHint(cfg: SourceConfig): string;
}

export const apifyAvito: ApifySourceSpec = {
  id: 'avito',
  actor: AVITO_ACTOR,
  brands: AVITO_BRANDS,
  cities: () => [],
  buildInput: buildAvitoInput,
  mapItem: mapAvitoItem,
  costHint(cfg) {
    const brands = brandCount(cfg, AVITO_BRANDS);
    const items = clampInt(cfg.maxItemsPerRun, 100, 1, 1000);
    const perCar = AVITO_PRICE_PER_CAR + (cfg.includeDetails !== false ? AVITO_PRICE_PER_DETAILS : 0);
    const total = brands * (items * perCar + AVITO_PRICE_PER_RUN);
    return `Сбор через Apify (${AVITO_ACTOR}). Оценка стоимости: ≈ $${total.toFixed(2)} за запуск — ${brands} марки × ${items} объявлений по $${perCar.toFixed(4)} (тариф Free-плана Apify; на платных планах дешевле).`;
  },
};

export const apifyAutoru: ApifySourceSpec = {
  id: 'autoru',
  actor: AUTORU_ACTOR,
  brands: AUTORU_BRANDS,
  cities(cfg) {
    const list = Array.isArray(cfg.cities) ? (cfg.cities as unknown[]).map((c) => str(c)).filter(Boolean) : [];
    return list.length > 0 ? list : [''];
  },
  buildInput: buildAutoRuInput,
  mapItem: mapAutoRuItem,
  costHint(cfg) {
    const brands = brandCount(cfg, AUTORU_BRANDS);
    const cities = this.cities(cfg).length;
    const items = clampInt(cfg.maxItemsPerRun, 50, 1, 200);
    const total = brands * cities * (items * AUTORU_PRICE_PER_CAR + AUTORU_PRICE_PER_RUN);
    return `Сбор через Apify (${AUTORU_ACTOR}). Оценка стоимости: ≈ $${total.toFixed(2)} за запуск — ${brands} марки × ${cities} городов × ${items} объявлений по $${AUTORU_PRICE_PER_CAR.toFixed(4)} (актуальный тариф Apify; на платных планах дешевле).`;
  },
};

function actorFor(spec: ApifySourceSpec, cfg: SourceConfig): string {
  return str(cfg.actor) || spec.actor;
}

/** Собирает объявления через актор: по одному заданию на марку (и город). */
export async function fetchViaApify(spec: ApifySourceSpec, ctx: ParseContext): Promise<ParseOutput> {
  const brands = pickBrands(spec.id, ctx.config, spec.brands, true);
  const cities = spec.cities(ctx.config);
  const listings: ParsedListing[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  let pages = 0;
  let jobs = 0;
  let failed = 0;

  for (const brand of brands) {
    for (const city of cities) {
      if (ctx.signal.aborted) break;
      jobs++;
      const label = city ? `${brand} / ${city}` : brand;
      try {
        const result = await runActor({
          actor: actorFor(spec, ctx.config),
          input: spec.buildInput(ctx.config, brand, city),
          signal: ctx.signal,
          log: ctx.log,
        });
        pages++;
        let added = 0;
        for (const raw of result.items) {
          const item = spec.mapItem(raw);
          if (!item || seen.has(item.sourceId)) continue;
          seen.add(item.sourceId);
          listings.push(item);
          added++;
        }
        ctx.log(
          `${label}: ${result.items.length} записей (уникальных: ${added})${result.status !== 'SUCCEEDED' ? `, статус ${result.status}` : ''}`,
        );
        if (result.items.length > 0 && added === 0) {
          ctx.log(`${label}: записи получены, но не распознаны — проверьте маппинг полей актора`);
        }
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        // Проблема с токеном — дальше идти бессмысленно.
        if (err instanceof ApifyError && (err.status === 401 || err.status === 403)) throw err;
        failed++;
        errors.push(`${label}: ${errorMessage(err)}`);
        ctx.log(`${label}: ошибка — ${errorMessage(err)}`);
      }
    }
  }

  if (jobs > 0 && failed === jobs) {
    throw new Error(`Все задания Apify (${jobs}) завершились ошибкой: ${errors.slice(0, 3).join('; ')}`);
  }

  return { listings, pages, errors };
}

/** Проверка доступности: один дешёвый запуск актора на 3 объявления. */
export async function probeViaApify(spec: ApifySourceSpec, cfg: SourceConfig): Promise<ProbeResult> {
  const brand = pickBrands(spec.id, cfg, spec.brands, false)[0];
  const city = spec.cities(cfg)[0];
  try {
    const result = await runActor({
      actor: actorFor(spec, cfg),
      input: spec.buildInput({ ...cfg, maxItemsPerRun: 3, includeDetails: false }, brand, city),
      maxWaitMs: 5 * 60_000,
    });
    const items = result.items.map(spec.mapItem).filter((x): x is ParsedListing => x != null);
    if (items.length === 0) {
      return {
        ok: false,
        status: 'empty',
        message: `Актор вернул ${result.items.length} записей, но распознать их не удалось`,
      };
    }
    return {
      ok: true,
      status: 'ok',
      message: `Актор ${actorFor(spec, cfg)} отработал: ${items.length} объявлений`,
      itemsFound: items.length,
      sample: items[0],
    };
  } catch (err) {
    return { ok: false, status: 'error', message: errorMessage(err) };
  }
}
