import { config } from '../config';
import { siteFetch } from './net';

interface Rule {
  allow: boolean;
  pattern: string;
  length: number;
  regex: RegExp;
}

interface HostRules {
  rules: Rule[];
  crawlDelay: number | null;
  fetchedAt: number;
}

const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, HostRules>();

export class RobotsDisallowedError extends Error {
  constructor(public readonly url: string) {
    super(`URL запрещён правилами robots.txt: ${url}`);
    this.name = 'RobotsDisallowedError';
  }
}

function patternToRegex(pattern: string): RegExp {
  let p = pattern;
  let endAnchor = false;
  if (p.endsWith('$')) {
    endAnchor = true;
    p = p.slice(0, -1);
  }
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}${endAnchor ? '$' : ''}`);
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelay: number | null;
}

/** Разбирает robots.txt и выбирает правила для указанного User-Agent. */
export function parseRobots(text: string, userAgent: string): { rules: Rule[]; crawlDelay: number | null } {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }

    lastWasAgent = false;
    if (!current) continue;
    if (field === 'disallow' && value) {
      current.rules.push({ allow: false, pattern: value, length: value.length, regex: patternToRegex(value) });
    } else if (field === 'allow' && value) {
      current.rules.push({ allow: true, pattern: value, length: value.length, regex: patternToRegex(value) });
    } else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }

  const token = userAgent.split('/')[0].trim().toLowerCase();
  const specific = groups.filter((g) => g.agents.includes(token));
  const chosen = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes('*'));

  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.crawlDelay).filter((d): d is number => d != null);
  return { rules, crawlDelay: delays.length ? Math.max(...delays) : null };
}

/** Проверяет, разрешён ли путь правилами robots.txt. */
export function isPathAllowed(rules: Rule[], pathWithQuery: string): boolean {
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!rule.regex.test(pathWithQuery)) continue;
    if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

async function loadRules(origin: string): Promise<HostRules> {
  const cached = cache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) return cached;

  let rules: HostRules = { rules: [], crawlDelay: null, fetchedAt: Date.now() };
  try {
    const res = await siteFetch(`${origin}/robots.txt`, {
      headers: { 'User-Agent': config.userAgent },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const text = await res.text();
      const parsed = parseRobots(text, config.userAgent);
      rules = { ...parsed, fetchedAt: Date.now() };
    } else if (res.status === 401 || res.status === 403) {
      // По спецификации Google такой ответ означает полный запрет обхода.
      const denyAll: Rule = { allow: false, pattern: '/', length: 1, regex: patternToRegex('/') };
      rules = { rules: [denyAll], crawlDelay: null, fetchedAt: Date.now() };
    }
    // 404 и прочие ответы: ограничений нет.
  } catch {
    // Сеть недоступна — считаем, что ограничений нет (кэшируем ненадолго).
    rules = { rules: [], crawlDelay: null, fetchedAt: Date.now() - TTL_MS + 5 * 60 * 1000 };
  }
  cache.set(origin, rules);
  return rules;
}

export const robots = {
  enabled(): boolean {
    return config.respectRobots;
  },

  async isAllowed(url: string): Promise<boolean> {
    if (!config.respectRobots) return true;
    const u = new URL(url);
    const { rules } = await loadRules(u.origin);
    return isPathAllowed(rules, u.pathname + u.search);
  },

  async check(url: string): Promise<void> {
    if (!config.respectRobots) return;
    if (!(await this.isAllowed(url))) throw new RobotsDisallowedError(url);
  },

  /** Возвращает Crawl-delay (в мс) для хоста, если он задан. */
  async crawlDelay(origin: string): Promise<number> {
    if (!config.respectRobots) return 0;
    const { crawlDelay } = await loadRules(origin);
    return crawlDelay ? crawlDelay * 1000 : 0;
  },

  clearCache(): void {
    cache.clear();
  },
};
