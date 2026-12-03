// Проверка 8: адреса марок Авто.ру и доступность Авито в браузере (напрямую и через прокси).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('tmp/exp/shots', { recursive: true });
mkdirSync('tmp/exp/pages', { recursive: true });
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function makeContext(proxy?: string) {
  const options: Parameters<typeof chromium.launch>[0] = {
    headless: true,
    channel: 'chromium',
    args: ['--disable-blink-features=AutomationControlled', '--window-size=1366,768'],
  };
  if (proxy) options.proxy = { server: proxy };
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
  await context.addCookies([
    { name: 'autoru_gdpr', value: '1', domain: '.auto.ru', path: '/', secure: true, sameSite: 'None' },
  ]);
  return { browser, context };
}

async function passCaptcha(page: import('playwright').Page): Promise<boolean> {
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

async function open(page: import('playwright').Page, url: string, label: string): Promise<void> {
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await passCaptcha(page);
    await page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => undefined);
    await page.waitForTimeout(4000);
    const html = await page.content();
    const title = await page.title();
    const first = await page
      .$$eval('[data-seo="listing-item"]', (els) =>
        els.slice(0, 3).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').slice(0, 110)),
      )
      .catch(() => []);
    const pager = await page
      .$$eval('a[href*="page="]', (els) => [...new Set(els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''))].slice(0, 4))
      .catch(() => []);
    const name = label.replace(/\W+/g, '_').slice(-40);
    writeFileSync(`tmp/exp/pages/${name}.html`, html);
    await page.screenshot({ path: `tmp/exp/shots/${name}.png` });
    console.log(
      [label, resp?.status(), JSON.stringify(title).slice(0, 70), `len=${html.length}`, `seo=${(html.match(/data-seo="listing-item"/g) ?? []).length}`].join(' | '),
    );
    for (const f of first) console.log('   карточка:', f);
    if (pager.length) console.log('   пагинация:', pager.join(' ; ').slice(0, 300));
  } catch (err) {
    console.log(label, 'ошибка:', (err as Error).message.split('\n')[0]);
  }
}

// --- Авто.ру: варианты адресов марок
{
  const { browser, context } = await makeContext();
  const page = await context.newPage();
  for (const url of [
    'https://auto.ru/rossiya/cars/bmw/all/',
    'https://auto.ru/rossiya/cars/bmw/used/',
    'https://auto.ru/cars/bmw/all/',
    'https://auto.ru/rossiya/cars/used/bmw/',
  ]) {
    await open(page, url, `autoru ${url.replace('https://auto.ru', '')}`);
  }
  await browser.close();
}

// --- Авито: напрямую и через прокси
for (const proxy of [undefined, 'http://193.124.33.31:2052', 'http://45.135.95.185:3128', 'http://176.208.93.34:8989']) {
  const { browser, context } = await makeContext(proxy);
  const page = await context.newPage();
  await open(page, 'https://www.avito.ru/rossiya/avtomobili', `avito ${proxy ?? 'direct'}`);
  await browser.close();
}
process.exit(0);
