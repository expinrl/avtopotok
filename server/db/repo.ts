import { getDb } from './index';
import type {
  FacetsResponse,
  ListingCard,
  ListingFilters,
  ListingsResponse,
  ModelOption,
  PricePoint,
  SourceId,
  TrafficLight,
} from '../../shared/types';
import type { ParsedListing } from '../parsers/types';
import { computeFingerprint } from '../parsers/normalize';

export interface ListingRow {
  id: string;
  source: string;
  source_id: string;
  url: string;
  title: string;
  brand: string;
  model: string;
  generation: string | null;
  year: number;
  price: number;
  mileage: number | null;
  engine_type: string | null;
  engine_volume: number | null;
  engine_power: number | null;
  transmission: string | null;
  drive: string | null;
  body_type: string | null;
  color: string | null;
  region: string | null;
  city: string | null;
  seller_type: string | null;
  seller_name: string | null;
  description: string | null;
  photos: string;
  vin: string | null;
  vin_report: string | null;
  owners: number | null;
  published_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  status: string;
  is_demo: number;
  fingerprint: string | null;
  detail_fetched_at: string | null;
  fair_price: number | null;
  price_low: number | null;
  price_high: number | null;
  comparables_count: number | null;
  delta_percent: number | null;
  liquidity_score: number | null;
  traffic_light: string | null;
  valuation_basis: string | null;
  check_json: string | null;
  metrics_at: string | null;
  duplicates_count?: number;
}

const CARD_COLUMNS = `
  l.*,
  (SELECT COUNT(*) FROM listings d
     WHERE d.fingerprint = l.fingerprint AND d.fingerprint IS NOT NULL
       AND d.id <> l.id AND d.status = 'active') AS duplicates_count
`;

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function rowToCard(row: ListingRow): ListingCard {
  return {
    id: row.id,
    source: row.source as SourceId,
    url: row.url,
    title: row.title,
    brand: row.brand,
    model: row.model,
    generation: row.generation,
    year: row.year,
    price: row.price,
    mileage: row.mileage,
    engineType: row.engine_type,
    engineVolume: row.engine_volume,
    enginePower: row.engine_power,
    transmission: row.transmission,
    drive: row.drive,
    bodyType: row.body_type,
    color: row.color,
    region: row.region,
    city: row.city,
    sellerType: (row.seller_type as ListingCard['sellerType']) ?? null,
    sellerName: row.seller_name,
    photos: parseJson<string[]>(row.photos, []),
    publishedAt: row.published_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    status: row.status as ListingCard['status'],
    isDemo: row.is_demo === 1,
    fairPrice: row.fair_price,
    priceLow: row.price_low,
    priceHigh: row.price_high,
    deltaPercent: row.delta_percent,
    comparablesCount: row.comparables_count ?? 0,
    liquidityScore: row.liquidity_score,
    trafficLight: (row.traffic_light as TrafficLight) ?? 'gray',
    valuationBasis: (row.valuation_basis as ListingCard['valuationBasis']) ?? null,
    duplicatesCount: row.duplicates_count ?? 0,
  };
}

export interface UpsertResult {
  created: number;
  updated: number;
  priceChanges: number;
  newIds: string[];
  priceChangedIds: string[];
}

