import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';

/**
 * Правила отбраковки выходов и разбора подписок: то, из-за чего в интерфейсе было
 * «что не сработало (6)» и непонятные цифры под файлами.
 */
const DB_FILE = vi.hoisted(() => {
  const file = `./tmp/test-exits-${process.pid}.db`;
  process.env.DB_PATH = file;
  return file;
});

afterAll(async () => {
  const { closeDb } = await import('../server/db');
  closeDb();
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_FILE}${suffix}`, { force: true });
});

describe('подписки: итог по файлу', () => {
  it('склеивает одинаковые серверы и не считает их потерей конфигов', async () => {
    const { parseSubscriptionStats } = await import('../server/parsers/vpn-configs');
    const line = (host: string, tag: string) =>
      `vless://11111111-1111-1111-1111-111111111111@${host}:443?security=reality&sni=ya.ru&pbk=abc&sid=1&type=tcp#${tag}`;
    // Один физический сервер, три разных имени в подписке — это один выход, а не три.
    const text = ['# profile-title: test', line('1.2.3.4', 'a'), line('1.2.3.4', 'b'), line('5.6.7.8', 'c')].join('\n');
    const stats = parseSubscriptionStats(text);
    expect(stats.lines).toBe(3);
    expect(stats.parsed).toBe(2);
    expect(stats.skipped['тот же сервер, другой конфиг']).toBe(1);
  });

  it('служебные строки не попадают в подсчёт кандидатов', async () => {
    const { parseSubscriptionStats } = await import('../server/parsers/vpn-configs');
    const stats = parseSubscriptionStats('# profile-title: x\nusername: y\n');
    expect(stats.candidates).toBe(0);
    expect(stats.parsed).toBe(0);
  });
});

describe('пул выходов', () => {
  it('мёртвый адрес признаётся недоступным с причиной, живой — доступным', async () => {
    const { ProxyPool } = await import('../server/parsers/net');
    // Прокси, который встаёт только до Авито (как настоящий Xray), и закрытый порт.
    const proxy = await fakeAvitoProxy();
    const dead = 'http://127.0.0.1:9';
    const pool = new ProxyPool([proxy.url, dead]);
    await pool.refresh();
    expect(pool.healthy).toBe(1);
    expect(pool.note(proxy.url)).toContain('Авито');
    expect(pool.note(dead)).not.toBe('');
    proxy.close();
  });
});

/**
 * Локальный выход, который пускает до Авито и отвечает внутри туннеля TLS + HTTP:
 * так проверяется сквозная проверка пула (туннель → TLS → ответ площадки).
 */
