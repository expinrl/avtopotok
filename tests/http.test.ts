import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NetworkError,
  SourceBlockedError,
  describePacing,
  fetchText,
  getRateLimitState,
  nextAllowedDelay,
  resetNetworkFailures,
  resetRateLimits,
  setRateLimitState,
} from '../server/parsers/http';

// Сеть подменяется: тесты проверяют только логику пауз и блокировок.
const net = vi.hoisted(() => ({ respond: (_url: string): Response => new Response('', { status: 200 }) }));
vi.mock('../server/parsers/net', () => ({
  httpFetch: (url: string) => Promise.resolve(net.respond(url)),
  siteFetch: (url: string) => Promise.resolve(net.respond(url)),
  siteTimeoutMs: () => 25_000,
  hasHttpProxy: () => false,
  pickProxy: () => null,
  reportProxy: () => undefined,
}));

const MIN = 60_000;

afterEach(() => {
  resetRateLimits();
  resetNetworkFailures();
  net.respond = () => new Response('', { status: 200 });
  vi.useRealTimers();
});

describe('nextAllowedDelay', () => {
  it('выдерживает паузу между запросами', () => {
    const state = { last: 1_000_000, window: [], cooldownUntil: 0 };
    expect(nextAllowedDelay(state, 1_000_000, 15_000, {})).toBe(15_000);
    expect(nextAllowedDelay(state, 1_005_000, 15_000, {})).toBe(10_000);
    expect(nextAllowedDelay(state, 1_020_000, 15_000, {})).toBe(0);
  });

  it('ограничивает число запросов за окно времени', () => {
    const now = 10 * MIN;
    const state = {
      last: now - 5_000,
      window: Array.from({ length: 40 }, (_, i) => now - 9 * MIN + i * 1_000),
      cooldownUntil: 0,
    };
    // Окно заполнено: ждём, пока из него выйдет самый старый запрос.
    expect(nextAllowedDelay(state, now, 10_000, { maxPerWindow: 40, windowMs: 10 * MIN })).toBe(1 * MIN);
    // После выхода старого запроса окно освобождается.
    expect(nextAllowedDelay(state, now + 1 * MIN + 1, 0, { maxPerWindow: 40, windowMs: 10 * MIN })).toBe(0);
  });

  it('выбрасывает из окна устаревшие запросы', () => {
    const now = 20 * MIN;
    const state = { last: 0, window: [1 * MIN, 5 * MIN, 15 * MIN], cooldownUntil: 0 };
    nextAllowedDelay(state, now, 0, { maxPerWindow: 2, windowMs: 10 * MIN });
    expect(state.window).toEqual([15 * MIN]);
  });

  it('учитывает паузу после блокировки', () => {
    const now = 5 * MIN;
    const state = { last: now - 30_000, window: [], cooldownUntil: now + 20 * MIN };
    expect(nextAllowedDelay(state, now, 10_000, { maxPerWindow: 40 })).toBe(20 * MIN);
    expect(nextAllowedDelay(state, now + 25 * MIN, 10_000, { maxPerWindow: 40 })).toBe(0);
  });

  it('не ограничивает окно, если лимит не задан', () => {
    const now = 10 * MIN;
    const state = { last: 0, window: Array.from({ length: 500 }, () => now), cooldownUntil: 0 };
    expect(nextAllowedDelay(state, now, 0, {})).toBe(0);
  });
});

describe('состояние ограничителя', () => {
  it('сохраняется и восстанавливается', () => {
    expect(getRateLimitState('state.test')).toEqual({
      spacingMs: 0,
      cooldownMs: 0,
      successes: 0,
      cooldownUntil: 0,
      last429At: 0,
    });
    setRateLimitState('state.test', { spacingMs: 45_000, cooldownMs: 20 * MIN, last429At: 5 });
    expect(getRateLimitState('state.test')).toEqual({
      spacingMs: 45_000,
      cooldownMs: 20 * MIN,
      successes: 0,
      cooldownUntil: 0,
      last429At: 5,
    });
    // Некорректные значения игнорируются.
    setRateLimitState('state.test', { spacingMs: Number.NaN, cooldownMs: 10 * MIN });
    expect(getRateLimitState('state.test')).toMatchObject({ spacingMs: 45_000, cooldownMs: 10 * MIN });
    expect(describePacing('state.test')).toBe('интервал 45 с, пауза после 429 — 10 мин');
    expect(describePacing('empty.test')).toBe('интервал по умолчанию, пауза после 429 — по умолчанию');
  });
});

