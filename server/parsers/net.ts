import { ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { config } from '../config';

let dispatcher: ProxyAgent | undefined | null = null;

function getDispatcher(): ProxyAgent | undefined {
  if (dispatcher === null) {
    dispatcher = config.httpProxy ? new ProxyAgent(config.httpProxy) : undefined;
  }
  return dispatcher;
}

export type HttpResponse = Awaited<ReturnType<typeof undiciFetch>>;

/**
 * fetch через один прокси из `HTTPS_PROXY` / `HTTP_PROXY` (если он задан).
 * Используется для запросов, которые не должны идти через пул: robots.txt и
 * прочие служебные обращения.
 */
export function httpFetch(url: string, init: UndiciRequestInit = {}): Promise<HttpResponse> {
  const proxy = getDispatcher();
  return undiciFetch(url, proxy ? { ...init, dispatcher: proxy } : init);
}

/** «1.2.3.4:8080», «http://1.2.3.4:8080», «https://user:pass@host:3128» → нормализованный адрес. */
export function parseProxyList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const value = part.trim();
    if (!value) continue;
    const explicit = /^https?:\/\//i.test(value);
    const url = explicit ? value : `http://${value}`;
    try {
      const parsed = new URL(url);
      // Без схемы и без порта запись неоднозначна (это может быть и домен, и прокси) — пропускаем.
      if (!parsed.hostname || (!parsed.port && !explicit) || parsed.port === '0') continue;
      // href сохраняет логин и пароль прокси; убираем только завершающий слеш.
      const normalized = parsed.pathname === '/' && !parsed.search ? parsed.href.slice(0, -1) : parsed.href;
      if (!out.includes(normalized)) out.push(normalized);
    } catch {
      // Некорректная запись игнорируется.
    }
  }
  return out;
}

export interface ProxyState {
  url: string;
  /**
   * Годен ли выход: встаёт ли через него туннель до площадки.
   *
   * Раньше здесь учитывался и отказ площадки, и выходило противоречие: панель писала
   * «доступно 0 из 2», а рядом — «туннель встаёт у 2». При этом пул продолжал этими
   * адресами пользоваться. Теперь `ok` — это живость выхода; отказ площадки виден
   * отдельным полем `site` и сам по себе не делает выход недоступным.
   */
  ok: boolean;
  failures: number;
  checkedAt: number;
  /** Туннель до Авито встаёт (живой ли конфиг Xray). */
  tunnel: boolean;
  /** Последний раз площадка ответила без капчи/«проблемы с IP» (работает ли выход для сбора). */
  site: boolean;
}

export type ProxyChecker = (url: string) => Promise<boolean>;

/**
 * Пул прокси для запросов к площадкам. Один хост старается ходить через один и тот же
 * прокси (сессия), неисправные прокси исключаются и периодически проверяются снова.
 */
export class ProxyPool {
  private entries: ProxyState[];
  private readonly sticky = new Map<string, string>();
  private cursor = 0;

  constructor(urls: string[], private readonly check: ProxyChecker = checkProxy) {
    this.entries = urls.map((url) => ({
      url,
      ok: false,
      failures: 0,
      checkedAt: 0,
      tunnel: false,
      site: false,
    }));
  }

  get size(): number {
    return this.entries.length;
  }

  /** Выходы, через которые встаёт туннель до площадки (или она уже ответила без отказа). */
  get healthy(): number {
    return this.entries.filter((e) => e.tunnel || e.site || e.ok).length;
  }

  snapshot(): ProxyState[] {
    return this.entries.map((e) => ({ ...e }));
  }

