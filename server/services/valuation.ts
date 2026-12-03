import type { Comparable, RegionStat, ValuationResult } from '../../shared/types';
import type { MetricsRow } from '../db/repo';

/**
 * Оценка рыночной стоимости по сопоставимым объявлениям (comparables).
 *
 * Идея: берём активные объявления той же модели (или, при нехватке, той же марки),
 * приводим каждую цену к параметрам оцениваемого авто (год и пробег) и считаем
 * взвешенную медиану. Чем ближе аналог по году, пробегу, региону и комплектации,
 * тем больше его вес.
 */

const YEAR_DEPRECIATION = 0.07; // 7% в год
const MILEAGE_RATE = 0.012; // 1.2% за каждые 10 000 км
/**
 * Оценка по марке (когда аналогов самой модели нет) — грубый ориентир: модели одной
 * марки могут отличаться по цене в несколько раз. Поэтому требуется много близких
 * аналогов, а отклонение цены от такой оценки не показывается вовсе.
 */
const MIN_BRAND_COMPS = 5;
const BRAND_SPREAD = 0.3; // диапазон ±30% вместо 25–75% аналогов

export interface ValuationInput {
  brand: string;
  model: string;
  year: number;
  mileage: number | null;
  region?: string | null;
  price?: number | null;
  excludeId?: string;
  bodyType?: string | null;
  transmission?: string | null;
  engineVolume?: number | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function weightedQuantile(items: { value: number; weight: number }[], q: number): number {
  if (items.length === 0) return 0;
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, item) => sum + item.weight, 0);
  let acc = 0;
  for (const item of sorted) {
    acc += item.weight;
    if (acc >= total * q) return item.value;
  }
  return sorted[sorted.length - 1].value;
}

/** Приводит цену аналога к году и пробегу оцениваемого автомобиля. */
export function adjustPrice(
  price: number,
  compYear: number,
  compMileage: number | null,
  targetYear: number,
  targetMileage: number | null,
): number {
  const yearFactor = clamp(Math.pow(1 + YEAR_DEPRECIATION, targetYear - compYear), 0.55, 1.8);
  const compM = compMileage ?? targetMileage ?? 0;
  const targetM = targetMileage ?? compM;
  const mileageFactor = clamp(1 + MILEAGE_RATE * ((compM - targetM) / 10000), 0.75, 1.3);
  return price * yearFactor * mileageFactor;
}

function daysBetween(from: string, to: string): number {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Number.isFinite(ms) ? Math.max(0, ms / 86400000) : 0;
}

export function liquidityLabel(score: number): 'высокая' | 'средняя' | 'низкая' {
  return score >= 70 ? 'высокая' : score >= 40 ? 'средняя' : 'низкая';
}

/**
 * Срок продажи и ликвидность модели.
 * - sold: медиана срока размещения снятых объявлений (если их достаточно);
 * - active: медиана возраста активных объявлений (нижняя оценка);
 * - heuristic: 45 дней, если данных нет.
 */
export function estimateLiquidity(
  activeRows: MetricsRow[],
  removedRows: MetricsRow[],
  now: Date = new Date(),
): { daysOnMarket: number; source: 'sold' | 'active' | 'heuristic'; score: number; label: 'высокая' | 'средняя' | 'низкая' } {
  const removedDays = removedRows
    .map((r) => daysBetween(r.first_seen_at, r.last_seen_at))
    .filter((d) => d > 0);
  // Возраст активных объявлений — нижняя оценка срока продажи (объявление ещё не снято).
  // Учитываем только объявления старше недели: по только что появившимся ничего не понять.
  const activeDays = activeRows
    .map((r) => daysBetween(r.first_seen_at, now.toISOString()))
    .filter((d) => d >= 7);

  let daysOnMarket: number;
  let source: 'sold' | 'active' | 'heuristic';
  if (removedDays.length >= 3) {
    daysOnMarket = median(removedDays);
    source = 'sold';
  } else if (activeDays.length >= 3) {
    // Медиана возраста активных занижена (объявления ещё продаются) — поправка ×1.5.
    daysOnMarket = Math.max(14, median(activeDays) * 1.5);
    source = 'active';
  } else {
    daysOnMarket = 45;
    source = 'heuristic';
  }

  const supply = activeRows.length;
  const supplyPenalty = supply < 5 ? 15 : supply < 15 ? 5 : 0;
  const score = Math.round(clamp(100 - (daysOnMarket - 10) * 1.1 - supplyPenalty, 5, 98));
  return { daysOnMarket: Math.round(daysOnMarket), source, score, label: liquidityLabel(score) };
}

