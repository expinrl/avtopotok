// Проверка 2: клик по чекбоксу SmartCaptcha на Авто.ру и подбор рабочего адреса списка Авито.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const mode = process.argv[2] ?? 'shell'; // shell | new | headful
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

async function report(page: import('playwright').Page, label: string): Promise<string> {
  const html = await page.content();
  return [
    label,
    page.url().slice(0, 100),
    JSON.stringify(await page.title()).slice(0, 60),
    `len=${html.length}`,
    `avito=${(html.match(/data-marker="item"/g) ?? []).length}`,
    `autoru=${(html.match(/ListingItemTitle/g) ?? []).length}`,
  ].join(' | ');
}

// --- Авто.ру: чекбокс SmartCaptcha
{
  const page = await context.newPage();
  try {
    await page.goto('https://auto.ru/rossiya/cars/all/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);
    console.log(await report(page, `${mode} autoru до клика`));
    const frame = page.frames().find((f) => /smartcaptcha|yandexcloud/.test(f.url()));
    if (frame) {
      const box = frame.locator('input[type="checkbox"], .Checkbox, [role="checkbox"]').first();
      await box.click({ timeout: 10000 });
      await page.waitForTimeout(12000);
      console.log(await report(page, `${mode} autoru после клика`));
    } else {
      console.log(`${mode} autoru: фрейм капчи не найден`);
    }
    await page.screenshot({ path: `shots/${mode}-autoru2.png` });
  } catch (err) {
    console.log(`${mode} autoru ошибка:`, (err as Error).message.split('\n')[0]);
  }
  await page.close();
}

// --- Авито: перебор адресов
for (const url of [
  'https://www.avito.ru/transport',
  'https://www.avito.ru/rossiya/transport/legkovye_avtomobili',
  'https://www.avito.ru/moskva/transport/legkovye_avtomobili',
  'https://www.avito.ru/transport/legkovye_avtomobili?p=1',
]) {
  const page = await context.newPage();
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);
    console.log(await report(page, `${mode} avito ${resp?.status()}`));
    await page.screenshot({ path: `shots/${mode}-avito-${url.replace(/\W+/g, '_').slice(-40)}.png` });
  } catch (err) {
    console.log(`${mode} avito ошибка:`, (err as Error).message.split('\n')[0]);
  }
  await page.close();
}
await browser.close();
process.exit(0);
