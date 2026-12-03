import { browserFetch } from '../../server/parsers/browser';

const url = 'https://www.avito.ru/all/avtomobili/s_probegom/kia';
for (const proxy of process.argv.slice(2)) {
  const started = Date.now();
  try {
    const res = await browserFetch(url, { proxy, timeoutMs: 60_000 });
    console.log(
      `${proxy}: HTTP ${res.status}, ${res.text.length} симв., карточек ${(res.text.match(/data-marker="item"/g) ?? []).length}, title=${JSON.stringify((res.text.match(/<title>([^<]*)/) ?? [])[1] ?? '').slice(0, 60)}, ${((Date.now() - started) / 1000).toFixed(1)} с`,
    );
  } catch (err) {
    console.log(`${proxy}: ошибка — ${(err as Error).message.split('\n')[0]}`);
  }
}
process.exit(0);
