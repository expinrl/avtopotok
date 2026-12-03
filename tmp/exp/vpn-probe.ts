// Проверка конфигов igareck через Xray: поднимаем локальный HTTP-прокси и смотрим, что видит Авито и кто наш IP.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseSubscription } from '../../server/parsers/vpn-configs';

const text = readFileSync('tmp/exp/vpn/WHITE-SNI-RU-all.txt', 'utf8');
const configs = parseSubscription(text).slice(0, Number(process.argv[2] ?? 6));
console.log('конфигов:', configs.length);

async function startXray(configPath: string, port: number): Promise<() => void> {
  const proc = spawn('tmp/exp/vpn/xray/xray', ['run', '-c', configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => (log += d.toString()));
  proc.stderr.on('data', (d) => (log += d.toString()));
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    try {
      const res = await fetch('https://ipinfo.io/country', { proxy: `http://127.0.0.1:${port}`, signal: AbortSignal.timeout(4_000) } as RequestInit);
      if (res.ok) return () => proc.kill();
    } catch { /* ещё не поднялся */ }
    await new Promise((r) => setTimeout(r, 300));
    if (proc.exitCode != null) break;
  }
  return () => { proc.kill(); throw new Error(log.slice(-300)); };
}

for (const config of configs) {
  const file = `tmp/exp/vpn/cfg-${config.port}.json`;
  writeFileSync(file, JSON.stringify(config.config));
  const started = Date.now();
  try {
    const stop = await startXray(file, config.port);
    try {
      const res = await fetch('https://www.avito.ru/all/avtomobili/s_probegom/kia', {
        proxy: `http://127.0.0.1:${config.port}`,
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'accept-language': 'ru-RU,ru;q=0.9' },
        signal: AbortSignal.timeout(30_000),
      } as RequestInit);
      const body = await res.text();
      const cards = body.split('data-marker="item"').length - 1;
      console.log(`OK  ${config.name} | HTTP ${res.status} | ${body.length} символов | карточек ${cards} | ${Math.round((Date.now() - started) / 1000)} с`);
    } finally {
      stop();
    }
  } catch (err) {
    console.log(`ERR ${config.name} | ${String((err as Error).message).replace(/\s+/g, ' ').slice(0, 140)}`);
  }
}
process.exit(0);
