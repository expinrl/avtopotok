// Проверяем, откуда брать полный список марок: каталог авто.ру и каталог Авито.
import { browserFetch } from '../../server/parsers/browser';
import { parseMakeCatalog } from '../../server/parsers/catalog';
import { writeFileSync } from 'node:fs';

const urls = [
  'https://auto.ru/cars/all/',
  'https://auto.ru/catalog/cars/',
  'https://www.avito.ru/rossiya/avtomobili',
];
for (const url of urls) {
  try {
    const res = await browserFetch(url, { timeoutMs: 45_000, waitFor: 'a[href*="/cars/"], [data-marker="item"]', waitTimeoutMs: 20_000 });
    writeFileSync(`tmp/exp/catalog-${url.replace(/[^a-z0-9]+/gi, '_')}.html`, res.text);
    const makes = parseMakeCatalog(res.text);
    console.log(`${url} → HTTP ${res.status}, ${res.text.length} символов, марок ${makes.length}:`, makes.slice(0, 12).map((m) => `${m.slug}(${m.name},${m.modelsCount ?? '?'})`).join(' '));
  } catch (err) {
    console.log(`${url} → ошибка`, String((err as Error).message).slice(0, 120));
  }
}
process.exit(0);
