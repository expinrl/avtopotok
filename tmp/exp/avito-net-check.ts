import { browserFetch } from '../../server/parsers/browser';
const ports = [26344, 33442, 34770, 32030, 28296, 26893].map(Number);
for (const port of ports) {
  const started = Date.now();
  try {
    const res = await browserFetch('https://www.avito.ru/all/avtomobili/s_probegom/mazda', {
      proxy: `http://127.0.0.1:${port}`,
      timeoutMs: 45_000,
      waitFor: '[data-marker="item"]',
      waitTimeoutMs: 20_000,
    });
    const cards = res.text.split('data-marker="item"').length - 1;
    console.log(`:${port} HTTP ${res.status} карточек ${cards} ${Math.round((Date.now() - started) / 1000)} с`);
  } catch (err) {
    console.log(`:${port} ERR ${String((err as Error).message).replace(/\s+/g, ' ').slice(0, 100)} ${Math.round((Date.now() - started) / 1000)} с`);
  }
}
process.exit(0);
