import { writeFileSync } from 'node:fs';
import { initProxyPool } from '../../server/parsers/net';
import { fetchText } from '../../server/parsers/http';
import { parseAutoRuSearch } from '../../server/parsers/autoru';

await initProxyPool();
const res = await fetchText('https://auto.ru/rossiya/cars/hyundai/used/', { delayMs: 1000 });
writeFileSync('tmp/exp/autoru-live.html', res.text);
const items = parseAutoRuSearch(res.text);
const hist: Record<number, number> = {};
for (const i of items) hist[i.photos?.length ?? 0] = (hist[i.photos?.length ?? 0] ?? 0) + 1;
console.log('HTTP', res.status, res.text.length, 'объявлений', items.length, 'фото:', JSON.stringify(hist));
console.log('пример:', JSON.stringify(items[0], null, 0).slice(0, 700));
process.exit(0);
