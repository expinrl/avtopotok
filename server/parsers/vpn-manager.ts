// Менеджер российских выходов: сам скачивает бесплатные VPN-подписки igareck/vpn-configs-for-russia,
// поднимает для каждого конфига локальный HTTP-прокси через Xray и проверяет их настоящим браузером.
// Работает по кругу, пока сервер запущен: адреса выгорают — менеджер поднимает новые.
import { spawn, type ChildProcess } from 'node:child_process';
import { get as httpsGet } from 'node:https';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import path from 'node:path';
import { config, rootDir } from '../config';
import { isRunning } from './registry';
import { pushLog } from './logs';
import { probeTunnel } from './net';
import { parseSubscriptionStats, type SubscriptionStats, type VpnConfig } from './vpn-configs';

export interface VpnCheck {
  name: string;
  port: number;
  ok: boolean;
  cards: number;
  status: number;
  checkedAt: number;
  note: string;
}

export interface VpnState {
  enabled: boolean;
  xray: string | null;
  subscriptions: string[];
  fetchedAt: number;
  lastRunAt: number;
  lastRunMs: number;
  running: boolean;
  configs: number;
  ports: number[];
  checks: VpnCheck[];
  lastError: string | null;
  nextRunAt: number;
  /** Сколько проверено за последние сутки (грубая оценка нагрузки). */
  checksTotal: number;
  /** Сколько конфигов реально было в подписках (до лимита VPN_MAX_CONFIGS). */
  configsInSubscriptions: number;
  /** Лимит конфигов на цикл (VPN_MAX_CONFIGS). */
  maxConfigs: number;
  /** Сколько живых выходов проверяется браузером за цикл (VPN_BROWSER_CHECKS). */
  browserChecks: number;
  /** Сколько выходов прошли быстрый тест туннеля в последнем цикле. */
  tunnels: number;
  /**
   * По каждой подписке: строк, кандидатов, разобрано, что отброшено — и главное,
   * сколько из этого файла реально проверено и сколько выходов работает.
   * В интерфейсе под именем файла показываем «найдено / рабочие».
   */
  subscriptionsInfo: {
    url: string;
    ok: boolean;
    error: string | null;
    bytes: number;
    lines: number;
    candidates: number;
    parsed: number;
    /** Сколько выходов из этого файла попали в цикл проверки (до лимита VPN_MAX_CONFIGS). */
    checked: number;
    /** Сколько из них признаны рабочими в последнем цикле. */
    working: number;
    skipped: Record<string, number>;
    samples: string[];
  }[];
}

type Checker = (port: number) => Promise<{ cards: number; status: number; note: string }>;
/** Быстрая проверка выхода до браузера: встаёт ли туннель до Авито. */
type TunnelProbe = (proxyUrl: string) => Promise<{ ok: boolean; note: string; ms: number }>;

const state: VpnState = {
  enabled: Boolean(config.vpnSubscriptions),
  xray: null,
  subscriptions: [],
  fetchedAt: 0,
  lastRunAt: 0,
  lastRunMs: 0,
  running: false,
  configs: 0,
  ports: [],
  checks: [],
  lastError: null,
  nextRunAt: 0,
  checksTotal: 0,
  configsInSubscriptions: 0,
  maxConfigs: config.vpnMaxConfigs,
  browserChecks: config.vpnBrowserChecks,
  tunnels: 0,
  subscriptionsInfo: [],
};

/** Какой файл подписки дал конфиг: по этому ключу результат проверки раскладывается по файлам. */
const fileOf = new Map<string, string>();

/**
 * Раскладывает итог проверки по файлам подписок: под именем файла в интерфейсе должно быть
 * «найдено / рабочие», а не общий список причин отказа.
 */
function tallyByFile(): void {
  for (const info of state.subscriptionsInfo) {
    info.working = 0;
  }
  const byUrl = new Map(state.subscriptionsInfo.map((info) => [info.url, info]));
  for (const check of state.checks) {
    if (!check.ok) continue;
    const url = fileOf.get(check.name);
    const info = url ? byUrl.get(url) : undefined;
    if (info) info.working++;
  }
}

const children = new Map<number, ChildProcess>();
let timer: NodeJS.Timeout | null = null;
let stopped = true;
let checker: Checker | null = null;
let tunnelProbe: TunnelProbe | null = null;
/** Поколение запусков: позволяет прервать устаревший цикл при остановке. */
let generation = 0;

function log(message: string): void {
  console.log(`[vpn] ${message}`);
}

