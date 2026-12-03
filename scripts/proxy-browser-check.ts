// Проверка прокси браузером: открывает список Авито (или Авто.ру) через каждый прокси и считает карточки.
// Запуск: npx tsx scripts/proxy-browser-check.ts <файл со списком> <avito|autoru> [сколько]
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';

mkdirSync('data/proxies', { recursive: true });
import { chromium, type Browser } from 'playwright';

const [, , listFile, site = 'avito', limitText] = process.argv;
const limit = Number(limitText ?? Infinity);
const target =
  site === 'autoru'
    ? { url: 'https://auto.ru/rossiya/cars/kia/used/', marker: 'data-seo="listing-item"' }
    : { url: 'https://www.avito.ru/all/avtomobili/s_probegom/kia', marker: 'data-marker="item"' };
const outFile = `data/proxies/browser-ok-${site}.txt`;
appendFileSync(outFile, '');

const addresses = readFileSync(listFile, 'utf8')
  .split('\n')
  .map((l) => l.trim().split(' ')[0])
  .filter((l) => /^\d+\.\d+\.\d+\.\d+:\d+$/.test(l))
  .slice(0, limit);

const CONCURRENCY = Number(process.env.CHECK_CONCURRENCY ?? 6);

const browser: Browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
});

async function check(address: string): Promise<{ address: string; cards: number; note: string }> {
  const context = await browser.newContext({
    proxy: { server: `http://${address}` },
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  await context.addCookies([{ name: 'autoru_gdpr', value: '1', domain: '.auto.ru', path: '/' }]).catch(() => undefined);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();
  try {
    const response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForSelector(target.marker, { timeout: 25_000 }).catch(() => undefined);
    await page.waitForTimeout(1_000);
    const html = await page.content();
    const cards = html.split(target.marker).length - 1;
    return { address, cards, note: `HTTP ${response?.status() ?? 0}, ${html.length} символов` };
  } catch (err) {
    return { address, cards: 0, note: String((err as Error).message).slice(0, 80) };
  } finally {
    await context.close().catch(() => undefined);
  }
}

let index = 0;
let done = 0;
const started = Date.now();
const results: string[] = [];
async function worker() {
  for (;;) {
    const i = index++;
    if (i >= addresses.length) return;
    const result = await check(addresses[i]);
    done++;
    if (result.cards > 0) {
      appendFileSync(outFile, `${result.address}\n`);
      results.push(`${result.address}: ${result.cards} карточек (${result.note})`);
      console.log(`OK ${result.address}: ${result.cards} карточек (${result.note})`);
    }
    if (done % 10 === 0) console.log(`проверено ${done}/${addresses.length}, ${Math.round((Date.now() - started) / 1000)} с`);
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
await browser.close();
console.log(`итого рабочих прокси: ${results.length} из ${addresses.length}`);
process.exit(0);
