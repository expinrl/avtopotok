import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Минимальный загрузчик .env: не переопределяет переменные окружения. */
function loadDotEnv(): void {
  const file = path.join(rootDir, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const value = m[2].replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

loadDotEnv();

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: Number(process.env.PORT ?? (isProd ? 3000 : 3001)),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath: path.resolve(rootDir, process.env.DB_PATH ?? './data/avtopotok.db'),
  distDir: path.join(rootDir, 'dist'),

  respectRobots: process.env.RESPECT_ROBOTS !== 'false',
  userAgent:
    process.env.USER_AGENT ??
    'AvtoPotokBot/0.1 (+https://example.org/avtopotok; contact: admin@example.org)',
  requestDelayMs: Number(process.env.REQUEST_DELAY_MS ?? 2500),
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS ?? 25000),

  scheduler: process.env.SCHEDULER !== 'false',
  demoSource: process.env.DEMO_SOURCE === 'true',
  demoCheck: process.env.DEMO_CHECK !== 'false',
  checkApiUrl: process.env.CHECK_API_URL ?? null,
  checkApiKey: process.env.CHECK_API_KEY ?? null,

  /** Через сколько часов отсутствия в выдаче объявление считается снятым. */
  staleHours: Number(process.env.STALE_HOURS ?? 72),

  /** HTTP(S)-прокси для прямых запросов парсеров (например, российский резидентский). */
  httpProxy: process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY ?? process.env.PROXY_URL ?? null,

  /** Пул прокси для запросов к площадкам (через запятую): `HTTPS_PROXY_LIST=1.2.3.4:8080,5.6.7.8:3128`. */
  httpProxyList: process.env.HTTPS_PROXY_LIST ?? process.env.PROXY_LIST ?? null,

  /** Таймаут запроса к площадке через прокси, мс (через прокси ответы идут дольше). */
  proxyRequestTimeoutMs: Number(process.env.PROXY_REQUEST_TIMEOUT_MS ?? 60_000),

  /**
   * Какие площадки ходят через пул прокси (через запятую). По умолчанию все три:
   * разные выходы для разных площадок — меньше шансов, что лимиты сложатся на один адрес.
   * Авто.ру по умолчанию НЕ в списке: его защищает SmartCaptcha, а частые смены IP
   * дата-центровых выходов её только провоцируют.
   */
  proxyForSources: (process.env.PROXY_FOR_SOURCES ?? 'drom,avito')
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),

  /**
   * Сколько раз за один адрес разрешено сменить выход после 429, прежде чем ставить
   * общую паузу для площадки. Каждая смена IP — это новый «чистый» лимит у площадки,
   * но и подозрительное поведение, поэтому число ограничено.
   */
  proxyRotationsOn429: Math.max(0, Math.min(Number(process.env.PROXY_ROTATIONS_ON_429 ?? 2), 10)),

  /** Пароль для доступа к веб-интерфейсу и API (HTTP Basic). Если не задан — доступ открыт. */
  appPassword: process.env.APP_PASSWORD ?? null,

  /**
   * Загружать страницы Авито и Авто.ру в настоящем браузере (Playwright + Chromium):
   * `auto` — если браузер установлен, `true` — требовать, `false` — только HTTP-запросы.
   */
  browserFetch: (process.env.BROWSER_FETCH ?? 'auto').toLowerCase(),

  /**
   * Подписки с бесплатными российскими выходами (igareck/vpn-configs-for-russia), через запятую.
   * Менеджер скачивает их, поднимает Xray на каждом конфиге и проверяет браузером.
   */
  vpnSubscriptions: process.env.VPN_SUBSCRIPTIONS ?? null,

  /**
   * Загружать все файлы с конфигами из репозитория подписки, а не только перечисленные в
   * `VPN_SUBSCRIPTIONS`. По умолчанию да: пользователь ожидает «все доступные файлы».
   */
  vpnAllFiles: process.env.VPN_ALL_FILES !== 'false',

  /** Путь к бинарнику Xray (по умолчанию `vendor/xray/xray`). */
  xrayPath: process.env.XRAY_PATH ?? null,

  /** Как часто перепроверять выходы, минут. */
  vpnRefreshMinutes: Number(process.env.VPN_REFRESH_MINUTES ?? 20),

  /** Сколько конфигов проверять в одном цикле (больше — дольше и заметнее нагрузка). */
  vpnMaxConfigs: Number(process.env.VPN_MAX_CONFIGS ?? 60),

  /** Сколько конфигов проверять одновременно. */
  vpnCheckConcurrency: Number(process.env.VPN_CHECK_CONCURRENCY ?? 3),

  /**
   * Сколько живых выходов проверять браузером. Браузер — самая дорогая часть (десятки секунд
   * на выход), а пулу хватает нескольких подтверждённых: остальные живые идут в пул без проверки.
   */
  vpnBrowserChecks: Number(process.env.VPN_BROWSER_CHECKS ?? 6),

  /** Не загружать картинки, шрифты и видео в браузере (быстрее через медленные прокси). */
  // Картинки и шрифты для разбора объявлений не нужны, а трафик через прокси экономят заметно.
  // Отключается переменной BROWSER_BLOCK_MEDIA=false, если понадобится снимок страницы.
  browserBlockMedia: process.env.BROWSER_BLOCK_MEDIA !== 'false',
};
