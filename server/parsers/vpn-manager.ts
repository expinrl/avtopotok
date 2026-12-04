// Менеджер российских выходов: сам скачивает бесплатные VPN-подписки igareck/vpn-configs-for-russia,
// поднимает для каждого конфига локальный HTTP-прокси через Xray и проверяет их настоящим браузером.
// Работает по кругу, пока сервер запущен: адреса выгорают — менеджер поднимает новые.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import path from 'node:path';
import { config, rootDir } from '../config';
import { isRunning } from './registry';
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
  /** Лимит проверки за цикл (VPN_MAX_CONFIGS). */
  maxConfigs: number;
  /** По каждой подписке: строк, кандидатов, разобрано, что отброшено. */
  subscriptionsInfo: {
    url: string;
    ok: boolean;
    error: string | null;
    bytes: number;
    lines: number;
    candidates: number;
    parsed: number;
    skipped: Record<string, number>;
    samples: string[];
  }[];
}

type Checker = (port: number) => Promise<{ cards: number; status: number; note: string }>;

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
  subscriptionsInfo: [],
};

const children = new Map<number, ChildProcess>();
let timer: NodeJS.Timeout | null = null;
let stopped = true;
let checker: Checker | null = null;
/** Поколение запусков: позволяет прервать устаревший цикл при остановке. */
let generation = 0;

function log(message: string): void {
  console.log(`[vpn] ${message}`);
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

async function fetchSubscription(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} при загрузке подписки`);
  const text = await res.text();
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
        skipped: {},
        samples: [],
      });
      continue;
    }
    const stats: SubscriptionStats = parseSubscriptionStats(text);
    log(
      `подписка ${new URL(url).pathname.split('/').pop() ?? url}: строк ${stats.lines}, ` +
        `похожих на конфиг ${stats.candidates}, разобрано ${stats.parsed}`,
    );
    for (const [reason, count] of Object.entries(stats.skipped)) log(`  отброшено (${reason}): ${count}`);
    for (const sample of stats.samples) log(`  пример: ${sample}`);
    for (const item of stats.configs) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      configs.push(item);
    }
    info.push({
      url,
      ok: true,
      error: null,
      bytes: text.length,
      lines: stats.lines,
      candidates: stats.candidates,
      parsed: stats.parsed,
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

    if (!checker) await waitForIdleSources();
    const check = checker ?? browserCheck;
    const checks = await mapLimit(ready, Math.max(1, config.vpnCheckConcurrency), async (item) => {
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

    if (generation !== generationAtStart) return []; // менеджер остановили
    state.checks = checks;
    state.checksTotal += checks.length;
    state.maxConfigs = config.vpnMaxConfigs;
    state.ports = checks.filter((c) => c.ok).map((c) => c.port);
    state.lastError = null;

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
export async function startVpnManager(onExits: (ports: number[]) => void, customChecker?: Checker): Promise<void> {
  state.subscriptions = (config.vpnSubscriptions ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  state.enabled = state.subscriptions.length > 0;
  if (!state.enabled) return;
  stopped = false;
  checker = customChecker ?? null;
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
