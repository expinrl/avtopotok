// Проверка 7: актуальные адреса списков Авто.ру (после капчи и cookie GDPR).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('tmp/exp/shots', { recursive: true });
mkdirSync('tmp/exp/pages', { recursive: true });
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

async function passCaptcha(): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.waitForTimeout(3500);
    if ((await page.title()) !== 'Вы не робот?') return true;
    const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
    if (!frame) continue;
    const box = frame.locator('.Checkbox, input[type="checkbox"], [role="checkbox"]').first();
    try {
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.click({ timeout: 5000 });
    } catch {
      continue;
    }
    await page.waitForTimeout(7000);
  }
  return (await page.title()) !== 'Вы не робот?';
}

const urls = process.argv.slice(2);
if (urls.length === 0) urls.push('https://auto.ru/', 'https://auto.ru/rossiya/cars/all/', 'https://auto.ru/cars/all/');
for (const url of urls) {
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await passCaptcha();
    await page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => undefined);
    await page.waitForTimeout(4000);
    const html = await page.content();
    const title = await page.title();
    const links = await page.$$eval('a[href]', (els) =>
      [...new Set(els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''))].filter((h) => /cars|sale|used/.test(h)),
    );
    const name = url.replace(/\W+/g, '_').slice(-40);
    writeFileSync(`tmp/exp/pages/${name}.html`, html);
    await page.screenshot({ path: `tmp/exp/shots/${name}.png` });
    console.log(
      [
        resp?.status(),
        url,
        JSON.stringify(title).slice(0, 70),
        `len=${html.length}`,
        `seo=${(html.match(/data-seo="listing-item"/g) ?? []).length}`,
        `ListingItemTitle=${(html.match(/ListingItemTitle/g) ?? []).length}`,
        `sale=${(html.match(/\/cars\/used\/sale\//g) ?? []).length}`,
        `links=${links.length}`,
      ].join(' | '),
    );
    console.log('   примеры ссылок:', links.slice(0, 12).join(' ; ').slice(0, 600));
  } catch (err) {
    console.log(url, 'ошибка:', (err as Error).message.split('\n')[0]);
  }
}
await context.storageState({ path: 'tmp/exp/autoru-state.json' });
await browser.close();
process.exit(0);
