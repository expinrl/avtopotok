import type {
  FacetsResponse,
  ListingCard,
  ListingDetail,
  ListingFilters,
  ListingsResponse,
  MarketOverview,
  ModelOption,
  ModelStats,
  SourceStatus,
  ValuationResult,
  VinCheckResult,
} from '../shared/types';

/** Ответ проверки доступности источника (server/parsers/types.ts). */
export interface ProbeResult {
  ok: boolean;
  status: 'ok' | 'blocked' | 'disallowed' | 'error' | 'empty';
  message: string;
  itemsFound?: number;
  httpStatus?: number;
}

/** Состояние менеджера бесплатных российских выходов (VPN-подписки + Xray). */
export interface VpnCheck {
  name: string;
  port: number;
  ok: boolean;
  cards: number;
  status: number;
  checkedAt: number;
  note: string;
  /** Файл подписки, из которого взят выход: по нему рабочие раскладываются по файлам. */
  file?: string | null;
}

/** Замечание к справочнику: `info` — обычное пояснение, `warn` — то, что надо исправить. */
export interface CatalogNote {
  source: string;
  text: string;
  level?: 'info' | 'warn';
}

export interface CatalogState {
  source: string;
  makes: number;
  regions: number;
  makesFetchedAt: string | null;
  regionsFetchedAt: string | null;
  sampleMakes: string[];
  /**
   * Сколько городов реально пойдёт в обход: из справочника, а если он пуст — из встроенного
   * списка. Иначе «городов: 3» читается как «собираем три города», хотя это не так.
   */
  citiesInUse?: number | null;
  /** Страницы площадки, с которых снимаются справочники марок и городов. */
  makesUrl?: string | null;
  regionsUrl?: string | null;
}

/** Строка журнала источника: уровень нужен для цвета в интерфейсе. */
export interface LogEntry {
  at: string;
  level: 'info' | 'warn' | 'error' | 'ok';
  message: string;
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
  checksTotal: number;
  configsInSubscriptions: number;
  tunnels?: number;
  browserChecks?: number;
  maxConfigs: number;
  /** Подписки загружены и разобраны (список файлов уже есть). */
  loaded?: boolean;
  subscriptionsInfo: {
    url: string;
    ok: boolean;
    error: string | null;
    bytes: number;
    lines: number;
    candidates: number;
    parsed: number;
    /** Сколько строк файла — дубликаты серверов из других файлов. */
    duplicates?: number;
    /** Сколько выходов из файла попало в цикл проверки (лимит VPN_MAX_CONFIGS). */
    checked: number;
    /** Сколько из них рабочих в последнем цикле. */
    working: number;
    /** Сколько уже проверено в текущем цикле (счётчик растёт по ходу проверки). */
    done?: number;
    /** Сколько поднялись по туннелю. */
    tunneled?: number;
    /** Файл проверяется прямо сейчас. */
    checking?: boolean;
    /** Когда проверяли в последний раз. */
    checkedAt?: number | null;
    skipped: Record<string, number>;
    samples: string[];
  }[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Ошибка запроса (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      // Игнорируем.
    }
    throw new ApiError(message, res.status);
  }
  return res.json() as Promise<T>;
}

function get<T>(url: string, signal?: AbortSignal): Promise<T> {
  return request<T>(url, { signal });
}

