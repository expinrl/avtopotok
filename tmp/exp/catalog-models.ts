import { browserFetch } from '../../server/parsers/browser';
import { loadHtml } from '../../server/parsers/html';
import { writeFileSync } from 'node:fs';
for (const url of ['https://auto.ru/catalog/cars/bmw/', 'https://auto.ru/catalog/cars/lada/']) {
  const res = await browserFetch(url, { timeoutMs: 45_000, waitFor: 'a[href*="/catalog/cars/"]', waitTimeoutMs: 15_000 });
  writeFileSync(`tmp/exp/catalog-models-${url.split('/').filter(Boolean).pop()}.html`, res.text);
  const $ = loadHtml(res.text);
  const models = new Map<string, string>();
  $('a[href*="/catalog/cars/bmw/"], a[href*="/catalog/cars/lada/"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const m = /\/catalog\/cars\/[a-z0-9_]+\/([a-z0-9_-]+)\/?$/i.exec(href);
    if (!m) return;
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text && text.length < 40 && !models.has(m[1])) models.set(m[1], text);
  });
  console.log(url, 'HTTP', res.status, '| моделей', models.size, ':', [...models.entries()].slice(0, 12).map(([s, n]) => `${s}=${n}`).join(', '));
}
process.exit(0);
