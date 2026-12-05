import type { BrandStat, MarketOverview, ModelStats, RegionStat, TrafficLight, YearStat } from '../../shared/types';
import { getAllForMetrics, queryListings, type MetricsRow } from '../db/repo';
import { estimateLiquidity, median } from './valuation';

let cache: { rows: MetricsRow[]; at: number } | null = null;
const CACHE_TTL = 20_000;

/** Кэшированная выборка всех объявлений для аналитики и оценки. */
export function getMetricsRows(): MetricsRow[] {
  if (cache && Date.now() - cache.at < CACHE_TTL) return cache.rows;
  const rows = getAllForMetrics();
  cache = { rows, at: Date.now() };
  return rows;
}

export function invalidateMarketCache(): void {
  cache = null;
}

function share(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

function privateShare(rows: MetricsRow[]): number {
  const known = rows.filter((r) => r.seller_type);
  const priv = known.filter((r) => r.seller_type === 'private').length;
  return share(priv, known.length);
}

/** Объявление дешевле рынка на 10% и более по надёжной оценке (по аналогам той же модели). */
function isBelowMarket(row: MetricsRow): boolean {
  return row.valuation_basis === 'model' && row.delta_percent != null && row.delta_percent <= -10;
}

export function getMarketOverview(): MarketOverview {
  const rows = getMetricsRows().filter((r) => r.status === 'active');
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const prices = rows.map((r) => r.price).filter((p) => p > 0);
  const mileages = rows.map((r) => r.mileage).filter((m): m is number => m != null);
  const years = rows.map((r) => r.year);

  const bySource = new Map<string, number>();
  for (const r of rows) bySource.set(r.source, (bySource.get(r.source) ?? 0) + 1);

  const byBrand = new Map<string, MetricsRow[]>();
  for (const r of rows) {
    const list = byBrand.get(r.brand);
    if (list) list.push(r);
    else byBrand.set(r.brand, [r]);
  }

  const brands: BrandStat[] = [...byBrand.entries()]
    .map(([brand, list]) => {
      const liquidity = list.map((r) => r.liquidity_score).filter((v): v is number => v != null);
      // Доля выгодных считается только по объявлениям с надёжной оценкой (по модели).
      const below = list.filter((r) => isBelowMarket(r)).length;
      return {
        brand,
        count: list.length,
        medianPrice: Math.round(median(list.map((r) => r.price))),
        medianMileage: list.some((r) => r.mileage != null)
          ? Math.round(median(list.map((r) => r.mileage ?? 0).filter((m) => m > 0)))
          : null,
        medianYear: Math.round(median(list.map((r) => r.year))),
        privateShare: privateShare(list),
        belowMarketShare: share(below, list.length),
        liquidityScore: liquidity.length ? Math.round(median(liquidity)) : null,
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 40);

  const buckets = new Map<number, number>();
  for (const price of prices) {
    const index = price < 5_000_000 ? Math.floor(price / 500_000) : 10;
    buckets.set(index, (buckets.get(index) ?? 0) + 1);
  }
  const priceHistogram = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, count]) => ({
      from: index * 500_000,
      to: index === 10 ? 100_000_000 : (index + 1) * 500_000,
      count,
    }));

  const traffic: Record<TrafficLight, number> = { green: 0, yellow: 0, red: 0, gray: 0 };
  for (const r of rows) {
    const key = (r.traffic_light as TrafficLight) ?? 'gray';
    if (key in traffic) traffic[key]++;
  }

  // Сначала показываем выгодные объявления с надёжной оценкой (по модели), затем ориентировочные.
  const dealCandidates = queryListings({ sort: 'discount', belowMarket: 5, limit: 80 }).items;
  const bestDeals = [
    ...dealCandidates.filter((c) => c.valuationBasis === 'model'),
    ...dealCandidates.filter((c) => c.valuationBasis !== 'model'),
  ].slice(0, 12);

  return {
    activeListings: rows.length,
    // «Новые» — размещённые на площадке сегодня, а не просто впервые увиденные нами сегодня.
    newToday: rows.filter((r) => new Date(r.published_at ?? r.first_seen_at) >= startOfToday).length,
    medianPrice: Math.round(median(prices)),
    medianMileage: mileages.length ? Math.round(median(mileages)) : null,
    medianYear: years.length ? Math.round(median(years)) : null,
    privateShare: privateShare(rows),
    belowMarketCount: rows.filter((r) => isBelowMarket(r)).length,
    sources: [...bySource.entries()]
      .map(([source, count]) => ({ source: source as MarketOverview['sources'][number]['source'], count }))
      .sort((a, b) => b.count - a.count),
    brands,
    priceHistogram,
    traffic,
    bestDeals,
  };
}

export function getModelStats(brand: string, model: string): ModelStats | null {
  const all = getMetricsRows().filter((r) => r.brand === brand && r.model === model);
  const active = all.filter((r) => r.status === 'active');
  if (active.length === 0) return null;
  const removed = all.filter((r) => r.status === 'removed');

  const prices = active.map((r) => r.price);
  const mileages = active.map((r) => r.mileage).filter((m): m is number => m != null);
  const liquidity = estimateLiquidity(active, removed);

  const byYear = new Map<number, MetricsRow[]>();
  for (const r of active) {
    const list = byYear.get(r.year);
    if (list) list.push(r);
    else byYear.set(r.year, [r]);
  }
  const years: YearStat[] = [...byYear.entries()]
    .map(([year, list]) => ({
      year,
      count: list.length,
      medianPrice: Math.round(median(list.map((r) => r.price))),
      medianMileage: list.some((r) => r.mileage != null)
        ? Math.round(median(list.map((r) => r.mileage ?? 0)))
        : null,
    }))
    .sort((a, b) => b.year - a.year);

  const byRegion = new Map<string, MetricsRow[]>();
  for (const r of active) {
    if (!r.region) continue;
    const list = byRegion.get(r.region);
    if (list) list.push(r);
    else byRegion.set(r.region, [r]);
  }
  const regions: RegionStat[] = [...byRegion.entries()]
    .map(([region, list]) => ({
      region,
      count: list.length,
      avgPrice: Math.round(list.reduce((sum, r) => sum + r.price, 0) / list.length / 1000) * 1000,
    }))
    .sort((a, b) => b.avgPrice - a.avgPrice)
    .slice(0, 12);

  return {
    brand,
    model,
    count: active.length,
    medianPrice: Math.round(median(prices)),
    medianMileage: mileages.length ? Math.round(median(mileages)) : null,
    medianYear: Math.round(median(active.map((r) => r.year))),
    minPrice: Math.min(...prices),
    maxPrice: Math.max(...prices),
    privateShare: privateShare(active),
    daysOnMarket: liquidity.daysOnMarket,
    daysOnMarketSource: liquidity.source,
    liquidityScore: liquidity.score,
    liquidityLabel: liquidity.label,
    years,
    regions,
    recent: queryListings({ brands: [brand], models: [model], sort: 'new', limit: 12 }).items,
  };
}