  /**
   * Прокси для хоста. Порядок предпочтений:
   *   1. уже работавший на этой площадке (и не получавший от неё отказа),
   *   2. живой по туннелю и ещё не отвергнутый площадкой (например, сайт не проверялся),
   *   3. остальные живые — в том числе те, что когда-то получили отказ: отказ часто бывает
   *      временным, и лучше попробовать такой выход ещё раз, чем сообщить «прокси нет».
   * `exclude` — уже испробованные в этом запросе.
   */
  pick(host: string, exclude?: ReadonlySet<string>): string | null {
    if (this.entries.length === 0) return null;
    const usable = (entry: ProxyState) => !exclude?.has(entry.url);
    const current = this.sticky.get(host);
    const currentEntry = current ? this.entries.find((e) => e.url === current) : undefined;
    // Адрес, которому площадка только что отказала (failures > 0 при site = false),
    // закреплённым не считается: иначе хост продолжал бы ходить в тот же отказ.
    const usableForSite = (entry: ProxyState) => entry.site || entry.failures === 0;
    if (currentEntry?.ok && usable(currentEntry) && usableForSite(currentEntry)) return currentEntry.url;

    const tiers: ((entry: ProxyState) => boolean)[] = [
      (entry) => entry.site && entry.tunnel,
      (entry) => entry.tunnel && entry.failures === 0,
      (entry) => entry.tunnel,
      // Пул ещё не проверяли (например, только что подняли) — пробуем непроверенный адрес,
      // но не тот, про который уже точно известно, что туннель не встаёт.
      (entry) => entry.checkedAt === 0,
    ];
    for (const fits of tiers) {
      const n = this.entries.length;
      for (let i = 0; i < n; i++) {
        const entry = this.entries[(this.cursor + i) % n];
        if (!usable(entry) || !fits(entry)) continue;
        this.cursor = (this.cursor + i + 1) % n;
        this.sticky.set(host, entry.url);
        return entry.url;
      }
    }
    return null;
  }

  /**
   * Заменяет набор адресов (например, после пересборки списка выходов). Уже известные адреса
   * сохраняют своё состояние, новые появляются как непроверенные.
   */
  setUrls(urls: string[]): void {
    const known = new Map(this.entries.map((e) => [e.url, e]));
    const entries = urls.map(
      (url) => known.get(url) ?? { url, ok: false, failures: 0, checkedAt: 0, tunnel: false, site: false },
    );
    this.entries = entries;
    if (this.cursor >= entries.length) this.cursor = 0;
    for (const host of [...this.sticky.keys()]) {
      if (!entries.some((e) => e.url === this.sticky.get(host) && e.ok)) this.sticky.delete(host);
    }
  }

  report(url: string, ok: boolean, reason: 'site' | 'network' = 'site'): void {
    const entry = this.entries.find((e) => e.url === url);
    if (!entry) return;
    entry.checkedAt = Date.now();
    if (ok) {
      entry.ok = true;
      entry.site = true;
      entry.tunnel = true;
      entry.failures = 0;
      return;
    }
    entry.failures += 1;
    if (reason === 'network') {
      // Сеть не дошла: выход мёртв целиком (нет туннеля) — проверка живости это подтвердит.
      entry.ok = false;
      entry.tunnel = false;
      return;
    }
    // Площадка отказала (капча, «проблема с IP», 429): туннель при этом живой.
    // Выход не выкидываем и не считаем мёртвым — он ещё поработает, когда площадка остынет.
    entry.site = false;
    entry.ok = entry.tunnel;
  }

  /** Описание проверки адреса (для журнала: почему выход признан недоступным). */
  private notes = new Map<string, string>();

  note(url: string): string {
    return this.notes.get(url) ?? '';
  }

  /**
   * Принудительная проверка адресов (например, по кнопке в панели): без ожидания
   * десятиминутного срока. Возвращает число изменившихся статусов.
   */
  async recheck(urls?: string[]): Promise<number> {
    const targets = urls ? this.entries.filter((e) => urls.includes(e.url)) : this.entries;
    let changed = 0;
    await Promise.all(
      targets.map(async (entry) => {
        const was = entry.tunnel;
        const ok = await this.check(entry.url);
        this.notes.set(entry.url, ok ? 'Авито отвечает по туннелю' : 'выход не пропускает до Авито');
        entry.tunnel = ok;
        entry.ok = ok;
        if (!ok) entry.site = false;
        entry.checkedAt = Date.now();
        if (ok !== was) changed += 1;
      }),
    );
    return changed;
  }

  /** Проверяет недоступные и давно не проверявшиеся прокси; возвращает число смен статуса. */
  async refresh(maxAgeMs = 10 * 60_000): Promise<number> {
    const now = Date.now();
    const due = this.entries.filter((e) => !e.ok || now - e.checkedAt > maxAgeMs);
    let changed = 0;
    await Promise.all(
      due.map(async (entry) => {
        const was = entry.ok;
        const ok = await this.check(entry.url);
        this.notes.set(entry.url, ok ? 'Авито отвечает по туннелю' : 'выход не пропускает до Авито');
        entry.tunnel = ok;
        entry.ok = ok;
        if (!ok) entry.site = false;
        entry.checkedAt = Date.now();
        if (ok !== was) changed += 1;
      }),
    );
    return changed;
  }
}

const agents = new Map<string, ProxyAgent>();

function agentFor(proxyUrl: string): ProxyAgent {
  let agent = agents.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent({ uri: proxyUrl, connect: { timeout: 10_000 } });
    agents.set(proxyUrl, agent);
  }
  return agent;
}

