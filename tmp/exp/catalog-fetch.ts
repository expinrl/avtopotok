import { fetchText } from '../../server/parsers/http';
import { parseMakeCatalog } from '../../server/parsers/catalog';
import { initProxyPool } from '../../server/parsers/net';
import { writeFileSync } from 'node:fs';
await initProxyPool();
const started = Date.now();
try {
  const res = await fetchText('https://auto.ru/catalog/cars/', {});
  const makes = parseMakeCatalog(res.text);
  writeFileSync('tmp/exp/catalog-cars.html', res.text);
  console.log('HTTP', res.status, res.text.length, 'марок', makes.length, 'за', Math.round((Date.now() - started) / 1000), 'с');
  console.log(makes.slice(0, 10).map((m) => m.slug).join(', '));
} catch (err) {
  console.log('ошибка за', Math.round((Date.now() - started) / 1000), 'с:', String((err as Error).message).slice(0, 200));
}
process.exit(0);