export function upsertListings(items: ParsedListing[]): UpsertResult {
  const db = getDb();
  const now = new Date().toISOString();
  const result: UpsertResult = { created: 0, updated: 0, priceChanges: 0, newIds: [], priceChangedIds: [] };

  const select = db.prepare('SELECT id, price, status FROM listings WHERE id = ?');
  const insert = db.prepare(`
    INSERT INTO listings (
      id, source, source_id, url, title, brand, model, generation, year, price, mileage,
      engine_type, engine_volume, engine_power, transmission, drive, body_type, color,
      region, city, seller_type, seller_name, description, photos, vin, vin_report, owners,
      published_at, first_seen_at, last_seen_at, status, is_demo, fingerprint
    ) VALUES (
      @id, @source, @source_id, @url, @title, @brand, @model, @generation, @year, @price, @mileage,
      @engine_type, @engine_volume, @engine_power, @transmission, @drive, @body_type, @color,
      @region, @city, @seller_type, @seller_name, @description, @photos, @vin, @vin_report, @owners,
      @published_at, @first_seen_at, @last_seen_at, 'active', @is_demo, @fingerprint
    )
  `);
  const update = db.prepare(`
    UPDATE listings SET
      source = @source,
      source_id = @source_id,
      url = @url, title = @title, brand = @brand, model = @model,
      generation = COALESCE(@generation, generation),
      year = @year, price = @price,
      mileage = COALESCE(@mileage, mileage),
      engine_type = COALESCE(@engine_type, engine_type),
      engine_volume = COALESCE(@engine_volume, engine_volume),
      engine_power = COALESCE(@engine_power, engine_power),
      transmission = COALESCE(@transmission, transmission),
      drive = COALESCE(@drive, drive),
      body_type = COALESCE(@body_type, body_type),
      color = COALESCE(@color, color),
      region = COALESCE(@region, region),
      city = COALESCE(@city, city),
      seller_type = COALESCE(@seller_type, seller_type),
      seller_name = COALESCE(@seller_name, seller_name),
      description = COALESCE(@description, description),
      photos = CASE WHEN @photos = '[]' THEN photos ELSE @photos END,
      vin = COALESCE(@vin, vin),
      vin_report = COALESCE(@vin_report, vin_report),
      owners = COALESCE(@owners, owners),
      published_at = COALESCE(@published_at, published_at),
      last_seen_at = @last_seen_at,
      status = 'active',
      fingerprint = @fingerprint
    WHERE id = @id
  `);
  const insertPrice = db.prepare(
    'INSERT INTO price_history (listing_id, price, changed_at) VALUES (?, ?, ?)',
  );
  const hasPricePoint = db.prepare(
    'SELECT 1 FROM price_history WHERE listing_id = ? AND price = ? AND changed_at = ? LIMIT 1',
  );

  const toParams = (item: ParsedListing, id: string) => ({
    id,
    source: item.source,
    source_id: item.sourceId,
    url: item.url,
    title: item.title,
    brand: item.brand,
    model: item.model,
    generation: item.generation ?? null,
    year: item.year,
    price: item.price,
    mileage: item.mileage ?? null,
    engine_type: item.engineType ?? null,
    engine_volume: item.engineVolume ?? null,
    engine_power: item.enginePower ?? null,
    transmission: item.transmission ?? null,
    drive: item.drive ?? null,
    body_type: item.bodyType ?? null,
    color: item.color ?? null,
    region: item.region ?? null,
    city: item.city ?? null,
    seller_type: item.sellerType ?? null,
    seller_name: item.sellerName ?? null,
    description: item.description ?? null,
    photos: JSON.stringify(item.photos ?? []),
    vin: item.vin ?? null,
    vin_report: item.vinReport ? JSON.stringify(item.vinReport) : null,
    owners: item.owners ?? null,
    published_at: item.publishedAt ?? null,
    first_seen_at: now,
    last_seen_at: now,
    is_demo: item.source === 'demo' ? 1 : 0,
    fingerprint: computeFingerprint(item),
  });

  const tx = db.transaction((batch: ParsedListing[]) => {
    for (const item of batch) {
      const id = `${item.source}:${item.sourceId}`;
      const existing = select.get(id) as { id: string; price: number; status: string } | undefined;
      const params = toParams(item, id);
      if (!existing) {
        insert.run(params);
        // История цены с площадки — добавляем points, которых ещё нет.
        for (const point of item.priceHistory ?? []) {
          if (!(point.price > 0) || !point.date) continue;
          if (!hasPricePoint.get(id, point.price, point.date)) insertPrice.run(id, point.price, point.date);
        }
        insertPrice.run(id, item.price, now);
        result.created++;
        result.newIds.push(id);
      } else {
        update.run(params);
        result.updated++;
        // Цена сравнивается с последней записанной, а не со статусом: объявление, вернувшееся
        // в продажу по той же цене, — это не «подешевело», а вернувшееся в выдачу. Если цена
        // при возврате другая — это обычное изменение цены и оно попадает в историю.
        if (existing.price !== item.price) {
          insertPrice.run(id, item.price, now);
          result.priceChanges++;
          result.priceChangedIds.push(id);
        }
      }
    }
  });

  tx(items);
  return result;
}