/**
 * Жива ли связка «прокси → Авито». Проверяем тем же способом, каким проверяются VPN-выходы
 * при подъёме (CONNECT-туннель), а не запросом на посторонний сайт: иначе один и тот же выход
 * проходил браузерную проверку и одновременно числился «недоступным» в пуле — именно это давало
 * «рабочих выходов: 6 из 12» и сразу следом «доступно 0 из 6».
 */
export async function checkProxy(proxyUrl: string, timeoutMs = 6_000): Promise<boolean> {
  const result = await probeTunnel(proxyUrl, 'www.avito.ru:443', timeoutMs, { tls: true, host: 'www.avito.ru' });
  return result.ok;
}

/**
 * Быстрая проверка локального выхода (Xray) без браузера: открываем CONNECT-туннель до Авито.
 * Так видно, что конфиг живой и туннель до площадки встаёт, за доли секунды вместо десятков
 * секунд на загрузку страницы в Chromium. Что именно отдаёт Авито по TLS, проверяет браузер —
 * но только у тех выходов, что прошли эту проверку.
 */
export function probeTunnel(
  proxyUrl: string,
  target = 'www.avito.ru:443',
  timeoutMs = 6_000,
  /**
   * Проверить работу насквозь: после установки туннеля выполнить в нём TLS-рукопожатие и
   * HTTP-запрос (по умолчанию — HEAD /). `ok` тогда значит «Авито действительно ответило»,
   * а не «локальный Xray согласился открыть туннель». Это и было причиной «туннель есть,
   * но не работает»: Xray отвечал «туннель есть» и когда сервер выхода уже мёртв.
   */
  via: { tls: boolean; host: string } = { tls: false, host: '' },
): Promise<{ ok: boolean; note: string; ms: number; stage?: 'tunnel' | 'tls' | 'http' }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (ok: boolean, note: string, stage?: 'tunnel' | 'tls' | 'http') => {
      settled = true;
      socket.destroy();
      resolve({ ok, note, ms: Date.now() - started, stage });
    };
    let settled = false;
    /** Где сейчас проверка: туннель → TLS → ответ площадки. */
    let stage: 'tunnel' | 'tls' | 'http' = 'tunnel';
    let socket: ReturnType<typeof netConnect>;
    try {
      const parsed = new URL(proxyUrl);
      socket = netConnect({ host: parsed.hostname, port: Number(parsed.port || 80) });
    } catch (err) {
      resolve({ ok: false, note: (err as Error).message, ms: Date.now() - started });
      return;
    }
    // Сообщаем не просто «таймаут», а на каком шаге он наступил: «туннель есть, но TLS молчит» —
    // это именно то состояние, которое раньше выглядело как рабочий выход.
    socket.setTimeout(timeoutMs, () => {
      const seconds = Math.round(timeoutMs / 1000);
      if (stage === 'tls') done(false, `туннель есть, но TLS не ответил за ${seconds} с`, 'tls');
      else if (stage === 'http') done(false, `туннель и TLS есть, но ответа Авито нет за ${seconds} с`, 'http');
      else done(false, `таймаут ${seconds} с`, 'tunnel');
    });
    socket.once('connect', () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
      let buffer = '';
      socket.on('data', (chunk: Buffer) => {
        if (stage !== 'tunnel') return;
        buffer += chunk.toString('latin1');
        const line = buffer.split('\r\n')[0];
        if (!/^\S+ \d{3}/.test(line)) return;
        const code = Number(line.split(' ')[1]);
        if (code !== 200) {
          done(false, `прокси ответил HTTP ${code}`, 'tunnel');
          return;
        }
        if (!via.tls) {
          done(true, 'туннель есть', 'tunnel');
          return;
        }
        // Туннель открыт — теперь проверяем его насквозь: TLS и ответ площадки.
        stage = 'tls';
        socket.removeAllListeners('data');
        // Проверяем не подлинность сертификата, а то, что туннель действительно ведёт на Авито:
        // самоподписанный сертификат от подмены в публичном Wi-Fi здесь ничего не защищает,
        // а рукопожатие и ответ площадки — защищают от «мёртвого» выхода.
        const secure = tlsConnect({ socket, servername: via.host, rejectUnauthorized: false });
        secure.once('error', (err) => {
          const code = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
          done(false, `туннель есть, но TLS не прошёл: ${code}`, 'tls');
        });
        secure.once('secureConnect', () => {
          stage = 'http';
          secure.write(`HEAD / HTTP/1.1\r\nHost: ${via.host}\r\nConnection: close\r\n\r\n`);
        });
        let head = '';
        secure.on('data', (chunk: Buffer) => {
          if (stage !== 'http') return;
          head += chunk.toString('latin1');
          const status = /^HTTP\/1\.[01] (\d{3})/.exec(head);
          if (!status) return;
          const httpCode = Number(status[1]);
          // 403/429/503 — площадка ответила и отказала; это тоже живой туннель.
          done(
            httpCode > 0,
            httpCode < 400 ? 'Авито ответило по туннелю' : `Авито ответило HTTP ${httpCode}`,
            'http',
          );
          secure.destroy();
        });
      });
    });
    socket.once('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
      done(false, String(code));
    });
  });
}

