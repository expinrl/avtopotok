// Проверка 3: Авто.ру после клика по чекбоксу — что отдаёт страница и какие XHR уходят.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('shots', { recursive: true });
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browser = await chromium.launch({
  headless: true,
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
const xhr: string[] = [];
page.on('response', (resp) => {
  const req = resp.request();
  if (['xhr', 'fetch'].includes(req.resourceType()) && resp.status() < 400) {
    xhr.push(`${resp.status()} ${req.method()} ${resp.url().slice(0, 160)}`);
  }
});

await page.goto('https://auto.ru/rossiya/cars/all/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);
const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
if (frame) {
  await frame.locator('input[type="checkbox"], .Checkbox, [role="checkbox"]').first().click({ timeout: 10000 });
  console.log('клик по чекбоксу выполнен');
}
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => console.log('networkidle не дождались'));
await page.waitForTimeout(5000);

const info = async (label: string) => {
  const html = await page.content();
  console.log(
    [
      label,
      page.url().slice(0, 90),
      JSON.stringify(await page.title()).slice(0, 60),
      `len=${html.length}`,
      `seo=${(html.match(/data-seo="listing-item"/g) ?? []).length}`,
      `title=${(html.match(/ListingItemTitle/g) ?? []).length}`,
    ].join(' | '),
  );
  return html;
};
const html = await info('после капчи');
writeFileSync('autoru-after.html', html);
await page.screenshot({ path: 'shots/autoru-after.png', fullPage: false });
console.log('--- XHR ---');
console.log([...new Set(xhr)].slice(0, 40).join('\n'));
console.log('--- cookies ---');
console.log((await context.cookies()).map((c) => `${c.name}=${c.value.slice(0, 24)}`).join('; '));

// Внутристраничный fetch других марок с теми же куками
for (const path of ['/rossiya/cars/used/toyota/', '/rossiya/cars/used/kia/', '/moskva/cars/used/bmw/']) {
  const res = await page.evaluate(async (p) => {
    const r = await fetch(p, { credentials: 'include', headers: { Accept: 'text/html' } });
    const text = await r.text();
    return { status: r.status, url: r.url, len: text.length, seo: (text.match(/data-seo="listing-item"/g) ?? []).length, title: (text.match(/<title>([^<]*)/) ?? [])[1] };
  }, path);
  console.log('fetch', path, JSON.stringify(res));
}
await browser.close();
process.exit(0);
