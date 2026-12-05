import { config } from '../config';
import { robots, RobotsDisallowedError } from './robots';
import { pickProxy, poolSummary, proxyPoolStatus, reportProxy, siteFetch, siteTimeoutMs, type HttpResponse } from './net';
import { browserAvailable, browserFetch, isNetworkFailure, isProxyBlocked, markProxyBlocked } from './browser';

export { RobotsDisallowedError };

/** Площадка заблокировала запрос (антибот, лимит по IP, капча). */
export class SourceBlockedError extends Error {
  constructor(
    message: string,
    public readonly httpStatus?: number,
    /** Лимит по частоте запросов: можно переждать паузу и продолжить. */
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'SourceBlockedError';
  }
}

/**
 * Страницы объявлений недоступны (антибот-защита), но список уже собран.
 * Сбор не считается заблокированным: объявления сохраняются без деталей.
 */
export class DetailsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DetailsUnavailableError';
  }
}

/** Пауза после блокировки слишком длинная — ждать нельзя. */
export class RateLimitWaitError extends SourceBlockedError {
  constructor(message: string) {
    super(message, 429, false);
    this.name = 'RateLimitWaitError';
  }
}

/**
 * Сеть не пустила запрос. От блокировки площадкой отличается тем, что ответа не было вовсе:
 * сайт не отвечает, прокси недоступен или нет маршрута. Это сбой связи, а не «площадка
 * отказала», и в журнале/статусе источника он не должен выглядеть как блокировка.
 */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

export class HttpStatusError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

/** Состояние адаптивного ограничителя частоты запросов к хосту. */
export interface RateLimitState {
  /** Текущая пауза между запросами (после 429 удваивается). */
  spacingMs: number;
  /** Текущая пауза после блокировки. */
  cooldownMs: number;
  /** Сколько запросов подряд прошло без блокировки. */
  successes: number;
  /** До какого момента хост на паузе после 429. */
  cooldownUntil: number;
  last429At: number;
}

interface HostState extends RateLimitState {
  last: number;
  window: number[];
}

const hostStates = new Map<string, HostState>();
const hostLocks = new Map<string, Promise<void>>();

/**
 * Когда хост последний раз не ответил по сети. Сайт, который не отвечает, не должен
 * держать межстраничную паузу (у Дрома это 3 минуты) перед каждым следующим адресом:
 * запрос всё равно не пройдёт. Держим отметку 10 минут — этого хватает, чтобы обход
 * не «висел» на мёртвой связи, и чтобы площадка снова проверилась в следующем цикле.
 */
const networkFailures = new Map<string, number>();
const NETWORK_FAILURE_KEEP_MS = 10 * 60_000;

function markNetworkFailure(host: string): void {
  networkFailures.set(host, Date.now());
}

function clearNetworkFailure(host: string): void {
  networkFailures.delete(host);
}

/**
 * Забыть отметку «сайт не отвечает» для хоста: нужно ручной проверке и ручному запуску —
 * человек мог починить связь/прокси и ждёт новую попытку, а не десятиминутную паузу.
 */
export function resetNetworkFailures(host?: string): void {
  if (host) clearNetworkFailure(host);
  else networkFailures.clear();
}

function hostState(host: string): HostState {
  let state = hostStates.get(host);
  if (!state) {
    state = { last: 0, window: [], spacingMs: 0, cooldownMs: 0, successes: 0, cooldownUntil: 0, last429At: 0 };
    hostStates.set(host, state);
  }
  return state;
}

/** Текущее состояние ограничителя (для сохранения между перезапусками). */
export function getRateLimitState(host: string): RateLimitState {
  const { spacingMs, cooldownMs, successes, cooldownUntil, last429At } = hostState(host);
  return { spacingMs, cooldownMs, successes, cooldownUntil, last429At };
}

export function setRateLimitState(host: string, patch: Partial<RateLimitState>): void {
  const state = hostState(host);
  for (const key of Object.keys(patch) as (keyof RateLimitState)[]) {
    const value = patch[key];
    if (typeof value === 'number' && Number.isFinite(value)) state[key] = value;
  }
}