/** Обновляет поля, полученные со страницы объявления (перезаписывает значения). */
export function updateListingDetails(id: string, details: Partial<ParsedListing>): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE listings SET
      generation = COALESCE(@generation, generation),
      year = COALESCE(@year, year),
      price = COALESCE(@price, price),
      mileage = COALESCE(@mileage, mileage),
      engine_type = COALESCE(@engine_type, engine_type),
      engine_volume = COALESCE(@engine_volume, engine_volume),
      engine_power = COALESCE(@engine_power, engine_power),
      transmission = COALESCE(@transmission, transmission),
      drive = COALESCE(@drive, drive),
      body_type = COALESCE(@body_type, body_type),
      color = COALESCE(@color, color),
      region = COALESCE(@region, region),
      city = COALESCE(@city, city),
      seller_type = COALESCE(@seller_type, seller_type),
      seller_name = COALESCE(@seller_name, seller_name),
      description = COALESCE(@description, description),
      photos = CASE WHEN @photos = '[]' THEN photos ELSE @photos END,
      vin = COALESCE(@vin, vin),
      vin_report = COALESCE(@vin_report, vin_report),
      owners = COALESCE(@owners, owners),
      published_at = COALESCE(@published_at, published_at),
      detail_fetched_at = @now,
      last_seen_at = @now
    WHERE id = @id
  `).run({
    id,
    now,
    generation: details.generation ?? null,
    year: details.year ?? null,
    price: details.price ?? null,
    mileage: details.mileage ?? null,
    engine_type: details.engineType ?? null,
    engine_volume: details.engineVolume ?? null,
    engine_power: details.enginePower ?? null,
    transmission: details.transmission ?? null,
    drive: details.drive ?? null,
    body_type: details.bodyType ?? null,
    color: details.color ?? null,
    region: details.region ?? null,
    city: details.city ?? null,
    seller_type: details.sellerType ?? null,
    seller_name: details.sellerName ?? null,
    description: details.description ?? null,
    photos: JSON.stringify(details.photos ?? []),
    vin: details.vin ?? null,
    vin_report: details.vinReport ? JSON.stringify(details.vinReport) : null,
    owners: details.owners ?? null,
    published_at: details.publishedAt ?? null,
  });
}

export function markStaleAsRemoved(source: string, hours: number): number {
  const db = getDb();
  const threshold = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const res = db
    .prepare("UPDATE listings SET status = 'removed' WHERE source = ? AND status = 'active' AND last_seen_at < ?")
    .run(source, threshold);
  return res.changes;
}

/** Сколько объявлений источника ещё ждут деталей: видно, сколько осталось за пределами нормы запуска. */
export function countListingsNeedingDetails(source: string): number {
  const db = getDb();
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM listings WHERE source = ? AND status = 'active' AND detail_fetched_at IS NULL")
    .get(source) as { n: number } | undefined;
  return row?.n ?? 0;
}

export function getListingsNeedingDetails(source: string, limit: number): { id: string; url: string; sourceId: string }[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, url, source_id AS sourceId FROM listings
       WHERE source = ? AND status = 'active' AND detail_fetched_at IS NULL
       ORDER BY first_seen_at DESC LIMIT ?`,
    )
    .all(source, limit) as { id: string; url: string; sourceId: string }[];
}

/** URL'ы объявлений источника — нужны адаптерам для расширения охвата. */
export function getKnownListingUrls(source: string, limit: number): string[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT url FROM listings WHERE source = ? ORDER BY last_seen_at DESC LIMIT ?')
    .all(source, limit) as { url: string }[];
  return rows.map((r) => r.url);
}

export function getListingRow(id: string): ListingRow | undefined {
  const db = getDb();
  return db.prepare(`SELECT ${CARD_COLUMNS} FROM listings l WHERE l.id = ?`).get(id) as ListingRow | undefined;
}

