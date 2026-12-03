// Проверка 9: адреса Авито для авто с пробегом (список, марка, страница 2, карточка) через рабочий прокси.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('tmp/exp/pages', { recursive: true });
mkdirSync('tmp/exp/shots', { recursive: true });
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const proxy = process.argv[2] ?? 'http://193.124.33.31:2052';
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--disable-blink-features=AutomationControlled', '--window-size=1366,768'],
  proxy: { server: proxy },
});
const context = await browser.newContext({
  locale: 'ru-RU',
  timezoneId: 'Europe/Moscow',
  viewport: { width: 1366, height: 768 },
  userAgent: UA,
  extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9' },
});
await context.addInitScript(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
});
const page = await context.newPage();
const urls = process.argv.slice(3);
for (const url of urls) {
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
    await page.waitForTimeout(2500);
    const html = await page.content();
    const name = url.replace(/^https?:\/\//, '').replace(/\W+/g, '_').slice(-50);
    writeFileSync(`tmp/exp/pages/${name}.html`, html);
    await page.screenshot({ path: `tmp/exp/shots/${name}.png` });
    console.log(
      [
        resp?.status(),
        url,
        JSON.stringify(await page.title()).slice(0, 60),
        `len=${html.length}`,
        `items=${(html.match(/data-marker="item"/g) ?? []).length}`,
        `block=${/Доступ ограничен|проблема с IP/.test(html) ? 'да' : 'нет'}`,
      ].join(' | '),
    );
  } catch (err) {
    console.log(url, 'ошибка:', (err as Error).message.split('\n')[0]);
  }
  await page.waitForTimeout(6000);
}
await browser.close();
process.exit(0);