/** Человекочитаемое описание текущего темпа запросов. */
export function describePacing(host: string): string {
  const state = hostState(host);
  const spacing = state.spacingMs ? `${Math.round(state.spacingMs / 1000)} с` : 'по умолчанию';
  const cooldown = state.cooldownMs ? `${Math.round(state.cooldownMs / 60_000)} мин` : 'по умолчанию';
  return `интервал ${spacing}, пауза после 429 — ${cooldown}`;
}

export interface RateLimitOptions {
  /** Максимум запросов к хосту за окно времени (0 — без ограничения). */
  maxPerWindow?: number;
  windowMs?: number;
  /** Пауза после ответа 429. */
  cooldownMs?: number;
  /** Максимальное ожидание лимита или паузы; дольше — сразу ошибка. */
  maxWaitMs?: number;
  /**
   * Адаптивный темп: после 429 интервал между запросами удваивается, а после серии
   * успешных запросов постепенно возвращается к заданному.
   */
  adaptive?: boolean;
  /** Идти через пул прокси, даже если площадка не обязана (PROXY_FOR_SOURCES). */
  viaProxy?: boolean;
}

const DEFAULT_COOLDOWN_MS = 20 * 60_000;
const DEFAULT_MAX_WAIT_MS = 30 * 60_000;
const MAX_COOLDOWN_MS = 60 * 60_000;
const MAX_SPACING_MS = 30 * 60_000;
/** После стольких успешных запросов подряд темп осторожно возвращается к исходному. */
const RECOVERY_SUCCESSES = 60;
const RECENT_429_MS = 2 * 60 * 60_000;

/**
 * Сколько миллисекунд осталось ждать до следующего разрешённого запроса.
 * Чистая функция: используется и в ограничителе, и в тестах.
 */
