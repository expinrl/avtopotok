import { describe, expect, it } from 'vitest';
import { parseSubscription, parseSubscriptionStats, serverKey, uriToConfig } from '../server/parsers/vpn-configs';
import { ProxyPool, parseProxyList } from '../server/parsers/net';

const VLESS_REALITY =
  'vless://8f5b7a2e-6a1f-4d4c-9a1c-3d2b1c0a9e11@177.3.213.177:8444?security=reality&sni=yastatic.net&fp=chrome&pbk=0oTkcqwLTUNLnSOP-VUWErmy6usAIg-biBE6ioZO-Vo&sid=8debcf36f1cc69ff&type=tcp&headerType=none&flow=xtls-rprx-vision#%F0%9F%87%B7%F0%9F%87%BA%20RU';

describe('parseSubscription', () => {
  it('разбирает vless:// и собирает outbound Xray с Reality', () => {
    const config = uriToConfig(VLESS_REALITY, 23_456);
    expect(config).not.toBeNull();
    expect(config!.name).toBe('yastatic.net 177.3.213.177:8444');
    expect(config!.port).toBe(23_456);
    const outbound = (config!.config.outbounds as Record<string, unknown>[])[0];
    expect(outbound.protocol).toBe('vless');
    const users = (outbound.settings as { vnext: { users: Record<string, unknown>[] }[] }).vnext[0].users;
    expect(users[0]).toMatchObject({ id: '8f5b7a2e-6a1f-4d4c-9a1c-3d2b1c0a9e11', flow: 'xtls-rprx-vision' });
    const stream = outbound.streamSettings as Record<string, Record<string, unknown>>;
    expect(stream.security).toBe('reality');
    expect(stream.realitySettings).toMatchObject({
      serverName: 'yastatic.net',
      publicKey: '0oTkcqwLTUNLnSOP-VUWErmy6usAIg-biBE6ioZO-Vo',
      shortId: '8debcf36f1cc69ff',
    });
    const inbound = (config!.config.inbounds as Record<string, unknown>[])[0];
    expect(inbound).toMatchObject({ port: 23_456, listen: '127.0.0.1', protocol: 'http' });
  });

  it('поддерживает ws, grpc и xhttp-транспорты', () => {
    const ws = uriToConfig('vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443?type=ws&security=tls&sni=example.org&path=%2Fws#ws', 20_001);
    expect((ws!.config.outbounds as Record<string, unknown>[])[0].streamSettings).toMatchObject({
      network: 'ws',
      wsSettings: { path: '/ws' },
    });
    const grpc = uriToConfig('vless://11111111-2222-3333-4444-555555555555@2.3.4.5:443?type=grpc&security=reality&sni=vk.com&pbk=abc&sid=01&serviceName=grpcsvc#g', 20_002);
    expect((grpc!.config.outbounds as Record<string, unknown>[])[0].streamSettings).toMatchObject({
      network: 'grpc',
      grpcSettings: { serviceName: 'grpcsvc' },
    });
    const xhttp = uriToConfig('vless://11111111-2222-3333-4444-555555555555@3.4.5.6:443?type=xhttp&security=reality&sni=yandex.ru&pbk=abc&sid=02&path=%2Fx#x', 20_003);
    expect((xhttp!.config.outbounds as Record<string, unknown>[])[0].streamSettings).toMatchObject({
      network: 'xhttp',
      xhttpSettings: { path: '/x' },
    });
  });

  it('пропускает комментарии, дубликаты и неизвестные протоколы', () => {
    const text = [
      '# profile-title: WHITE LISTS',
      '# profile-update-interval: 1',
      VLESS_REALITY,
      VLESS_REALITY,
      'hy2://something',
      '',
    ].join('\n');
    const configs = parseSubscription(text);
    expect(configs).toHaveLength(1);
    expect(configs[0].port).toBeGreaterThanOrEqual(20_000);
    expect(configs[0].port).toBeLessThan(40_000);
  });

  it('каждому адресу даёт свой стабильный порт', () => {
    const first = parseSubscription(VLESS_REALITY)[0].port;
    // Второй вызов в том же процессе — новый порт: старый уже занят другим конфигом.
    const second = parseSubscription(VLESS_REALITY)[0].port;
    expect(second).not.toBe(first);
    const other = parseSubscription(VLESS_REALITY.replace('177.3.213.177', '177.3.213.178'))[0].port;
    expect(other).not.toBe(first);
  });

  it('разбирает trojan и shadowsocks', () => {
    const trojan = uriToConfig('trojan://secret@5.6.7.8:443?sni=t.example&type=tcp#tr', 20_010);
    expect((trojan!.config.outbounds as Record<string, unknown>[])[0]).toMatchObject({
      protocol: 'trojan',
      settings: { servers: [{ address: '5.6.7.8', port: 443, password: 'secret' }] },
    });
    const ss = uriToConfig(`ss://${Buffer.from('aes-256-gcm:pw').toString('base64')}@9.9.9.9:8388#ss`, 20_011);
    expect((ss!.config.outbounds as Record<string, unknown>[])[0]).toMatchObject({
      protocol: 'shadowsocks',
      settings: { servers: [{ address: '9.9.9.9', port: 8388, method: 'aes-256-gcm', password: 'pw' }] },
    });
  });

  it('не падает на битых строках', () => {
    expect(uriToConfig('vless://broken', 20_020)).toBeNull();
    expect(uriToConfig('ss://not-base64', 20_021)).toBeNull();
    expect(parseSubscription('vless://broken\nvmess://broken')).toEqual([]);
  });
});