describe('адаптивный темп', () => {
  const blocked = () => new Response('слишком много запросов', { status: 429 });
  const limit = { delayMs: 10, adaptive: true, cooldownMs: 10 * MIN, maxWaitMs: 1 };

  it('делает 429 повторяемым даже без окна запросов', async () => {
    net.respond = blocked;
    await expect(fetchText('https://adaptive.test/a', limit)).rejects.toMatchObject({
      name: 'SourceBlockedError',
      httpStatus: 429,
      retryable: true,
    });
  });

  it('без адаптивного режима и окна запросов 429 не повторяется', async () => {
    net.respond = blocked;
    await expect(fetchText('https://plain.test/a', { delayMs: 0 })).rejects.toMatchObject({ retryable: false });
  });

  it('удваивает интервал и паузу при повторном 429', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(1_700_000_000_000);
    net.respond = blocked;
    const opts = { delayMs: 10, adaptive: true, cooldownMs: 10 * MIN, maxWaitMs: 2_000 };
    const call = async () => {
      const p = fetchText('https://adaptive.test/a', opts);
      const assertion = expect(p).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(2_000);
      await assertion;
    };
    await call();
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 10, cooldownMs: 10 * MIN });

    // Повторная блокировка вскоре после предыдущей: пауза и интервал удваиваются.
    setRateLimitState('adaptive.test', { cooldownUntil: 0 });
    await call();
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 20, cooldownMs: 20 * MIN });

    setRateLimitState('adaptive.test', { cooldownUntil: 0 });
    await call();
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 40, cooldownMs: 40 * MIN });

    // Пауза ограничена 60 минутами.
    setRateLimitState('adaptive.test', { cooldownUntil: 0 });
    await call();
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 80, cooldownMs: 60 * MIN });
  });

  it('не ужесточает темп, если предыдущая блокировка была давно', async () => {
    net.respond = blocked;
    setRateLimitState('adaptive.test', { spacingMs: 80, cooldownMs: 60 * MIN, last429At: Date.now() - 3 * 60 * MIN });
    await expect(fetchText('https://adaptive.test/a', limit)).rejects.toThrow();
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 80, cooldownMs: 10 * MIN, successes: 0 });
  });

  it('404 не ставит паузу на площадку', async () => {
    // Ответ 404 — отсутствующая страница: ни паузы после блокировки, ни ужесточения темпа.
    net.respond = () => new Response('нет такой страницы', { status: 404 });
    const opts = { delayMs: 0, adaptive: true, cooldownMs: 20 * MIN };
    await expect(fetchText('https://notfound.test/kia/', opts)).rejects.toMatchObject({ status: 404 });
    expect(getRateLimitState('notfound.test')).toMatchObject({ cooldownUntil: 0, spacingMs: 0, successes: 0 });
  });

  it('не ждёт паузу дольше допустимого', async () => {
    net.respond = blocked;
    setRateLimitState('adaptive.test', { cooldownUntil: Date.now() + 40 * MIN });
    await expect(fetchText('https://adaptive.test/a', limit)).rejects.toMatchObject({
      name: 'RateLimitWaitError',
      retryable: false,
    });
  });

  it('после 60 успешных запросов подряд осторожно ускоряется', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(1_700_000_000_000);
    setRateLimitState('adaptive.test', { spacingMs: 100, cooldownMs: 40 * MIN });
    const opts = { delayMs: 10, adaptive: true, cooldownMs: 10 * MIN, maxWaitMs: 60 * MIN };
    for (let i = 0; i < 59; i++) {
      const p = fetchText('https://adaptive.test/ok', opts);
      await vi.advanceTimersByTimeAsync(2_000);
      await p;
    }
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 100, cooldownMs: 40 * MIN, successes: 59 });
    const p = fetchText('https://adaptive.test/ok', opts);
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    // Ниже заданных в настройках значений темп не опускается.
    expect(getRateLimitState('adaptive.test')).toMatchObject({ spacingMs: 90, cooldownMs: 20 * MIN, successes: 60 });
  });
});

describe('сеть не отвечает и это не блокировка площадки', () => {
  it('сетевой сбой — отдельная ошибка, а не «доступ ограничен»', async () => {
    // Раньше сбой связи (нет сети, прокси не поднялся) приходил как HttpStatusError со
    // статусом 0, и источник в интерфейсе выглядел «заблокированным площадкой».
    const error = new NetworkError('Сетевая ошибка: fetch failed');
    expect(error.name).toBe('NetworkError');
    expect(error instanceof SourceBlockedError).toBe(false);
  });

  it('после сетевого сбоя запрос к этому хосту не ждёт межстраничную паузу', async () => {
    resetNetworkFailures();
    net.respond = () => {
      throw new TypeError('fetch failed');
    };
    // Обрыв сети: ошибка помечена как сеть, а не как отказ площадки.
    await expect(fetchText('https://auto.drom.ru/toyota/', { skipRobots: true, delayMs: 0 })).rejects.toBeInstanceOf(
      NetworkError,
    );
    // Второй заход узнаёт отметку «сайт не отвечает» и отвечает сразу, без паузы в 3 минуты.
    const second = Date.now();
    await expect(
      fetchText('https://auto.drom.ru/toyota/?page=2', { skipRobots: true, delayMs: 180_000 }),
    ).rejects.toThrow(/Сайт не отвечает/);
    expect(Date.now() - second).toBeLessThan(2_000);
    // Проверка «сейчас» снимает отметку — следующая попытка снова идёт в сеть.
    resetNetworkFailures();
    let attempted = false;
    net.respond = () => {
      attempted = true;
      return new Response('<html>ok</html>', { status: 200 });
    };
    const res = await fetchText('https://auto.drom.ru/toyota/', { skipRobots: true, delayMs: 0 });
    expect(attempted).toBe(true);
    expect(res.status).toBe(200);
  });
});
