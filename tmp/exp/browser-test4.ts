// Проверка 4: Авто.ру — проходит ли проверку новый headless и headful, сколько кликов нужно, живёт ли сессия.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const mode = process.argv[2] ?? 'new'; // shell | new | headful
mkdirSync('shots', { recursive: true });
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const options: Parameters<typeof chromium.launch>[0] = {
  headless: mode !== 'headful',
  args: ['--disable-blink-features=AutomationControlled', '--window-size=1366,768'],
};
if (mode === 'new') options.channel = 'chromium';
const browser = await chromium.launch(options);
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

async function state(page: import('playwright').Page): Promise<string> {
  const html = await page.content();
  const title = await page.title();
  return `${title === 'Вы не робот?' ? 'CAPTCHA' : 'OK'} len=${html.length} seo=${(html.match(/data-seo="listing-item"/g) ?? []).length} ${page.url().slice(0, 70)}`;
}

async function clickCheckbox(page: import('playwright').Page): Promise<boolean> {
  const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
  if (!frame) return false;
  await frame
    .locator('input[type="checkbox"], .Checkbox, [role="checkbox"]')
    .first()
    .click({ timeout: 8000 })
    .catch(() => undefined);
  return true;
}

async function open(page: import('playwright').Page, url: string): Promise<void> {
  const started = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (let clicks = 0; clicks < 4; clicks++) {
    await page.waitForTimeout(4000);
    let s = await state(page);
    if (!s.startsWith('CAPTCHA')) break;
    const clicked = await clickCheckbox(page);
    console.log(`   клик ${clicks + 1}: ${clicked ? 'выполнен' : 'чекбокс не найден'}`);
    await page.waitForTimeout(8000);
    s = await state(page);
    if (!s.startsWith('CAPTCHA')) break;
  }
  await page.waitForTimeout(3000);
  console.log(`${mode} | ${url.replace('https://auto.ru', '')} | ${((Date.now() - started) / 1000).toFixed(1)}s | ${await state(page)}`);
}

const page = await context.newPage();
for (const url of [
  'https://auto.ru/rossiya/cars/all/',
  'https://auto.ru/rossiya/cars/used/toyota/',
  'https://auto.ru/moskva/cars/used/bmw/',
  'https://auto.ru/rossiya/cars/used/kia/',
]) {
  try {
    await open(page, url);
    await page.screenshot({ path: `shots/t4-${mode}-${url.replace(/\W+/g, '_').slice(-30)}.png` });
  } catch (err) {
    console.log(mode, url, 'ошибка:', (err as Error).message.split('\n')[0]);
  }
}
await browser.close();
process.exit(0);
