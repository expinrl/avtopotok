import { Router } from 'express';
import { takeDbNotice } from '../db';
import type { ListingFilters, SortOption, SourceId, TrafficLight } from '../../shared/types';
import {
  getCardsByIds,
  getFacets,
  getListingRow,
  getModelOptions,
  getPriceHistory,
  getDuplicates,
  getSourceCounts,
  queryListings,
  rowToCard,
  upsertListings,
} from '../db/repo';
import { estimateValue } from '../services/valuation';
import { getMarketOverview, getMetricsRows, getModelStats, invalidateMarketCache } from '../services/market';
import { groupByBrand, groupByModel, recomputeMetrics } from '../services/metrics';
import { checkByIdentifier, checkProviderInfo } from '../services/vinCheck';
import { parseImport } from '../services/importer';
import { addSseClient, sseClientCount } from '../services/events';
import {
  getAdapter,
  getSourceConfig,
  getSourceAvailability,
  getSourceLogs,
  isRunning,
  listSourceStatuses,
  probeSource,
  runSource,
  stopSource,
  updateSourceConfig,
} from '../parsers/registry';
import { formatLogEntry } from '../parsers/logs';
import { config } from '../config';
import { proxyPoolStatus, recheckProxies } from '../parsers/net';
import { checkSubscriptionFile, refreshVpnNow, vpnState, xrayPath } from '../parsers/vpn-manager';
import type { SourceConfig } from '../parsers/types';
import { catalogFetchedAt, loadMakeCatalog, loadRegionCatalog, unnamedEntries } from '../parsers/catalog';
import * as dromCatalog from '../parsers/drom';
import * as avitoCatalog from '../parsers/avito';
import * as autoruCatalog from '../parsers/autoru';
import { demoPhotoSvg } from '../services/demoPhoto';
import { isAllowedImageHost, serveImage } from '../services/imageProxy';
import { fromBase64Url } from '../../shared/imagePath';

export const apiRouter = Router();

type Query = Record<string, unknown>;

function str(q: Query, key: string): string | undefined {
  const value = q[key];
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim() || undefined;
  return undefined;
}

