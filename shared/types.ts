// Общие типы для сервера и клиента.

export type SourceId = 'drom' | 'avito' | 'autoru' | 'demo' | 'import';
export type TrafficLight = 'green' | 'yellow' | 'red' | 'gray';
export type SellerType = 'private' | 'dealer';
export type ListingStatus = 'active' | 'sold' | 'removed';
export type CheckStatus = 'ok' | 'warn' | 'bad' | 'unknown';

export const SOURCE_NAMES: Record<SourceId, string> = {
  drom: 'Дром',
  avito: 'Авито',
  autoru: 'Авто.ру',
  demo: 'Демо',
  import: 'Импорт',
};

export const SOURCE_COLORS: Record<SourceId, string> = {
  drom: '#e11d48',
  avito: '#0ea5e9',
  autoru: '#ef4444',
  demo: '#8b5cf6',
  import: '#64748b',
};

export interface ListingCard {
  id: string;
  source: SourceId;
  url: string;
  title: string;
  brand: string;
  model: string;
  generation: string | null;
  year: number;
  price: number;
  mileage: number | null;
  engineType: string | null;
  engineVolume: number | null;
  enginePower: number | null;
  transmission: string | null;
  drive: string | null;
  bodyType: string | null;
  color: string | null;
  region: string | null;
  city: string | null;
  sellerType: SellerType | null;
  sellerName: string | null;
  photos: string[];
  /** Когда объявление размещено на площадке. `null` — площадка дату не отдала. */
  publishedAt: string | null;
  /** Когда объявление впервые появилось у нас. Это не дата объявления. */
  firstSeenAt: string;
  lastSeenAt: string;
  status: ListingStatus;
  isDemo: boolean;
  // Метрики (рассчитываются сервером)
  fairPrice: number | null;
  priceLow: number | null;
  priceHigh: number | null;
  deltaPercent: number | null;
  comparablesCount: number;
  liquidityScore: number | null;
  trafficLight: TrafficLight;
  /** Основание оценки: по модели, по марке (ориентировочно) или оценки нет. */
  valuationBasis: 'model' | 'brand' | 'none' | null;
  duplicatesCount: number;
}

export interface CheckPoint {
  key: string;
  label: string;
  status: CheckStatus;
  value: string;
  comment: string | null;
}

export interface ExpressCheck {
  kind: 'express';
  trafficLight: TrafficLight;
  summary: string;
  points: CheckPoint[];
  flags: string[];
  checkedAt: string;
}

export interface VinCheckResult {
  kind: 'vin';
  provider: string;
  demo: boolean;
  vin: string;
  trafficLight: TrafficLight;
  summary: string;
  points: CheckPoint[];
  checkedAt: string;
}

export interface PricePoint {
  price: number;
  changedAt: string;
}

export interface Comparable {
  id: string;
  title: string;
  year: number;
  price: number;
  mileage: number | null;
  region: string | null;
  url: string;
  photo: string | null;
  adjustedPrice: number;
}

export interface RegionStat {
  region: string;
  count: number;
  avgPrice: number;
}

export interface ValuationResult {
  fairPrice: number | null;
  low: number | null;
  high: number | null;
  comparablesCount: number;
  confidence: 'high' | 'medium' | 'low';
  basis: 'model' | 'brand' | 'none';
  liquidityScore: number;
  liquidityLabel: 'высокая' | 'средняя' | 'низкая';
  daysOnMarket: number;
  daysOnMarketSource: 'sold' | 'active' | 'heuristic';
  price?: number;
  deltaPercent?: number | null;
  daysToSellAtPrice?: number | null;
  regions: RegionStat[];
  comparables: Comparable[];
}

export interface VinReportItem {
  text: string;
  status: CheckStatus;
}

export interface ListingDetail extends ListingCard {
  description: string | null;
  vin: string | null;
  owners: number | null;
  priceHistory: PricePoint[];
  check: ExpressCheck | null;
  valuation: ValuationResult | null;
  duplicates: { id: string; source: SourceId; url: string; price: number; publishedAt: string | null }[];
  vinReport: VinReportItem[] | null;
}

