import { siteFetch } from '../parsers/net';

/**
 * Картинки объявлений отдаются браузеру через сервер.
 *
 * Раньше `<img src>` смотрел прямо на Авито, Дром и Авто.ру. Браузер при этом
 * приходит без нужного Referer, с чужим IP (не российским) и не проходит их
 * хотлинк-защиту: вместо фото — битая картинка. Теперь адрес фото идёт через
 * `/api/image?url=…`, а сервер забирает его тем же путём, что и страницы
 * объявлений: с нужным Referer, User-Agent и через российские выходы.
 */

/** Хосты площадок, с которых разрешено забирать картинки. */
const IMAGE_HOSTS = [
  'drom.ru',
  'avito.ru',
  'avito.st',
  'avto.ru',
  'autoru.ru',
  'yandex.net',
  'yandex.ru',
];

/** Откуда брать картинку: Referer площадки и её же страница-источник. */
const REFERERS: { suffix: string; referer: string }[] = [
  { suffix: 'drom.ru', referer: 'https://auto.drom.ru/' },
  { suffix: 'avito.ru', referer: 'https://www.avito.ru/' },
  { suffix: 'avito.st', referer: 'https://www.avito.ru/' },
  { suffix: 'avto.ru', referer: 'https://auto.ru/' },
  { suffix: 'autoru.ru', referer: 'https://auto.ru/' },
  { suffix: 'yandex.net', referer: 'https://auto.ru/' },
  { suffix: 'yandex.ru', referer: 'https://auto.ru/' },
];

/** Максимальный размер картинки: фото объявления заведомо меньше. */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/**
 * Разрешён ли хост для прокси. Сравнение по суффиксу с точкой — иначе
 * `evil-drom.ru` прошёл бы проверку `endsWith('drom.ru')`.
 */
export function isAllowedImageHost(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return IMAGE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function refererFor(url: string): string {
  const host = new URL(url).hostname.toLowerCase();
  const match = REFERERS.find((item) => host === item.suffix || host.endsWith(`.${item.suffix}`));
  return match?.referer ?? 'https://www.avito.ru/';
}

export interface FetchedImage {
  body: Buffer;
  contentType: string;
}

/**
 * Загружает картинку с площадки. `null` — адрес не разрешён или это не картинка;
 * ошибки сети пробрасываются наружу, маршрут отвечает заглушкой.
 */
export async function fetchImage(rawUrl: string): Promise<FetchedImage | null> {
  if (!isAllowedImageHost(rawUrl)) return null;

  const res = await siteFetch(rawUrl, {
    headers: {
      // Без Referer и браузерного User-Agent площадки отдают 403 — так и появлялись пустые фото.
      Referer: refererFor(rawUrl),
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    // Тело ошибки не нужно, но его надо вычитать, иначе соединение останется висеть.
    await res.arrayBuffer().catch(() => undefined);
    return null;
  }

  const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) {
    await res.arrayBuffer().catch(() => undefined);
    return null;
  }

  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_IMAGE_BYTES) {
    await res.arrayBuffer().catch(() => undefined);
    return null;
  }

  const body = Buffer.from(await res.arrayBuffer());
  if (body.length === 0 || body.length > MAX_IMAGE_BYTES) return null;
  return { body, contentType };
}

interface CacheEntry {
  body: Buffer;
  contentType: string;
  at: number;
}

/** Небольшой кэш в памяти: одна галерея — это десяток картинок, повторно их не тянем. */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 300;
const CACHE_MAX_BYTES = 200 * 1024 * 1024;
const cache = new Map<string, CacheEntry>();
let cacheBytes = 0;

function cacheGet(url: string): CacheEntry | null {
  const entry = cache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cacheBytes -= entry.body.length;
    cache.delete(url);
    return null;
  }
  // Освежаем запись: Map хранит порядок вставки, поэтому давно не запрошенные вытесняются первыми.
  cache.delete(url);
  entry.at = Date.now();
  cache.set(url, entry);
  return entry;
}

function cacheSet(url: string, body: Buffer, contentType: string): void {
  if (body.length > CACHE_MAX_BYTES / 10) return;
  const existing = cache.get(url);
  if (existing) cacheBytes -= existing.body.length;
  cache.delete(url);
  cache.set(url, { body, contentType, at: Date.now() });
  cacheBytes += body.length;
  // Сначала выбрасываем самые старые по вставке, затем — самые давно запрошенные.
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    const entry = cache.get(oldest.value);
    if (entry) cacheBytes -= entry.body.length;
    cache.delete(oldest.value);
  }
}

/** Заглушка, если площадка картинку не отдала: лучше силуэт, чем «сломанное» изображение. */
const FALLBACK_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="#e2e8f0"/>` +
    `<path d="M180 380 L200 320 Q220 280 300 268 L360 220 Q430 200 500 224 L580 272 Q640 284 652 324 L660 380 L660 410 L180 410 Z" fill="#94a3b8"/>` +
    `<circle cx="300" cy="410" r="44" fill="#475569"/><circle cx="560" cy="410" r="44" fill="#475569"/></svg>`,
);

/**
 * Отдаёт картинку объявления из кэша или загружает её с площадки.
 * При отказе площадки — заглушка с кодом 200, чтобы браузер не показывал «битую» иконку.
 */
export async function serveImage(rawUrl: string): Promise<{ body: Buffer; contentType: string }> {
  const cached = cacheGet(rawUrl);
  if (cached) return { body: cached.body, contentType: cached.contentType };

  try {
    const fetched = await fetchImage(rawUrl);
    if (!fetched) return { body: FALLBACK_SVG, contentType: 'image/svg+xml' };
    cacheSet(rawUrl, fetched.body, fetched.contentType);
    return fetched;
  } catch {
    return { body: FALLBACK_SVG, contentType: 'image/svg+xml' };
  }
}