function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return request<T>(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Сериализует фильтры в query-строку. */
export function filtersToQuery(f: ListingFilters): string {
  const params = new URLSearchParams();
  const set = (key: string, value: unknown) => {
    if (value == null || value === '') return;
    if (Array.isArray(value)) {
      if (value.length > 0) params.set(key, value.join(','));
    } else {
      params.set(key, String(value));
    }
  };
  set('query', f.query);
  set('sources', f.sources);
  set('brands', f.brands);
  set('models', f.models);
  set('regions', f.regions);
  set('bodyTypes', f.bodyTypes);
  set('transmissions', f.transmissions);
  set('engineTypes', f.engineTypes);
  set('drives', f.drives);
  set('traffic', f.traffic);
  set('yearFrom', f.yearFrom);
  set('yearTo', f.yearTo);
  set('priceFrom', f.priceFrom);
  set('priceTo', f.priceTo);
  set('mileageFrom', f.mileageFrom);
  set('mileageTo', f.mileageTo);
  set('sellerType', f.sellerType);
  set('belowMarket', f.belowMarket);
  set('status', f.status);
  set('since', f.since);
  set('seenSince', f.seenSince);
  set('ids', f.ids);
  set('sort', f.sort);
  set('page', f.page);
  set('limit', f.limit);
  return params.toString();
}

export interface ValuationInput {
  brand: string;
  model: string;
  year: number;
  mileage?: number | null;
  price?: number | null;
  region?: string | null;
}

export const api = {
  listings(filters: ListingFilters, signal?: AbortSignal): Promise<ListingsResponse> {
    const query = filtersToQuery(filters);
    return get<ListingsResponse>(`/api/listings${query ? `?${query}` : ''}`, signal);
  },

  facets(brand?: string, signal?: AbortSignal): Promise<FacetsResponse> {
    return get<FacetsResponse>(`/api/listings/facets${brand ? `?brand=${encodeURIComponent(brand)}` : ''}`, signal);
  },

  listing(id: string, signal?: AbortSignal): Promise<ListingDetail> {
    return get<ListingDetail>(`/api/listings/${encodeURIComponent(id)}`, signal);
  },

  byIds(ids: string[]): Promise<{ items: ListingCard[] }> {
    return send<{ items: ListingCard[] }>('/api/listings/by-ids', 'POST', { ids });
  },

  models(signal?: AbortSignal): Promise<{ items: ModelOption[] }> {
    return get<{ items: ModelOption[] }>('/api/models', signal);
  },

  valuation(input: ValuationInput): Promise<ValuationResult> {
    return send<ValuationResult>('/api/valuation', 'POST', input);
  },

  marketOverview(signal?: AbortSignal): Promise<MarketOverview> {
    return get<MarketOverview>('/api/market/overview', signal);
  },

  modelStats(brand: string, model: string, signal?: AbortSignal): Promise<ModelStats> {
    return get<ModelStats>(
      `/api/market/model?brand=${encodeURIComponent(brand)}&model=${encodeURIComponent(model)}`,
      signal,
    );
  },

  checkInfo(signal?: AbortSignal): Promise<{ provider: string; demo: boolean; configured: boolean }> {
    return get('/api/check/info', signal);
  },

  check(identifier: string): Promise<VinCheckResult> {
    return send<VinCheckResult>('/api/check', 'POST', { vin: identifier });
  },

  sources(signal?: AbortSignal): Promise<{
    items: SourceStatus[];
    respectRobots: boolean;
    proxy: {
      total: number;
      healthy: number;
      /** Когда пул проверяли в последний раз (0 — ещё не проверяли). */
      checkedAt?: number;
      proxies: {
        url: string;
        ok: boolean;
        note?: string;
        tunnel?: boolean;
        site?: boolean;
        checkedAt?: number;
      }[];
    };
    vpn?: VpnState;
    /** Площадки, которые ходят через пул прокси (PROXY_FOR_SOURCES). */
    proxySources?: string[];
  }> {
    return get('/api/sources', signal);
  },

  /** Перепроверить пул прокси сейчас (кнопка «Проверить» в панели). */
  recheckProxy(): Promise<{ total: number; healthy: number; status: unknown }> {
    return send('/api/proxy/recheck', 'POST');
  },

  /** Российские выходы из бесплатных VPN-подписок (сервер/парсеры/vpn-manager.ts). */
  vpn(): Promise<VpnState> {
    return get('/api/vpn');
  },

  /** Справочники площадок: сколько марок и городов снято и когда. */
  catalogs(): Promise<{ items: CatalogState[]; problems?: { source: string; text: string }[] }> {
    return get('/api/catalog');
  },

  /** Пересобирает справочники: марки и города со страниц площадки. */
  refreshCatalog(source: 'drom' | 'avito' | 'autoru', kind: 'make' | 'region' | 'all' = 'all'): Promise<{
    ok: boolean;
    items: { source: string; kind: string; ok: boolean; total?: number; error?: string }[];
    catalogs?: CatalogState[];
  }> {
    return send('/api/catalog/refresh', 'POST', { source, kind });
  },

  refreshVpn(): Promise<VpnState> {
    return send('/api/vpn/refresh', 'POST');
  },

  /** Проверка одного файла подписки: кнопка «обновить» у файла. */
  refreshVpnFile(url: string): Promise<{ started: boolean }> {
    return send('/api/vpn/files/refresh', 'POST', { url });
  },

  runSource(id: string): Promise<{ started: boolean }> {
    return send(`/api/sources/${id}/run`, 'POST');
  },

  updateSource(id: string, patch: Record<string, unknown>): Promise<SourceStatus> {
    return send(`/api/sources/${id}`, 'PATCH', patch);
  },

  stopSource(id: string): Promise<{ stopped: boolean }> {
    return send(`/api/sources/${id}/stop`, 'POST');
  },

  probeSource(id: string): Promise<ProbeResult> {
    return send(`/api/sources/${id}/probe`, 'POST');
  },

  sourceLogs(id: string): Promise<{ items: string[]; entries: LogEntry[] }> {
    return get(`/api/sources/${id}/logs`);
  },

  importData(format: 'json' | 'csv', data: string): Promise<{
    received: number;
    created: number;
    updated: number;
    skipped: number;
    errors: string[];
    metricsUpdated: number;
  }> {
    return send('/api/import', 'POST', { format, data });
  },

  stats(signal?: AbortSignal): Promise<{ active: number; total: number }> {
    return get('/api/stats', signal);
  },
};
