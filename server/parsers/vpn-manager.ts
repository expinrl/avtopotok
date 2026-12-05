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
  /** Файл подписки, из которого взят выход: интерфейс раскладывает рабочие по файлам. */
  file?: string | null;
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
  /** Версия загруженных подписок: растёт, когда файлы перечитаны. */
  generation: number;
  /** Подписки скачаны и разобраны, но конфиги ещё не проверены (идёт цикл). */
  loaded: boolean;
  /** Файл, который проверяется по кнопке у файла; null — обычный цикл (все файлы). */
  checkingFile: string | null;
  /** Тексты подписок: разбор локальный, повторное скачивание не нужно. */
  texts: Record<string, string>;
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
    /** Сколько его строк — те же серверы, что уже есть в других файлах (не потеря, а дубликат). */
    duplicates?: number;
    /** Сколько выходов из этого файла попали в цикл проверки (до лимита VPN_MAX_CONFIGS). */
    checked: number;
    /** Сколько из них признаны рабочими в последнем цикле. */
    working: number;
    /** Сколько уже проверено в текущем цикле — счётчик растёт по ходу проверки. */
    done: number;
    /** Сколько из проверенных оказались живыми (туннель встал). */
    tunneled: number;
    /** Проверяется ли файл прямо сейчас. */
    checking: boolean;
    /** Когда файл проверяли в последний раз. */
    checkedAt: number | null;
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
  generation: 0,
  loaded: false,
  checkingFile: null,
  texts: {},
  subscriptionsInfo: [],
};

/** Файлы, найденные в репозитории сами: их можно убрать, если конфигов в них нет. */
let autoFiles = new Set<string>();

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

/**
 * Все файлы с конфигами в репозитории подписки. Раньше подписки брались ровно из .env, поэтому
 * в интерфейсе был один файл — и выглядело так, будто остальные «не загрузились».
 * Правило: тот же репозиторий и ветка, что у подписки из .env, имя файла оканчивается на .txt
 * и внутри есть строки vless://, vmess://, trojan:// или ss://.
 */
/**
 * Отбирает из листинга репозитория файлы с конфигами. Вынесено отдельно от сети: правило
 * «что считать файлом конфигов» должно быть проверяемым без GitHub.
 */
