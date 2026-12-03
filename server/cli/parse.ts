import { getDb } from '../db';
import { initProxyPool } from '../parsers/net';
import type { SourceId } from '../../shared/types';
import type { SourceConfig } from '../parsers/types';
import { getAdapter, listSourceStatuses, runSource } from '../parsers/registry';

/**
 * Ручной запуск сбора объявлений.
 *
 * Примеры:
 *   npm run parse                                  — все включённые источники
 *   npm run parse -- --source drom                 — один источник
 *   npm run parse -- --source drom --brands toyota,kia --pages 3 --no-details
 *   npm run parse -- --source drom --max-brands 0        — все марки за один запуск
 *   npm run parse -- --source drom --delay 5000          — пауза между запросами, мс
 */

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function main(): Promise<void> {
  getDb();
  await initProxyPool();

  const sourceArg = arg('source');
  const sources: SourceId[] = sourceArg
    ? (sourceArg.split(',').map((s) => s.trim()) as SourceId[])
    : listSourceStatuses().filter((s) => s.enabled).map((s) => s.id);

  const overrides: Partial<SourceConfig> = {};
  if (arg('pages')) overrides.pages = Number(arg('pages'));
  if (arg('brands')) overrides.brands = arg('brands')!.split(',').map((s) => s.trim()).filter(Boolean);
  if (arg('max-details')) overrides.maxDetailsPerRun = Number(arg('max-details'));
  if (arg('max-brands')) overrides.maxBrandsPerRun = Number(arg('max-brands'));
  if (arg('max-items')) overrides.maxItemsPerRun = Number(arg('max-items'));
  if (arg('delay')) overrides.requestDelayMs = Number(arg('delay'));
  if (arg('region')) overrides.region = arg('region');
  if (flag('no-details')) overrides.fetchDetails = false;

  let failed = false;
  for (const id of sources) {
    if (!getAdapter(id)) {
      console.error(`Неизвестный источник: ${id}`);
      failed = true;
      continue;
    }
    console.log(`\n=== ${id} ===`);
    let result;
    try {
      result = await runSource(id, overrides);
    } catch (err) {
      console.error(`  ! ${err instanceof Error ? err.message : String(err)}`);
      failed = true;
      continue;
    }
    console.log(
      `Статус: ${result.status}; получено ${result.fetched}, новых ${result.created}, обновлено ${result.updated}, ` +
        `изменений цен ${result.priceChanges}, деталей ${result.detailsFetched}, снято ${result.removed}, ` +
        `страниц ${result.pages}, время ${(result.durationMs / 1000).toFixed(1)} c`,
    );
    for (const error of result.errors.slice(0, 10)) console.log(`  ! ${error}`);
    if (result.status !== 'ok') failed = true;
  }

  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