/**
 * Запись, которую видно и в консоли, и в журнале площадки в интерфейсе: про выходы спрашивают
 * именно там, а `docker logs` без копии в журнал выглядел противоречиво («6 рабочих» и «0 из 6»).
 */
function logSource(message: string): void {
  // pushLog сам печатает строку в консоль — отдельный log() давал каждую строку дважды.
  pushLog('vpn', message);
}

/** Каталог с бинарником Xray (`XRAY_PATH` или `<проект>/vendor/xray/xray`). */
export function xrayPath(): string | null {
  const candidate = config.xrayPath ? path.resolve(rootDir, config.xrayPath) : path.join(rootDir, 'vendor', 'xray', 'xray');
  return existsSync(candidate) ? candidate : null;
}

function workDir(): string {
  const dir = path.join(rootDir, 'data', 'vpn');
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------------------
// Подписки
// ---------------------------------------------------------------------------

/**
 * Зеркало подписки для `fetch`, который в Node капризен к githubusercontent.
 * `https://raw.githubusercontent.com/o/r/b/file` → `https://api.github.com/repos/o/r/contents/file?ref=b`.
 * Пробуем сначала сам адрес, потом зеркало: у кого-то открывается одно, у кого-то другое.
 */
export function subscriptionMirror(url: string): string | null {
  const match = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url);
  if (!match) return null;
  const [, owner, repo, branch, file] = match;
  return `https://api.github.com/repos/${owner}/${repo}/contents/${file}?ref=${branch}`;
}

