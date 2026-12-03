// Проверка 6: Авто.ру — надёжный клик по чекбоксу, затем XHR и DOM списка.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('tmp/exp/shots', { recursive: true });
mkdirSync('tmp/exp/xhr', { recursive: true });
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
await context.addCookies([
  { name: 'autoru_gdpr', value: '1', domain: '.auto.ru', path: '/', secure: true, sameSite: 'None' },
]);
const page = await context.newPage();
let n = 0;
let logging = true;
page.on('response', async (resp) => {
  if (!logging) return;
  const req = resp.request();
  if (!['xhr', 'fetch'].includes(req.resourceType())) return;
  if (/mc\.yandex|smartcaptcha|metrika/.test(resp.url())) return;
  const ct = resp.headers()['content-type'] ?? '';
  let body = '';
  try {
    body = await resp.text();
  } catch {
    /* тело недоступно */
  }
  console.log(`${resp.status()} ${req.method()} ${ct.split(';')[0]} ${body.length} ${resp.url().slice(0, 150)}`);
  if (body.length > 2000 && /json/.test(ct)) writeFileSync(`tmp/exp/xhr/${String(n++).padStart(2, '0')}.json`, body);
});

async function passCaptcha(): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.waitForTimeout(3500);
    if ((await page.title()) !== 'Вы не робот?') return true;
    // Закрываем баннер cookie, если он есть
    await page
      .locator('button:has-text("Allow all"), button:has-text("Разрешить все"), button:has-text("Allow essential cookies")')
      .first()
      .click({ timeout: 2000 })
      .catch(() => undefined);
    const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
    if (!frame) {
      console.log(`  попытка ${attempt + 1}: фрейм не найден`);
      continue;
    }
    const box = frame.locator('.Checkbox, input[type="checkbox"], [role="checkbox"]').first();
    try {
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.click({ timeout: 5000 });
      console.log(`  попытка ${attempt + 1}: клик`);
    } catch (err) {
      console.log(`  попытка ${attempt + 1}: чекбокс недоступен — ${(err as Error).message.split('\n')[0].slice(0, 80)}`);
      continue;
    }
    await page.waitForTimeout(7000);
  }
  return (await page.title()) !== 'Вы не робот?';
}

const target = process.argv[2] ?? 'https://auto.ru/rossiya/cars/used/toyota/';
await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log('капча пройдена:', await passCaptcha());
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => console.log('networkidle не дождались'));
await page.waitForTimeout(5000);
const html = await page.content();
writeFileSync('tmp/exp/autoru-dom.html', html);
console.log(
  'DOM:',
  html.length,
  'seo=',
  (html.match(/data-seo="listing-item"/g) ?? []).length,
  'ListingItemTitle=',
  (html.match(/ListingItemTitle/g) ?? []).length,
  'sale-ссылок=',
  (html.match(/\/cars\/used\/sale\//g) ?? []).length,
  'title=',
  await page.title(),
);
await page.screenshot({ path: 'tmp/exp/shots/autoru-list.png' });
await context.storageState({ path: 'tmp/exp/autoru-state.json' });
await browser.close();
process.exit(0);
