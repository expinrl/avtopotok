import { writeFileSync } from 'node:fs';
import { browserFetch } from '../../server/parsers/browser';

const url = process.argv[2] ?? 'https://www.avito.ru/yaroslavl/avtomobili/kia_seltos_1.6_at_2020_132_301_km_8462153908';
let n = 0;
for (const proxy of process.argv.slice(3)) {
  const started = Date.now();
  try {
    const res = await browserFetch(url, { proxy, timeoutMs: 60_000, waitFor: '[data-marker="item-view/title-info"]', waitTimeoutMs: 20_000 });
    const text = res.text;
    console.log(
      `${proxy}: HTTP ${res.status}, ${text.length} симв., title=${JSON.stringify((text.match(/<title[^>]*>([^<]*)/) ?? [])[1] ?? '').slice(0, 70)}, ` +
        `item-view=${(text.match(/data-marker="item-view/g) ?? []).length}, ограничен=${/доступ ограничен/i.test(text)}, ${((Date.now() - started) / 1000).toFixed(1)} с`,
    );
    if (res.status !== 200) writeFileSync(`tmp/exp/avito-detail-fail-${++n}.html`, text);
  } catch (err) {
    console.log(`${proxy}: ошибка — ${(err as Error).message.split('\n')[0]}`);
  }
}
process.exit(0);
