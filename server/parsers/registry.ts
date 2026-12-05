import { config } from '../config';
import type { SourceId, SourceStatus } from '../../shared/types';
import type { ProbeResult, SourceAdapter, SourceAvailability, SourceConfig } from './types';
import { dromAdapter } from './drom';
import { avitoAdapter } from './avito';
import { autoruAdapter } from './autoru';
import { demoAdapter } from './demo';
import {
  DetailsUnavailableError,
  NetworkError,
  SourceBlockedError,
  errorMessage,
  getRateLimitState,
  resetNetworkFailures,
  setRateLimitState,
} from './http';
import {
  finishRun,
  countListingsNeedingDetails,
  getListingsNeedingDetails,
  getSourceCounts,
  getSourceState,
  listSourceStates,
  markStaleAsRemoved,
  saveSourceState,
  startRun,
  updateListingDetails,
  upsertListings,
} from '../db/repo';
import { recomputeMetrics } from '../services/metrics';
import { invalidateMarketCache } from '../services/market';
import { emit } from '../services/events';
import { clearSourceLogs, pushLog } from './logs';

/**
 * Демо-источник попадает в список только по требованию (DEMO_SOURCE=true). По умолчанию он
 * не нужен: карточка «Демо-данные» занимала место и путала с настоящими площадками.
 */
const ADAPTERS = new Map<SourceId, SourceAdapter>([
  ['drom', dromAdapter],
  ['avito', avitoAdapter],
  ['autoru', autoruAdapter],
  ...(config.demoSource ? ([['demo', demoAdapter]] as const) : []),
]);

const running = new Map<string, AbortController>();
const skipReasons = new Map<string, string>();

export interface RunResult {
  source: SourceId;
  /**
   * `offline` — сайт не отвечал вовсе (нет связи или прокси). Это не блокировка площадки:
   * раньше такой запуск заканчивался «успешно, но 0 объявлений» и прятал настоящую причину.
   */
  status: 'ok' | 'error' | 'blocked' | 'offline';
  fetched: number;
  created: number;
  updated: number;
  priceChanges: number;
  detailsFetched: number;
  removed: number;
  pages: number;
  errors: string[];
  durationMs: number;
}

/**
 * Признак сетевого сбоя в тексте ошибки адаптера: адаптеры складывают ошибки строками,
 * а не объектами, поэтому различить «сайт не отвечает» и «площадка отказала» можно только
 * по формулировке, которую ставит http.ts.
 */
const NETWORK_ERROR_MARK = /Сетевая ошибка|Превышено время ожидания|Сайт не отвечает|fetch failed|socket disconnect|secure TLS|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i;

