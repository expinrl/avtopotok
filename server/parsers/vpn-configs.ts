// Подписки igareck/vpn-configs-for-russia → конфиги Xray (VLESS/Reality, VMess, Trojan, Shadowsocks).
// Используется менеджером прокси (server/parsers/proxy-manager.ts): скачал, сгенерировал, проверил, поднял.
import { createHash } from 'node:crypto';

export interface VpnConfig {
  /** Короткое имя для логов: «🇷🇺 ads.x5.ru 138.124.125.193:10444». */
  name: string;
  /** Содержимое config.json для `xray run -c`. */
  config: Record<string, unknown>;
  /** Локальный HTTP-прокси, который поднимает Xray: 127.0.0.1:<порт>. */
  port: number;
  /** Через какой SNI маскируется соединение (для логов и отладки). */
  sni: string;
  /** Исходная строка подписки — по ней считаем стабильный id. */
  uri: string;
}

interface VlessParts {
  id: string;
  host: string;
  port: number;
  params: Record<string, string>;
  tag: string;
}

function parseUri(uri: string): { scheme: string; body: string; params: Record<string, string>; tag: string } | null {
  const scheme = uri.slice(0, uri.indexOf('://'));
  if (!['vless', 'vmess', 'trojan', 'ss'].includes(scheme)) return null;
  if (scheme === 'vmess') return null; // VMess разбирается отдельно ниже
  const rest = uri.slice(scheme.length + 3);
  const hashIndex = rest.indexOf('#');
  const tag = hashIndex >= 0 ? decodeURIComponent(rest.slice(hashIndex + 1)) : '';
  const withoutTag = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
  const qIndex = withoutTag.indexOf('?');
  const params: Record<string, string> = {};
  if (qIndex >= 0) {
    for (const pair of withoutTag.slice(qIndex + 1).split('&')) {
      const [key, value] = pair.split('=');
      if (key) params[decodeURIComponent(key)] = decodeURIComponent(value ?? '');
    }
  }
  return { scheme, body: qIndex >= 0 ? withoutTag.slice(0, qIndex) : withoutTag, params, tag };
}

function parseVless(uri: string): VlessParts | null {
  const parsed = parseUri(uri);
  if (!parsed || parsed.scheme !== 'vless') return null;
  const at = parsed.body.lastIndexOf('@');
  if (at < 0) return null;
  const id = parsed.body.slice(0, at);
  // В части подписок после порта стоит слеш (`host:443/?type=…`) — это не часть адреса.
  const hostPort = parsed.body.slice(at + 1).replace(/\/+$/, '');
  const colon = hostPort.lastIndexOf(':');
  if (colon < 0) return null;
  const host = hostPort.slice(0, colon).replace(/^\[|\]$/g, '');
  const port = Number(hostPort.slice(colon + 1));
  if (!host || !Number.isFinite(port)) return null;
  return { id, host, port, params: parsed.params, tag: parsed.tag };
}

function vlessStream(params: Record<string, string>): Record<string, unknown> {
  const network = params.type || 'tcp';
  const stream: Record<string, unknown> = { network };
  const security = params.security || 'none';
  if (security === 'reality') {
    stream.security = 'reality';
    stream.realitySettings = {
      serverName: params.sni || '',
      fingerprint: params.fp || 'chrome',
      publicKey: params.pbk || '',
      shortId: params.sid || '',
      spiderX: '/',
    };
  } else if (security === 'tls') {
    stream.security = 'tls';
    stream.tlsSettings = {
      serverName: params.sni || params.host || undefined,
      fingerprint: params.fp || 'chrome',
      allowInsecure: false,
    };
  }
  if (network === 'tcp') {
    if (params.headerType === 'http') {
      stream.tcpSettings = { header: { type: 'http', request: { path: [params.path || '/'] } } };
    }
  } else if (network === 'ws') {
    stream.wsSettings = { path: params.path || '/', headers: params.host ? { Host: params.host } : {} };
  } else if (network === 'grpc') {
    stream.grpcSettings = { serviceName: params.serviceName || params.path || '', multiMode: params.mode === 'multi' };
  } else if (network === 'xhttp' || network === 'splithttp') {
    stream.network = 'xhttp';
    stream.xhttpSettings = { path: params.path || '/', host: params.host || params.sni || undefined, mode: params.mode || 'auto' };
  } else if (network === 'httpupgrade') {
    stream.httpupgradeSettings = { path: params.path || '/', host: params.host || params.sni || undefined };
  }
  if (params.flow) stream.flow = params.flow;
  return stream;
}

function parseVmess(uri: string): { host: string; port: number; body: Record<string, unknown>; tag: string } | null {
  try {
    const raw = uri.slice('vmess://'.length).split('#')[0];
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    // В публичных подписках к base64 иногда приклеены байты мусора: берём первый целый JSON.
    const json = /^\{[\s\S]*\}/.exec(decoded.trim())?.[0] ?? decoded;
    const data = JSON.parse(json) as Record<string, unknown>;
    const port = Number(data.port);
    const host = String(data.add ?? '');
    if (!host || !Number.isFinite(port)) return null;
    return { host, port, body: data, tag: String(data.ps ?? '') };
  } catch {
    return null;
  }
}