export function getPriceHistory(id: string): PricePoint[] {
  const db = getDb();
  return db
    .prepare('SELECT price, changed_at AS changedAt FROM price_history WHERE listing_id = ? ORDER BY changed_at ASC')
    .all(id) as PricePoint[];
}

export function getDuplicates(row: ListingRow): { id: string; source: SourceId; url: string; price: number; publishedAt: string | null }[] {
  if (!row.fingerprint) return [];
  const db = getDb();
  return db
    .prepare(
      `SELECT id, source, url, price, published_at AS publishedAt FROM listings
       WHERE fingerprint = ? AND id <> ? AND status = 'active' ORDER BY price ASC`,
    )
    .all(row.fingerprint, row.id) as { id: string; source: SourceId; url: string; price: number; publishedAt: string | null }[];
}

/**
 * Сортировки ленты. Дата объявления — та, что на площадке (`published_at`);
 * наше время появления в базе (`first_seen_at`) — только запасной вариант, когда
 * площадка даты не отдала: подставлять его как дату объявления нельзя.
 */
const SORT_SQL: Record<string, string> = {
  new: 'COALESCE(l.published_at, l.first_seen_at) DESC, l.first_seen_at DESC',
  price_asc: 'l.price ASC',
  price_desc: 'l.price DESC',
  year_desc: 'l.year DESC, l.price ASC',
  year_asc: 'l.year ASC, l.price ASC',
  mileage_asc: 'COALESCE(l.mileage, 999999999) ASC',
  discount: 'l.delta_percent IS NULL, l.delta_percent ASC',
  liquidity: 'l.liquidity_score IS NULL, l.liquidity_score DESC',
};

function buildWhere(f: ListingFilters): { where: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, ...values: unknown[]) => {
    clauses.push(sql);
    params.push(...values);
  };
  const inClause = (column: string, values: string[]) => {
    if (!values.length) return;
    add(`${column} IN (${values.map(() => '?').join(',')})`, ...values);
  };

  if (f.ids?.length) {
    inClause('l.id', f.ids);
  } else {
    add('l.status = ?', f.status ?? 'active');
    // «Размещено после» — по дате площадки; объявления без неё сравниваются по нашему времени.
    if (f.since) add('COALESCE(l.published_at, l.first_seen_at) > ?', f.since);
    // «Появилось у нас после» — только по нашему времени: это не дата объявления.
    if (f.seenSince) add('l.first_seen_at > ?', f.seenSince);
    if (f.query) {
      const words = f.query.trim().split(/\s+/).slice(0, 5);
      for (const word of words) {
        const like = `%${word}%`;
        add(
          '(l.title LIKE ? OR l.brand LIKE ? OR l.model LIKE ? OR l.city LIKE ? OR l.region LIKE ? OR l.description LIKE ?)',
          like, like, like, like, like, like,
        );
      }
    }
    inClause('l.source', f.sources ?? []);
    inClause('l.brand', f.brands ?? []);
    inClause('l.model', f.models ?? []);
    inClause('l.region', f.regions ?? []);
    inClause('l.body_type', f.bodyTypes ?? []);
    inClause('l.transmission', f.transmissions ?? []);
    inClause('l.engine_type', f.engineTypes ?? []);
    inClause('l.drive', f.drives ?? []);
    if (f.yearFrom != null) add('l.year >= ?', f.yearFrom);
    if (f.yearTo != null) add('l.year <= ?', f.yearTo);
    if (f.priceFrom != null) add('l.price >= ?', f.priceFrom);
    if (f.priceTo != null) add('l.price <= ?', f.priceTo);
    if (f.mileageFrom != null) add('l.mileage >= ?', f.mileageFrom);
    if (f.mileageTo != null) add('l.mileage <= ?', f.mileageTo);
    if (f.sellerType) add('l.seller_type = ?', f.sellerType);
    if (f.belowMarket != null) add('l.delta_percent IS NOT NULL AND l.delta_percent <= ?', -Math.abs(f.belowMarket));
    inClause('l.traffic_light', f.traffic ?? []);
  }

  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export function queryListings(f: ListingFilters): ListingsResponse {
  const db = getDb();
  const { where, params } = buildWhere(f);
  const limit = Math.min(Math.max(f.limit ?? 20, 1), 100);
  const page = Math.max(f.page ?? 1, 1);
  const order = SORT_SQL[f.sort ?? 'new'] ?? SORT_SQL.new;

  const total = (db.prepare(`SELECT COUNT(*) AS c FROM listings l ${where}`).get(...params) as { c: number }).c;
  const rows = db
    .prepare(`SELECT ${CARD_COLUMNS} FROM listings l ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, (page - 1) * limit) as ListingRow[];

  return { items: rows.map(rowToCard), total, page, limit };
}

export function getCardsByIds(ids: string[]): ListingCard[] {
  if (ids.length === 0) return [];
  const db = getDb();
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT ${CARD_COLUMNS} FROM listings l WHERE l.id IN (${placeholders})`)
    .all(...ids) as ListingRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is ListingRow => !!r).map(rowToCard);
}