function getText(url: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { headers: { 'User-Agent': 'avtopotok', Accept: 'application/vnd.github.raw' } }, (res) => {
      if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode ?? '—'} при загрузке подписки`));
        return;
      }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve(text));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`таймаут ${Math.round(timeoutMs / 1000)} с`)));
    req.on('error', reject);
  });
}

async function fetchSubscription(url: string): Promise<string> {
  const candidates = [url, subscriptionMirror(url)].filter((value): value is string => Boolean(value));
  let lastError: unknown = null;
  let text = '';
  for (const candidate of candidates) {
    try {
      text = await getText(candidate);
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  // Некоторые подписки отдают base64-список, а не строки vless://.
  if (!/^(vless|vmess|trojan|ss):\/\//m.test(text)) {
    try {
      const decoded = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (/^(vless|vmess|trojan|ss):\/\//m.test(decoded)) return decoded;
    } catch {
      // не base64 — отдаём как есть
    }
  }
  return text;
}

/**
 * Скачивает подписки и разбирает их в конфиги Xray (не больше `limit` штук).
 * Диагностика по каждой подписке сохраняется в состоянии: в интерфейсе видно, сколько строк
 * было в файле, сколько разобралось и что отброшено — это отвечает на вопрос «почему так мало».
 */
export async function loadConfigs(): Promise<VpnConfig[]> {
  const urls = state.subscriptions;
  if (urls.length === 0) return [];
  const seen = new Set<string>();
  const configs: VpnConfig[] = [];
  const info: VpnState['subscriptionsInfo'] = [];
  for (const url of urls) {
    let text = '';
    try {
      text = await fetchSubscription(url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`подписка не загрузилась: ${url} — ${message}`);
      state.lastError = `Подписка не загрузилась: ${message}`;
      info.push({
        url,
        ok: false,
        error: message,
        bytes: 0,
        lines: 0,
        candidates: 0,
        parsed: 0,
        checked: 0,
        working: 0,
        skipped: {},
        samples: [],
      });
      continue;
    }
    const stats: SubscriptionStats = parseSubscriptionStats(text);
    const before = configs.length;
    for (const item of stats.configs) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      configs.push(item);
      fileOf.set(item.name, url);
    }
    // Файл может быть больше лимита на цикл: тогда проверятся не все выходы из него,
    // и это должно быть видно именно у файла, а не только в общей строке.
    const fromFile = configs.length - before;
    const room = Math.max(0, config.vpnMaxConfigs - before);
    const checked = Math.min(fromFile, room);
    log(
      `подписка ${new URL(url).pathname.split('/').pop() ?? url}: строк ${stats.lines}, ` +
        `похожих на конфиг ${stats.candidates}, разобрано ${stats.parsed}, ` +
        `в проверку ${checked}${checked < fromFile ? ` из ${fromFile} (лимит VPN_MAX_CONFIGS)` : ''}`,
    );
    if (checked < fromFile) {
      log(`  за цикл проверяем только ${checked} выходов: поднимите VPN_MAX_CONFIGS, если нужно больше`);
    }
    for (const sample of stats.samples) log(`  пример: ${sample}`);
    info.push({
      url,
      ok: true,
      error: null,
      bytes: text.length,
      lines: stats.lines,
      candidates: stats.candidates,
      parsed: stats.parsed,
      checked,
      working: 0,
      skipped: stats.skipped,
      samples: stats.samples,
    });
  }
  state.fetchedAt = Date.now();
  state.configsInSubscriptions = configs.length;
  state.subscriptionsInfo = info;
  state.configs = Math.min(configs.length, config.vpnMaxConfigs);
  if (configs.length > config.vpnMaxConfigs) {
    log(
      `в подписках ${configs.length} конфигов, за цикл проверяем ${config.vpnMaxConfigs} ` +
        `(меняется в .env: VPN_MAX_CONFIGS)`,
    );
  }
  return configs.slice(0, config.vpnMaxConfigs);
}

// ---------------------------------------------------------------------------
// Xray: один процесс на конфиг, локальный HTTP-прокси на 127.0.0.1:<порт>
// ---------------------------------------------------------------------------

function startXray(binary: string, item: VpnConfig): void {
  if (children.has(item.port)) return;
  const file = path.join(workDir(), `cfg-${item.port}.json`);
  writeFileSync(file, JSON.stringify(item.config));
  const child = spawn(binary, ['run', '-c', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.set(item.port, child);
  let tail = '';
  const collect = (chunk: Buffer) => {
    tail = (tail + chunk.toString()).slice(-600);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  child.on('exit', (code) => {
    children.delete(item.port);
    if (code && code !== 0 && !stopped) log(`xray :${item.port} завершился (${code}): ${tail.split('\n').slice(-2).join(' ')}`);
  });
}

function stopXray(port: number): void {
  const child = children.get(port);
  if (!child) return;
  children.delete(port);
  child.kill('SIGKILL');
}

function stopAll(): void {
  for (const port of [...children.keys()]) stopXray(port);
}

function localProxy(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** Проверка по TCP: отвечает ли локальный HTTP-прокси. */
async function waitForPort(port: number, timeoutMs = 8_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = new Socket();
      socket.setTimeout(1_500);
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => resolve(false));
      socket.connect(port, '127.0.0.1');
    });
    if (ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Проверка выходов
// ---------------------------------------------------------------------------

/**
 * Проверка прокси и сбор объявлений не должны идти одновременно: у площадок есть лимит на число
 * одновременных страниц с одного IP, и параллельные заходы получают ERR_PROXY_CONNECTION_FAILED.
 * Поэтому проверка ждёт, пока освободятся источники.
 */
async function waitForIdleSources(maxWaitMs = 10 * 60_000): Promise<void> {
  const started = Date.now();
  let waited = false;
  // Дром не мешает: он работает через собственный пул и подолгу (пауза между запросами 3 минуты),
  // а проверка выходов нужна в первую очередь Авито и Авто.ру.
  while (isRunning('avito') || isRunning('autoru')) {
    if (Date.now() - started > maxWaitMs) return;
    if (!waited) {
      log('ждём окончания сбора объявлений, чтобы не мешать источникам');
      waited = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  if (waited) log('источники освободились, проверяем выходы');
}

/** Проверка по умолчанию: настоящий браузер открывает список Авито через локальный прокси. */
async function browserCheck(port: number): Promise<{ cards: number; status: number; note: string }> {
  const { browserFetch } = await import('./browser');
  const res = await browserFetch('https://www.avito.ru/all/avtomobili/s_probegom/kia', {
    proxy: localProxy(port),
    timeoutMs: 45_000,
    waitFor: '[data-marker="item"], [data-marker="view"]',
    waitTimeoutMs: 20_000,
  });
  const cards = res.text.split('data-marker="item"').length - 1;
  const note = cards > 0 ? 'Авито открылся' : `${res.text.length} символов без карточек`;
  return { cards: cards > 0 ? cards : 0, status: res.status, note };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = index++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Один цикл: скачать подписки → поднять Xray → проверить браузером → вернуть порты рабочих выходов.
 * Рабочие порты попадают в пул прокси как `http://127.0.0.1:<порт>`.
 */
export async function refreshVpnExits(): Promise<number[]> {
  if (!state.enabled) return [];
  const binary = xrayPath();
  state.xray = binary;
  if (!binary) {
    state.lastError = 'Бинарник Xray не найден: положите его в vendor/xray/xray или задайте XRAY_PATH';
    return [];
  }
  const generationAtStart = generation;
  state.running = true;
  state.lastRunAt = Date.now();
  const started = Date.now();
  try {
    const configs = await loadConfigs();
    if (configs.length === 0) {
      state.lastError = 'В подписках не нашлось поддерживаемых конфигов';
      return [];
    }
    log(`конфигов в подписках: ${configs.length}`);

    // Поднимаем всё, чего ещё нет.
    for (const item of configs) startXray(binary, item);
    const ready = (
      await mapLimit(configs, 32, async (item) => ((await waitForPort(item.port, 5_000)) ? item : null))
    ).filter((item): item is VpnConfig => item != null);
    log(`Xray поднялся на ${ready.length} портах`);

    // Этап 1: туннель. Дёшево (миллисекунды на выход) и отсекает мёртвые конфиги,
    // не запуская для них браузер: раньше каждый из них стоил до 45 секунд.
    const probe = tunnelProbe ?? ((proxyUrl: string) => probeTunnel(proxyUrl));
    const tunnelled = await mapLimit(ready, Math.max(8, config.vpnCheckConcurrency * 4), async (item) => {
      const result = await probe(localProxy(item.port));
      if (!result.ok) {
        log(`выход ${item.name} (:${item.port}) не поднялся — ${result.note} (${result.ms} мс)`);
        return null;
      }
      return item;
    });
    const alive = tunnelled.filter((item): item is VpnConfig => item != null);
    state.tunnels = alive.length;
    log(`туннель встал у ${alive.length} из ${ready.length} выходов за ${Math.round((Date.now() - started) / 1000)} с`);

    if (alive.length === 0) {
      state.lastError = 'Ни один выход не поднялся: конфиги в подписках нерабочие или подписки недоступны';
      return [];
    }

    // Этап 2: браузер — только у живых и не у всех: он дорогой (десятки секунд на выход),
    // а пулу хватает нескольких проверенных. Остальные живые идут в пул без браузерной проверки:
    // если площадка их отвергнет, пул это увидит сам и переключится.
    if (!checker) await waitForIdleSources();
    const check = checker ?? browserCheck;
    // 0 — браузером не проверяем вовсе (только туннель): полезно, если Авито не собираем.
    const browserLimit = Math.max(0, config.vpnBrowserChecks);
    // browserLimit 0 — не проверяем браузером никого: все живые идут в пул без проверки.
    const toVerify = browserLimit === 0 ? [] : alive.slice(0, browserLimit);
    const unverified = alive.slice(browserLimit);
    if (unverified.length > 0) {
      log(`браузером проверяем ${toVerify.length} выходов, ещё ${unverified.length} живых идут в пул без проверки`);
    }
    const checks = await mapLimit(toVerify, Math.max(1, config.vpnCheckConcurrency), async (item) => {
      const began = Date.now();
      let result: VpnCheck;
      try {
        const out = await check(item.port);
        result = {
          name: item.name,
          port: item.port,
          ok: out.cards > 0,
          cards: out.cards,
          status: out.status,
          checkedAt: Date.now(),
          note: `${out.note} · ${Math.round((Date.now() - began) / 1000)} с`,
        };
      } catch (err) {
        result = {
          name: item.name,
          port: item.port,
          ok: false,
          cards: 0,
          status: 0,
          checkedAt: Date.now(),
          note: String((err as Error).message).replace(/\s+/g, ' ').slice(0, 120),
        };
      }
      return result;
    });

    // Живые, но не проверенные браузером: в пул они идут, но в журнале честно помечены —
    // «годен» значит «браузер открыл Авито», а не «мы не смотрели».
    checks.push(
      ...unverified.map((item) => ({
        name: item.name,
        port: item.port,
        ok: true,
        cards: 0,
        status: 0,
        checkedAt: Date.now(),
        note: 'туннель есть, браузером не проверялся',
      })),
    );

    if (generation !== generationAtStart) return []; // менеджер остановили
    state.checks = checks;
    state.checksTotal += checks.length;
    state.maxConfigs = config.vpnMaxConfigs;
    state.ports = checks.filter((c) => c.ok).map((c) => c.port);
    state.lastError = null;
    tallyByFile();

    // Итог в журнал источника: что именно проверяли и чем закончилось по каждому выходу.
    // «Рабочий» = браузер открыл Авито (карточки). «Туннель есть» — до площадки дошли, но карточек нет.
    const verified = checks.filter((c) => !c.note.startsWith('туннель есть, браузером'));
    const opened = verified.filter((c) => c.ok);
    const browserFailed = verified.filter((c) => !c.ok);
    for (const info of state.subscriptionsInfo) {
      if (!info.ok) continue;
      const name = info.url.split('/').pop() ?? info.url;
      logSource(
        `  ${name}: найдено ${info.parsed}, в проверке ${info.checked}, рабочих ${info.working}` +
          (info.checked === 0 && config.vpnMaxConfigs < state.configsInSubscriptions
            ? ' — файл не попал в цикл: лимит VPN_MAX_CONFIGS'
            : ''),
      );
    }
    for (const line of [
      `Проверка выходов: серверов в подписках ${state.configsInSubscriptions}, поднялось ${ready.length}, туннель встал у ${alive.length}`,
      verified.length > 0
        ? `  браузером проверено ${verified.length}: Авито открылся у ${opened.length}` +
          (browserFailed.length > 0
            ? `; не открылся у ${browserFailed.length}: ${browserFailed
                .slice(0, 4)
                .map((c) => `${c.name} (${c.note.slice(0, 70)})`)
                .join('; ')}`
            : '')
        : `  браузером не проверяли (VPN_BROWSER_CHECKS=0): выходы приняты по туннелю до Авито`,
      `  в пул без браузерной проверки: ${unverified.length} (туннель есть, карточки не смотрели)`,
      `  рабочих выходов в пуле: ${state.ports.length}`,
    ]) {
      if (line) logSource(line);
    }

    // Гасим те, что не прошли проверку, — чтобы не держать десятки процессов.
    for (const item of configs) {
      if (!state.ports.includes(item.port)) stopXray(item.port);
    }

    state.lastRunMs = Date.now() - started;
    log(
      `рабочих выходов: ${state.ports.length} из ${checks.length} — ` +
        checks
          .filter((c) => c.ok)
          .map((c) => `${c.name} (:${c.port})`)
          .join(', '),
    );
    return state.ports;
  } catch (err) {
    state.lastError = (err as Error).message;
    log(`ошибка обновления: ${state.lastError}`);
    return [];
  } finally {
    state.running = false;
  }
}

/** Периодическое обновление выходов; вызывается при старте сервера. */
export async function startVpnManager(
  onExits: (ports: number[]) => void,
  customChecker?: Checker,
  customTunnelProbe?: TunnelProbe,
): Promise<void> {
  state.subscriptions = (config.vpnSubscriptions ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  state.enabled = state.subscriptions.length > 0;
  if (!state.enabled) return;
  stopped = false;
  checker = customChecker ?? null;
  tunnelProbe = customTunnelProbe ?? null;
  if (!xrayPath()) {
    state.lastError = 'Бинарник Xray не найден: положите его в vendor/xray/xray или задайте XRAY_PATH';
    log(state.lastError);
    return;
  }
  const cycle = async () => {
    if (stopped) return;
    const ports = await refreshVpnExits();
    if (stopped) return;
    onExits(ports);
    // Если рабочих выходов не осталось, пробуем снова скоро: подписки обновляются каждый час.
    const delayMs = (ports.length === 0 ? 5 : config.vpnRefreshMinutes) * 60_000;
    state.nextRunAt = Date.now() + delayMs;
    timer = setTimeout(() => void cycle(), delayMs);
    timer.unref();
  };
  // Подписки обновляются на GitHub часто (раз в час), а выходы выгорают за десятки минут —
  // поэтому первый цикл запускается сразу после старта сервера, не мешая ему подняться.
  setTimeout(() => void cycle(), 5_000).unref();
}

/** Проверка по требованию (кнопка в интерфейсе / API). */
export async function refreshVpnNow(): Promise<VpnState> {
  const ports = await refreshVpnExits();
  if (stopCallbacks.size > 0) for (const cb of stopCallbacks) cb(ports);
  return vpnState();
}

const stopCallbacks = new Set<(ports: number[]) => void>();
/** Подписка на результат ручного обновления (пул прокси обновляет набор локальных адресов). */
export function onVpnRefreshed(cb: (ports: number[]) => void): void {
  stopCallbacks.add(cb);
}

export function stopVpnManager(): void {
  stopped = true;
  generation += 1;
  if (timer) clearTimeout(timer);
  timer = null;
  stopAll();
  try {
    rmSync(workDir(), { recursive: true, force: true });
  } catch {
    // каталог может быть занят — не критично
  }
}

/** Порты рабочих выходов (локальные HTTP-прокси Xray). */
export function vpnPorts(): number[] {
  return [...state.ports];
}

export function vpnState(): VpnState {
  return {
    ...state,
    subscriptions: [...state.subscriptions],
    checks: state.checks.map((c) => ({ ...c })),
    ports: [...state.ports],
  };
}

/** Список файлов в каталоге (для отладки: какие конфиги остались). */
export function vpnWorkFiles(): string[] {
  try {
    return readdirSync(workDir());
  } catch {
    return [];
  }
}
