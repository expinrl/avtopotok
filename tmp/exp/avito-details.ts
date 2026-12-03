import { initProxyPool } from '../../server/parsers/net';
import { fetchText } from '../../server/parsers/http';
import { parseAvitoDetail } from '../../server/parsers/avito';
import { getDb } from '../../server/db';

getDb();
await initProxyPool();
const rows = getDb()
  .prepare("SELECT url FROM listings WHERE source='avito' AND detail_fetched_at IS NULL ORDER BY id LIMIT 6")
  .all() as { url: string }[];
console.log('к проверке:', rows.length);
for (const row of rows) {
  const started = Date.now();
  try {
    const res = await fetchText(row.url, { delayMs: 3000 });
    const d = parseAvitoDetail(res.text);
    console.log(
      `OK ${res.status} ${((Date.now() - started) / 1000).toFixed(1)} с | ${d.year} г., ${d.mileage} км, ${d.engineVolume} л, ${d.enginePower} л.с., ${d.color}, владельцев ${d.owners}, ${d.sellerType ?? '-'}, ${d.publishedAt ?? '-'}`,
    );
  } catch (err) {
    console.log(`ошибка ${((Date.now() - started) / 1000).toFixed(1)} с: ${(err as Error).message.split('\n')[0].slice(0, 160)}`);
  }
}
process.exit(0);
