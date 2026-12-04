import { existsSync } from 'node:fs';
import type { Browser, BrowserContext, Page } from 'playwright';
import { config } from '../config';

/**
 * Загрузка страниц площадок в настоящем браузере (Playwright + Chromium).
 *
 * Авито и Авто.ру закрыты для обычных HTTP-запросов: Авито отвечает 429 «проблема с IP»,
 * Авто.ру — редиректом на SmartCaptcha. В браузере обе проверки проходятся без платных
 * сервисов: у Авто.ру достаточно один раз нажать чекбокс «Я не робот», у Авито — иметь
 * российский IP (запрос идёт через прокси из пула).
 */

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface BrowserFetchOptions {
  /** Прокси для этого запроса (Авито без российского IP не открывается). */
  proxy?: string | null;
  timeoutMs?: number;
  /** CSS-селектор, появления которого ждём (страница может догружаться скриптами). */
  waitFor?: string;
  waitTimeoutMs?: number;
  /** Прокрутить страницу до низа: карточки ниже первого экрана подгружают снимки лениво. */
  scroll?: boolean;
  signal?: AbortSignal;
}

export interface BrowserFetchResult {
  status: number;
  text: string;
  url: string;
}

let browserPromise: Promise<Browser> | null = null;
const contexts = new Map<string, Promise<BrowserContext>>();
/** Сколько загрузок сейчас идёт через контекст: занятые контексты не вытесняются. */
const inUse = new Map<string, number>();
let available: boolean | null = null;
// Контекстов столько же, сколько выходов в пуле: проверка прокси и сбор источников идут одновременно.
const MAX_CONTEXTS = 16;

/** Установлены ли Playwright и Chromium. */
export async function browserAvailable(): Promise<boolean> {
  if (available !== null) return available;
  if (config.browserFetch === 'false') return (available = false);
  try {
    const { chromium } = await import('playwright');
    available = existsSync(chromium.executablePath());
  } catch {
    available = false;
  }
  return available;
}

async function launch(): Promise<Browser> {
  const { chromium } = await import('playwright');
  const args = ['--disable-blink-features=AutomationControlled', '--window-size=1366,768', '--disable-dev-shm-usage'];
  // В контейнере под root Chromium без --no-sandbox не запускается.
  if (typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
  try {
    return await chromium.launch({ headless: true, channel: 'chromium', args });
  } catch {
    return await chromium.launch({ headless: true, args });
  }
}

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = launch().catch((err) => {
      browserPromise = null;
      throw err;
    });
  }
  return browserPromise;
}

async function createContext(proxy: string | null): Promise<BrowserContext> {
  const browser = await getBrowser();
  const context = await browser.newContext({
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    viewport: { width: 1366, height: 768 },
    userAgent: USER_AGENT,
    extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9' },
    ...(proxy ? { proxy: { server: proxy } } : {}),
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  // Авто.ру показывает страницу «Сайт не предназначен для вашего региона» — сразу соглашаемся.
  await context.addCookies([
    { name: 'autoru_gdpr', value: '1', domain: '.auto.ru', path: '/', secure: true, sameSite: 'None' },
  ]);
  if (config.browserBlockMedia) {
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      return type === 'image' || type === 'media' || type === 'font' ? route.abort() : route.continue();
    });
  }
  return context;
}

/**
 * Контекст браузера для прокси. Когда контекстов больше предела, закрывается самый давний
 * свободный: закрывать контекст, через который прямо сейчас идёт загрузка, нельзя — страница
 * оборвётся с «Target page, context or browser has been closed».
 */
function getContext(proxy: string | null): Promise<BrowserContext> {
  const key = proxy ?? 'direct';
  inUse.set(key, (inUse.get(key) ?? 0) + 1);
  let pending = contexts.get(key);
  if (pending) return pending;

  if (contexts.size >= MAX_CONTEXTS) {
    const idle = [...contexts.keys()].filter((k) => (inUse.get(k) ?? 0) <= 1 && k !== key);
    const victim = idle[0];
    if (victim !== undefined) {
      const old = contexts.get(victim);
      contexts.delete(victim);
      inUse.delete(victim);
      void old?.then((c) => c.close()).catch(() => undefined);
    }
  }
  pending = createContext(proxy).catch((err) => {
    contexts.delete(key);
    throw err;
  });
  contexts.set(key, pending);
  return pending;
}

/** Освобождает контекст после загрузки (см. `getContext`). */
function releaseContext(proxy: string | null): void {
  const key = proxy ?? 'direct';
  const left = (inUse.get(key) ?? 1) - 1;
  if (left <= 0) inUse.delete(key);
  else inUse.set(key, left);
}