export function getFacets(brand?: string): FacetsResponse {
  const db = getDb();
  const facet = (column: string, extra = '', params: unknown[] = []) =>
    db
      .prepare(
        `SELECT ${column} AS value, COUNT(*) AS count FROM listings
         WHERE status = 'active' AND ${column} IS NOT NULL AND ${column} <> '' ${extra}
         GROUP BY ${column} ORDER BY count DESC, value ASC`,
      )
      .all(...params) as { value: string; count: number }[];

  const total = (db.prepare("SELECT COUNT(*) AS c FROM listings WHERE status = 'active'").get() as { c: number }).c;

  return {
    sources: facet('source'),
    brands: facet('brand'),
    models: brand ? facet('model', 'AND brand = ?', [brand]) : [],
    regions: facet('region').slice(0, 100),
    bodyTypes: facet('body_type'),
    transmissions: facet('transmission'),
    engineTypes: facet('engine_type'),
    drives: facet('drive'),
    total,
  };
}

export interface MetricsRow {
  id: string;
  source: string;
  url: string;
  title: string;
  brand: string;
  model: string;
  year: number;
  price: number;
  mileage: number | null;
  region: string | null;
  city: string | null;
  body_type: string | null;
  transmission: string | null;
  engine_volume: number | null;
  seller_type: string | null;
  seller_name: string | null;
  description: string | null;
  photos: string;
  vin: string | null;
  vin_report: string | null;
  owners: number | null;
  published_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  status: string;
  detail_fetched_at: string | null;
  fair_price: number | null;
  delta_percent: number | null;
  liquidity_score: number | null;
  traffic_light: string | null;
  valuation_basis: string | null;
  duplicates_count: number;
}

/** Все объявления (активные и снятые) — для расчёта метрик и аналитики. */
export function getAllForMetrics(): MetricsRow[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, source, url, title, brand, model, year, price, mileage, region, city, body_type, transmission,
              engine_volume, seller_type, seller_name, description, photos, vin, vin_report, owners,
              published_at, first_seen_at, last_seen_at, status, detail_fetched_at,
              fair_price, delta_percent, liquidity_score, traffic_light, valuation_basis,
              (SELECT COUNT(*) FROM listings d
                WHERE d.fingerprint = listings.fingerprint AND listings.fingerprint IS NOT NULL
                  AND d.id <> listings.id AND d.status = 'active') AS duplicates_count
       FROM listings`,
    )
    .all() as MetricsRow[];
}

export interface MetricsUpdate {
  id: string;
  fairPrice: number | null;
  priceLow: number | null;
  priceHigh: number | null;
  comparablesCount: number;
  deltaPercent: number | null;
  liquidityScore: number | null;
  trafficLight: TrafficLight;
  valuationBasis: 'model' | 'brand' | 'none';
  check: unknown;
}

export function saveMetricsBatch(updates: MetricsUpdate[]): void {
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE listings SET
      fair_price = @fairPrice, price_low = @priceLow, price_high = @priceHigh,
      comparables_count = @comparablesCount, delta_percent = @deltaPercent,
      liquidity_score = @liquidityScore, traffic_light = @trafficLight,
      valuation_basis = @valuationBasis,
      check_json = @check, metrics_at = @metricsAt
    WHERE id = @id
  `);
  const now = new Date().toISOString();
  const tx = db.transaction((batch: MetricsUpdate[]) => {
    for (const u of batch) {
      stmt.run({ ...u, check: JSON.stringify(u.check), metricsAt: now });
    }
  });
  tx(updates);
}