export type SortOption =
  | 'new'
  | 'price_asc'
  | 'price_desc'
  | 'year_desc'
  | 'year_asc'
  | 'mileage_asc'
  | 'discount'
  | 'liquidity';

export interface ListingFilters {
  query?: string;
  sources?: SourceId[];
  brands?: string[];
  models?: string[];
  yearFrom?: number;
  yearTo?: number;
  priceFrom?: number;
  priceTo?: number;
  mileageFrom?: number;
  mileageTo?: number;
  regions?: string[];
  bodyTypes?: string[];
  transmissions?: string[];
  engineTypes?: string[];
  drives?: string[];
  sellerType?: SellerType;
  belowMarket?: number;
  traffic?: TrafficLight[];
  status?: ListingStatus;
  /**
   * «Размещено на площадке после…» — фильтр по дате объявления (`published_at`).
   * Для объявлений без даты площадки берётся наше время появления в базе.
   */
  since?: string;
  /**
   * «Появилось у нас после…» — по нашему времени (`first_seen_at`). Это не дата
   * объявления: нужен кнопке «Показать новые объявления» в ленте и счётчику новых.
   */
  seenSince?: string;
  ids?: string[];
  sort?: SortOption;
  page?: number;
  limit?: number;
}

export interface ListingsResponse {
  items: ListingCard[];
  total: number;
  page: number;
  limit: number;
}

export interface FacetItem {
  value: string;
  count: number;
}

export interface FacetsResponse {
  sources: FacetItem[];
  brands: FacetItem[];
  models: FacetItem[];
  regions: FacetItem[];
  bodyTypes: FacetItem[];
  transmissions: FacetItem[];
  engineTypes: FacetItem[];
  drives: FacetItem[];
  total: number;
}

export interface SourceStatus {
  id: SourceId;
  name: string;
  siteUrl: string;
  enabled: boolean;
  /** Можно ли запустить источник сейчас (например, доступен ли прокси и браузер). */
  available: boolean;
  unavailableReason: string | null;
  /** Подсказка: режим работы, оценка стоимости сбора. */
  hint: string | null;
  intervalMinutes: number;
  lastRunAt: string | null;
  /** `offline` — сайт не отвечал по сети: это не блокировка площадки, а сбой связи. */
  lastStatus: 'ok' | 'error' | 'blocked' | 'offline' | 'running' | null;
  lastError: string | null;
  lastStats: {
    fetched?: number;
    created?: number;
    updated?: number;
    priceChanges?: number;
    detailsFetched?: number;
    pages?: number;
    durationMs?: number;
  } | null;
  consecutiveFailures: number;
  running: boolean;
  activeListings: number;
  totalListings: number;
  config: Record<string, unknown>;
  defaultConfig: Record<string, unknown>;
  note: string | null;
}

export interface BrandStat {
  brand: string;
  count: number;
  medianPrice: number;
  medianMileage: number | null;
  medianYear: number | null;
  privateShare: number;
  belowMarketShare: number;
  liquidityScore: number | null;
}

export interface MarketOverview {
  activeListings: number;
  newToday: number;
  medianPrice: number;
  medianMileage: number | null;
  medianYear: number | null;
  privateShare: number;
  belowMarketCount: number;
  sources: { source: SourceId; count: number }[];
  brands: BrandStat[];
  priceHistogram: { from: number; to: number; count: number }[];
  traffic: Record<TrafficLight, number>;
  bestDeals: ListingCard[];
}

export interface YearStat {
  year: number;
  count: number;
  medianPrice: number;
  medianMileage: number | null;
}

export interface ModelStats {
  brand: string;
  model: string;
  count: number;
  medianPrice: number;
  medianMileage: number | null;
  medianYear: number | null;
  minPrice: number;
  maxPrice: number;
  privateShare: number;
  daysOnMarket: number;
  daysOnMarketSource: 'sold' | 'active' | 'heuristic';
  liquidityScore: number;
  liquidityLabel: 'высокая' | 'средняя' | 'низкая';
  years: YearStat[];
  regions: RegionStat[];
  recent: ListingCard[];
}

export interface ModelOption {
  brand: string;
  model: string;
  count: number;
}