interface Weighted {
  row: MetricsRow;
  adjusted: number;
  weight: number;
}

function buildWeighted(input: ValuationInput, candidates: MetricsRow[], maxYearDiff: number): Weighted[] {
  const out: Weighted[] = [];
  for (const row of candidates) {
    if (row.id === input.excludeId) continue;
    if (row.price <= 0) continue;
    const yearDiff = Math.abs(row.year - input.year);
    if (yearDiff > maxYearDiff) continue;

    let weight = 1 / (1 + yearDiff);

    if (input.mileage != null && row.mileage != null) {
      const scale = Math.max(30000, 0.3 * input.mileage);
      weight *= 1 / (1 + Math.abs(row.mileage - input.mileage) / scale);
    } else {
      weight *= 0.6;
    }

    if (input.region && row.region) weight *= row.region === input.region ? 1.3 : 1;
    if (input.bodyType && row.body_type) weight *= row.body_type === input.bodyType ? 1.1 : 0.8;
    if (input.transmission && row.transmission) weight *= row.transmission === input.transmission ? 1.05 : 0.9;
    if (input.engineVolume && row.engine_volume) {
      weight *= Math.abs(row.engine_volume - input.engineVolume) < 0.1 ? 1.1 : 0.85;
    }

    out.push({
      row,
      adjusted: adjustPrice(row.price, row.year, row.mileage, input.year, input.mileage),
      weight,
    });
  }
  return out;
}

function toComparable(item: Weighted): Comparable {
  let photo: string | null = null;
  try {
    const photos = JSON.parse(item.row.photos) as string[];
    photo = photos[0] ?? null;
  } catch {
    photo = null;
  }
  return {
    id: item.row.id,
    title: item.row.title,
    year: item.row.year,
    price: item.row.price,
    mileage: item.row.mileage,
    region: item.row.region,
    url: item.row.url,
    photo,
    adjustedPrice: Math.round(item.adjusted / 1000) * 1000,
  };
}

function regionStats(input: ValuationInput, candidates: MetricsRow[]): RegionStat[] {
  const groups = new Map<string, { sum: number; count: number }>();
  for (const row of candidates) {
    if (!row.region || row.id === input.excludeId) continue;
    if (Math.abs(row.year - input.year) > 3) continue;
    const adjusted = adjustPrice(row.price, row.year, row.mileage, input.year, input.mileage);
    const g = groups.get(row.region) ?? { sum: 0, count: 0 };
    g.sum += adjusted;
    g.count += 1;
    groups.set(row.region, g);
  }
  return [...groups.entries()]
    .filter(([, g]) => g.count >= 2)
    .map(([region, g]) => ({ region, count: g.count, avgPrice: Math.round(g.sum / g.count / 1000) * 1000 }))
    .sort((a, b) => b.avgPrice - a.avgPrice)
    .slice(0, 8);
}

/**
 * Оценивает стоимость автомобиля.
 * @param modelRows активные объявления той же марки и модели
 * @param brandRows активные объявления той же марки (для запасного варианта)
 */