/**
 * Ошибка связи с прокси или через прокси. Отмена пользователем (AbortError) ошибкой
 * прокси не считается; таймаут запроса — считается (прокси слишком медленный).
 */
export function isProxyFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string; code?: string; cause?: unknown };
  if (e.name === 'AbortError') return false;
  if (e.name === 'TimeoutError') return true;
  const cause = e.cause as { code?: string; message?: string } | undefined;
  const code = cause?.code ?? e.code ?? '';
  const message = `${e.message ?? ''} ${cause?.message ?? ''}`;
  if (/^(ECONN|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_)/.test(code)) return true;
  return /proxy response|tunnel|socket hang up/i.test(message);
}

function failureReason(err: unknown): string {
  if (!err || typeof err !== 'object') return 'ошибка связи';
  const e = err as { message?: string; cause?: unknown };
  const cause = e.cause as { message?: string; code?: string } | undefined;
  return cause?.message ?? cause?.code ?? e.message ?? 'ошибка связи';
}

let pool: ProxyPool | null = null;
let healthTimer: NodeJS.Timeout | null = null;
let lastDirectLog = 0;
const MAX_PROXY_ATTEMPTS = 3;

function log(message: string): void {
  console.log(`[proxy] ${message}`);
}

/** Создаёт пул из `HTTPS_PROXY_LIST`, проверяет прокси и запускает фоновую проверку. */
export async function initProxyPool(): Promise<void> {
  const urls = parseProxyList(config.httpProxyList);
  if (urls.length === 0) return;
  pool = new ProxyPool(urls);
  await pool.refresh();
  log(`доступно ${pool.healthy} из ${pool.size}`);
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = setInterval(() => {
    void pool?.refresh().then((changed) => {
      if (changed > 0 && pool) log(`доступно ${pool.healthy} из ${pool.size}`);
    });
  }, 3 * 60_000);
  healthTimer.unref();
}

export function stopProxyPool(): void {
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = null;
}

