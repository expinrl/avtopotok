// Проверка конфигов igareck в настоящем браузере: Xray поднимает локальный прокси, Chromium открывает Авито.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { parseSubscription, type VpnConfig } from '../../server/parsers/vpn-configs';

const files = process.argv.slice(3);
const limit = Number(process.argv[2] ?? 10);
const configs: VpnConfig[] = [];
const seenEndpoints = new Set<string>();
for (const file of files) {
  for (const config of parseSubscription(readFileSync(file, 'utf8'))) {
    const endpoint = config.name;
    if (seenEndpoints.has(endpoint)) continue;
    seenEndpoints.add(endpoint);
    configs.push(config);
  }
}
mkdirSync('tmp/exp/vpn/run', { recursive: true });
console.log('уникальных выходов:', configs.length, '— проверяю', Math.min(limit, configs.length));

const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: ['--disable-blink-features=AutomationControlled', '--no-first-run'],
});

async function withXray<T>(config: VpnConfig, fn: (port: number) => Promise<T>): Promise<T> {
  const file = `tmp/exp/vpn/run/cfg-${config.port}.json`;
  writeFileSync(file, JSON.stringify(config.config));
  const proc = spawn('tmp/exp/vpn/xray/xray', ['run', '-c', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => (log += d.toString()));
  proc.stderr.on('data', (d) => (log += d.toString()));
  try {
    const started = Date.now();
    for (;;) {
      if (proc.exitCode != null) throw new Error(`xray упал: ${log.slice(-200)}`);
      try {
        const probe = await fetch('https://ipinfo.io/country', { proxy: `http://127.0.0.1:${config.port}`, signal: AbortSignal.timeout(4_000) } as RequestInit);
        if (probe.ok) break;
      } catch { /* запускается */ }
      if (Date.now() - started > 8_000) throw new Error('xray не поднялся');
      await new Promise((r) => setTimeout(r, 300));
    }
    return await fn(config.port);
  } finally {
    proc.kill();
  }
}

const results: string[] = [];
for (const config of configs.slice(0, limit)) {
  const started = Date.now();
  try {
    const line = await withXray(config, async (port) => {
      const context = await browser.newContext({
        proxy: { server: `http://127.0.0.1:${port}` },
        locale: 'ru-RU',
        timezoneId: 'Europe/Moscow',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      });
      const page = await context.newPage();
      try {
        const country = await page.evaluate(() => fetch('https://ipinfo.io/country').then((r) => r.text()).catch(() => '?')).catch(() => '?');
        const res = await page.goto('https://www.avito.ru/all/avtomobili/s_probegom/kia', { waitUntil: 'domcontentloaded', timeout: 45_000 });
        await page.waitForSelector('[data-marker="item"]', { timeout: 20_000 }).catch(() => undefined);
        const html = await page.content();
        const cards = html.split('data-marker="item"').length - 1;
        return `${config.name} | ${String(country).trim()} | HTTP ${res?.status()} | карточек ${cards} | ${html.length} символов | ${Math.round((Date.now() - started) / 1000)} с`;
      } finally {
        await context.close().catch(() => undefined);
      }
    });
    console.log(`OK  ${line}`);
    if (!line.includes('карточек 0')) results.push(config.name);
  } catch (err) {
    console.log(`ERR ${config.name} | ${String((err as Error).message).replace(/\s+/g, ' ').slice(0, 120)}`);
  }
}
await browser.close();
console.log(`рабочих выходов: ${results.length}`);
writeFileSync('tmp/exp/vpn/browser-ok.txt', results.map((r) => `${r}\n`).join(''));
process.exit(0);