function parseTrojan(uri: string): VlessParts | null {
  const parsed = parseUri(uri);
  if (!parsed || parsed.scheme !== 'trojan') return null;
  const at = parsed.body.lastIndexOf('@');
  if (at < 0) return null;
  const id = parsed.body.slice(0, at);
  const hostPort = parsed.body.slice(at + 1).replace(/\/+$/, '');
  const colon = hostPort.lastIndexOf(':');
  if (colon < 0) return null;
  const host = hostPort.slice(0, colon).replace(/^\[|\]$/g, '');
  const port = Number(hostPort.slice(colon + 1));
  if (!host || !Number.isFinite(port)) return null;
  return { id, host, port, params: parsed.params, tag: parsed.tag };
}

function parseShadowsocks(uri: string): { method: string; password: string; host: string; port: number; tag: string } | null {
  try {
    const rest = uri.slice('ss://'.length);
    const hashIndex = rest.indexOf('#');
    const tag = hashIndex >= 0 ? decodeURIComponent(rest.slice(hashIndex + 1)) : '';
    const core = (hashIndex >= 0 ? rest.slice(0, hashIndex) : rest).split('?')[0];
    let method = '';
    let password = '';
    let hostPort = '';
    if (core.includes('@')) {
      const at = core.lastIndexOf('@');
      const credentials = Buffer.from(core.slice(0, at), 'base64').toString('utf8');
      [method, password] = credentials.split(':');
      hostPort = core.slice(at + 1);
    } else {
      const decoded = Buffer.from(core, 'base64').toString('utf8');
      const at = decoded.lastIndexOf('@');
      [method, password] = decoded.slice(0, at).split(':');
      hostPort = decoded.slice(at + 1);
    }
    const colon = hostPort.lastIndexOf(':');
    const host = hostPort.slice(0, colon).replace(/^\[|\]$/g, '');
    const port = Number(hostPort.slice(colon + 1));
    if (!host || !Number.isFinite(port) || !method) return null;
    return { method, password, host, port, tag };
  } catch {
    return null;
  }
}

function stablePort(seed: string): number {
  const digest = createHash('sha1').update(seed).digest();
  return 20_000 + (digest.readUInt16BE(0) % 20_000);
}

/** Занятые локальные порты: два конфига с одинаковым портом уронили бы один из процессов Xray. */
const usedPorts = new Set<number>();

/** Порт по строке подписки: тот же конфиг всегда получает тот же порт, разные — разные. */
function allocatePort(seed: string): number {
  for (let salt = 0; ; salt++) {
    const port = stablePort(salt === 0 ? seed : `${seed}#${salt}`);
    if (!usedPorts.has(port)) {
      usedPorts.add(port);
      return port;
    }
  }
}

function buildConfig(outbound: Record<string, unknown>, port: number): Record<string, unknown> {
  return {
    log: { loglevel: 'warning' },
    inbounds: [{ tag: 'http-in', port, listen: '127.0.0.1', protocol: 'http' }],
    outbounds: [outbound, { protocol: 'freedom', tag: 'direct' }],
  };
}

/** Разбирает строку подписки в конфиг Xray; null — если протокол/строка не поддерживается. */
export function uriToConfig(uri: string, port: number): VpnConfig | null {
  const trimmed = uri.trim();
  if (trimmed.startsWith('vless://')) {
    const parts = parseVless(trimmed);
    if (!parts) return null;
    const stream = vlessStream(parts.params);
    const outbound = {
      protocol: 'vless',
      tag: 'proxy',
      settings: {
        vnext: [
          {
            address: parts.host,
            port: parts.port,
            users: [{ id: parts.id, encryption: 'none', flow: parts.params.flow || undefined }],
          },
        ],
      },
      streamSettings: stream,
    };
    return {
      name: `${parts.params.sni || parts.host} ${parts.host}:${parts.port}`,
      config: buildConfig(outbound, port),
      port,
      sni: parts.params.sni || '',
      uri: trimmed,
    };
  }

  if (trimmed.startsWith('vmess://')) {
    const parts = parseVmess(trimmed);
    if (!parts) return null;
    const data = parts.body;
    const ws = String(data.net ?? 'tcp') === 'ws';
    const outbound = {
      protocol: 'vmess',
      tag: 'proxy',
      settings: {
        vnext: [
          {
            address: parts.host,
            port: parts.port,
            users: [
              {
                id: String(data.id ?? ''),
                alterId: Number(data.aid ?? 0),
                security: String(data.scy ?? 'auto'),
              },
            ],
          },
        ],
      },
      streamSettings: {
        network: ws ? 'ws' : 'tcp',
        security: String(data.tls ?? '') === 'tls' ? 'tls' : 'none',
        ...(ws
          ? { wsSettings: { path: String(data.path || '/'), headers: { Host: String(data.host || parts.host) } } }
          : {}),
      },
    };
    return {
      name: `vmess ${parts.host}:${parts.port}`,
      config: buildConfig(outbound, port),
      port,
      sni: String(data.host ?? ''),
      uri: trimmed,
    };
  }

  if (trimmed.startsWith('trojan://')) {
    const parts = parseTrojan(trimmed);
    if (!parts) return null;
    const outbound = {
      protocol: 'trojan',
      tag: 'proxy',
      settings: { servers: [{ address: parts.host, port: parts.port, password: parts.id }] },
      streamSettings: {
        network: parts.params.type || 'tcp',
        security: 'tls',
        tlsSettings: { serverName: parts.params.sni || parts.host, fingerprint: 'chrome' },
      },
    };
    return {
      name: `trojan ${parts.host}:${parts.port}`,
      config: buildConfig(outbound, port),
      port,
      sni: parts.params.sni || parts.host,
      uri: trimmed,
    };
  }

  if (trimmed.startsWith('ss://')) {
    const parts = parseShadowsocks(trimmed);
    if (!parts) return null;
    const outbound = {
      protocol: 'shadowsocks',
      tag: 'proxy',
      settings: {
        servers: [{ address: parts.host, port: parts.port, method: parts.method, password: parts.password }],
      },
    };
    return {
      name: `ss ${parts.host}:${parts.port}`,
      config: buildConfig(outbound, port),
      port,
      sni: '',
      uri: trimmed,
    };
  }

  return null;
}