export function estimateValue(
  input: ValuationInput,
  modelRows: MetricsRow[],
  brandRows: MetricsRow[] = [],
  removedModelRows: MetricsRow[] = [],
  now: Date = new Date(),
): ValuationResult {
  const active = modelRows.filter((r) => r.status === 'active');
  const removed = removedModelRows.filter((r) => r.status === 'removed');

  let basis: ValuationResult['basis'] = 'model';
  let weighted = buildWeighted(input, active, 2);
  if (weighted.length < 5) weighted = buildWeighted(input, active, 4);
  // Мало аналогов рядом по году — расширяем окно, но не дальше ±8 лет.
  if (weighted.length < 3) weighted = buildWeighted(input, active, 8);

  if (weighted.length < 3) {
    // Запасной вариант: другие модели той же марки. Год выпуска и кузов должны быть
    // близки, иначе разница в классе автомобилей перевешивает любые поправки.
    const fallback = brandRows.filter(
      (r) =>
        r.status === 'active' &&
        r.model !== input.model &&
        (!input.bodyType || r.body_type === input.bodyType),
    );
    const candidates = buildWeighted(input, fallback, 2);
    weighted = candidates.length >= MIN_BRAND_COMPS ? candidates : [];
    basis = weighted.length > 0 ? 'brand' : 'none';
  }

  const liquidity = estimateLiquidity(
    active.filter((r) => Math.abs(r.year - input.year) <= 3),
    removed,
    now,
  );

  if (weighted.length === 0) {
    return {
      fairPrice: null,
      low: null,
      high: null,
      comparablesCount: 0,
      confidence: 'low',
      basis: 'none',
      liquidityScore: liquidity.score,
      liquidityLabel: liquidity.label,
      daysOnMarket: liquidity.daysOnMarket,
      daysOnMarketSource: liquidity.source,
      price: input.price ?? undefined,
      deltaPercent: null,
      daysToSellAtPrice: null,
      regions: [],
      comparables: [],
    };
  }

  const items = weighted.map((w) => ({ value: w.adjusted, weight: w.weight }));
  const fair = Math.round(weightedQuantile(items, 0.5) / 1000) * 1000;
  let low = Math.round(weightedQuantile(items, 0.25) / 1000) * 1000;
  let high = Math.round(weightedQuantile(items, 0.75) / 1000) * 1000;

  // Оценка по марке (а не по модели) ненадёжна: всегда низкая точность и расширенный диапазон.
  // Точность также снижается, если аналоги далеко по году выпуска.
  const totalWeight = weighted.reduce((sum, w) => sum + w.weight, 0);
  const avgYearDiff =
    totalWeight > 0
      ? weighted.reduce((sum, w) => sum + Math.abs(w.row.year - input.year) * w.weight, 0) / totalWeight
      : 0;
  const confidence: ValuationResult['confidence'] =
    basis === 'brand' || avgYearDiff > 4
      ? 'low'
      : weighted.length >= 10
        ? 'high'
        : weighted.length >= 5
          ? 'medium'
          : 'low';
  if (basis === 'brand') {
    low = Math.min(low, Math.round((fair * (1 - BRAND_SPREAD)) / 1000) * 1000);
    high = Math.max(high, Math.round((fair * (1 + BRAND_SPREAD)) / 1000) * 1000);
  }

  // Отклонение от оценки по марке не показываем: оно говорит скорее о классе модели,
  // чем о выгодности конкретного объявления.
  let deltaPercent: number | null = null;
  let daysToSellAtPrice: number | null = null;
  if (input.price && fair > 0 && basis !== 'brand') {
    deltaPercent = Math.round(((input.price - fair) / fair) * 1000) / 10;
    const ratio = input.price / fair;
    daysToSellAtPrice = Math.round(clamp(liquidity.daysOnMarket * Math.exp(3.2 * (ratio - 1)), 1, 365));
  }

  const comparables = [...weighted]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map(toComparable);

  return {
    fairPrice: fair,
    low,
    high,
    comparablesCount: weighted.length,
    confidence,
    basis,
    liquidityScore: liquidity.score,
    liquidityLabel: liquidity.label,
    daysOnMarket: liquidity.daysOnMarket,
    daysOnMarketSource: liquidity.source,
    price: input.price ?? undefined,
    deltaPercent,
    daysToSellAtPrice,
    regions: regionStats(input, active),
    comparables,
  };
}