export function getModelOptions(): ModelOption[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT brand, model, COUNT(*) AS count FROM listings
       WHERE status = 'active' GROUP BY brand, model ORDER BY brand ASC, count DESC`,
    )
    .all() as ModelOption[];
}

export function getSourceCounts(): Record<string, { active: number; total: number }> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT source, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active, COUNT(*) AS total
       FROM listings GROUP BY source`,
    )
    .all() as { source: string; active: number; total: number }[];
  const out: Record<string, { active: number; total: number }> = {};
  for (const row of rows) out[row.source] = { active: row.active, total: row.total };
  return out;
}

/** Сколько новых объявлений у нас появилось после `since` (наше время, не дата площадки). */
export function countNewSince(since: string): number {
  const db = getDb();
  return (
    db.prepare("SELECT COUNT(*) AS c FROM listings WHERE status = 'active' AND first_seen_at > ?").get(since) as {
      c: number;
    }
  ).c;
}

// ---------------------------------------------------------------------------
// Состояние источников
// ---------------------------------------------------------------------------

export interface SourceStateRow {
  source: string;
  config: string;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  last_stats: string | null;
  consecutive_failures: number;
}

export function getSourceState(source: string): SourceStateRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM source_state WHERE source = ?').get(source) as SourceStateRow | undefined;
}

export function listSourceStates(): SourceStateRow[] {
  const db = getDb();
  return db.prepare('SELECT * FROM source_state').all() as SourceStateRow[];
}

export function saveSourceState(
  source: string,
  config: unknown,
  patch: Partial<Omit<SourceStateRow, 'source' | 'config'>> = {},
): void {
  const db = getDb();
  const existing = getSourceState(source);
  if (!existing) {
    db.prepare(
      `INSERT INTO source_state (source, config, last_run_at, last_status, last_error, last_stats, consecutive_failures)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      source,
      JSON.stringify(config),
      patch.last_run_at ?? null,
      patch.last_status ?? null,
      patch.last_error ?? null,
      patch.last_stats ?? null,
      patch.consecutive_failures ?? 0,
    );
    return;
  }
  db.prepare(
    `UPDATE source_state SET
       config = ?,
       last_run_at = COALESCE(?, last_run_at),
       last_status = COALESCE(?, last_status),
       last_error = ?,
       last_stats = COALESCE(?, last_stats),
       consecutive_failures = COALESCE(?, consecutive_failures)
     WHERE source = ?`,
  ).run(
    JSON.stringify(config),
    patch.last_run_at ?? null,
    patch.last_status ?? null,
    patch.last_error ?? null,
    patch.last_stats ?? null,
    patch.consecutive_failures ?? null,
    source,
  );
}

export function startRun(source: string): number {
  const db = getDb();
  const res = db
    .prepare("INSERT INTO source_runs (source, started_at, status) VALUES (?, ?, 'running')")
    .run(source, new Date().toISOString());
  return Number(res.lastInsertRowid);
}

export function finishRun(
  runId: number,
  status: 'ok' | 'error' | 'blocked' | 'offline',
  stats: { fetched: number; created: number; updated: number; priceChanges: number },
  error: string | null,
): void {
  const db = getDb();
  db.prepare(
    `UPDATE source_runs SET finished_at = ?, status = ?, fetched = ?, created = ?, updated = ?, price_changes = ?, error = ?
     WHERE id = ?`,
  ).run(new Date().toISOString(), status, stats.fetched, stats.created, stats.updated, stats.priceChanges, error, runId);
}