/** Ключ сервера из готового конфига Xray: `host:port`. Нужен, чтобы не проверять один сервер дважды. */
export function serverKey(config: Record<string, unknown>): string | null {
  try {
    const outbound = (config.outbounds as Record<string, unknown>[] | undefined)?.[0];
    if (!outbound) return null;
    const settings = (outbound.settings ?? {}) as Record<string, unknown>;
    const vnext = (settings.vnext as { address?: string; port?: number }[] | undefined)?.[0];
    if (vnext?.address) return `${vnext.address}:${vnext.port ?? ''}`;
    const servers = (settings.servers as { address?: string; port?: number }[] | undefined)?.[0];
    if (servers?.address) return `${servers.address}:${servers.port ?? ''}`;
    return null;
  } catch {
    return null;
  }
}

/** Все поддерживаемые конфиги из подписки, каждому — свой локальный порт (стабильный по строке). */
export function parseSubscription(text: string): VpnConfig[] {
  return parseSubscriptionStats(text).configs;
}

export interface SubscriptionStats {
  /** Всего непустых строк в файле подписки. */
  lines: number;
  /** Сколько строк похожи на конфиг (vless/vmess/trojan/ss). */
  candidates: number;
  /** Сколько удалось превратить в конфиг Xray. */
  parsed: number;
  /** Сколько отброшено и почему — по схемам и причинам. */
  skipped: Record<string, number>;
  /** Первые отброшенные строки (обрезанные) — чтобы было видно, что именно не разобралось. */
  samples: string[];
  configs: VpnConfig[];
}

/**
 * Разбор подписки с диагностикой. Нужен, чтобы в интерфейсе было видно не только «конфигов: 6»,
 * но и сколько строк было в файле и на чём отвалились остальные (частые причины: битая base64
 * у vmess, неизвестная схема, нестандартный формат ss).
 */
export function parseSubscriptionStats(text: string): SubscriptionStats {
  const stats: SubscriptionStats = { lines: 0, candidates: 0, parsed: 0, skipped: {}, samples: [], configs: [] };
  const seen = new Set<string>();
  // Один и тот же сервер встречается в подписке десятки раз с разными именами: без этого
  // мы бы поднимали десятки процессов Xray на один и тот же адрес и проверяли его же.
  const seenServers = new Set<string>();
  const note = (reason: string, uri: string) => {
    stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
    if (stats.samples.length < 5) stats.samples.push(`${reason}: ${uri.slice(0, 60)}…`);
  };
  for (const line of text.split('\n')) {
    const uri = line.trim();
    if (!uri || uri.startsWith('#')) continue;
    stats.lines++;
    if (!/^(vless|vmess|trojan|ss):\/\//.test(uri)) {
      stats.skipped['не конфиг (служебная строка)'] = (stats.skipped['не конфиг (служебная строка)'] ?? 0) + 1;
      continue;
    }
    stats.candidates++;
    if (seen.has(uri)) {
      stats.skipped['дубликат'] = (stats.skipped['дубликат'] ?? 0) + 1;
      continue;
    }
    seen.add(uri);
    const port = allocatePort(uri);
    const config = uriToConfig(uri, port);
    if (!config) {
      usedPorts.delete(port);
      note(`не разобрался ${uri.slice(0, uri.indexOf('://'))}`, uri);
      continue;
    }
    const server = serverKey(config.config);
    if (server && seenServers.has(server)) {
      usedPorts.delete(config.port);
      stats.skipped['тот же сервер, другой конфиг'] = (stats.skipped['тот же сервер, другой конфиг'] ?? 0) + 1;
      continue;
    }
    if (server) seenServers.add(server);
    stats.parsed++;
    stats.configs.push(config);
  }
  return stats;
}
