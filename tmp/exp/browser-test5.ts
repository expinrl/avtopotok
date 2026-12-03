// Проверка 5: что грузит Авто.ру после прохождения капчи — XHR и отрендеренный DOM.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('shots', { recursive: true });
mkdirSync('xhr', { recursive: true });
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--disable-blink-features=AutomationControlled', '--window-size=1366,768'],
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
let n = 0;
page.on('response', async (resp) => {
  const req = resp.request();
  if (!['xhr', 'fetch'].includes(req.resourceType())) return;
  const ct = resp.headers()['content-type'] ?? '';
  let size = -1;
  let body = '';
  try {
    body = await resp.text();
    size = body.length;
  } catch {
    /* тело недоступно */
  }
  console.log(`${resp.status()} ${req.method()} ${ct.split(';')[0]} ${size} ${resp.url().slice(0, 150)}`);
  if (size > 2000 && /json/.test(ct)) {
    writeFileSync(`xhr/${String(n++).padStart(2, '0')}.json`, body);
  }
});

async function clickCheckbox(): Promise<boolean> {
  const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
  if (!frame) return false;
  await frame.locator('input[type="checkbox"], .Checkbox, [role="checkbox"]').first().click({ timeout: 8000 }).catch(() => undefined);
  return true;
}

await page.goto('https://auto.ru/rossiya/cars/used/toyota/', { waitUntil: 'domcontentloaded', timeout: 60000 });
for (let i = 0; i < 4; i++) {
  await page.waitForTimeout(4000);
  if ((await page.title()) !== 'Вы не робот?') break;
  await clickCheckbox();
  await page.waitForTimeout(8000);
}
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => console.log('networkidle не дождались'));
await page.waitForTimeout(6000);
const html = await page.content();
writeFileSync('autoru-toyota-dom.html', html);
console.log('DOM:', html.length, 'seo=', (html.match(/data-seo="listing-item"/g) ?? []).length, 'ListingItemTitle=', (html.match(/ListingItemTitle/g) ?? []).length, 'title=', await page.title());
const links = await page.$$eval('a[href*="/cars/used/sale/"]', (els) => els.slice(0, 5).map((e) => (e as HTMLAnchorElement).href));
console.log('ссылки на объявления:', links.length, links.slice(0, 3));
await page.screenshot({ path: 'shots/autoru-toyota.png', fullPage: false });
await context.storageState({ path: 'autoru-state.json' });
await browser.close();
process.exit(0);
