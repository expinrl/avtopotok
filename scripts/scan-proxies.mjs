// Поиск живых публичных прокси с российским IP: CONNECT + HTTPS-запрос к ipinfo.io/country.
// Запуск: node scripts/scan-proxies.mjs [файл-кандидатов] [файл-результата] [сколько проверять]
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

const candidatesFile = process.argv[2] ?? 'data/proxies/candidates.txt';
const outFile = process.argv[3] ?? 'data/proxies/working-ru.txt';
const limit = Number(process.argv[4] ?? Infinity);
const CONCURRENCY = Number(process.env.SCAN_CONCURRENCY ?? 300);
const CONNECT_TIMEOUT = 5_000;
const TOTAL_TIMEOUT = 12_000;

const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;
const seen = new Set();
const candidates = [];
for (const line of readFileSync(candidatesFile, 'utf8').split('\n')) {
  const m = ipv4.exec(line.trim());
  if (!m) continue;
  const octets = m.slice(1, 5).map(Number);
  const port = Number(m[5]);
  if (octets.some((o) => o > 255) || port < 1 || port > 65535) continue;
  const key = `${octets.join('.')}:${port}`;
  if (seen.has(key)) continue;
  seen.add(key);
  candidates.push(key);
  if (candidates.length >= limit) break;
}

writeFileSync(outFile, '');
console.log(`кандидатов: ${candidates.length}, потоков: ${CONCURRENCY}`);

function check(address) {
  return new Promise((resolve) => {
    const [host, portText] = address.split(':');
    const port = Number(portText);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => finish(null), TOTAL_TIMEOUT);
    let buffer = '';
    socket.setTimeout(CONNECT_TIMEOUT, () => finish(null));
    socket.on('error', () => finish(null));
    socket.on('connect', () => {
      socket.write(`CONNECT ipinfo.io:443 HTTP/1.1\r\nHost: ipinfo.io:443\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      if (!buffer.includes('\r\n\r\n')) return;
      const status = Number(buffer.split(' ')[1]);
      if (status !== 200) return finish(null);
      socket.removeAllListeners('data');
      socket.setTimeout(0);
      const secure = tls.connect({ socket, servername: 'ipinfo.io', rejectUnauthorized: false }, () => {
        secure.write('GET /country HTTP/1.1\r\nHost: ipinfo.io\r\nUser-Agent: curl/8\r\nConnection: close\r\n\r\n');
      });
      let response = '';
      secure.setTimeout(8_000, () => finish(null));
      secure.on('error', () => finish(null));
      secure.on('data', (c) => (response += c.toString('utf8')));
      secure.on('end', () => {
        const body = response.split('\r\n\r\n').slice(1).join('\r\n\r\n').trim();
        const country = /^[A-Z]{2}$/.test(body) ? body : null;
        finish(country ? { address, country } : null);
      });
    });
  });
}

let next = 0;
let done = 0;
let found = 0;
const started = Date.now();
async function worker() {
  for (;;) {
    const index = next++;
    if (index >= candidates.length) return;
    const result = await check(candidates[index]);
    done++;
    if (result) {
      found++;
      appendFileSync(outFile, `${result.address} ${result.country}\n`);
    }
    if (done % 2000 === 0) {
      const elapsed = (Date.now() - started) / 1000;
      console.log(`проверено ${done}/${candidates.length}, найдено ${found}, ${elapsed.toFixed(0)} с`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`готово: проверено ${done}, найдено ${found}, ${((Date.now() - started) / 1000).toFixed(0)} с`);
process.exit(0);