/** «1 страница», «3 страницы», «11 страниц» — для читаемых сообщений. */
function plural(count: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function hostOf(adapter: SourceAdapter): string | null {
  try {
    return adapter.siteUrl ? new URL(adapter.siteUrl).host : null;
  } catch {
    return null;
  }
}

export { getSourceLogs, clearSourceLogs } from './logs';

export function getAdapter(id: string): SourceAdapter | undefined {
  return ADAPTERS.get(id as SourceId);
}

/** Настройки, которых больше нет в коде (например, после отказа от Apify). */
const OBSOLETE_KEYS = ['mode', 'actor', 'includeDetails', 'location'];

export function getSourceConfig(id: SourceId): SourceConfig {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  const state = getSourceState(id);
  let saved: Partial<SourceConfig> = {};
  if (state) {
    try {
      saved = JSON.parse(state.config) as Partial<SourceConfig>;
    } catch {
      saved = {};
    }
  }
  // Старые ключи из базы (они остались в сохранённой конфигурации) не отдаём в интерфейс
  // и адаптеры — их нет ни в одной текущей схеме настроек.
  for (const key of OBSOLETE_KEYS) delete saved[key];
  return { ...adapter.defaultConfig, ...saved };
}

function clampNumber(key: string, value: number): number {
  switch (key) {
    case 'intervalMinutes':
      return Math.min(Math.max(Math.round(value), 1), 1440);
    case 'maxDetailsPerRun':
      return Math.min(Math.max(Math.round(value), 0), 2000);
    case 'pages':
      return Math.min(Math.max(Math.round(value), 1), 10);
    case 'maxBrandsPerRun':
      return Math.min(Math.max(Math.round(value), 0), 500);
    case 'maxItemsPerRun':
      // 0 — без ограничения (адаптеры трактуют 0 как «брать всё, что попало в выдачу»).
      return Math.min(Math.max(Math.round(value), 0), 1000);
    case 'modelsPerRun':
      return Math.min(Math.max(Math.round(value), 0), 500);
    case 'modelPages':
      return Math.min(Math.max(Math.round(value), 1), 10);
    case 'maxRequestsPerWindow':
      return Math.min(Math.max(Math.round(value), 0), 100000);
    case 'rateWindowMinutes':
      return Math.min(Math.max(Math.round(value), 1), 1440);
    case 'cooldownMinutes':
      return Math.min(Math.max(Math.round(value), 1), 240);
    case 'requestDelayMs':
      return Math.min(Math.max(Math.round(value), 500), 120000);
    case 'staleHours':
      return Math.min(Math.max(Math.round(value), 1), 100000);
    case 'baseCount':
      return Math.min(Math.max(Math.round(value), 0), 5000);
    case 'newPerRun':
      return Math.min(Math.max(Math.round(value), 0), 100);
    default:
      return value;
  }
}

/**
 * Догоняет сохранённую конфигурацию до новых значений по умолчанию.
 *
 * Нормы вроде `maxDetailsPerRun` когда-то были 20, и это значение уже лежит в базе у каждого
 * источника: просто поменять defaultConfig мало — старые установки продолжат добирать по 20
 * деталей за запуск. Здесь поле поднимается до нового значения, только если пользователь его
 * не менял сам (оно равно старому значению по умолчанию).
 */
/**
 * Было 20 деталей за запуск — станет 100 у Авито и 60 у Дрома. У Авто.ру был список
 * из шести городов по умолчанию: он и остался в настройках, поэтому справочник городов
 * не собирался, а сбор ходил по трём городам. Теперь города — по справочнику площадки.
 */
const DEFAULTS_RAISED: Record<string, Record<string, { from: unknown; to: unknown }>> = {
  avito: { maxDetailsPerRun: { from: 20, to: 100 } },
  drom: { maxDetailsPerRun: { from: 20, to: 60 } },
  autoru: {
    cities: {
      from: ['moskva', 'sankt-peterburg', 'ekaterinburg', 'novosibirsk', 'kazan', 'krasnodar'],
      to: ['all'],
    },
  },
};

function applyRaisedDefaults(adapter: SourceAdapter, saved: SourceConfig): boolean {
  let changed = false;
  for (const [key, move] of Object.entries(DEFAULTS_RAISED[adapter.id] ?? {})) {
    if (!(key in adapter.defaultConfig)) continue;
    if (JSON.stringify(saved[key]) !== JSON.stringify(move.from)) continue;
    saved[key] = move.to;
    changed = true;
  }
  return changed;
}

/**
 * Приводит сохранённую конфигурацию к текущим умолчаниям; возвращает true, если что-то поменялось.
 * Меняется только то, что пользователь не трогал (значение совпадает со старым умолчанием).
 */
export function upgradeSourceConfig(id: SourceId): boolean {
  const adapter = ADAPTERS.get(id);
  if (!adapter) return false;
  const state = getSourceState(id);
  if (!state) return false;
  let saved: SourceConfig;
  try {
    saved = JSON.parse(state.config) as SourceConfig;
  } catch {
    return false;
  }
  if (!applyRaisedDefaults(adapter, saved)) return false;
  saveSourceState(id, saved);
  return true;
}

/** Прогоняет обновление умолчаний по всем источникам; возвращает те, где что-то поменялось. */
export function upgradeSourceConfigs(): string[] {
  const changed: string[] = [];
  for (const adapter of ADAPTERS.values()) {
    try {
      if (upgradeSourceConfig(adapter.id)) changed.push(adapter.id);
    } catch {
      // Битый конфиг в базе не должен мешать старту сервера.
    }
  }
  return changed;
}

function sanitizeConfig(adapter: SourceAdapter, current: SourceConfig, patch: Record<string, unknown>): SourceConfig {
  const next: SourceConfig = { ...current };
  for (const key of Object.keys(adapter.defaultConfig)) {
    if (!(key in patch)) continue;
    const value = patch[key];
    const def = adapter.defaultConfig[key];
    if (typeof def === 'boolean') {
      if (typeof value === 'boolean') next[key] = value;
    } else if (typeof def === 'number') {
      const n = Number(value);
      if (Number.isFinite(n)) next[key] = clampNumber(key, n);
    } else if (Array.isArray(def)) {
      if (Array.isArray(value)) {
        next[key] = value
          .map((v) => String(v).trim())
          .filter(Boolean)
          .slice(0, 300);
      }
    } else if (typeof def === 'string') {
      if (typeof value === 'string') next[key] = value.trim().slice(0, 100);
    }
  }
  return next;
}

export function listSourceStatuses(): SourceStatus[] {
  const counts = getSourceCounts();
  const states = new Map(listSourceStates().map((s) => [s.source, s]));

  return [...ADAPTERS.values()].map((adapter) => {
    const cfg = getSourceConfig(adapter.id);
    const state = states.get(adapter.id);
    let lastStats: SourceStatus['lastStats'] = null;
    if (state?.last_stats) {
      try {
        lastStats = JSON.parse(state.last_stats);
      } catch {
        lastStats = null;
      }
    }
    const availability = adapter.availability?.(cfg) ?? { ok: true, reason: null, hint: null };
    return {
      id: adapter.id,
      name: adapter.name,
      siteUrl: adapter.siteUrl,
      enabled: Boolean(cfg.enabled),
      available: availability.ok,
      unavailableReason: availability.reason,
      hint: availability.hint,
      intervalMinutes: Number(cfg.intervalMinutes),
      lastRunAt: state?.last_run_at ?? null,
      lastStatus: (state?.last_status as SourceStatus['lastStatus']) ?? null,
      lastError: state?.last_error ?? null,
      lastStats,
      consecutiveFailures: state?.consecutive_failures ?? 0,
      running: running.has(adapter.id),
      activeListings: counts[adapter.id]?.active ?? 0,
      totalListings: counts[adapter.id]?.total ?? 0,
      config: cfg,
      defaultConfig: adapter.defaultConfig,
      note: adapter.note ?? null,
    };
  });
}

/** Человеческое имя настройки для журнала. */
const CONFIG_TITLES: Record<string, string> = {
  enabled: 'включён',
  intervalMinutes: 'интервал, мин',
  pages: 'страниц за запуск',
  maxItemsPerRun: 'объявлений за запуск',
  maxDetailsPerRun: 'деталей за запуск',
  maxBrandsPerRun: 'марок за запуск',
  requestDelayMs: 'пауза между запросами, мс',
  fetchDetails: 'загрузка страниц объявлений',
  modelsPerRun: 'моделей за запуск',
  modelPages: 'страниц модели',
  brands: 'список марок',
  cities: 'список городов',
};

/** Короткое значение для журнала: массивы — количество, длина строки ограничена. */
function shortValue(value: unknown): string {
  if (Array.isArray(value)) return value.length === 0 ? 'пусто' : `${value.length} шт.`;
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  if (value && typeof value === 'object') return 'настройки';
  return String(value).slice(0, 60);
}

export function updateSourceConfig(id: SourceId, patch: Record<string, unknown>): SourceStatus {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  const current = getSourceConfig(id);
  const next = sanitizeConfig(adapter, current, patch);
  saveSourceState(id, next);
  // В журнал — только реально изменённые настройки: было → стало. Раньше сюда писался весь JSON,
  // из-за чего строка на 1,5 КБ прятала остальные события.
  const changes = Object.keys(patch)
    .filter((key) => JSON.stringify(current[key]) !== JSON.stringify(next[key]))
    .map((key) => `${CONFIG_TITLES[key] ?? key}: ${shortValue(current[key])} → ${shortValue(next[key])}`);
  if (changes.length > 0) {
    pushLog(id, `Изменены настройки — ${changes.join(', ')}`);
  } else {
    pushLog(id, 'Настройки сохранены без изменений');
  }
  return listSourceStatuses().find((s) => s.id === id)!;
}

export function isRunning(id: string): boolean {
  return running.has(id);
}

/** Кто инициировал запуск: от этого зависит формулировка в журнале. */
export type RunReason = 'manual' | 'schedule' | 'cli';

/**
 * Останавливает сбор. Прерывание видно в журнале: активный запуск получает AbortError,
 * и раньше это выглядело как обрыв без объяснения.
 */
export function stopSource(id: string): boolean {
  const controller = running.get(id);
  if (!controller) return false;
  const adapter = ADAPTERS.get(id as SourceId);
  pushLog(id, `Остановка сбора по запросу${adapter ? ` («${adapter.name}»)` : ''}`, 'warn');
  controller.abort(new Error('Сбор остановлен пользователем'));
  return true;
}

/** Останавливает все активные сборы (остановка сервера). */
export function stopAllSources(reason = 'остановка сервера'): number {
  let count = 0;
  for (const [id, controller] of running) {
    pushLog(id, `Остановка сбора: ${reason}`, 'warn');
    controller.abort(new Error(`Сбор остановлен: ${reason}`));
    count++;
  }
  return count;
}

/** Можно ли сейчас запустить источник (например, доступен ли прокси и браузер). */
export function getSourceAvailability(id: SourceId): SourceAvailability {
  const adapter = ADAPTERS.get(id);
  if (!adapter) return { ok: false, reason: `Неизвестный источник: ${id}`, hint: null };
  return adapter.availability?.(getSourceConfig(id)) ?? { ok: true, reason: null, hint: null };
}

/** Запускает сбор объявлений из источника. */
export async function runSource(
  id: SourceId,
  overrides: Partial<SourceConfig> = {},
  reason: RunReason = 'manual',
): Promise<RunResult> {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  if (running.has(id)) throw new Error(`Источник «${adapter.name}» уже выполняется`);

  // Переопределения из CLI действуют только на этот запуск и не сохраняются.
  const baseCfg = getSourceConfig(id);
  const cfg: SourceConfig = { ...baseCfg, ...overrides };
  // Ходит ли площадка через пул прокси (PROXY_FOR_SOURCES). Адаптер передаёт это в fetchText.
  cfg.viaProxy = config.proxyForSources.includes(id);
  const availability = adapter.availability?.(cfg);
  if (availability && !availability.ok) {
    throw new Error(availability.reason ?? 'Источник сейчас недоступен');
  }
  const controller = new AbortController();
  running.set(id, controller);

  // Состояние ограничителя частоты и курсоры ротации хранятся в конфигурации источника,
  // чтобы переживать перезапуск сервера.
  const host = hostOf(adapter);
  // Ручной запуск — новая попытка здесь и сейчас: отметку «сайт не отвечает» не учитываем
  // (её ставит прошлый сбой), иначе человек ждал бы десять минут впустую.
  if (host && reason === 'manual') resetNetworkFailures(host);
  if (host) {
    const pacing = baseCfg.pacing;
    if (pacing && typeof pacing === 'object') setRateLimitState(host, pacing as Record<string, number>);
  }
  const nextCfg: SourceConfig = { ...baseCfg };
  const saveState = (patch: Parameters<typeof saveSourceState>[2]) => {
    // Курсоры обхода (какая марка/модель/город следующие) обязаны переживать перезапуск:
    // без них обход каждый раз начинался бы с первого города — и остальные не собирались бы.
    for (const key of ['brandCursor', 'modelCursor', 'regionCursor'] as const) {
      if (typeof cfg[key] === 'number') nextCfg[key] = cfg[key];
    }
    if (host) nextCfg.pacing = getRateLimitState(host);
    saveSourceState(id, nextCfg, patch);
  };

  const runId = startRun(id);
  const startedAt = Date.now();
  const stats = { fetched: 0, created: 0, updated: 0, priceChanges: 0 };
  const errors: string[] = [];
  /** Сайт не отвечал по сети: страницы не открылись ни разу. */
  let offline = false;
  const noteOffline = (reason: string) => {
    if (offline) return;
    offline = true;
    pushLog(id, `Сайт не отвечает (${reason}) — это сбой связи, а не блокировка площадки`, 'warn');
  };
  let pages = 0;
  let detailsFetched = 0;
  let removed = 0;
  const previousFailures = getSourceState(id)?.consecutive_failures ?? 0;

  saveState({ last_status: 'running', last_error: null });
  const brandCount = Array.isArray(cfg.brands) ? cfg.brands.length : 0;
  const reasonText = reason === 'schedule' ? 'по расписанию' : reason === 'cli' ? 'из консоли' : 'вручную';
  pushLog(
    id,
    `Запуск сбора (${reasonText}): марок ${brandCount}, страниц ${Number(cfg.pages ?? 1)} за марку, ` +
      `объявлений за запуск ${Number(cfg.maxItemsPerRun ?? 0) || 'без лимита'}, ` +
      `задержка ${Math.round(Number(cfg.requestDelayMs ?? 0) / 1000)} с`,
  );
  emit('source:started', { source: id });

  try {
    const output = await adapter.fetchListings({
      config: cfg,
      log: (message) => pushLog(id, message),
      signal: controller.signal,
    });
    pages = output.pages;
    errors.push(...output.errors);
    // Адаптер ловит прерывание сам и возвращает то, что успел. Если сбор отменили,
    // не показываем это как успешный результат.
    const abortedByUser = controller.signal.aborted;
    const networkErrors = output.errors.filter((message) => NETWORK_ERROR_MARK.test(message));
    if (pages === 0 && networkErrors.length > 0) noteOffline(networkErrors[0]);
    let blockedMessage: string | null = output.blocked ?? null;
    if (blockedMessage) pushLog(id, `Заблокировано: ${blockedMessage}`);

    const upsert = upsertListings(output.listings);
    stats.fetched = output.listings.length;
    stats.created = upsert.created;
    stats.updated = upsert.updated;
    stats.priceChanges = upsert.priceChanges;

    for (const newId of upsert.newIds) emit('listing:new', { id: newId, source: id });
    for (const changedId of upsert.priceChangedIds) emit('listing:updated', { id: changedId, source: id });

    // 404 — это отсутствующая страница, а не сбой площадки: если ничего другого не случилось,
    // запуск считается нормальным, а причина остаётся в журнале, а не в «последней ошибке».
    const pageErrors = errors.filter((message) => message.includes('(404)'));
    const realErrors = errors.filter((message) => !message.includes('(404)'));

    if (abortedByUser) {
      pushLog(
        id,
        `Сбор остановлен: успели получить ${stats.fetched}, сохранить ${stats.created} объявлений`,
        'warn',
      );
    } else {
      pushLog(
        id,
        `Получено ${stats.fetched}, новых ${stats.created}, обновлено ${stats.updated}, изменений цен ${stats.priceChanges}`,
        'ok',
      );
      for (const pageError of output.errors.slice(0, 10)) pushLog(id, pageError, pageError.includes('(404)') ? 'info' : 'warn');
      if (pageErrors.length > 10) {
        pushLog(id, `Ещё ${pageErrors.length - 10} ${plural(pageErrors.length - 10, 'адрес', 'адреса', 'адресов')} не существует (404)`);
      }
    }

    if (
      !abortedByUser &&
      !blockedMessage &&
      !output.skipDetails &&
      cfg.fetchDetails &&
      adapter.fetchDetails &&
      cfg.maxDetailsPerRun > 0
    ) {
      const pending = getListingsNeedingDetails(id, cfg.maxDetailsPerRun);
      const withoutDetails = countListingsNeedingDetails(id);
      pushLog(
        id,
        `Загрузка деталей: ${pending.length} объявлений` +
          (withoutDetails > pending.length
            ? `; ещё ${withoutDetails - pending.length} без деталей останутся на следующий запуск ` +
              `(норма за запуск — ${cfg.maxDetailsPerRun}, меняется в настройках карточки)`
            : ''),
      );
      let rateLimited = 0;
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        if (controller.signal.aborted) break;
        try {
          const details = await adapter.fetchDetails({
            url: item.url,
            sourceId: item.sourceId,
            config: cfg,
            log: (message) => pushLog(id, message),
            signal: controller.signal,
          });
          if (details) {
            updateListingDetails(item.id, details);
            detailsFetched++;
          } else {
            removed++;
          }
        } catch (err) {
          if (err instanceof SourceBlockedError) {
            if (err.retryable && rateLimited < 3) {
              // Лимит частоты: пережидаем паузу и повторяем то же объявление.
              rateLimited++;
              pushLog(id, `Лимит запросов (429) на ${item.url}: пауза, затем повтор`);
              i--;
              continue;
            }
            blockedMessage = err.message;
            pushLog(id, `Заблокировано: ${blockedMessage}`);
            break;
          }
          if (err instanceof DetailsUnavailableError) {
            // Список собран, детали недоступны — сохраняем то, что есть, и не считаем запуск заблокированным.
            pushLog(id, `Детали недоступны: ${err.message}`);
            errors.push(`Детали: ${err.message}`);
            break;
          }
          errors.push(`Детали ${item.url}: ${errorMessage(err)}`);
        }
      }
    }

    // Объявление считается снятым, если его не видели дольше staleHours. Но если марки обходятся
    // по кругу дольше этого срока, порог увеличивается, иначе живые объявления помечались бы снятыми.
    const brandsPerRun = Number(cfg.maxBrandsPerRun ?? 0);
    const brandCount = Array.isArray(cfg.brands) ? cfg.brands.length : 0;
    const rotationHours =
      brandsPerRun > 0 && brandCount > 0 ? (brandCount / brandsPerRun) * (Number(cfg.intervalMinutes) || 0) / 60 : 0;
    const staleHours = Math.max(Number(cfg.staleHours ?? config.staleHours), rotationHours * 1.5);
    removed += markStaleAsRemoved(id, staleHours);
    const metrics = recomputeMetrics();
    invalidateMarketCache();
    pushLog(id, `Метрики пересчитаны: ${metrics.updated} объявлений за ${metrics.durationMs} мс`);

    const durationMs = Date.now() - startedAt;
    const lastStats = { ...stats, detailsFetched, pages, durationMs };
    const status: RunResult['status'] = abortedByUser
      ? 'error'
      : offline
        ? 'offline'
        : blockedMessage
          ? 'blocked'
          : 'ok';
    const errorText = abortedByUser
      ? 'Сбор остановлен пользователем'
      : offline
        ? `Сайт не отвечает: ${networkErrors[0] ?? 'нет связи'}`
        : blockedMessage
          ? blockedMessage
          : realErrors.length > 0
            ? realErrors.slice(0, 8).join('; ')
            : null;

    finishRun(runId, status, stats, errorText);
    saveState({
      last_run_at: new Date().toISOString(),
      last_status: status,
      last_error: errorText,
      last_stats: JSON.stringify(lastStats),
      consecutive_failures: blockedMessage || offline ? previousFailures + 1 : 0,
    });
    emit('source:finished', { source: id, status });

    return {
      source: id,
      status,
      ...stats,
      detailsFetched,
      removed,
      pages,
      errors: blockedMessage ? [blockedMessage, ...errors] : errors,
      durationMs,
    };
  } catch (err) {
    const blocked = err instanceof SourceBlockedError;
    const offlineFailure = err instanceof NetworkError;
    const aborted = controller.signal.aborted && !(err instanceof SourceBlockedError);
    const message = aborted ? 'Сбор остановлен' : errorMessage(err);
    const durationMs = Date.now() - startedAt;

    if (aborted) {
      // Отмена — не ошибка площадки: сохраняем то, что успели, и пишем понятную строку.
      finishRun(runId, 'error', stats, message);
      saveState({
        last_run_at: new Date().toISOString(),
        last_status: 'error',
        last_error: message,
        last_stats: JSON.stringify({ ...stats, detailsFetched, pages, durationMs }),
        consecutive_failures: previousFailures,
      });
      pushLog(id, `Сбор остановлен через ${(durationMs / 1000).toFixed(1)} с; получено ${stats.fetched}, сохранено ${stats.created}`, 'warn');
      emit('source:finished', { source: id, status: 'error' });
      return { source: id, status: 'error', ...stats, detailsFetched, removed, pages, errors: [message], durationMs };
    }

    const failureStatus: RunResult['status'] = blocked ? 'blocked' : offlineFailure ? 'offline' : 'error';
    finishRun(runId, blocked ? 'blocked' : offlineFailure ? 'offline' : 'error', stats, message);
    saveState({
      last_run_at: new Date().toISOString(),
      last_status: failureStatus,
      last_error: offlineFailure ? `Сайт не отвечает: ${message}` : message,
      last_stats: JSON.stringify({ ...stats, detailsFetched, pages, durationMs }),
      consecutive_failures: previousFailures + 1,
    });
    pushLog(
      id,
      blocked
        ? `Заблокировано: ${message}`
        : offlineFailure
          ? `Сайт не отвечает: ${message} — это сбой связи, а не блокировка площадки`
          : `Ошибка: ${message}`,
    );
    emit('source:finished', { source: id, status: failureStatus });

    return { source: id, status: failureStatus, ...stats, detailsFetched, removed, pages, errors: [message, ...errors], durationMs };
  } finally {
    running.delete(id);
  }
}