/**
 * Промежуточные страницы: чекбокс SmartCaptcha (Авто.ру) и подтверждение региона.
 * Возвращает true, если страница после этого перестала быть заглушкой.
 */
async function handleInterstitials(page: Page): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const title = await page.title().catch(() => '');
    if (title === 'Вы не робот?' || /\/tmgrdfrend\//.test(page.url())) {
      const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
      if (frame) {
        const box = frame.locator('.Checkbox, input[type="checkbox"], [role="checkbox"]').first();
        try {
          await box.waitFor({ state: 'visible', timeout: 10_000 });
          await box.click({ timeout: 5_000 });
        } catch {
          // Чекбокс не успел отрисоваться — попробуем на следующей итерации.
        }
      }
      await page.waitForTimeout(7_000);
      continue;
    }
    if ((await page.locator('#confirm-button').count()) > 0) {
      await page
        .locator('#confirm-button')
        .first()
        .click({ timeout: 5_000 })
        .catch(() => undefined);
      await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => undefined);
      await page.waitForTimeout(1_500);
      continue;
    }
    return true;
  }
  return (await page.title().catch(() => '')) !== 'Вы не робот?';
}

/** Открывает страницу в браузере и возвращает её HTML после выполнения скриптов. */
/**
 * Прокручивает страницу вниз, не доходя до самого низа: карточки подгружают снимки лениво,
 * а у самого низа Авито и Авто.ру подгружают следующую страницу списка.
 */
async function scrollThrough(page: Page): Promise<void> {
  await page
    .evaluate(async () => {
      const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
      const limit = Math.min(document.documentElement.scrollHeight, 40_000) - Math.floor(window.innerHeight * 1.2);
      for (let y = step; y < limit; y += step) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      window.scrollTo(0, 0);
    })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(500);
}

/**
 * Ошибка выхода, а не площадки: прокси закрыл соединение или молчит. Такой адрес бесполезно
 * перебирать дальше — его надо исключить на несколько минут, иначе каждый запрос снова и снова
 * тратит по 30–45 секунд на то же мёртвое соединение.
 */
/** Сеть не дошла до площадки (обрыв/таймаут соединения), а не отказ площадки. */
export function isNetworkFailure(err: unknown): boolean {
  const message = (err as Error)?.message ?? String(err);
  return /ERR_CONNECTION_(CLOSED|RESET|REFUSED|ABORTED|FAILED)|ERR_TIMED_OUT|ERR_PROXY|ERR_TUNNEL|ERR_EMPTY_RESPONSE|ERR_NAME_NOT_RESOLVED|Target closed/i.test(
    message,
  );
}

export async function browserFetch(url: string, opts: BrowserFetchOptions = {}): Promise<BrowserFetchResult> {
  const proxy = opts.proxy ?? null;
  let context: BrowserContext;
  try {
    context = await getContext(proxy);
  } catch (err) {
    releaseContext(proxy);
    throw err;
  }
  const page = await context.newPage();
  const onAbort = () => {
    void page.close().catch(() => undefined);
  };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs ?? 60_000 });
    await handleInterstitials(page);
    if (opts.waitFor) {
      // Авито сначала отдаёт оболочку приложения, которая сама переходит на канонический адрес
      // и только затем загружает список, — поэтому ждём появления карточек.
      await page.waitForSelector(opts.waitFor, { timeout: opts.waitTimeoutMs ?? 30_000 }).catch(() => undefined);
    } else {
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    }
    if (opts.scroll) await scrollThrough(page);
    await page.waitForTimeout(1_000);
    const text = await page.content();
    return { status: response?.status() ?? 0, text, url: page.url() };
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    await page.close().catch(() => undefined);
    releaseContext(proxy);
  }
}

/** Закрывает браузер (при остановке сервера). */
export async function closeBrowser(): Promise<void> {
  const pending = browserPromise;
  browserPromise = null;
  contexts.clear();
  inUse.clear();
  available = null;
  if (pending) await pending.then((b) => b.close()).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Память о прокси, которые площадка отвергла
// ---------------------------------------------------------------------------

const blockedProxies = new Map<string, number>();

/** Прокси отвергнут площадкой: не используем его `minutes` минут. */
export function markProxyBlocked(proxy: string, minutes = 30): void {
  blockedProxies.set(proxy, Date.now() + minutes * 60_000);
}

export function isProxyBlocked(proxy: string): boolean {
  const until = blockedProxies.get(proxy);
  if (!until) return false;
  if (until <= Date.now()) {
    blockedProxies.delete(proxy);
    return false;
  }
  return true;
}