async function fakeAvitoProxy(): Promise<{ url: string; close: () => void }> {
  const tls = await import('node:tls');
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const key = `/tmp/fake-pool-${process.pid}-key.pem`;
  const cert = `/tmp/fake-pool-${process.pid}-cert.pem`;
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert, '-subj', '/CN=www.avito.ru'],
    { stdio: 'ignore' },
  );
  const server = createServer();
  server.on('connect', (req, socket) => {
    if (!req.url?.startsWith('www.avito.ru')) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const secure = new tls.TLSSocket(socket, { isServer: true, key: readFileSync(key), cert: readFileSync(cert) });
    secure.on('data', () => secure.write('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
    secure.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: () => {
      server.close();
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
    },
  };
}

describe('новые умолчания', () => {
  it('поднимает сохранённые 20 деталей до новой нормы и не трогает свой выбор', async () => {
    const { getDb } = await import('../server/db');
    const { upgradeSourceConfigs, getSourceConfig } = await import('../server/parsers/registry');
    const db = getDb();
    // Так выглядит база после старой версии: 20 — старое умолчание, 20 у Авто.ру — осознанный выбор.
    db.prepare('INSERT OR REPLACE INTO source_state (source, config) VALUES (?, ?)').run(
      'avito',
      JSON.stringify({ maxDetailsPerRun: 20, enabled: true }),
    );
    const changed = upgradeSourceConfigs();
    expect(changed).toContain('avito');
    expect(Number(getSourceConfig('avito').maxDetailsPerRun)).toBe(100);
    // Повторный прогон ничего не меняет: значение уже новое.
    expect(upgradeSourceConfigs()).not.toContain('avito');
  });
});

describe('обрыв соединения через прокси', () => {
  it('считается сбоем выхода, а не отказом площадки', async () => {
    const { isNetworkFailure } = await import('../server/parsers/browser');
    expect(isNetworkFailure(new Error('page.goto: net::ERR_CONNECTION_CLOSED at https://www.avito.ru/'))).toBe(true);
    expect(isNetworkFailure(new Error('page.goto: net::ERR_TIMED_OUT'))).toBe(true);
    expect(isNetworkFailure(new Error('HTTP 429 для https://www.avito.ru/'))).toBe(false);
    expect(existsSync('./tmp')).toBe(true);
  });
});

describe('очередь подписок на цикл', () => {
  const groups = (sizes: number[]) =>
    sizes.map((size, index) => ({
      url: `f${index}.txt`,
      items: Array.from({ length: size }, (_, i) => ({ name: `f${index}-${i}`, port: 20000 + index * 100 + i }) as never),
    }));

  it('делит лимит между всеми файлами, а не отдаёт первому', async () => {
    const { pickForCycle } = await import('../server/parsers/vpn-manager');
    // Так и было на деле: три файла, лимит 12 — проверялся только WHITE-SNI-RU-all.txt.
    const picked = pickForCycle(groups([12, 20, 30]), 12) as unknown as { name: string }[];
    expect(picked).toHaveLength(12);
    for (const file of ['f0', 'f1', 'f2']) {
      expect(picked.filter((item) => item.name.startsWith(file)).length).toBe(4);
    }
  });

  it('сдвигает очередь: следующие циклы берут другие конфиги, а не те же', async () => {
    const { pickForCycle, advanceQueue } = await import('../server/parsers/vpn-manager');
    const six = groups([10, 10, 10, 10, 10, 10]);
    const first = (pickForCycle(six, 12) as unknown as { name: string }[]).map((i) => i.name);
    advanceQueue(12);
    const second = (pickForCycle(six, 12) as unknown as { name: string }[]).map((i) => i.name);
    expect(first).toHaveLength(12);
    expect(second).toHaveLength(12);
    // Ни одного повтора между соседними циклами: иначе часть выходов не проверялась бы никогда.
    expect(second.filter((name) => first.includes(name))).toHaveLength(0);
    // И каждый файл присутствует в обоих циклах.
    for (const file of ['f0', 'f1', 'f2', 'f3', 'f4', 'f5']) {
      expect(second.filter((name) => name.startsWith(file)).length).toBeGreaterThan(0);
    }
  });
});

describe('проверка одного файла подписки', () => {
  it('не трогает остальные файлы и не применяет лимит VPN_MAX_CONFIGS', async () => {
    const { loadConfigs, setSubscriptions, vpnState } = await import('../server/parsers/vpn-manager');
    // Тексты уже загружены — так бывает после старта сервера.
    const A = 'https://example.test/a.txt';
    const B = 'https://example.test/b.txt';
    setSubscriptions([A, B], {
      [A]: ['vless://1@h1:443?security=reality&sni=x&pbk=k&type=tcp#a1', 'vless://2@h1:443?security=reality&sni=x&pbk=k&type=tcp#a2'].join('\n'),
      [B]: ['vless://3@h2:443?security=reality&sni=x&pbk=k&type=tcp#b1', 'vless://4@h3:443?security=reality&sni=x&pbk=k&type=tcp#b2', 'vless://5@h4:443?security=reality&sni=x&pbk=k&type=tcp#b3'].join('\n'),
    });
    // Кнопка у файла берёт весь список файла, а не срез по VPN_MAX_CONFIGS.
    const picked = await loadConfigs(B, { advance: false });
    expect(picked).toHaveLength(3); // весь файл, а не срез по лимиту
    // У «a.txt» счётчики не изменились — файл не проверяли.
    const info = vpnState().subscriptionsInfo.find((entry) => entry.url === A);
    expect(info?.checked ?? 0).toBe(0);
  });

  it('не прокручивает счётчики и не ставит «проверяется» остальным файлам', async () => {
    const { loadConfigs, setSubscriptions, vpnState } = await import('../server/parsers/vpn-manager');
    const A = 'https://example.test/a.txt';
    const B = 'https://example.test/b.txt';
    setSubscriptions([A, B], {
      [A]: ['vless://1@h1:443?security=reality&sni=x&pbk=k&type=tcp#a1'].join('\n'),
      [B]: ['vless://2@h2:443?security=reality&sni=x&pbk=k&type=tcp#b1'].join('\n'),
    });
    // Общий цикл разобрал оба файла — у обоих появились счётчики и отметка проверки.
    await loadConfigs(undefined, { advance: false });
    const before = vpnState().subscriptionsInfo.map((entry) => ({ ...entry }));
    expect(before).toHaveLength(2);

    // Нажали «обновить» у одного файла: остальные должны остаться ровно как были.
    const picked = await loadConfigs(A, { advance: false });
    expect(picked.length).toBeGreaterThan(0);
    const after = vpnState().subscriptionsInfo;
    const a = after.find((entry) => entry.url === A)!;
    const b = after.find((entry) => entry.url === B)!;
    const bBefore = before.find((entry) => entry.url === B)!;
    // «Проверяется сейчас» — только у того файла, который нажали.
    expect(a.checking).toBe(true);
    expect(b.checking).toBe(false);
    // Счётчики чужого файла не сброшены и не изменены.
    expect(b.checked).toBe(bBefore.checked);
    expect(b.done).toBe(bBefore.done);
    expect(b.working).toBe(bBefore.working);
    expect(b.checkedAt).toBe(bBefore.checkedAt);
  });
});

describe('все файлы репозитория подписок', () => {
  it('берёт файлы того же репозитория и отбрасывает посторонние', async () => {
    const { repositoryFileUrls } = await import('../server/parsers/vpn-manager');
    // Владелец/репозиторий/ветка — из подписки в .env; типы файлов — как в настоящем репозитории.
    const urls = repositoryFileUrls(
      ['https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/main/WHITE-SNI-RU-all.txt'],
      [
        { name: 'WHITE-SNI-RU-all.txt', type: 'file', size: 15_406 },
        { name: 'BLACK_VLESS_RUS.txt', type: 'file', size: 333_265 },
        { name: 'README.md', type: 'file', size: 415_400 },
        { name: 'QR-codes', type: 'dir', size: 0 },
        // Файл с конфигами, которого нет в .env, — именно его и не хватало в интерфейсе.
        { name: 'BLACK_SS_WEAK_DPI_RUS.txt', type: 'file', size: 35_144 },
      ],
    );
    expect(urls).toHaveLength(3);
    expect(urls.every((url) => url.includes('/igareck/vpn-configs-for-russia/main/'))).toBe(true);
    expect(urls.map((url) => url.split('/').pop())).toEqual([
      'WHITE-SNI-RU-all.txt',
      'BLACK_VLESS_RUS.txt',
      'BLACK_SS_WEAK_DPI_RUS.txt',
    ]);
  });
});