function num(q: Query, key: string): number | undefined {
  const value = str(q, key);
  if (value == null) return undefined;
  const n = Number(value.replace(/\s/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

function list(q: Query, key: string): string[] | undefined {
  const value = q[key];
  const raw: string[] = [];
  if (typeof value === 'string') raw.push(...value.split(','));
  else if (Array.isArray(value)) {
    for (const item of value) if (typeof item === 'string') raw.push(...item.split(','));
  }
  const out = raw.map((s) => s.trim()).filter(Boolean);
  return out.length ? out : undefined;
}

const SORTS: SortOption[] = ['new', 'price_asc', 'price_desc', 'year_desc', 'year_asc', 'mileage_asc', 'discount', 'liquidity'];
const TRAFFIC: TrafficLight[] = ['green', 'yellow', 'red', 'gray'];

export function parseFilters(q: Query): ListingFilters {
  const sort = str(q, 'sort') as SortOption | undefined;
  const sellerType = str(q, 'sellerType');
  const status = str(q, 'status');
  return {
    query: str(q, 'query'),
    sources: list(q, 'sources') as SourceId[] | undefined,
    brands: list(q, 'brands'),
    models: list(q, 'models'),
    regions: list(q, 'regions'),
    bodyTypes: list(q, 'bodyTypes'),
    transmissions: list(q, 'transmissions'),
    engineTypes: list(q, 'engineTypes'),
    drives: list(q, 'drives'),
    traffic: list(q, 'traffic')?.filter((t): t is TrafficLight => TRAFFIC.includes(t as TrafficLight)),
    yearFrom: num(q, 'yearFrom'),
    yearTo: num(q, 'yearTo'),
    priceFrom: num(q, 'priceFrom'),
    priceTo: num(q, 'priceTo'),
    mileageFrom: num(q, 'mileageFrom'),
    mileageTo: num(q, 'mileageTo'),
    sellerType: sellerType === 'private' || sellerType === 'dealer' ? sellerType : undefined,
    belowMarket: num(q, 'belowMarket'),
    status: status === 'active' || status === 'removed' || status === 'sold' ? status : undefined,
    since: str(q, 'since'),
    seenSince: str(q, 'seenSince'),
    ids: list(q, 'ids'),
    sort: sort && SORTS.includes(sort) ? sort : 'new',
    page: num(q, 'page'),
    limit: num(q, 'limit'),
  };
}

// ---------------------------------------------------------------------------
// Объявления
// ---------------------------------------------------------------------------

apiRouter.get('/listings', (req, res) => {
  res.json(queryListings(parseFilters(req.query as Query)));
});

apiRouter.get('/listings/facets', (req, res) => {
  res.json(getFacets(str(req.query as Query, 'brand')));
});

apiRouter.get('/listings/:id', (req, res) => {
  const row = getListingRow(req.params.id);
  if (!row) {
    res.status(404).json({ error: 'Объявление не найдено' });
    return;
  }

  const card = rowToCard(row);
  const rows = getMetricsRows();
  const modelRows = groupByModel(rows).get(`${row.brand}\u0000${row.model}`) ?? [];
  const brandRows = groupByBrand(rows).get(row.brand) ?? [];

  const valuation = estimateValue(
    {
      brand: row.brand,
      model: row.model,
      year: row.year,
      mileage: row.mileage,
      region: row.region,
      price: row.price,
      excludeId: row.id,
      bodyType: row.body_type,
      transmission: row.transmission,
      engineVolume: row.engine_volume,
    },
    modelRows,
    brandRows,
    modelRows,
  );

  let check = null;
  if (row.check_json) {
    try {
      check = JSON.parse(row.check_json);
    } catch {
      check = null;
    }
  }
  let vinReport = null;
  if (row.vin_report) {
    try {
      vinReport = JSON.parse(row.vin_report);
    } catch {
      vinReport = null;
    }
  }

  res.json({
    ...card,
    description: row.description,
    vin: row.vin,
    owners: row.owners,
    priceHistory: getPriceHistory(row.id),
    check,
    valuation,
    duplicates: getDuplicates(row),
    vinReport,
  });
});

apiRouter.post('/listings/by-ids', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 500) : [];
  res.json({ items: getCardsByIds(ids) });
});

apiRouter.get('/models', (_req, res) => {
  res.json({ items: getModelOptions() });
});

// ---------------------------------------------------------------------------
// Оценка и рынок
// ---------------------------------------------------------------------------

apiRouter.post('/valuation', (req, res) => {
  const body = req.body ?? {};
  const brand = String(body.brand ?? '').trim();
  const model = String(body.model ?? '').trim();
  const year = Number(body.year);
  const mileage = body.mileage == null || body.mileage === '' ? null : Number(body.mileage);
  const price = body.price == null || body.price === '' ? null : Number(body.price);

  if (!brand || !model || !Number.isFinite(year) || year < 1970 || year > 2035) {
    res.status(400).json({ error: 'Укажите марку, модель и корректный год выпуска' });
    return;
  }
  if (mileage != null && (!Number.isFinite(mileage) || mileage < 0)) {
    res.status(400).json({ error: 'Некорректный пробег' });
    return;
  }

  const rows = getMetricsRows();
  const modelRows = groupByModel(rows).get(`${brand}\u0000${model}`) ?? [];
  const brandRows = groupByBrand(rows).get(brand) ?? [];

  const result = estimateValue(
    {
      brand,
      model,
      year,
      mileage,
      region: body.region ? String(body.region) : null,
      price,
      bodyType: body.bodyType ? String(body.bodyType) : null,
      transmission: body.transmission ? String(body.transmission) : null,
      engineVolume: body.engineVolume ? Number(body.engineVolume) : null,
    },
    modelRows,
    brandRows,
    modelRows,
  );
  res.json(result);
});

apiRouter.get('/market/overview', (_req, res) => {
  res.json(getMarketOverview());
});

apiRouter.get('/market/model', (req, res) => {
  const brand = str(req.query as Query, 'brand');
  const model = str(req.query as Query, 'model');
  if (!brand || !model) {
    res.status(400).json({ error: 'Укажите марку и модель' });
    return;
  }
  const stats = getModelStats(brand, model);
  if (!stats) {
    res.status(404).json({ error: 'По этой модели пока нет активных объявлений' });
    return;
  }
  res.json(stats);
});

// ---------------------------------------------------------------------------
// Проверка по VIN / госномеру
// ---------------------------------------------------------------------------

apiRouter.get('/check/info', (_req, res) => {
  res.json(checkProviderInfo());
});

apiRouter.post('/check', async (req, res) => {
  const input = String(req.body?.vin ?? req.body?.identifier ?? '');
  try {
    res.json(await checkByIdentifier(input));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// Источники
// ---------------------------------------------------------------------------

apiRouter.get('/sources', (_req, res) => {
  // Состояние подписки (VPN) отдаётся тем же ответом: интерфейс страницы «Источники»
  // открывает карточки одним запросом. Тексты подписок тоже лежат внутри состояния —
  // это мегабайты строк, и браузеру они не нужны: без них ответ был на порядок больше.
  const vpn = vpnState();
  const { texts: _texts, ...vpnWithoutTexts } = vpn;
  res.json({
    items: listSourceStatuses(),
    respectRobots: process.env.RESPECT_ROBOTS !== 'false',
    proxy: proxyPoolStatus(),
    vpn: vpnWithoutTexts,
    // Какие площадки ходят через пул прокси (PROXY_FOR_SOURCES) — показываем в интерфейсе.
    proxySources: config.proxyForSources,
  });
});

/**
 * Перепроверить пул прокси сейчас, не дожидаясь фонового цикла. Кнопка в панели:
 * человек видит «доступно 0 из 2», хотя туннель встаёт, — и должен иметь возможность
 * обновить цифры сам, а не ждать и не перезапускать сервер.
 */
apiRouter.post('/proxy/recheck', async (_req, res) => {
  try {
    const result = await recheckProxies();
    res.json({ ...result, status: proxyPoolStatus() });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Справочники площадок: марки и города, снятые со страниц самих площадок.
// Ими пользуется обход объявлений: сначала справочник, потом запросы по нему.
const CATALOGS = {
  drom: { make: dromCatalog.refreshMakeCatalog, region: dromCatalog.refreshRegionCatalog },
  avito: { make: avitoCatalog.refreshMakeCatalog, region: avitoCatalog.refreshRegionCatalog },
  autoru: { make: autoruCatalog.refreshMakeCatalog, region: autoruCatalog.refreshRegionCatalog },
} as const;

type CatalogSource = keyof typeof CATALOGS;

/** Страницы, с которых снимаются справочники: показываются в интерфейсе. */
const CATALOG_URLS: Record<CatalogSource, { make: string; region: string }> = {
  drom: { make: dromCatalog.CATALOG_URL, region: dromCatalog.REGIONS_URL },
  avito: { make: avitoCatalog.CATALOG_URL, region: avitoCatalog.REGIONS_URL },
  autoru: { make: autoruCatalog.CATALOG_URL, region: autoruCatalog.REGIONS_URL },
};
type CatalogKind = 'make' | 'region';

function catalogSource(value: unknown): CatalogSource | null {
  return typeof value === 'string' && value in CATALOGS ? (value as CatalogSource) : null;
}

/** Сколько городов пойдёт в обход с этой площадки — по тому же правилу, что и в парсере. */
function catalogCitiesInUse(id: CatalogSource, cfg: SourceConfig): number {
  // У Дрома пустой справочник означает адрес без города (`''`) — это «вся страна», а не
  // «ни одного города», поэтому так и считаем: список с пустой строкой = один обход.
  if (id === 'drom') return dromCatalog.regionList(cfg).filter(Boolean).length;
  if (id === 'autoru') return autoruCatalog.cityList(cfg).length;
  return avitoCatalog.regionList(cfg).filter((city) => city !== 'all').length;
}

/** Справочники одной площадки (или всех, если площадка не указана). */
function catalogState(source?: CatalogSource) {
  const sources = source ? [source] : (Object.keys(CATALOGS) as CatalogSource[]);
  return sources.map((id) => {
    const makes = loadMakeCatalog(id);
    const regions = loadRegionCatalog(id);
    return {
      source: id,
      makes: makes.length,
      regions: regions.length,
      makesFetchedAt: catalogFetchedAt(id, 'make'),
      regionsFetchedAt: catalogFetchedAt(id, 'region'),
      sampleMakes: makes.slice(0, 20).map((m) => m.slug),
      // Сколько городов реально пойдёт в обход: справочник со страницы, а если он пуст —
      // встроенный список. Без этого «городов: 3» выглядело как «собираем три города»,
      // хотя сбор шёл по всей стране.
      ...(() => {
        try {
          const cfg = getSourceConfig(id);
          return { citiesInUse: catalogCitiesInUse(id, cfg) };
        } catch {
          return { citiesInUse: null as number | null };
        }
      })(),
      // Откуда справочник: адрес страницы, с которой он снимается. По нему видно, что
      // «марки» не собираются со страницы объявлений.
      makesUrl: CATALOG_URLS[id]?.make ?? null,
      regionsUrl: CATALOG_URLS[id]?.region ?? null,
    };
  });
}

/**
 * Что не так с сохранённым справочником. Список должен отвечать на вопрос «почему сбор идёт
 * не туда», а не только показывать число записей: так в «марках» Дрома годами жили города.
 */
type CatalogNote = { text: string; level: 'info' | 'warn' };

function catalogProblems(id: CatalogSource): CatalogNote[] {
  const problems: CatalogNote[] = [];
  const makes = loadMakeCatalog(id);
  const regions = loadRegionCatalog(id);
  // Пустой справочник — это не поломка: он собирается при первом запуске. Поэтому
  // «не собраны» — спокойная строка, а не оранжевое предупреждение.
  if (makes.length === 0) problems.push({ text: 'марки ещё не собраны — пока идёт встроенный список', level: 'info' });
  if (regions.length === 0) {
    const cities = (() => {
      try {
        return catalogCitiesInUse(id, getSourceConfig(id));
      } catch {
        return 0;
      }
    })();
    problems.push({
      text:
        cities > 0
          ? `города ещё не собраны — пока обход по встроенному списку (${cities})`
          : 'города ещё не собраны — пока обход по всей стране одним списком',
      level: 'info',
    });
  }
  // Настоящая проблема — только запись, у которой названия нет вовсе (пустое или
  // нечитаемая латиница). «Название = slug» — это нормальные `moscow`/`spb` у Дрома и
  // подписи вида «Alfa Romeo» у Авито: такие записи рабочие, предупреждать о них незачем.
  const unnamed = unnamedEntries([...makes, ...regions]);
  if (unnamed.length > 0) {
    problems.push({
      text: `${unnamed.length} записей без названия (например, ${unnamed
        .slice(0, 3)
        .map((row) => row.slug)
        .join(', ')}) — пересоберите справочник`,
      level: 'warn',
    });
  }
  return problems;
}

apiRouter.get('/catalog', (req, res) => {
  const source = catalogSource(str(req.query, 'source'));
  if (str(req.query, 'source') && !source) {
    res.status(400).json({ error: 'Неизвестная площадка: ожидается drom, avito или autoru' });
    return;
  }
  // `?source=drom&kind=make` — полный список марок или городов одной площадки.
  const kind = str(req.query, 'kind') as CatalogKind | undefined;
  if (source && (kind === 'make' || kind === 'region')) {
    const items = kind === 'make' ? loadMakeCatalog(source) : loadRegionCatalog(source);
    res.json({ source, kind, total: items.length, fetchedAt: catalogFetchedAt(source, kind), items: items.slice(0, 2000) });
    return;
  }
  // `?problems=1` — почему справочник мог собраться неправильно (для панели в интерфейсе).
  const problems: { source: string; text: string; level: 'info' | 'warn' }[] = (
    source ? [source] : (Object.keys(CATALOGS) as CatalogSource[])
  ).flatMap((id) => catalogProblems(id).map((note) => ({ source: id as string, ...note })));
  // База, которая была пересоздана из-за повреждения, — тоже причина «всё пусто».
  const dbNotice = takeDbNotice();
  if (dbNotice) problems.push({ source: 'db', text: dbNotice, level: 'warn' });
  res.json({ items: catalogState(source ?? undefined), problems });
});

apiRouter.post('/catalog/refresh', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const requested = body.source ?? req.query.source;
  const source = catalogSource(requested);
  if (requested !== undefined && !source) {
    res.status(400).json({ error: 'Неизвестная площадка: ожидается drom, avito или autoru' });
    return;
  }
  const kind = (body.kind ?? req.query.kind) === 'region' ? 'region' : body.kind === 'all' ? 'all' : 'make';
  const targets = source ? [source] : (Object.keys(CATALOGS) as CatalogSource[]);
  const results: { source: string; kind: string; ok: boolean; total?: number; error?: string }[] = [];

  for (const id of targets) {
    const kinds: CatalogKind[] = kind === 'all' ? ['make', 'region'] : [kind];
    // Города собираются первыми: при сохранении марок справочник городов уже есть, и настоящая
    // марка не будет выброшена как «тоже город» (см. saveCatalog).
    for (const k of kind === 'all' ? (['region', 'make'] as CatalogKind[]) : kinds) {
      try {
        const total = await CATALOGS[id][k]();
        results.push({ source: id, kind: k, ok: true, total });
      } catch (err) {
        results.push({ source: id, kind: k, ok: false, error: (err as Error).message });
      }
    }
  }

  const failed = results.filter((r) => !r.ok);
  // Одиночный запрос по одной площадке и одному виду — отвечаем 500 при ошибке,
  // как раньше; пакетный обход всегда отдаёт разбивку по площадкам.
  if (results.length === 1 && failed.length === 1) {
    res.status(500).json({ error: failed[0].error, items: results });
    return;
  }
  res.json({ ok: failed.length === 0, items: results, catalogs: catalogState(source ?? undefined) });
});

// Российские выходы из бесплатных подписок: состояние и ручное обновление.
apiRouter.get('/vpn', (_req, res) => {
  res.json(vpnState());
});

apiRouter.post('/vpn/refresh', async (_req, res) => {
  try {
    res.json(await refreshVpnNow());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * Проверка одного файла подписки: кнопка «обновить» у файла. Остальные файлы не трогаются,
 * лимит VPN_MAX_CONFIGS не применяется — проверяется весь список этого файла.
 * `wait=false` (по умолчанию) — отвечает сразу и идёт в фоне; прогресс виден в GET /vpn.
 */
apiRouter.post('/vpn/files/refresh', async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url : '';
  if (!url) {
    res.status(400).json({ error: 'Не указан файл подписки' });
    return;
  }
  // Проверить файл без Xray невозможно. Раньше сервер всё равно отвечал «запущено»,
  // и кнопка у файла выглядела как обновление всей карточки: ничего не происходило.
  if (!xrayPath()) {
    res.status(400).json({
      error: 'Бинарник Xray не найден: положите его в vendor/xray/xray или задайте XRAY_PATH',
    });
    return;
  }
  if (req.query.wait === 'true') {
    try {
      await checkSubscriptionFile(url);
      res.json(vpnState());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
    return;
  }
  checkSubscriptionFile(url).catch((err) => console.error(err));
  res.status(202).json({ started: true });
});

apiRouter.post('/sources/:id/run', async (req, res) => {
  const adapter = getAdapter(req.params.id);
  if (!adapter) {
    res.status(404).json({ error: 'Источник не найден' });
    return;
  }
  if (isRunning(adapter.id)) {
    res.status(409).json({ error: 'Источник уже выполняется' });
    return;
  }
  const availability = getSourceAvailability(adapter.id);
  if (!availability.ok) {
    res.status(400).json({ error: availability.reason ?? 'Источник сейчас недоступен' });
    return;
  }
  const wait = req.query.wait === 'true';
  if (wait) {
    try {
      const result = await runSource(adapter.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  runSource(adapter.id, {}, 'manual').catch((err) => console.error(err));
  res.status(202).json({ started: true });
});

/** Остановка сбора: кнопка «Отменить» в интерфейсе. */
apiRouter.post('/sources/:id/stop', (req, res) => {
  const adapter = getAdapter(req.params.id);
  if (!adapter) {
    res.status(404).json({ error: 'Источник не найден' });
    return;
  }
  if (!stopSource(adapter.id)) {
    res.status(409).json({ error: 'Сбор уже не выполняется' });
    return;
  }
  res.json({ stopped: true });
});

apiRouter.patch('/sources/:id', (req, res) => {
  const adapter = getAdapter(req.params.id);
  if (!adapter) {
    res.status(404).json({ error: 'Источник не найден' });
    return;
  }
  const patch = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  res.json(updateSourceConfig(adapter.id, patch));
});

apiRouter.post('/sources/:id/probe', async (req, res) => {
  const adapter = getAdapter(req.params.id);
  if (!adapter) {
    res.status(404).json({ error: 'Источник не найден' });
    return;
  }
  // Проверка может занять минуты (браузер + медленный прокси). Ошибку возвращаем как
  // результат проверки, а не как 500: интерфейс показывает её в карточке источника.
  try {
    res.json(await probeSource(adapter.id));
  } catch (err) {
    res.status(200).json({
      ok: false,
      status: 'error',
      message: (err as Error).message,
    });
  }
});

apiRouter.get('/sources/:id/logs', (req, res) => {
  const adapter = getAdapter(req.params.id);
  if (!adapter) {
    res.status(404).json({ error: 'Источник не найден' });
    return;
  }
  // Возвращаем и структурные строки, и готовый текст: интерфейсу нужно и то, и другое.
  const entries = getSourceLogs(adapter.id);
  res.json({ items: entries.map(formatLogEntry), entries });
});

apiRouter.post('/import', (req, res) => {
  const format = req.body?.format === 'csv' ? 'csv' : 'json';
  const data = typeof req.body?.data === 'string' ? req.body.data : '';
  if (!data.trim()) {
    res.status(400).json({ error: 'Передайте данные в поле data' });
    return;
  }
  try {
    const parsed = parseImport(data, format);
    const upsert = upsertListings(parsed.listings);
    const metrics = recomputeMetrics();
    invalidateMarketCache();
    res.json({
      received: parsed.listings.length + parsed.skipped,
      created: upsert.created,
      updated: upsert.updated,
      skipped: parsed.skipped,
      errors: parsed.errors,
      metricsUpdated: metrics.updated,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// События, статистика, демо-изображения
// ---------------------------------------------------------------------------

apiRouter.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write(`event: hello\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
  addSseClient(res);
  req.on('close', () => res.end());
});

apiRouter.get('/stats', (_req, res) => {
  const counts = getSourceCounts();
  let active = 0;
  let total = 0;
  for (const c of Object.values(counts)) {
    active += c.active;
    total += c.total;
  }
  res.json({ active, total, bySource: counts, sseClients: sseClientCount() });
});

/**
 * Фотографии объявлений: браузер берёт их у нас, а не напрямую у площадки.
 * У Авито, Дрома и Авто.ру включена защита от хотлинка — чужая страница
 * (да ещё с не российского IP) получает отказ, и фото «не открывается».
 */
async function sendImage(raw: string | undefined, res: import('express').Response): Promise<void> {
  if (!raw) {
    res.status(400).json({ error: 'Не указан адрес картинки' });
    return;
  }
  let url = raw;
  try {
    url = new URL(raw, 'https://www.avito.ru').toString();
  } catch {
    res.status(400).json({ error: 'Некорректный адрес картинки' });
    return;
  }
  if (!isAllowedImageHost(url)) {
    res.status(403).json({ error: 'Адрес не относится к площадкам объявлений' });
    return;
  }

  try {
    const image = await serveImage(url);
    res.setHeader('Content-Type', image.contentType);
    // Кэш на стороне браузера: галерея не перезапрашивает те же снимки при листании.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(image.body);
  } catch {
    res.status(502).json({ error: 'Картинка недоступна' });
  }
}

/** Короткая форма адреса: `/api/i/<base64url>` — без длинного `?url=` с подписью Авито. */
apiRouter.get('/i/:token', (req, res) => {
  let url: string | null = null;
  try {
    url = fromBase64Url(req.params.token);
  } catch {
    url = null;
  }
  void sendImage(url ?? undefined, res);
});

apiRouter.get('/image', (req, res) => {
  void sendImage(str(req.query as Query, 'url'), res);
});

apiRouter.get('/demo-photo/:file', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(demoPhotoSvg(req.params.file, req.query as Record<string, unknown>));
});
