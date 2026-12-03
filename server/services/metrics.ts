import { getAllForMetrics, saveMetricsBatch, type MetricsRow, type MetricsUpdate } from '../db/repo';
import type { RawVinReportItem } from '../parsers/types';
import { estimateValue } from './valuation';
import { expressCheck } from './expressCheck';

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function groupByModel(rows: MetricsRow[]): Map<string, MetricsRow[]> {
  const map = new Map<string, MetricsRow[]>();
  for (const row of rows) {
    const key = `${row.brand}\u0000${row.model}`;
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return map;
}

export function groupByBrand(rows: MetricsRow[]): Map<string, MetricsRow[]> {
  const map = new Map<string, MetricsRow[]>();
  for (const row of rows) {
    const list = map.get(row.brand);
    if (list) list.push(row);
    else map.set(row.brand, [row]);
  }
  return map;
}

/**
 * Пересчитывает метрики всех активных объявлений: рыночную цену, отклонение,
 * ликвидность и экспресс-проверку («светофор»).
 */
export function recomputeMetrics(): { updated: number; durationMs: number } {
  const started = Date.now();
  const now = new Date();
  const rows = getAllForMetrics();
  const byModel = groupByModel(rows);
  const byBrand = groupByBrand(rows);
  const updates: MetricsUpdate[] = [];

  for (const row of rows) {
    if (row.status !== 'active') continue;
    const modelRows = byModel.get(`${row.brand}\u0000${row.model}`) ?? [];
    const brandRows = byBrand.get(row.brand) ?? [];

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
      now,
    );

    const photos = parseJson<string[]>(row.photos, []);
    const vinReport = parseJson<RawVinReportItem[] | null>(row.vin_report, null);

    const check = expressCheck({
      price: row.price,
      fairPrice: valuation.fairPrice,
      deltaPercent: valuation.deltaPercent ?? null,
      year: row.year,
      mileage: row.mileage,
      photos,
      description: row.description,
      sellerType: row.seller_type,
      sellerName: row.seller_name,
      owners: row.owners,
      duplicatesCount: row.duplicates_count,
      vin: row.vin,
      vinReport,
      confidence: valuation.confidence,
      basis: valuation.basis,
      detailsFetched: row.detail_fetched_at != null,
      now,
    });

    updates.push({
      id: row.id,
      fairPrice: valuation.fairPrice,
      priceLow: valuation.low,
      priceHigh: valuation.high,
      comparablesCount: valuation.comparablesCount,
      deltaPercent: valuation.deltaPercent ?? null,
      liquidityScore: valuation.liquidityScore,
      trafficLight: check.trafficLight,
      valuationBasis: valuation.basis,
      check,
    });
  }

  saveMetricsBatch(updates);
  return { updated: updates.length, durationMs: Date.now() - started };
}