export async function probeSource(id: SourceId): Promise<ProbeResult> {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  const startedAt = Date.now();
  clearSourceLogs(id);
  // Проверка доступности — это и есть «попробовать сейчас»: снимаем отметку прошлого сбоя.
  const host = hostOf(adapter);
  if (host) resetNetworkFailures(host);
  pushLog(id, `Проверка доступности «${adapter.name}» — пошагово`);
  try {
    const result = await adapter.probe(getSourceConfig(id), (message) => pushLog(id, message));
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    pushLog(id, `Итог: ${result.status} — ${result.message} (${seconds} с)`, result.ok ? 'ok' : 'warn');
    return result;
  } catch (err) {
    pushLog(id, `Проверка не удалась: ${errorMessage(err)} (${((Date.now() - startedAt) / 1000).toFixed(1)} с)`, 'error');
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Планировщик
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
/** До какого момента запуск источника откладывался из-за паузы площадки (чтобы не повторять запись в журнале). */
const deferredUntil = new Map<string, string>();

function tick(): void {
  for (const adapter of ADAPTERS.values()) {
    if (running.has(adapter.id)) continue;
    let cfg: SourceConfig;
    try {
      cfg = getSourceConfig(adapter.id);
    } catch {
      continue;
    }
    if (!cfg.enabled) continue;

    const availability = adapter.availability?.(cfg);
    if (availability && !availability.ok) {
      const reason = availability.reason ?? 'Источник недоступен';
      if (skipReasons.get(adapter.id) !== reason) {
        skipReasons.set(adapter.id, reason);
        pushLog(adapter.id, `Пропуск: ${reason}`);
      }
      continue;
    }
    skipReasons.delete(adapter.id);

    // Пока площадка на паузе после 429, запуск не начинается: иначе он сразу завершится ошибкой.
    const cooldownUntil = Number((cfg.pacing as { cooldownUntil?: number } | undefined)?.cooldownUntil ?? 0);
    if (cooldownUntil > Date.now()) {
      const until = new Date(cooldownUntil).toISOString();
      if (deferredUntil.get(adapter.id) !== until) {
        deferredUntil.set(adapter.id, until);
        pushLog(adapter.id, `Следующий запуск отложен до ${until.slice(11, 16)} UTC: площадка на паузе после 429`);
      }
      continue;
    }
    deferredUntil.delete(adapter.id);

    const state = getSourceState(adapter.id);
    const last = state?.last_run_at ? new Date(state.last_run_at).getTime() : 0;
    const backoff = Math.min(state?.consecutive_failures ?? 0, 4);
    const intervalMs = Number(cfg.intervalMinutes) * 60_000 * Math.pow(2, backoff);
    if (Date.now() - last < intervalMs) continue;

    runSource(adapter.id, {}, 'schedule').catch((err) =>
      console.error(`[${adapter.id}] Неожиданная ошибка:`, err),
    );
  }
}

export function startScheduler(): void {
  if (!config.scheduler || timer) return;
  timer = setInterval(tick, 30_000);
  setTimeout(tick, 3000);
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
  stopAllSources('сервер останавливается');
}