export function nextAllowedDelay(
  state: { last: number; window: number[]; cooldownUntil: number },
  now: number,
  delayMs: number,
  limit: RateLimitOptions,
): number {
  let wait = Math.max(0, state.last + delayMs - now);
  if (state.cooldownUntil > now) wait = Math.max(wait, state.cooldownUntil - now);

  const maxPerWindow = limit.maxPerWindow ?? 0;
  const windowMs = limit.windowMs ?? 600_000;
  while (state.window.length > 0 && state.window[0] <= now - windowMs) state.window.shift();
  if (maxPerWindow > 0 && state.window.length >= maxPerWindow) {
    wait = Math.max(wait, state.window[0] + windowMs - now);
  }
  return wait;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Операция прервана'));
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Сериализует запросы к одному хосту, выдерживает паузу между ними и следит,
 * чтобы за окно времени было не больше maxPerWindow запросов.
 */
async function withHostLock<T>(
  host: string,
  delayMs: number,
  signal: AbortSignal | undefined,
  limit: RateLimitOptions,
  fn: () => Promise<T>,
  log?: (message: string) => void,
): Promise<T> {
  const prev = hostLocks.get(host) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  hostLocks.set(host, prev.then(() => gate));
  await prev;
  try {
    const state = hostState(host);
    const adaptive = limit.adaptive === true;
    const baseCooldown = limit.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    if (adaptive) {
      if (!state.spacingMs) state.spacingMs = delayMs;
      if (!state.cooldownMs) state.cooldownMs = baseCooldown;
    }
    const spacing = adaptive ? Math.max(state.spacingMs, delayMs) : delayMs;
    const jitter = Math.floor(Math.random() * 700);
    const maxWaitMs = limit.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    for (;;) {
      const wait = nextAllowedDelay(state, Date.now(), spacing + jitter, limit);
      if (wait <= 0) break;
      if (wait > maxWaitMs) {
        // Вместо многочасового ожидания откладываем запрос и говорим об этом площадке-вызывающему:
        // он идёт к следующей марке, а не простаивает. Возврат к этому адресу — по расписанию.
        const minutes = Math.ceil(wait / 60_000);
        log?.(`Пауза ${minutes} мин: этот адрес сейчас не запрашиваем`);
        throw new RateLimitWaitError(
          `Площадка ограничивает частоту запросов: следующий запрос возможен не раньше чем через ${minutes} мин`,
        );
      }
      // Пишем только то, что действительно ждём: иначе кажется, что запрос завис.
      if (wait >= 1_000) {
        const minutes = Math.floor(wait / 60_000);
        const seconds = Math.round((wait % 60_000) / 1000);
        log?.(`Жду ${minutes > 0 ? `${minutes} мин ${seconds} с` : `${seconds} с`}: площадка ограничивает частоту запросов`);
      }
      await sleep(wait, signal);
    }
    state.last = Date.now();
    state.window.push(state.last);
    const result = await fn();
    if (adaptive) {
      state.successes++;
      if (state.successes % RECOVERY_SUCCESSES === 0) {
        state.spacingMs = Math.max(Math.round(state.spacingMs * 0.9), delayMs);
        state.cooldownMs = Math.max(Math.round(state.cooldownMs / 2), baseCooldown);
      }
    }
    return result;
  } finally {
    release();
  }
}

function decodeBody(buffer: Buffer, contentType: string | null): string {
  let charset = /charset\s*=\s*["']?([^"';\\s]+)/i.exec(contentType ?? '')?.[1]?.toLowerCase() ?? '';
  if (!charset) {
    const head = buffer.subarray(0, 2048).toString('latin1');
    charset = /charset\s*=\s*([\w-]+)/i.exec(head)?.[1]?.toLowerCase() ?? 'utf-8';
  }
  if (/^(win-?1251|cp1251|windows-1251|1251)$/.test(charset)) charset = 'windows-1251';
  if (charset === 'utf8') charset = 'utf-8';
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

const BLOCK_MARKERS = [
  'доступ ограничен',
  'проблема с ip',
  'showcaptcha',
  'smartcaptcha',
  'вы не робот',
  'подтвердите, что запросы отправляли вы',
  'проверка безопасности',
  'access denied',
  'ddos-guard',
  'слишком много запросов',
  'блокировка по ip',
  'are you a robot',
];

/** Определяет, что ответ — это страница блокировки/капчи. */
export function detectBlock(status: number, text: string): string | null {
  if (status === 403 || status === 429 || status === 503) {
    return `Доступ ограничен площадкой (HTTP ${status})`;
  }
  if (status === 502) {
    // 502 отдаёт наш же Xray, когда сервер выхода не отвечает: это сломанный выход,
    // а не ответ Авито — такой адрес надо менять, а не ждать паузу.
    return `Выход не отвечает (HTTP 502)`;
  }
  const head = text.slice(0, 10000).toLowerCase();
  for (const marker of BLOCK_MARKERS) {
    if (head.includes(marker)) return `Антибот-защита площадки: «${marker}»`;
  }
  if (text.length < 60000 && /captcha/i.test(text.slice(0, 40000))) {
    return 'Антибот-защита площадки: captcha';
  }
  return null;
}

export interface FetchTextOptions extends RateLimitOptions {
  /** Сколько раз уже меняли выход при 429 (внутреннее, для повтора). */
  rotations?: number;
  /** Адрес выхода, на котором получен 429 (внутреннее). */
  proxyUsed?: string | null;
  delayMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  accept?: string;
  skipRobots?: boolean;
  /** Куда писать подробности запроса (журнал источника в интерфейсе). */
  log?: (message: string) => void;
}

export interface FetchTextResult {
  text: string;
  status: number;
  url: string;
}

/** Площадки, которые открываются только в настоящем браузере. */
const BROWSER_HOSTS = new Set(['www.avito.ru', 'auto.ru']);
/** Авито без российского IP не открывается даже в браузере. */
const PROXY_REQUIRED_HOSTS = new Set(['www.avito.ru']);
const MAX_BROWSER_ATTEMPTS = 3;
/**
 * Откуда сайт вообще загрузился (прямо или через прокси) — чтобы при падении всех прокси
 * не сдаваться, если площадка открылась напрямую. Живёт только в памяти процесса.
 */
const knownGoodRoutes = new Map<string, string | null>();
/** Появление какого элемента означает, что страница загрузилась. */
const WAIT_SELECTORS: Record<string, string> = {
  'www.avito.ru': '[data-marker="item"], [data-marker="item-view/title-info"]',
  'auto.ru': '[data-seo="listing-item"]',
};
/** Признак полезного содержимого: без него ответ считается заглушкой защиты. */
const CONTENT_MARKERS: Record<string, RegExp> = {
  'www.avito.ru': /data-marker="item"|data-marker="item-view\//,
  'auto.ru': /data-seo="listing-item"/,
};

function looksLikeNotFound(text: string): boolean {
  return /А тут ничего|Страница не найдена|Объявление снято|Объявление не найдено/i.test(text.slice(0, 30_000));
}

/**
 * Загрузка страницы в браузере. Для Авито перебираются прокси из пула: площадка отвергает
 * часть адресов («проблема с IP»), такие прокси запоминаются и какое-то время не используются.
 */
async function fetchViaBrowser(url: string, host: string, opts: FetchTextOptions): Promise<FetchTextResult> {
  // Обязательный прокси (Авито) или площадка выбрана для пула через PROXY_FOR_SOURCES.
  const needsProxy = PROXY_REQUIRED_HOSTS.has(host) || (opts.viaProxy ?? false);
  const timeoutMs = Math.max(siteTimeoutMs(), 45_000);
  const tried = new Set<string>();
  let lastError: unknown = null;
  let lastBlocked: SourceBlockedError | null = null;
  let networkFailures = 0;

  for (let attempt = 0; attempt < MAX_BROWSER_ATTEMPTS; attempt++) {
    let proxy: string | null = null;
    if (needsProxy) {
      const exclude = new Set(tried);
      for (;;) {
        const candidate = pickProxy(host, exclude);
        if (!candidate) break;
        if (isProxyBlocked(candidate)) {
          exclude.add(candidate);
          continue;
        }
        proxy = candidate;
        break;
      }
      if (!proxy) break;
      tried.add(proxy);
    }
    opts.log?.(
      `Попытка ${attempt + 1}/${MAX_BROWSER_ATTEMPTS} в браузере${proxy ? ` через прокси ${proxy.replace(/^https?:\/\//, '')}` : ' напрямую'}: ${url}`,
    );

    try {
      const res = await browserFetch(url, {
        proxy,
        timeoutMs,
        signal: opts.signal,
        waitFor: WAIT_SELECTORS[host],
        // У Авито снимки есть во встроенном состоянии страницы, Авто.ру подгружает их при прокрутке.
        scroll: host === 'auto.ru',
      });
      // Страницы обеих площадок — сотни килобайт; короткий ответ или ответ без карточек
      // (и без признаков «не найдено») — заглушка защиты.
      const marker = CONTENT_MARKERS[host];
      const stub =
        !looksLikeNotFound(res.text) && (res.text.length < 20_000 || (marker && !marker.test(res.text)))
          ? 'Площадка вернула страницу без объявлений (антибот-защита)'
          : null;
      const blocked = detectBlock(res.status, res.text) ?? stub;
      if (blocked) {
        opts.log?.(`Отказ: ${blocked} (HTTP ${res.status}, ${(res.text.length / 1024).toFixed(0)} КБ)${proxy ? ` — прокси ${proxy.replace(/^https?:\/\//, '')} исключён` : ''}`);
        if (proxy) {
          markProxyBlocked(proxy);
          // Отказ площадки: туннель жив, но адрес попал под капчу/IP-блок. Пул исключит его
          // из первых попыток, но не будет считать мёртвым туннель.
          reportProxy(proxy, false, 'site');
        }
        lastBlocked = new SourceBlockedError(blocked, res.status, false);
        lastError = lastBlocked;
        continue;
      }
      opts.log?.(`Страница открылась: HTTP ${res.status}, ${(res.text.length / 1024).toFixed(0)} КБ${proxy ? ` через ${proxy.replace(/^https?:\/\//, '')}` : ''}`);
      clearNetworkFailure(host);
      if (proxy) reportProxy(proxy, true);
      knownGoodRoutes.set(host, proxy);
      if (proxy) opts.log?.(`Выход: ${proxy.replace(/^https?:\/\//, '')}`);
      // Авито отдаёт 439 и для обычных страниц, и для несуществующих.
      const status = res.status === 439 && looksLikeNotFound(res.text) ? 404 : res.status;
      if (status >= 400 && status !== 439) throw new HttpStatusError(`HTTP ${status} для ${url}`, status);
      return { text: res.text, status, url: res.url };
    } catch (err) {
      if (err instanceof HttpStatusError) throw err;
      opts.log?.(`Сбой сети${proxy ? ` через прокси ${proxy.replace(/^https?:\/\//, '')}` : ''}: ${errorMessage(err)}`);
      markNetworkFailure(host);
      if (proxy) {
        const network = isNetworkFailure(err);
        reportProxy(proxy, false, network ? 'network' : 'site');
        // Обрыв соединения — это мёртвый выход, а не каприз площадки: на минуту исключаем его,
        // чтобы следующие попытки шли через другой адрес, а не тратили 30–45 с на тот же труп.
        if (network) markProxyBlocked(proxy, 10);
      }
      networkFailures++;
      lastError = err;
    }
  }

  // Ни один адрес не ответил по сети — скорее всего, это перезапуск пула (проверка живости займёт минуту).
  // Тогда повторяем ещё раз, прежде чем сдаться, но только для авто.ру: у Авито каждый лишний заход
  // увеличивает шанс бана адреса.
  if (needsProxy && host !== 'www.avito.ru' && networkFailures > 0 && networkFailures >= tried.size) {
    await sleep(3_000 + Math.floor(Math.random() * 4_000));
    pickProxy(host);
  }

  if (needsProxy && knownGoodRoutes.has(host) && (tried.size === 0 || lastBlocked)) {
    // Прокси кончились, но раньше этот сайт открывался (напрямую или через другой прокси) — пробуем так.
    const route = knownGoodRoutes.get(host) ?? null;
    const res = await browserFetch(url, {
      proxy: route,
      timeoutMs,
      signal: opts.signal,
      waitFor: WAIT_SELECTORS[host],
      scroll: host === 'auto.ru',
    });
    const blocked = detectBlock(res.status, res.text) ?? null;
    if (!blocked) return { text: res.text, status: res.status, url: res.url };
  }
  if (lastBlocked) throw lastBlocked;
  if (needsProxy && tried.size === 0) {
    // Честная причина: пул может быть не пуст, а «непригоден по мнению пула» — и это разные вещи.
    const total = proxyPoolStatus().total;
    throw new SourceBlockedError(
      total > 0
        ? `Все ${total} выходов из пула помечены нерабочими (${poolSummary()}): ` +
          'проверьте VPN-выходы кнопкой «Проверить сейчас» в блоке «Бесплатные российские выходы»'
        : 'Нет доступных российских прокси для Авито: добавьте адреса в HTTPS_PROXY_LIST',
    );
  }
  // Обрыв связи (таймаут прокси и т. п.) блокировкой не считается: вызывающий код продолжит работу.
  throw new NetworkError(`Сетевая ошибка при загрузке страницы в браузере: ${errorMessage(lastError)}`);
}

/**
 * Вежливый HTTP-запрос: проверка robots.txt, пауза между запросами к хосту,
 * ограничение числа запросов за окно времени, декодирование windows-1251/utf-8,
 * детекция блокировок. Для Авито и Авто.ру страница загружается в браузере.
 */
export async function fetchText(url: string, opts: FetchTextOptions = {}): Promise<FetchTextResult> {
  const parsed = new URL(url);
  // Первая строка по каждому запросу: видно, куда именно идём. Дальше будут ответ и прокси.
  opts.log?.(`Запрос: ${url}`);
  // Хост только что не ответил по сети — не ждём межстраничную паузу (она бывает и 3 минуты)
  // ради заведомо неудачного запроса: сразу говорим, что связи нет и когда её проверять снова.
  const unreachable = NETWORK_FAILURE_KEEP_MS;
  const failedAt = networkFailures.get(parsed.host) ?? 0;
  if (failedAt && Date.now() - failedAt < unreachable) {
    throw new NetworkError(
      `Сайт не отвечает с ${new Date(failedAt).toLocaleTimeString('ru-RU')} — проверьте связь или прокси`,
    );
  }
  if (!opts.skipRobots) await robots.check(url);

  const delay = Math.max(opts.delayMs ?? config.requestDelayMs, await robots.crawlDelay(parsed.origin));

  if (BROWSER_HOSTS.has(parsed.host) && (await browserAvailable())) {
    return withHostLock(
      parsed.host,
      delay,
      opts.signal,
      opts,
      () => fetchViaBrowser(url, parsed.host, opts),
      opts.log,
    );
  }

  return withHostLock(parsed.host, delay, opts.signal, opts, async () => {
    const timeout = AbortSignal.timeout(siteTimeoutMs());
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

    let res: HttpResponse;
    try {
      res = await siteFetch(url, {
        headers: {
          'User-Agent': config.userAgent,
          'Accept-Language': 'ru-RU,ru;q=0.9',
          Accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...opts.headers,
        },
        redirect: 'follow',
        signal,
      });
    } catch (err) {
      const e = err as Error & { cause?: Error };
      const message = `${e?.message ?? err} ${e?.cause?.message ?? ''}`;
      if (/redirect count exceeded/i.test(message)) {
        throw new SourceBlockedError('Антибот-защита площадки: бесконечный редирект на капчу');
      }
      markNetworkFailure(parsed.host);
      if (e?.name === 'AbortError' || /aborted|timeout/i.test(message)) {
        throw new NetworkError(`Превышено время ожидания ответа: ${url}`);
      }
      throw new NetworkError(`Сетевая ошибка: ${message.trim()}`);
    }

    clearNetworkFailure(parsed.host);
    const buffer = Buffer.from(await res.arrayBuffer());
    const text = decodeBody(buffer, res.headers.get('content-type'));
    opts.log?.(`Ответ ${res.status}, ${(text.length / 1024).toFixed(0)} КБ: ${url}`);

    const blocked = detectBlock(res.status, text);
    if (blocked) {
      // 429 при настроенном окне — это лимит частоты: ставим паузу и продолжаем после неё.
      const retryable = res.status === 429 && ((opts.maxPerWindow ?? 0) > 0 || opts.adaptive === true);
      if (res.status === 429 && (opts.viaProxy ?? false) && (opts.rotations ?? 0) < config.proxyRotationsOn429) {
        // Лимит на этом адресе, но в пуле есть другие: повторяем запрос через другой выход,
        // не ставящую паузу на всю площадку. Пул закрепит за хостом новый прокси сам.
        const used = opts.proxyUsed ?? null;
        const next = pickProxy(parsed.host, used ? new Set([used]) : undefined);
        if (next && next !== used) {
          if (used) reportProxy(used, false);
          opts.log?.(
            `429 на этом выходе — пробую другой адрес (${(opts.rotations ?? 0) + 1} из ${config.proxyRotationsOn429})`,
          );
          return fetchText(url, {
            ...opts,
            rotations: (opts.rotations ?? 0) + 1,
            proxyUsed: next,
            // Повторяем сразу с другим адресом: общая пауза здесь не нужна.
            delayMs: Math.min(opts.delayMs ?? 0, 1500),
          });
        }
      }
      if (retryable) {
        const state = hostState(parsed.host);
        const now = Date.now();
        const baseCooldown = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
        // Повторная блокировка вскоре после предыдущей — ужесточаем паузу и темп.
        const recent = state.last429At > 0 && now - state.last429At < RECENT_429_MS;
        state.cooldownMs = recent ? Math.min(Math.max(state.cooldownMs, baseCooldown) * 2, MAX_COOLDOWN_MS) : baseCooldown;
        state.cooldownUntil = now + state.cooldownMs;
        state.last429At = now;
        state.successes = 0;
        if (opts.adaptive) {
          const base = state.spacingMs || delay;
          state.spacingMs = recent ? Math.min(base * 2, MAX_SPACING_MS) : Math.max(base, delay);
        }
        // Отклонённый запрос не считаем в окне.
        state.window.pop();
      }
      throw new SourceBlockedError(blocked, res.status, retryable);
    }
    if (!res.ok) throw new HttpStatusError(`HTTP ${res.status} для ${url}`, res.status);

    return { text, status: res.status, url: res.url };
  }, opts.log);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Сбрасывает состояние ограничителя (для тестов). */
export function resetRateLimits(): void {
  hostStates.clear();
  hostLocks.clear();
}
