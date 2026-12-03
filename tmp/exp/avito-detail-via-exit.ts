import { browserFetch } from '../../server/parsers/browser';
import { parseAvitoDetail } from '../../server/parsers/avito';
const ports = process.argv.slice(2).map(Number);
// берём ссылку на объявление из базы
const Database = (await import('better-sqlite3')).default;
const db = new Database('data/avtopotok.db', { readonly: true });
const row = db.prepare("SELECT url FROM listings WHERE source='avito' ORDER BY last_seen_at DESC LIMIT 1").get() as { url: string };
db.close();
console.log('объявление:', row.url);
for (const port of ports) {
  try {
    const res = await browserFetch(row.url, {
      proxy: `http://127.0.0.1:${port}`,
      timeoutMs: 60_000,
      waitFor: '[data-marker="item-view/title-info"], [data-marker="item-view/item-price"]',
      waitTimeoutMs: 20_000,
    });
    const listing = parseAvitoDetail(res.text, new Date());
    const blocked = /проблема с IP|Доступ ограничен/i.test(res.text);
    console.log(`:${port} HTTP ${res.status} | ${res.text.length} символов | блок ${blocked} | детали:`, listing ? JSON.stringify({ owners: listing.owners, color: listing.color, description: (listing.description ?? '').slice(0, 40) }) : null);
  } catch (err) {
    console.log(`:${port} ошибка ${String((err as Error).message).slice(0, 90)}`);
  }
}
process.exit(0);