describe('ProxyPool.setUrls', () => {
  it('подменяет набор адресов, сохраняя состояние известных', async () => {
    const pool = new ProxyPool(['http://1.1.1.1:1', 'http://2.2.2.2:2'], async () => true);
    await pool.refresh();
    pool.report('http://1.1.1.1:1', false);
    expect(pool.snapshot()).toEqual([
      {
        url: 'http://1.1.1.1:1',
        // Отказ площадки не делает выход мёртвым: туннель жив, адрес под капчей/IP-блоком.
        // Раньше здесь было ok: false — и панель писала «доступно 0 из 2» при живых туннелях.
        ok: true,
        failures: 1,
        checkedAt: expect.any(Number),
        tunnel: true,
        site: false,
      },
      {
        url: 'http://2.2.2.2:2',
        ok: true,
        failures: 0,
        checkedAt: expect.any(Number),
        tunnel: true,
        // Площадку ещё не спрашивали: туннель есть, «работает для сбора» — пока не подтверждено.
        site: false,
      },
    ]);

    pool.setUrls(['http://1.1.1.1:1', 'http://127.0.0.1:20123']);
    expect(pool.size).toBe(2);
    // Живой по туннелю адрес считается доступным, даже если площадка ему только что отказала.
    expect(pool.healthy).toBe(1);
    // Отвергнутый площадкой выход всё равно пробуем: отказ часто временный, а «прокси нет» —
    // это тупик, из которого сбор не выходит до следующего цикла проверки.
    expect(pool.pick('www.avito.ru')).toBe('http://1.1.1.1:1');
    // Непроверенный адрес — тоже кандидат: пул только что пересобрали.
    expect(pool.pick('www.avito.ru', new Set(['http://1.1.1.1:1']))).toBe('http://127.0.0.1:20123');

    await pool.refresh();
    expect(pool.healthy).toBe(2);
    expect(parseProxyList('127.0.0.1:20123')).toEqual(['http://127.0.0.1:20123']);
  });
});


describe('parseSubscriptionStats', () => {
  it('показывает, сколько строк в подписке и что отброшено', () => {
    const text = [
      '# комментарий провайдера',
      VLESS_REALITY,
      VLESS_REALITY,
      'vmess://bm90LWJhc2U2NA==',
      'https://example.org/не-конфиг',
      '',
    ].join('\n');
    const stats = parseSubscriptionStats(text);
    // 4 непустые строки: vless, vless-дубль, битый vmess, посторонняя строка
    expect(stats.lines).toBe(4);
    expect(stats.candidates).toBe(3);
    expect(stats.parsed).toBe(1);
    expect(stats.configs).toHaveLength(1);
    expect(stats.skipped['дубликат']).toBe(1);
    expect(stats.skipped['не разобрался vmess']).toBe(1);
    expect(stats.skipped['не конфиг (служебная строка)']).toBe(1);
    expect(stats.samples[0]).toMatch(/^не разобрался vmess/);
  });

  it('не разбирает vmess из base64 с мусором в конце', () => {
    const json = JSON.stringify({ v: '2', ps: 'RU', add: '1.2.3.4', port: '443', id: 'uuid', aid: 0, net: 'ws', tls: 'tls' });
    // Публичные подписки иногда приклеивают к base64 лишние байты.
    const noisy = Buffer.concat([Buffer.from(json, 'utf8'), Buffer.from([7, 255, 200])]).toString('base64');
    const config = uriToConfig(`vmess://${noisy}`, 20_030);
    expect(config).not.toBeNull();
    expect(config!.name).toBe('vmess 1.2.3.4:443');
  });

  it('понимает vless со слешем после порта', () => {
    const uri = 'vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443/?type=tcp&security=reality&sni=vk.com&pbk=abc&sid=01#x';
    const config = uriToConfig(uri, 20_031);
    expect(config).not.toBeNull();
    expect(serverKey(config!.config)).toBe('1.2.3.4:443');
  });

  it('проверяет каждый сервер один раз, даже если он повторяется под разными именами', () => {
    const base = 'vless://11111111-2222-3333-4444-555555555555@5.5.5.5:443?security=tls&type=ws&sni=a.com#';
    const text = [`${base}A`, `${base}B`, `${base}C`, `${base}D`.replace('5.5.5.5', '6.6.6.6')].join('\n');
    const stats = parseSubscriptionStats(text);
    expect(stats.parsed).toBe(2);
    expect(stats.configs).toHaveLength(2);
    expect(stats.skipped['тот же сервер, другой конфиг']).toBe(2);
    // Порты в одном процессе не повторяются.
    expect(new Set(stats.configs.map((c) => c.port)).size).toBe(2);
  });

  it('совместим с parseSubscription', () => {
    const text = [VLESS_REALITY, 'vless://broken'].join('\n');
    expect(parseSubscriptionStats(text).configs.map((c) => c.uri)).toEqual(parseSubscription(text).map((c) => c.uri));
  });
});
