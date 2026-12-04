import { config } from '../config';
import type { SourceId, SourceStatus } from '../../shared/types';
import type { ProbeResult, SourceAdapter, SourceAvailability, SourceConfig } from './types';
import { dromAdapter } from './drom';
import { avitoAdapter } from './avito';
import { autoruAdapter } from './autoru';
import { demoAdapter } from './demo';
import { DetailsUnavailableError, SourceBlockedError, errorMessage, getRateLimitState, setRateLimitState } from './http';
import {
  finishRun,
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

const ADAPTERS = new Map<SourceId, SourceAdapter>([
  ['drom', dromAdapter],
  ['avito', avitoAdapter],
  ['autoru', autoruAdapter],
  ['demo', demoAdapter],
]);

const running = new Map<string, AbortController>();
const logs = new Map<string, string[]>();
const skipReasons = new Map<string, string>();
const MAX_LOGS = 200;

export interface RunResult {
  source: SourceId;
  status: 'ok' | 'error' | 'blocked';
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

function hostOf(adapter: SourceAdapter): string | null {
  try {
    return adapter.siteUrl ? new URL(adapter.siteUrl).host : null;
  } catch {
    return null;
  }
}

function pushLog(source: string, message: string): void {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${message}`;
  const list = logs.get(source) ?? [];
  list.push(line);
  if (list.length > MAX_LOGS) list.splice(0, list.length - MAX_LOGS);
  logs.set(source, list);
  console.log(`[${source}] ${message}`);
}

export function getSourceLogs(source: string): string[] {
  return logs.get(source) ?? [];
}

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

export function updateSourceConfig(id: SourceId, patch: Record<string, unknown>): SourceStatus {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  const next = sanitizeConfig(adapter, getSourceConfig(id), patch);
  saveSourceState(id, next);
  pushLog(id, `Конфигурация обновлена: ${JSON.stringify(next)}`);
  return listSourceStatuses().find((s) => s.id === id)!;
}

export function isRunning(id: string): boolean {
  return running.has(id);
}

/** Можно ли сейчас запустить источник (например, доступен ли прокси и браузер). */
export function getSourceAvailability(id: SourceId): SourceAvailability {
  const adapter = ADAPTERS.get(id);
  if (!adapter) return { ok: false, reason: `Неизвестный источник: ${id}`, hint: null };
  return adapter.availability?.(getSourceConfig(id)) ?? { ok: true, reason: null, hint: null };
}

/** Запускает сбор объявлений из источника. */
export async function runSource(id: SourceId, overrides: Partial<SourceConfig> = {}): Promise<RunResult> {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  if (running.has(id)) throw new Error(`Источник «${adapter.name}» уже выполняется`);

  // Переопределения из CLI действуют только на этот запуск и не сохраняются.
  const baseCfg = getSourceConfig(id);
  const cfg: SourceConfig = { ...baseCfg, ...overrides };
  const availability = adapter.availability?.(cfg);
  if (availability && !availability.ok) {
    throw new Error(availability.reason ?? 'Источник сейчас недоступен');
  }
  const controller = new AbortController();
  running.set(id, controller);

  // Состояние ограничителя частоты и курсоры ротации хранятся в конфигурации источника,
  // чтобы переживать перезапуск сервера.
  const host = hostOf(adapter);
  if (host) {
    const pacing = baseCfg.pacing;
    if (pacing && typeof pacing === 'object') setRateLimitState(host, pacing as Record<string, number>);
  }
  const nextCfg: SourceConfig = { ...baseCfg };
  const saveState = (patch: Parameters<typeof saveSourceState>[2]) => {
    for (const key of ['brandCursor', 'modelCursor'] as const) {
      if (typeof cfg[key] === 'number') nextCfg[key] = cfg[key];
    }
    if (host) nextCfg.pacing = getRateLimitState(host);
    saveSourceState(id, nextCfg, patch);
  };

  const runId = startRun(id);
  const startedAt = Date.now();
  const stats = { fetched: 0, created: 0, updated: 0, priceChanges: 0 };
  const errors: string[] = [];
  let pages = 0;
  let detailsFetched = 0;
  let removed = 0;
  const previousFailures = getSourceState(id)?.consecutive_failures ?? 0;

  saveState({ last_status: 'running', last_error: null });
  pushLog(id, 'Запуск сбора объявлений');
  emit('source:started', { source: id });

  try {
    const output = await adapter.fetchListings({
      config: cfg,
      log: (message) => pushLog(id, message),
      signal: controller.signal,
    });
    pages = output.pages;
    errors.push(...output.errors);
    let blockedMessage: string | null = output.blocked ?? null;
    if (blockedMessage) pushLog(id, `Заблокировано: ${blockedMessage}`);

    const upsert = upsertListings(output.listings);
    stats.fetched = output.listings.length;
    stats.created = upsert.created;
    stats.updated = upsert.updated;
    stats.priceChanges = upsert.priceChanges;

    for (const newId of upsert.newIds) emit('listing:new', { id: newId, source: id });
    for (const changedId of upsert.priceChangedIds) emit('listing:updated', { id: changedId, source: id });

    pushLog(
      id,
      `Получено ${stats.fetched}, новых ${stats.created}, обновлено ${stats.updated}, изменений цен ${stats.priceChanges}`,
    );

    if (!blockedMessage && !output.skipDetails && cfg.fetchDetails && adapter.fetchDetails && cfg.maxDetailsPerRun > 0) {
      const pending = getListingsNeedingDetails(id, cfg.maxDetailsPerRun);
      pushLog(id, `Загрузка деталей: ${pending.length} объявлений`);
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
    const status: RunResult['status'] = blockedMessage ? 'blocked' : 'ok';
    const errorText = blockedMessage
      ? blockedMessage
      : errors.length > 0
        ? errors.slice(0, 8).join('; ')
        : null;

    finishRun(runId, status, stats, errorText);
    saveState({
      last_run_at: new Date().toISOString(),
      last_status: status,
      last_error: errorText,
      last_stats: JSON.stringify(lastStats),
      consecutive_failures: blockedMessage ? previousFailures + 1 : 0,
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
    const message = errorMessage(err);
    const durationMs = Date.now() - startedAt;

    finishRun(runId, blocked ? 'blocked' : 'error', stats, message);
    saveState({
      last_run_at: new Date().toISOString(),
      last_status: blocked ? 'blocked' : 'error',
      last_error: message,
      last_stats: JSON.stringify({ ...stats, detailsFetched, pages, durationMs }),
      consecutive_failures: previousFailures + 1,
    });
    pushLog(id, blocked ? `Заблокировано: ${message}` : `Ошибка: ${message}`);
    emit('source:finished', { source: id, status: blocked ? 'blocked' : 'error' });

    return { source: id, status: blocked ? 'blocked' : 'error', ...stats, detailsFetched, removed, pages, errors: [message, ...errors], durationMs };
  } finally {
    running.delete(id);
  }
}

export async function probeSource(id: SourceId): Promise<ProbeResult> {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`Неизвестный источник: ${id}`);
  const result = await adapter.probe(getSourceConfig(id));
  pushLog(id, `Проверка доступности: ${result.status} — ${result.message}`);
  return result;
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

    runSource(adapter.id).catch((err) => console.error(`[${adapter.id}] Неожиданная ошибка:`, err));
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
  for (const controller of running.values()) controller.abort();
}
