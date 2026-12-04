import type { CheckStatus, SellerType, SourceId } from '../../shared/types';

export interface RawVinReportItem {
  text: string;
  status: CheckStatus;
}

/** Нормализованное объявление, полученное из источника. */
export interface ParsedListing {
  source: SourceId;
  sourceId: string;
  url: string;
  title: string;
  brand: string;
  model: string;
  generation?: string | null;
  year: number;
  price: number;
  mileage?: number | null;
  engineType?: string | null;
  engineVolume?: number | null;
  enginePower?: number | null;
  transmission?: string | null;
  drive?: string | null;
  bodyType?: string | null;
  color?: string | null;
  region?: string | null;
  city?: string | null;
  sellerType?: SellerType | null;
  sellerName?: string | null;
  description?: string | null;
  photos?: string[];
  vin?: string | null;
  owners?: number | null;
  publishedAt?: string | null;
  vinReport?: RawVinReportItem[] | null;
  /** История цены, которую площадка отдаёт вместе с объявлением (необязательно). */
  priceHistory?: { price: number; date: string }[] | null;
}

export interface SourceConfig {
  /** Площадки, которые ходят через пул прокси; служебное поле, в настройках источника не хранится. */
  viaProxy?: boolean;
  enabled: boolean;
  intervalMinutes: number;
  fetchDetails: boolean;
  maxDetailsPerRun: number;
  staleHours: number;
  [key: string]: unknown;
}

/** Марка из каталога площадки. */
export interface MakeEntry {
  /** Slug марки на площадке: `lada`, `mercedes-benz`, `mercedes`. */
  slug: string;
  /** Название как на площадке: «Lada», «Mercedes-Benz». */
  name: string;
  /** Сколько моделей у марки (если площадка показывает). */
  modelsCount: number | null;
}

/** Город из справочника площадки: `moskva`, `sankt-peterburg`. */
export interface RegionEntry {
  slug: string;
  name: string;
}

export interface ProbeResult {
  ok: boolean;
  status: 'ok' | 'blocked' | 'disallowed' | 'error' | 'empty';
  message: string;
  itemsFound?: number;
  httpStatus?: number;
  sample?: Partial<ParsedListing> | null;
}

export interface ParseContext {
  config: SourceConfig;
  log: (message: string) => void;
  signal: AbortSignal;
}

export interface ParseOutput {
  listings: ParsedListing[];
  pages: number;
  errors: string[];
  /** Источник заблокировал доступ: listings при этом содержит частичный результат. */
  blocked?: string | null;
  /** Данные уже пришли полными (например, от актора) — страницы объявлений догружать не нужно. */
  skipDetails?: boolean;
}

export interface DetailContext extends ParseContext {
  url: string;
  sourceId: string;
}

export interface SourceAvailability {
  /** Можно ли запускать источник прямо сейчас. */
  ok: boolean;
  /** Причина, по которой запуск невозможен. */
  reason: string | null;
  /** Подсказка для интерфейса: режим работы, оценка стоимости и т. п. */
  hint: string | null;
}

export interface SourceAdapter {
  id: SourceId;
  name: string;
  siteUrl: string;
  defaultConfig: SourceConfig;
  /** Пояснение об ограничениях источника (показывается в UI). */
  note?: string;
  /** Можно ли запустить источник и какую подсказку показать пользователю. */
  availability?(config: SourceConfig): SourceAvailability;
  probe(config: SourceConfig, log?: (message: string) => void): Promise<ProbeResult>;
  fetchListings(ctx: ParseContext): Promise<ParseOutput>;
  fetchDetails?(ctx: DetailContext): Promise<Partial<ParsedListing> | null>;
}
