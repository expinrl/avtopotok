import { writeFileSync } from 'node:fs';
import { initProxyPool, proxyPoolStatus } from '../../server/parsers/net';
import { fetchText } from '../../server/parsers/http';
import { parseAvitoSearch } from '../../server/parsers/avito';

await initProxyPool();
console.log(JSON.stringify(proxyPoolStatus()));
for (let i = 0; i < 3; i++) {
  const started = Date.now();
  try {
    const res = await fetchText('https://www.avito.ru/all/avtomobili/s_probegom/toyota', { delayMs: 1000 });
    const items = parseAvitoSearch(res.text);
    console.log(`попытка ${i + 1}: HTTP ${res.status}, ${res.text.length} симв., объявлений ${items.length}, ${((Date.now() - started) / 1000).toFixed(1)} с`);
    if (items.length === 0) {
      writeFileSync(`tmp/exp/avito-fail-${i + 1}.html`, res.text);
      console.log('   title:', (res.text.match(/<title>([^<]*)/) ?? [])[1], '| маркеры:', ['firewall', 'captcha', 'geetest', 'hcaptcha', 'Доступ', 'А тут ничего', 'data-marker'].map((m) => `${m}=${res.text.split(m).length - 1}`).join(' '));
    }
  } catch (err) {
    console.log(`попытка ${i + 1}: ошибка — ${(err as Error).message}`);
  }
}
process.exit(0);