export function repositoryFileUrls(
  seeds: string[],
  listing: { name: string; type: string; size: number }[],
): string[] {
  const repos = new Map<string, { owner: string; repo: string; branch: string }>();
  for (const seed of seeds) {
    const match = REPO_URL.exec(seed);
    if (!match) continue;
    const [, owner, repo, branch] = match;
    repos.set(`${owner}/${repo}@${branch}`, { owner, repo, branch });
  }
  const found: string[] = [];
  for (const { owner, repo, branch } of repos.values()) {
    for (const entry of listing) {
      if (entry.type !== 'file') continue;
      if (!/\.(txt|conf|list)$/i.test(entry.name)) continue;
      // Мегабайтные README и MIRRORS отсекаем сразу: конфигов прокси там нет.
      if (entry.size > 2_000_000) continue;
      // Мосты Tor — тоже не наши конфиги: ни одного vless/vmess/ss внутри.
      if (/tor|bridge|mirror|readme|license/i.test(entry.name)) continue;
      found.push(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${entry.name}`);
    }
  }
  return found;
}

/**
 * Адреса листингов вложенных папок (один уровень). У части репозиториев файлы лежат
 * в подкаталогах, и плоский листинг их не показывает.
 */
async function listSubfolders(
  owner: string,
  repo: string,
  branch: string,
  listing: { name: string; type: string; size: number }[],
): Promise<string[]> {
  return listing
    .filter((entry) => entry.type === 'dir')
    .slice(0, 6)
    .map((entry) => `https://api.github.com/repos/${owner}/${repo}/contents/${entry.name}?ref=${branch}`);
}

export async function discoverRepositoryFiles(seeds: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const seed of seeds) {
    const match = REPO_URL.exec(seed);
    if (!match) continue;
    const [, owner, repo, branch] = match;
    let listing: { name: string; type: string; size: number }[];
    try {
      const raw = await getText(
        `https://api.github.com/repos/${owner}/${repo}/contents/?ref=${branch}`,
        20_000,
      );
      listing = JSON.parse(raw) as { name: string; type: string; size: number }[];
    } catch (err) {
      log(
        `список файлов репозитория ${owner}/${repo} не получен: ${(err as Error).message} — ` +
          'работаем на файлах из VPN_SUBSCRIPTIONS',
      );
      continue;
    }
    // Плоский листинг может не содержать вложенных папок: у больших репозиториев файлы лежат
    // в подкаталогах. Дополняем тем, что реально скачивается, — но не бесконечно: только один
    // уровень вложенности.
    for (const extra of await listSubfolders(owner, repo, branch, listing)) {
      try {
        const raw = await getText(extra, 20_000);
        listing.push(...(JSON.parse(raw) as { name: string; type: string; size: number }[]));
      } catch {
        // Папка не читается — пропускаем.
      }
    }
    found.push(...repositoryFileUrls([seed], listing));
  }
  return [...new Set(found)];
}

/** Разбор адреса подписки на GitHub: владелец, репозиторий, ветка. */
const REPO_URL = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/;

function getText(url: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(
      url,
      {
        headers: { 'User-Agent': 'avtopotok', Accept: 'application/vnd.github.raw' },
        // Прокси-выходы и часть провайдеров подменяют сертификаты: подписки — не банковский
        // трафик, содержимое проверяется разбором. Без этого GitHub просто не открывался.
        rejectUnauthorized: false,
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode ?? '—'} при загрузке подписки`));
          return;
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => resolve(text));
      },
    );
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
export async function loadConfigs(
  onlyFile?: string,
  options: { /** Двигать очередь цикла: только когда действительно проверяем. */ advance?: boolean } = {},
): Promise<VpnConfig[]> {
  const advance = options.advance !== false;
  const urls = onlyFile ? state.subscriptions.filter((url) => url === onlyFile) : state.subscriptions;
  if (urls.length === 0) return [];
  const seen = new Set<string>();
  const configs: VpnConfig[] = [];
  /** Конфиги по файлам: сначала собираем их врозь, потом чередуем в общую очередь. */
  const perFile: { url: string; items: VpnConfig[] }[] = [];
  /** Диагностика: при проверке одного файла сохраняем сведения об остальных как были. */
  const info: VpnState['subscriptionsInfo'] = onlyFile
    ? state.subscriptionsInfo.filter((entry) => entry.url !== onlyFile)
    : [];
  const textsOf = new Map<string, string>(onlyFile ? Object.entries(state.texts) : []);
  for (const url of urls) {
    let text = state.texts[url] ?? '';
    try {
      // Уже скачанный файл заново не тянем: проверка не должна зависеть от сети к GitHub.
      if (!text) text = await fetchSubscription(url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`подписка не загрузилась: ${url} — ${message}`);
      if (onlyFile) throw new Error(`Файл не скачался: ${message}`);
      state.lastError = `Подписка не загрузилась: ${message}`;
      info.push({
        url,
        ok: false,
        error: message,
        bytes: 0,
        lines: 0,
        candidates: 0,
        parsed: 0,
        duplicates: 0,
        checked: 0,
        working: 0,
        done: 0,
        tunneled: 0,
        checking: false,
        checkedAt: null,
        skipped: {},
        samples: [],
      });
      continue;
    }
    textsOf.set(url, text);
    const stats: SubscriptionStats = parseSubscriptionStats(text);
    const mine: VpnConfig[] = [];
    for (const item of stats.configs) {
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      mine.push(item);
      fileOf.set(item.name, url);
    }
    const duplicates = stats.configs.length - mine.length;
    perFile.push({ url, items: mine });
    // Сколько выходов из файла попадёт в цикл, решается после разбора всех файлов: раньше лимит
    // тратился на первый файл, и остальные файлы показывали «найдено: 12, рабочих: 0».
    log(
      `подписка ${new URL(url).pathname.split('/').pop() ?? url}: строк ${stats.lines}, ` +
        `похожих на конфиг ${stats.candidates}, разобрано ${stats.parsed}`,
    );
    for (const sample of stats.samples) log(`  пример: ${sample}`);
    info.push({
      url,
      ok: true,
      error: null,
      bytes: text.length,
      lines: stats.lines,
      candidates: stats.candidates,
      // «Найдено» — сколько выходов уникальны именно для этого файла; остальные уже есть
      // в предыдущих файлах и не теряются.
      parsed: mine.length,
      duplicates,
      checked: 0,
      working: 0,
      done: 0,
      tunneled: 0,
      checking: false,
      checkedAt: null,
      skipped: stats.skipped,
      samples: stats.samples,
    });
  }
  // Общая очередь: файлы чередуются, поэтому лимит делится между подписками, а не уходит
  // целиком в первый файл (именно так из трёх файлов проверялся только один).
  // В state.configsInSubscriptions попадает общее число конфигов, в configs — очередь без срезки.
  // Что именно попало в цикл — по файлам. Ротация: файл, чьи конфиги в прошлый раз не
  // проверялись, идёт первым, чтобы со временем проверились все, а не одни и те же.
  const all = interleave(perFile.map((entry) => entry.items));
  const picked = onlyFile ? perFile.flatMap((entry) => entry.items) : pickForCycle(perFile, config.vpnMaxConfigs);
  configs.push(...picked);
  if (!onlyFile && advance) {
    // Кольцо строится без сдвига — курсор и начало ротации двигаем после отбора.
    advanceQueue(Math.min(config.vpnMaxConfigs, all.length));
    if (perFile.length > 0) rotationStart = (rotationStart + 1) % perFile.length;
  }
  const byUrl = new Map(info.map((entry) => [entry.url, entry]));
  const pickedNames = new Set(picked.map((item) => item.name));
  for (const entry of perFile) {
    const target = byUrl.get(entry.url);
    if (!target) continue;
    target.checked = entry.items.filter((item) => pickedNames.has(item.name)).length;
    const rest = entry.items.length - target.checked;
    if (rest > 0) {
      log(
        `  ${entry.url.split('/').pop() ?? entry.url}: ${rest} конфигов не вошли в цикл ` +
          `(лимит VPN_MAX_CONFIGS=${config.vpnMaxConfigs}) — будут в следующих циклах`,
      );
    }
  }

  // Файл без единого собственного конфига (README, мосты Tor) из работы убираем, но честно
  // пишем почему. Файл, чьи конфиги уже есть в другом файле, оставляем: он не потерян.
  const emptyAuto = [...autoFiles].filter((url) => {
    const entry = info.find((item) => item.url === url);
    return entry && entry.ok && entry.parsed === 0;
  });
  if (emptyAuto.length > 0) {
    const names = emptyAuto.map((url) => url.split('/').pop() ?? url).join(', ');
    log(`конфигов не нашлось, больше не проверяю: ${names}`);
    for (const url of emptyAuto) {
      autoFiles.delete(url);
      delete state.texts[url];
    }
    state.subscriptions = state.subscriptions.filter((url) => !emptyAuto.includes(url));
    state.subscriptionsInfo = info.filter((entry) => !emptyAuto.includes(entry.url));
  }

  state.fetchedAt = Date.now();
  state.generation += 1;
  state.loaded = true;
  state.texts = Object.fromEntries(
    state.subscriptions
      .map((url) => [url, textsOf.get(url) ?? ''] as const)
      .filter(([, text]) => text.length > 0),
  );
  state.configsInSubscriptions = all.length;
  state.subscriptionsInfo = onlyFile
    ? state.subscriptions
        .map((url) => info.find((entry) => entry.url === url) ?? state.subscriptionsInfo.find((entry) => entry.url === url))
        .filter((entry): entry is VpnState['subscriptionsInfo'][number] => Boolean(entry))
    : info;
  // «Проверяется сейчас» — только у того файла, который действительно проверяют.
  // Иначе кнопка у одного файла прокручивала счётчики и галочки у всех подписок:
  // казалось, что нажатие обновляет всю карточку.
  for (const entry of state.subscriptionsInfo) {
    entry.checking = onlyFile ? entry.url === onlyFile : false;
  }
  state.configs = picked.length;
  if (all.length > config.vpnMaxConfigs) {
    log(
      `в подписках ${all.length} конфигов из ${perFile.length} файлов, за цикл проверяем ` +
        `${Math.min(config.vpnMaxConfigs, all.length)} ` +
        `(меняется в .env: VPN_MAX_CONFIGS); остальные — в следующих циклах, файлы чередуются`,
    );
  }
  return picked;
}

/** Чередование файлов: 1-й из каждого, потом 2-й из каждого и так далее. */
export function interleave(groups: VpnConfig[][]): VpnConfig[] {
  const out: VpnConfig[] = [];
  const longest = Math.max(0, ...groups.map((g) => g.length));
  for (let i = 0; i < longest; i++) {
    for (const group of groups) {
      if (group[i]) out.push(group[i]);
    }
  }
  return out;
}

/** С какого файла начинать чередование в этом цикле (ротация между циклами). */
let rotationStart = 0;

/**
 * Отбирает конфиги на цикл так, чтобы лимит делился между всеми файлами, а не уходил в первый,
 * и чтобы очередь сдвигалась от цикла к циклу.
 *
 * Сдвиг идёт по общему кольцу конфигов (`orderStart`), а не «начни со следующего файла»:
 * файлов может быть больше, чем слотов в лимите (например, 6 файлов и 12 конфигов — по 2 на
 * файл), и тогда сдвиг на файл возвращал бы всё время те же первые конфиги.
 */
export function pickForCycle(perFile: { url: string; items: VpnConfig[] }[], limit: number): VpnConfig[] {
  if (perFile.length === 0) return [];
  const groups = perFile.map((entry) => entry.items);
  const rotated = [...groups.slice(rotationStart), ...groups.slice(0, rotationStart)];
  const ring = interleave(rotated);
  if (ring.length === 0) return [];
  const start = ring.length > limit ? queue.start % ring.length : 0;
  const out: VpnConfig[] = [];
  for (let i = 0; i < Math.min(limit, ring.length); i++) out.push(ring[(start + i) % ring.length]);
  return out;
}

const queue = {
  /** С какого конфига кольца начинать очередь: сдвигается на размер цикла, чтобы проверить всё. */
  start: 0,
};

/** Сдвигает очередь для следующего цикла (по числу проверенных за цикл конфигов). */
export function advanceQueue(checked: number): void {
  queue.start += Math.max(0, checked);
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

/**
 * Прогресс файла по ходу проверки: «проверено N» растёт с каждым обработанным выходом,
 * «рабочих» — только у тех, что прошли. Нужен, чтобы в интерфейсе счётчик шёл, а не появлялся
 * одним числом в конце.
 */
function recordProgress(name: string, ok: boolean, onlyFile?: string): void {
  const url = fileOf.get(name);
  // При проверке одного файла счётчики остальных не двигаем: их выходы в этом цикле не проверялись.
  if (onlyFile && url !== onlyFile) return;
  const info = state.subscriptionsInfo.find((entry) => entry.url === url);
  if (!info) return;
  info.done += 1;
  if (ok) info.working += 1;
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
export async function refreshVpnExits(onlyFile?: string): Promise<number[]> {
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
    // Тексты подписок уже загружены (при старте и после каждого цикла) — разбор локальный,
    // перекачивание только если чего-то не хватает. Проверка файла не тянет остальные.
    const configs = await loadConfigs(onlyFile);
    if (configs.length === 0) {
      state.lastError = 'В подписках не нашлось поддерживаемых конфигов';
      return [];
    }
    const failedFiles = state.subscriptionsInfo.filter((info) => !info.ok);
    if (configs.length < config.vpnMaxConfigs / 2 && failedFiles.length > 0) {
      // Часть подписок не скачалась — пул меньше, чем мог бы быть. Это видно сразу, а не по числу.
      logSource(
        `не скачалось ${failedFiles.length} из ${state.subscriptionsInfo.length} подписок: ` +
          failedFiles.map((info) => `${info.url.split('/').pop() ?? info.url} (${info.error})`).join('; '),
      );
    }
    log(
      `конфигов в подписках: ${state.subscriptionsInfo.reduce((sum, i) => sum + i.parsed, 0)} ` +
        `из ${state.subscriptionsInfo.filter((i) => i.ok).length} файлов, за цикл проверяем ${configs.length}`,
    );

    // Поднимаем всё, чего ещё нет.
    for (const item of configs) startXray(binary, item);
    const ready = (
      await mapLimit(configs, 32, async (item) => ((await waitForPort(item.port, 5_000)) ? item : null))
    ).filter((item): item is VpnConfig => item != null);
    log(`Xray поднялся на ${ready.length} портах`);

    // Этап 1: туннель. Дёшево (миллисекунды на выход) и отсекает мёртвые конфиги,
    // не запуская для них браузер: раньше каждый из них стоил до 45 секунд.
    // Проверка сквозная: туннель → TLS → ответ Авито. «Локальный Xray открыл туннель» —
    // не доказательство: он отвечает 200 и когда сервер выхода уже мёртв.
    const probe =
      tunnelProbe ??
      ((proxyUrl: string) => probeTunnel(proxyUrl, 'www.avito.ru:443', 8_000, { tls: true, host: 'www.avito.ru' }));
    const tunnelled = await mapLimit(ready, Math.max(8, config.vpnCheckConcurrency * 4), async (item) => {
      const result = await probe(localProxy(item.port));
      if (!result.ok) {
        log(`выход ${item.name} (:${item.port}) не дошёл до Авито — ${result.note} (${result.ms} мс)`);
        // Проверен, но мёртв: прогресс файла тоже двигается, иначе «проверено» не дойдёт до конца.
        recordProgress(item.name, false, onlyFile);
        return null;
      }
      return item;
    });
    const alive = tunnelled.filter((item): item is VpnConfig => item != null);
    state.tunnels = alive.length;
    log(
      `до Авито дошли ${alive.length} из ${ready.length} выходов за ${Math.round((Date.now() - started) / 1000)} с ` +
        '(проверка сквозная: туннель → TLS → ответ площадки)',
    );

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
    // Если проверяется один файл (кнопка у файла), проверяем весь его список: иначе непонятно,
    // «проверено 4 из 12» или «лимит», и счётчик рабочих не доходит до конца файла.
    // Кнопка у файла — быстрая проверка: туннель по всем выходам файла, без браузера.
    // Браузерные проверки остаются в общем цикле (он и так идёт по расписанию).
    const perFileMode = state.checkingFile !== null;
    const toVerify = perFileMode
      ? []
      : browserLimit === 0
        ? []
        : alive.slice(0, browserLimit);
    const unverified = perFileMode ? alive : alive.slice(browserLimit);
    if (unverified.length > 0) {
      log(`браузером проверяем ${toVerify.length} выходов, ещё ${unverified.length} живых идут в пул без проверки`);
    }
    // Сколько выходов из каждого файла в этом цикле — чтобы «на проверке» было видно сразу.
    // Планируем по всем отобранным конфигам, а не по живым: «на проверке» — это сколько
    // выходов файла в этом цикле, ещё до того, как туннель подтвердился.
    const plannedByFile = new Map<string, number>();
    for (const item of configs) {
      const url = fileOf.get(item.name);
      if (url) plannedByFile.set(url, (plannedByFile.get(url) ?? 0) + 1);
    }
    for (const info of state.subscriptionsInfo) {
      info.checking = info.ok && (plannedByFile.get(info.url) ?? 0) > 0;
      info.checked = plannedByFile.get(info.url) ?? 0;
      info.done = 0;
      info.tunneled = 0;
      info.working = 0;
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
          file: fileOf.get(item.name) ?? null,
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
          file: fileOf.get(item.name) ?? null,
        };
      }
      // Инкремент по ходу: «на проверке 12 · проверено 5 · рабочих 4» растёт, пока идёт цикл.
      recordProgress(item.name, result.ok, onlyFile);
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
        file: fileOf.get(item.name) ?? null,
      })),
    );

    if (generation !== generationAtStart) return []; // менеджер остановили
    state.checks = checks;
    state.checksTotal += checks.length;
    state.maxConfigs = config.vpnMaxConfigs;
    state.ports = checks.filter((c) => c.ok).map((c) => c.port);
    state.lastError = null;
    tallyByFile();
    // Итоги пишем только тем файлам, чьи выходы были в этом цикле. При проверке одного файла
    // остальные остаются ровно такими, какими были: их выходы никто не смотрел.
    const touched = onlyFile ? state.subscriptionsInfo.filter((info) => info.url === onlyFile) : state.subscriptionsInfo;
    for (const info of touched) {
      info.checking = false;
      info.checkedAt = Date.now();
    }
    // tunneled — сколько выходов файла вообще поднялись (туннель), даже если браузер их не смотрел.
    for (const info of touched) {
      const inPool = state.checks.filter((c) => c.file === info.url && c.ok).length;
      info.tunneled = inPool;
      // Точный итог цикла по файлу: сколько его выходов попало в пул, и что проверка дошла до конца.
      info.working = inPool;
      info.done = info.checked;
    }

    // Итог в журнал источника: что именно проверяли и чем закончилось по каждому выходу.
    // «Рабочий» = браузер открыл Авито (карточки). «Туннель есть» — до площадки дошли, но карточек нет.
    const verified = checks.filter((c) => !c.note.startsWith('туннель есть, браузером'));
    const opened = verified.filter((c) => c.ok);
    const browserFailed = verified.filter((c) => !c.ok);
    for (const info of touched) {
      if (!info.ok) continue;
      const name = info.url.split('/').pop() ?? info.url;
      logSource(
        `  ${name}: найдено ${info.parsed}, в проверке ${info.checked}, рабочих ${info.working}` +
          (!perFileMode && info.checked === 0 && config.vpnMaxConfigs < state.configsInSubscriptions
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
    // Раньше здесь останавливался и Xray, поднятый для другого файла: проверка одного файла
    // убивала рабочие выходы остальных.
    if (!perFileMode) {
      for (const item of configs) {
        if (!state.ports.includes(item.port)) stopXray(item.port);
      }
    }

    state.lastRunMs = Date.now() - started;
    log(
      `рабочих выходов: ${state.ports.length} из ${checks.length}` +
        (state.ports.length > 0
          ? ` — ${checks.filter((c) => c.ok).map((c) => `${c.name} (:${c.port})`).join(', ')}`
          : ''),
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

/**
 * Загрузка подписок без проверки: список файлов должен появиться сразу, а не после того,
 * как проверятся выходы. Проверка запускается отдельно — кнопкой у файла или общим циклом.
 */
export async function loadSubscriptionsOnly(): Promise<void> {
  if (!state.enabled) return;
  try {
    // Загрузка не двигает очередь: сдвиг — только когда действительно проверяем.
    await loadConfigs(undefined, { advance: false });
    const ok = state.subscriptionsInfo.filter((i) => i.ok);
    const failed = state.subscriptionsInfo.filter((i) => !i.ok);
    logSource(
      `загружено ${ok.length} из ${state.subscriptionsInfo.length} файлов, конфигов ${state.configsInSubscriptions}` +
        `; проверка — кнопкой у файла или автоматически`,
    );
    if (failed.length > 0) {
      logSource(
        `не скачались: ${failed
          .map((i) => `${i.url.split('/').pop() ?? i.url} (${i.error ?? 'ошибка'})`)
          .join('; ')}`,
      );
    }
    if (state.subscriptions.length <= 1) {
      logSource(
        'в работе один файл: VPN_SUBSCRIPTIONS из .env указывает на один файл, а список репозитория ' +
          'не получен (VPN_ALL_FILES=false или GitHub недоступен). Остальные файлы подхватятся сами',
      );
    }
  } catch (err) {
    state.lastError = (err as Error).message;
    log(`ошибка загрузки подписок: ${state.lastError}`);
  }
}

/**
 * Проверка одного файла по кнопке у файла: берём только его конфиги, без лимита VPN_MAX_CONFIGS
 * (пользователь просит именно этот файл), и обновляем счётчики этого файла по ходу проверки.
 */
export async function checkSubscriptionFile(url: string): Promise<number[]> {
  if (!state.enabled) return [];
  if (!state.subscriptions.includes(url)) return [];
  if (state.running) {
    logSource(`проверка уже идёт — дождитесь её окончания`);
    return state.ports;
  }
  state.checkingFile = url;
  try {
    // Файл мог ещё не скачаться — тогда скачиваем именно его.
    if (!state.texts[url]) {
      const text = await fetchSubscription(url);
      state.texts[url] = text;
      logSource(`файл ${url.split('/').pop() ?? url} скачан перед проверкой`);
    }
    return await refreshVpnExits(url);
  } finally {
    state.checkingFile = null;
    // Отметка «проверяется» не должна залипать, если цикл прервался (например, ни один
    // выход не поднялся и цикл вышел раньше, чем сбросил её сам).
    const info = state.subscriptionsInfo.find((entry) => entry.url === url);
    if (info?.checking) {
      info.checking = false;
      info.checkedAt = Date.now();
    }
  }
}

/** Периодическое обновление выходов; вызывается при старте сервера. */
export async function startVpnManager(
  onExits: (ports: number[]) => void,
  customChecker?: Checker,
  customTunnelProbe?: TunnelProbe,
): Promise<void> {
  // Свои файлы из .env, плюс все остальные файлы того же репозитория: пользователь просит
  // «загрузить все доступные файлы», а не только две строки из .env. Список репозитория
  // тянется с GitHub; если недоступен — работаем на том, что задано в .env.
  // Пустая переменная (`VPN_SUBSCRIPTIONS=`) — это не «файл не задан», а «настроено, но пусто».
  // Раньше такая строка попадала в список как пустая подписка, и карточка выходов
  // показывала одну пустую строку вместо честного «подписки не заданы».
  const fromEnv = (config.vpnSubscriptions ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((url) => /^https?:\/\//i.test(url));
  if (config.vpnAllFiles) {
    const discovered = await discoverRepositoryFiles(fromEnv);
    autoFiles = new Set(discovered);
    state.subscriptions = [...new Set([...fromEnv, ...discovered])];
    if (discovered.length > 0) {
      log(`в репозитории найдено файлов с конфигами: ${discovered.length}; своих из .env: ${fromEnv.length}`);
    }
  } else {
    state.subscriptions = fromEnv;
  }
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

/**
 * Подменяет набор подписок и уже скачанные тексты без перезапуска сервера.
 * Нужно тестам (сеть к GitHub недоступна) и ручной настройке: тексты разбираются локально.
 */
export function setSubscriptions(urls: string[], texts: Record<string, string> = {}): void {
  state.subscriptions = [...urls];
  state.texts = { ...texts };
  state.enabled = urls.length > 0;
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
