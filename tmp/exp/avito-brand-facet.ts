import { browserFetch } from '../../server/parsers/browser';
import { writeFileSync } from 'node:fs';
// ищем в состоянии страницы Авито список марок с количеством объявлений
const res = await browserFetch('https://www.avito.ru/all/avtomobili/s_probegom', {
  timeoutMs: 60_000, waitFor: '[data-marker="item"]', waitTimeoutMs: 25_000,
});
writeFileSync('tmp/exp/avito-list.html', res.text);
const m = /<script[^>]*data-mfe-state="true"[^>]*>([\s\S]*?)<\/script>/.exec(res.text);
console.log('страница', res.status, res.text.length);
if (m) {
  const state = JSON.parse(m[1]);
  const data = state?.loaderData?.data ?? {};
  console.log('ключи data:', Object.keys(data).join(', '));
  const str = JSON.stringify(data);
  for (const key of ['Марка', 'brands', 'Бренд', 'make']) {
    const i = str.indexOf(key);
    console.log(key, 'найдено:', i >= 0, i >= 0 ? str.slice(Math.max(0, i - 100), i + 300) : '');
  }
}
process.exit(0);
