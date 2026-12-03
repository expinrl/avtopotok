import { chromium } from 'playwright';
const addresses = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--disable-blink-features=AutomationControlled'] });
for (const address of addresses) {
  const context = await browser.newContext({
    proxy: { server: `http://${address}` },
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();
  const started = Date.now();
  try {
    const res = await page.goto('https://www.avito.ru/all/avtomobili/s_probegom/kia', { waitUntil: 'domcontentloaded', timeout: 50_000 });
    await page.waitForSelector('[data-marker="item"]', { timeout: 25_000 }).catch(() => undefined);
    const html = await page.content();
    const cards = html.split('data-marker="item"').length - 1;
    const ip = await page.evaluate(() => fetch('https://ipinfo.io/country').then((r) => r.text()).catch(() => '?'));
    console.log(`${address}: HTTP ${res?.status()} карточек ${cards}, ${Math.round((Date.now() - started) / 1000)} с, страна ${ip.trim()}`);
  } catch (err) {
    console.log(`${address}: ошибка ${String((err as Error).message).slice(0, 90)}`);
  }
  await context.close().catch(() => undefined);
}
await browser.close();
process.exit(0);
