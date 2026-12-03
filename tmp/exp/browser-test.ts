// Проверка: проходит ли настоящий браузер проверку «Верификация» на Авто.ру и файрвол Авито.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const mode = process.argv[2] ?? 'shell'; // shell | new | headful
const targets = (process.argv[3] ?? 'autoru,avito').split(',');
const proxyArg = process.argv[4]; // http://ip:port
mkdirSync('shots', { recursive: true });

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const options: Parameters<typeof chromium.launch>[0] = {
  headless: mode !== 'headful',
  args: ['--disable-blink-features=AutomationControlled', '--window-size=1366,768'],
};
if (mode === 'new') options.channel = 'chromium';
if (proxyArg) options.proxy = { server: proxyArg };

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

const urls: Record<string, string> = {
  autoru: 'https://auto.ru/rossiya/cars/all/',
  avito: 'https://www.avito.ru/transport/legkovye_avtomobili',
};
for (const name of targets) {
  const page = await context.newPage();
  const started = Date.now();
  try {
    const resp = await page.goto(urls[name], { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(10000);
    const html = await page.content();
    const title = await page.title();
    console.log(
      [
        mode,
        name,
        resp?.status(),
        page.url().slice(0, 110),
        JSON.stringify(title).slice(0, 80),
        `len=${html.length}`,
        `avito=${(html.match(/data-marker="item"/g) ?? []).length}`,
        `autoru=${(html.match(/ListingItemTitle/g) ?? []).length}`,
        `captcha=${(html.match(/captcha|Вы не робот|проблема с IP/gi) ?? []).length}`,
        `${((Date.now() - started) / 1000).toFixed(1)}s`,
      ].join(' | '),
    );
    await page.screenshot({ path: `shots/${mode}-${name}.png` });
    await page.close();
  } catch (err) {
    console.log(mode, name, 'ошибка:', (err as Error).message.split('\n')[0]);
    try {
      await page.close();
    } catch {
      /* уже закрыта */
    }
  }
}
await browser.close();
process.exit(0);
