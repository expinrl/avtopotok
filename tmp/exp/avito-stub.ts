import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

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
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9' },
});
await context.addInitScript(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
});
const page = await context.newPage();
const url = 'https://www.avito.ru/all/avtomobili/s_probegom/kia';
let saved = false;
for (let i = 0; i < 6 && !saved; i++) {
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
  const html = await page.content();
  const cards = (html.match(/data-marker="item"/g) ?? []).length;
  console.log(`попытка ${i + 1}: HTTP ${resp?.status()}, ${html.length} симв., карточек ${cards}, url=${page.url().slice(0, 80)}`);
  if (cards === 0) {
    saved = true;
    writeFileSync('tmp/exp/avito-stub.html', html);
    await page.screenshot({ path: 'tmp/exp/shots/avito-stub.png' });
    // подождём дольше: возможно, страница сама перезагрузится после проверки
    await page.waitForTimeout(15_000);
    const later = await page.content();
    console.log(`   через 15 с: ${later.length} симв., карточек ${(later.match(/data-marker="item"/g) ?? []).length}, url=${page.url().slice(0, 80)}`);
    writeFileSync('tmp/exp/avito-stub-later.html', later);
    await page.screenshot({ path: 'tmp/exp/shots/avito-stub-later.png' });
  }
}
await browser.close();
process.exit(0);
