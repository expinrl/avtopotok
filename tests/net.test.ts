import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ProxyPool, checkProxy, isProxyFailure, parseProxyList, probeTunnel } from '../server/parsers/net';

describe('parseProxyList', () => {
  it('понимает разные форматы и убирает дубликаты', () => {
    expect(
      parseProxyList('1.2.3.4:8080, http://5.6.7.8:3128;https://user:pass@9.9.9.9:443\n1.2.3.4:8080'),
    ).toEqual(['http://1.2.3.4:8080', 'http://5.6.7.8:3128', 'https://user:pass@9.9.9.9']);
  });

  it('пропускает некорректные записи', () => {
    expect(parseProxyList('example.com, 1.2.3.4, ftp://1.2.3.4:21, , 1.2.3.4:0')).toEqual([]);
    expect(parseProxyList(null)).toEqual([]);
  });
});

describe('ProxyPool', () => {
  const alive = async () => true;

  it('закрепляет прокси за хостом и пропускает неисправные', async () => {
    const pool = new ProxyPool(['http://a:1', 'http://b:2', 'http://c:3'], alive);
    await pool.refresh();
    expect(pool.healthy).toBe(3);

    const first = pool.pick('auto.drom.ru')!;
    expect(pool.pick('auto.drom.ru')).toBe(first); // тот же хост — тот же прокси
    pool.report(first, false);
    // Отказ площадки не делает выход недоступным: туннель жив, адрес пробуется снова.
    // Раньше здесь было 2, и панель показывала «доступно 0 из 2» при живых туннелях.
    expect(pool.healthy).toBe(3);

    const second = pool.pick('auto.drom.ru')!;
    expect(second).not.toBe(first);
    // Другой хост получает следующий исправный прокси по кругу.
    expect(pool.pick('auto.ru')).not.toBe(first);
  });

  it('не выдаёт прокси, уже испробованные в этом запросе', async () => {
    const pool = new ProxyPool(['http://a:1', 'http://b:2'], alive);
    await pool.refresh();
    const first = pool.pick('h')!;
    const second = pool.pick('h', new Set([first]))!;
    expect(second).not.toBe(first);
    expect(pool.pick('h', new Set<string>([first, second]))).toBeNull();
  });

  it('возвращает null, когда исправных прокси нет', async () => {
    const pool = new ProxyPool(['http://a:1'], async () => false);
    await pool.refresh();
    expect(pool.size).toBe(1);
    expect(pool.healthy).toBe(0);
    expect(pool.pick('h')).toBeNull();
  });

  it('снова включает прокси после успешной проверки', async () => {
    let up = false;
    const pool = new ProxyPool(['http://a:1'], async () => up);
    await pool.refresh();
    expect(pool.pick('h')).toBeNull();
    up = true;
    expect(await pool.refresh()).toBe(1);
    expect(pool.pick('h')).toBe('http://a:1');
    expect(pool.snapshot()[0]).toMatchObject({ ok: true, failures: 0 });
  });

  it('пустой пул ничего не выдаёт', () => {
    expect(new ProxyPool([]).pick('h')).toBeNull();
  });
});

describe('isProxyFailure', () => {
  it('считает ошибкой прокси сетевые сбои и таймаут', () => {
    const refused = new TypeError('fetch failed');
    refused.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(isProxyFailure(refused)).toBe(true);

    const connectTimeout = new Error('fetch failed');
    connectTimeout.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' };
    expect(isProxyFailure(connectTimeout)).toBe(true);

    expect(isProxyFailure(new Error('Proxy response (502) !== 200 when HTTP Tunneling'))).toBe(true);

    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    expect(isProxyFailure(timeout)).toBe(true);
  });

  it('не считает ошибкой прокси отмену пользователем и прочие ошибки', () => {
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    expect(isProxyFailure(abort)).toBe(false);
    expect(isProxyFailure(new Error('HTTP 500'))).toBe(false);
    expect(isProxyFailure(null)).toBe(false);
  });
});


describe('разные площадки — разные выходы', () => {
  const alive = async () => true;

  it('три площадки получают три разных прокси из пула', async () => {
    const pool = new ProxyPool(['http://a:1', 'http://b:2', 'http://c:3'], alive);
    await pool.refresh();
    const drom = pool.pick('auto.drom.ru')!;
    const avito = pool.pick('www.avito.ru')!;
    const autoru = pool.pick('auto.ru')!;
    // Пул закрепляет адрес за хостом: лимиты площадок не складываются на один IP.
    expect(new Set([drom, avito, autoru]).size).toBe(3);
  });

  it('после отказа адреса хост переезжает на другой выход', async () => {
    const pool = new ProxyPool(['http://a:1', 'http://b:2'], alive);
    await pool.refresh();
    const first = pool.pick('www.avito.ru')!;
    pool.report(first, false);
    const second = pool.pick('www.avito.ru')!;
    expect(second).not.toBe(first);
  });
});

