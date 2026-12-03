// Проверка транспорта приложения: fetchText → браузер → парсер.
import { initProxyPool } from '../../server/parsers/net';
import { fetchText } from '../../server/parsers/http';
import { parseAvitoSearch } from '../../server/parsers/avito';
import { parseAutoRuSearch } from '../../server/parsers/autoru';

await initProxyPool();

async function check(label: string, url: string, parse: (html: string) => unknown[]): Promise<void> {
  const started = Date.now();
  try {
    const res = await fetchText(url, { delayMs: 1000 });
    const items = parse(res.text);
    console.log(`${label}: HTTP ${res.status}, ${res.text.length} симв., объявлений ${items.length}, ${((Date.now() - started) / 1000).toFixed(1)} с`);
  } catch (err) {
    console.log(`${label}: ошибка — ${(err as Error).message} (${((Date.now() - started) / 1000).toFixed(1)} с)`);
  }
}

await check('Авто.ру', 'https://auto.ru/rossiya/cars/kia/used/', parseAutoRuSearch);
await check('Авито', 'https://www.avito.ru/all/avtomobili/s_probegom/toyota', parseAvitoSearch);
process.exit(0);