function mask(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.username ? '***@' : ''}${parsed.host}`;
  } catch {
    return url;
  }
}

/**
 * Обновляет набор адресов пула на лету (VPN-выходы приходят и уходят). Пул создаётся,
 * если его ещё не было, и новые адреса сразу проверяются.
 */
export async function updateProxyList(urls: string[]): Promise<{ total: number; healthy: number }> {
  if (urls.length === 0) {
    // Список опустел (выходы умерли) — пул тоже должен опустеть, иначе он навсегда
    // остаётся в состоянии «0 из 2» с мёртвыми адресами.
    if (pool) pool.setUrls([]);
    return { total: 0, healthy: 0 };
  }
  if (!pool) pool = new ProxyPool(urls);
  else pool.setUrls(urls);

  // Только что появившиеся адреса (новые выходы VPN) не должны ждать следующего цикла:
  // проверяем все непроверенные, а не только те, что «давно не проверялись».
  const fresh = pool.snapshot().some((e) => e.checkedAt === 0);
  if (fresh) await pool.recheck();
  else await pool.refresh();

  const result = { total: pool.size, healthy: pool.healthy };
  log(poolSummary());
  return result;
}

/** Ручная проверка адресов пула (кнопка «Проверить» в панели). */
export async function recheckProxies(): Promise<{ total: number; healthy: number }> {
  if (!pool) return { total: 0, healthy: 0 };
  await pool.recheck();
  log(poolSummary());
  return { total: pool.size, healthy: pool.healthy };
}

/**
 * Человеческая сводка пула. Считает по-разному мёртвые выходы (туннель не встаёт) и выходы,
 * которым отказала площадка: «доступно 0 из 6; туннель есть у 6, площадка отказывает всем»
 * — это разные состояния, и путать их нельзя (на этом и вырос вопрос «где доступ»).
 */
export function poolSummary(): string {
  if (!pool) return 'пул прокси пуст';
  const entries = pool.snapshot();
  const dead = entries.filter((e) => !e.tunnel);
  const refused = entries.filter((e) => e.tunnel && !e.site);
  const parts = [`доступно ${pool.healthy} из ${pool.size}`];
  if (dead.length > 0) {
    parts.push(
      `не отвечают ${dead.length}: ` +
        dead
          .slice(0, 3)
          .map((e) => `${e.url.replace('http://', '')} — ${pool?.note(e.url) || 'нет ответа'}`)
          .join(', '),
    );
  }
  if (refused.length > 0) {
    parts.push(`туннель есть, но площадка отказала ${refused.length} (пробуем их снова при следующем запросе)`);
  }
  return parts.join('; ');
}

/** Адреса, которые сейчас в пуле (для отладки и интерфейса). */
export function proxyPoolUrls(): string[] {
  return pool?.snapshot().map((e) => e.url) ?? [];
}

/** Состояние пула для интерфейса. */
export function proxyPoolStatus(): {
  total: number;
  healthy: number;
  checkedAt: number;
  proxies: { url: string; ok: boolean; note: string; tunnel: boolean; site: boolean; checkedAt: number }[];
} {
  if (!pool) return { total: 0, healthy: 0, checkedAt: 0, proxies: [] };
  const entries = pool.snapshot();
  return {
    total: pool.size,
    healthy: pool.healthy,
    // Когда пул проверяли в последний раз: по панели видно, свежие ли цифры.
    checkedAt: entries.reduce((max, e) => Math.max(max, e.checkedAt), 0),
    proxies: entries.map((e) => ({
      url: mask(e.url),
      ok: e.ok,
      note: pool?.note(e.url) ?? '',
      tunnel: e.tunnel,
      site: e.site,
      checkedAt: e.checkedAt,
    })),
  };
}

/** Сколько выходов отвечают по туннелю, но площадка им отказала — для честной формулировки в интерфейсе. */
export function proxyTunnelOnly(): number {
  return pool?.snapshot().filter((e) => e.tunnel && !e.site).length ?? 0;
}

/** Прокси из пула для хоста (`exclude` — уже испробованные); null, если пула нет. */
export function pickProxy(host: string, exclude?: ReadonlySet<string>): string | null {
  return pool?.pick(host, exclude) ?? null;
}

/** Сообщает пулу результат запроса через прокси. */
export function reportProxy(url: string, ok: boolean, reason: 'site' | 'network' = 'site'): void {
  pool?.report(url, ok, reason);
}

export function hasHttpProxy(): boolean {
  return Boolean(config.httpProxy) || (pool?.size ?? 0) > 0;
}

/** Таймаут запроса к площадке: через пул прокси ответы приходят заметно дольше. */
export function siteTimeoutMs(): number {
  return pool && pool.size > 0 ? Math.max(config.requestTimeoutMs, config.proxyRequestTimeoutMs) : config.requestTimeoutMs;
}

/**
 * Запрос к площадке. Если задан пул прокси, запрос идёт через него: сначала через
 * закреплённый за хостом прокси, при ошибке связи — через следующий. Если пул пуст
 * или ни один прокси не доступен — напрямую (или через `HTTPS_PROXY`).
 */
export async function siteFetch(url: string, init: UndiciRequestInit = {}): Promise<HttpResponse> {
  if (!pool || pool.size === 0) return httpFetch(url, init);
  const host = new URL(url).host;
  const tried = new Set<string>();
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_PROXY_ATTEMPTS; attempt++) {
    const proxy = pool.pick(host, tried);
    if (!proxy) break;
    tried.add(proxy);
    try {
      const res = await undiciFetch(url, { ...init, dispatcher: agentFor(proxy) });
      pool.report(proxy, true);
      return res;
    } catch (err) {
      if (!isProxyFailure(err)) throw err;
      lastError = err;
      pool.report(proxy, false, 'network');
      const reason = failureReason(err);
      log(`${mask(proxy)} недоступен (${reason}), доступно ${pool.healthy} из ${pool.size}`);
    }
  }

  if (lastError) throw lastError;
  // Ни один прокси не доступен — пробуем напрямую (не чаще одной записи в минуту).
  if (Date.now() - lastDirectLog > 60_000) {
    lastDirectLog = Date.now();
    log(`нет пригодных прокси (${poolSummary()}) — запрос напрямую`);
  }
  return httpFetch(url, init);
}