describe('probeTunnel', () => {
  const servers: Server[] = [];

  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  /** Локальный «Xray»: на CONNECT отвечает тем кодом, который задан. */
  async function tunnelServer(code: number): Promise<number> {
    const server = createServer();
    server.on('connect', (_req, socket) => socket.end(`HTTP/1.1 ${code} ${code === 200 ? 'Connection Established' : 'Forbidden'}\r\n\r\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  it('считает рабочим выход, который открывает туннель до Авито', async () => {
    const port = await tunnelServer(200);
    const result = await probeTunnel(`http://127.0.0.1:${port}`);
    expect(result).toMatchObject({ ok: true, note: 'туннель есть' });
  });

  it('отклоняет выход, который отвечает отказом', async () => {
    const port = await tunnelServer(403);
    const result = await probeTunnel(`http://127.0.0.1:${port}`);
    expect(result).toMatchObject({ ok: false, note: 'прокси ответил HTTP 403' });
  });

  it('не висит на закрытом порту', async () => {
    const result = await probeTunnel('http://127.0.0.1:1', 'www.avito.ru:443', 1_000);
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(2_000);
  });
});

describe('проверка пула и VPN-выходов', () => {
  it('судят одинаково: пул и VPN-цикл проверяют сквозь туннель — до ответа Авито', async () => {
    // Раньше пул проверял запросом на example.com, а VPN-цикл — самим фактом CONNECT.
    // Теперь оба идут дальше: TLS и ответ площадки внутри туннеля.
    const proxy = await fakeAvitoProxy();
    const pool = new ProxyPool([proxy.url]);
    await pool.refresh();
    expect(pool.healthy).toBe(1);
    expect(pool.note(proxy.url)).toContain('Авито отвечает');
    proxy.close();
  });

  it('выход, который отдаёт «туннель есть» и молчит дальше, считается нерабочим', async () => {
    // Ровно случай из журнала: Xray принял CONNECT и всё, дальше тишина.
    // Раньше такой выход числился рабочим, и сбор Авито падал уже в браузере.
    const server = createServer();
    server.on('connect', (_req, socket) => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      // Дальше не отвечаем: TLS-рукопожатие не состоится.
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const result = await probeTunnel(url, 'www.avito.ru:443', 3_000, { tls: true, host: 'www.avito.ru' });
    expect(result.ok).toBe(false);
    expect(result.note).toContain('TLS');
    expect(await checkProxy(url, 3_000)).toBe(false);
    server.close();
  });

  it('без сквозной проверки видно ровно «туннель есть» — так и появлялась путаница', async () => {
    const server = createServer();
    server.on('connect', (_req, socket) => socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const shallow = await probeTunnel(url, 'www.avito.ru:443', 2_000);
    expect(shallow.ok).toBe(true);
    expect(shallow.note).toBe('туннель есть');
    server.close();
  });
});

describe('отказ площадки не убивает живой выход', () => {
  it('после отказа Авито пул продолжает выдавать выходы и не говорит «прокси нет»', async () => {
    // Ровно ситуация из лога: туннель встаёт у всех шести, Авито отвечает капчей/IP-блоком —
    // раньше такой выход помечался мёртвым, пул пустел, и сбор падал с «нет доступных прокси».
    const pool = new ProxyPool(['http://a:1', 'http://b:2'], async () => true);
    await pool.refresh();
    expect(pool.healthy).toBe(2);

    for (const url of ['http://a:1', 'http://b:2']) pool.report(url, false, 'site');
    // Живые выходы остаются доступными: площадка отказала, но туннель встаёт.
    // Именно из-за прежнего «здесь 0, а туннель жив у всех» панель и противоречила себе.
    expect(pool.healthy).toBe(2);
    expect(pool.snapshot().every((entry) => entry.tunnel)).toBe(true); // туннель жив
    expect(pool.snapshot().every((entry) => !entry.site)).toBe(true); // но площадка отказала

    // Повтор запроса всё равно уходит через выход, а не в тупик «прокси нет».
    expect(pool.pick('www.avito.ru')).not.toBeNull();
    expect(pool.pick('www.avito.ru', new Set(['http://a:1']))).toBe('http://b:2');
  });

  it('мёртвый туннель исключается совсем', async () => {
    const pool = new ProxyPool(['http://a:1'], async () => false);
    await pool.refresh();
    expect(pool.pick('www.avito.ru')).toBeNull();
  });
});

/**
 * Локальный «российский выход»: прокси, который на CONNECT до Авито открывает туннель и
 * внутри него отвечает TLS-сертификатом и HTTP-ответом. Так проверяется сквозная проверка.
 */
async function fakeAvitoProxy(): Promise<{ url: string; close: () => void }> {
  const { generateKeyPairSync, randomBytes } = await import('node:crypto');
  const tls = await import('node:tls');
  const { readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const dir = `/tmp/fake-avito-${process.pid}`;
  const key = `${dir}-key.pem`;
  const cert = `${dir}-cert.pem`;
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-keyout', key, '-out', cert, '-subj', '/CN=www.avito.ru',
    ], { stdio: 'ignore' });
  } catch {
    // Без openssl тест не имеет смысла — пропускаем через тривиальный сертификат.
    void generateKeyPairSync; void randomBytes;
    throw new Error('для теста нужен openssl');
  }
  const server = createServer();
  server.on('connect', (_req, socket) => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const secure = new tls.TLSSocket(socket, {
      isServer: true,
      key: readFileSync(key),
      cert: readFileSync(cert),
    });
    secure.on('data', () => secure.write('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
    secure.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url,
    close: () => {
      server.close();
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
    },
  };
}
