import { getDb } from '../db';
import { initProxyPool } from '../parsers/net';
import type { SourceId } from '../../shared/types';
import { getAdapter, listSourceStatuses, probeSource } from '../parsers/registry';

/**
 * Проверка доступности источников.
 *
 *   npm run probe                       — все источники
 *   npm run probe -- --source avito     — один источник
 */

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  getDb();
  await initProxyPool();

  const sourceArg = arg('source');
  const sources: SourceId[] = sourceArg
    ? (sourceArg.split(',').map((s) => s.trim()) as SourceId[])
    : listSourceStatuses().map((s) => s.id);

  let failed = false;
  for (const id of sources) {
    const adapter = getAdapter(id);
    if (!adapter) {
      console.error(`Неизвестный источник: ${id}`);
      failed = true;
      continue;
    }
    console.log(`\n=== ${adapter.name} (${id}) — ${adapter.siteUrl} ===`);
    const result = await probeSource(id);
    console.log(`Статус: ${result.status}`);
    console.log(`Сообщение: ${result.message}`);
    if (result.sample) {
      const { photos, description, ...rest } = result.sample;
      console.log('Пример объявления:', JSON.stringify(rest, null, 2));
    }
    if (!result.ok) failed = true;
  }

  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
