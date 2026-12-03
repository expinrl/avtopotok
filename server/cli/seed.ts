import { getDb } from '../db';
import { upsertListings } from '../db/repo';
import { generateDemoListings } from '../parsers/demo';
import { recomputeMetrics } from '../services/metrics';
import { invalidateMarketCache } from '../services/market';

/**
 * Наполнение базы демонстрационными объявлениями.
 *
 *   npm run seed            — 300 объявлений
 *   npm run seed -- 1000    — произвольное количество
 */

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const count = Math.min(Math.max(Number(arg('count') ?? process.argv[2] ?? 300) || 300, 1), 20000);
const seed = Number(arg('seed') ?? 1) || 1;

getDb();
const listings = generateDemoListings(seed, count, { idPrefix: `seed${seed}` });
const result = upsertListings(listings);
const metrics = recomputeMetrics();
invalidateMarketCache();

console.log(`Демо-объявлений: ${listings.length}; создано ${result.created}, обновлено ${result.updated}`);
console.log(`Метрики пересчитаны для ${metrics.updated} объявлений за ${metrics.durationMs} мс`);
process.exit(0);
