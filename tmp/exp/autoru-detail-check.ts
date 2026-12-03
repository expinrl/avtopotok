import { browserFetch } from '../../server/parsers/browser';
import { parseAutoRuDetail } from '../../server/parsers/autoru-detail';
const Database = (await import('better-sqlite3')).default;
const db = new Database('data/avtopotok.db', { readonly: true });
const rows = db.prepare("SELECT url FROM listings WHERE source='autoru' AND detail_fetched_at IS NULL LIMIT 2").all() as { url: string }[];
db.close();
for (const row of rows) {
  const started = Date.now();
  try {
    const res = await browserFetch(row.url, { timeoutMs: 45_000, waitFor: 'h1, [class*="CardInfo"]', waitTimeoutMs: 15_000 });
    const details = parseAutoRuDetail(res.text);
    console.log(`HTTP ${res.status} | ${res.text.length} символов | ${Math.round((Date.now() - started) / 1000)} с | ${row.url}`);
    console.log('  ', details ? JSON.stringify({ owners: details.owners, vin: details.vin, publishedAt: details.publishedAt, description: String(details.description ?? '').slice(0, 70) }) : null);
  } catch (err) {
    console.log('ERR', row.url, String((err as Error).message).slice(0, 140));
  }
}
process.exit(0);
