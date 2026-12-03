import { createHash } from 'node:crypto';
import { config } from '../config';
import type { CheckPoint, CheckStatus, TrafficLight, VinCheckResult } from '../../shared/types';

/**
 * Проверка автомобиля по VIN или госномеру.
 *
 * - Если задан CHECK_API_URL, запрос уходит внешнему провайдеру (см. README).
 * - Иначе в демо-режиме (DEMO_CHECK=true) возвращаются сгенерированные данные,
 *   которые явно помечаются как демонстрационные и не являются проверкой.
 */

const CYR_TO_LAT: Record<string, string> = {
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X',
};

export function normalizeIdentifier(input: string): { type: 'vin' | 'plate'; value: string } | null {
  const raw = input
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .split('')
    .map((ch) => CYR_TO_LAT[ch] ?? ch)
    .join('');

  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(raw)) return { type: 'vin', value: raw };
  if (/^[ABCEHKMOPTXY]\d{3}[ABCEHKMOPTXY]{2}\d{2,3}$/.test(raw)) return { type: 'plate', value: raw };
  return null;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFrom(value: string): number {
  const hash = createHash('sha256').update(value).digest();
  return hash.readUInt32BE(0);
}

function point(key: string, label: string, status: CheckStatus, value: string, comment: string | null = null): CheckPoint {
  return { key, label, status, value, comment };
}

function lightFrom(points: CheckPoint[]): TrafficLight {
  if (points.some((p) => p.status === 'bad')) return 'red';
  if (points.some((p) => p.status === 'warn')) return 'yellow';
  return 'green';
}

function demoCheck(identifier: string): VinCheckResult {
  const rng = mulberry32(seedFrom(identifier));
  const points: CheckPoint[] = [];

  const accidents = rng() < 0.62 ? 0 : 1 + Math.floor(rng() * 3);
  points.push(
    accidents === 0
      ? point('accidents', 'ДТП', 'ok', 'не найдено')
      : point('accidents', 'ДТП', accidents >= 2 ? 'bad' : 'warn', `найдено: ${accidents}`, 'Проверьте характер повреждений и качество ремонта.'),
  );

  const pledge = rng() < 0.12;
  points.push(
    pledge
      ? point('pledge', 'Залог', 'bad', 'найден действующий залог', 'Покупка залогового автомобиля рискованна.')
      : point('pledge', 'Залог', 'ok', 'не найден'),
  );

  const restrictions = rng() < 0.08;
  points.push(
    restrictions
      ? point('restrictions', 'Ограничения', 'bad', 'запрет регистрационных действий')
      : point('restrictions', 'Ограничения', 'ok', 'нет'),
  );

  points.push(point('wanted', 'Розыск', 'ok', 'не найден'));

  const rollbacks = rng() < 0.2 ? 1 + Math.floor(rng() * 3) : 0;
  points.push(
    rollbacks === 0
      ? point('mileage', 'Пробег', 'ok', 'расхождений нет')
      : point('mileage', 'Пробег', 'bad', `расхождений: ${rollbacks}`, 'Вероятна скрутка пробега.'),
  );

  const owners = 1 + Math.floor(rng() * 5);
  points.push(
    point('owners', 'Владельцы', owners <= 2 ? 'ok' : owners === 3 ? 'warn' : 'bad', `${owners}`, owners > 2 ? 'Больше двух владельцев — уточните историю.' : null),
  );

  const taxi = rng() < 0.1;
  points.push(
    taxi ? point('taxi', 'Такси', 'bad', 'использовался в такси') : point('taxi', 'Такси', 'ok', 'не использовался'),
  );

  const leasing = rng() < 0.07;
  points.push(leasing ? point('leasing', 'Лизинг', 'warn', 'найден') : point('leasing', 'Лизинг', 'ok', 'нет'));

  const duplicatePts = rng() < 0.05;
  points.push(
    duplicatePts ? point('pts', 'Дубликат ПТС', 'bad', 'найден дубликат') : point('pts', 'Дубликат ПТС', 'ok', 'нет'),
  );

  points.push(point('util', 'Утиль', 'ok', 'не найден'));

  const trafficLight = lightFrom(points);
  const summary =
    trafficLight === 'red'
      ? 'Найдены критичные факты — покупка рискованна'
      : trafficLight === 'yellow'
        ? 'Есть факты, требующие внимания'
        : 'По основным пунктам всё чисто';

  return {
    kind: 'vin',
    provider: 'Демо-режим (данные сгенерированы)',
    demo: true,
    vin: identifier,
    trafficLight,
    summary,
    points,
    checkedAt: new Date().toISOString(),
  };
}

async function providerCheck(identifier: { type: 'vin' | 'plate'; value: string }): Promise<VinCheckResult> {
  const res = await fetch(config.checkApiUrl!, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(config.checkApiKey ? { Authorization: `Bearer ${config.checkApiKey}` } : {}),
    },
    body: JSON.stringify({ identifier: identifier.value, type: identifier.type }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    throw new Error(`Провайдер проверки вернул ошибку HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    points?: Partial<CheckPoint>[];
    trafficLight?: TrafficLight;
    summary?: string;
    provider?: string;
  };
  const points: CheckPoint[] = (data.points ?? []).map((p, i) => ({
    key: p.key ?? `p${i}`,
    label: p.label ?? `Пункт ${i + 1}`,
    status: p.status ?? 'unknown',
    value: p.value ?? '—',
    comment: p.comment ?? null,
  }));
  if (points.length === 0) throw new Error('Провайдер проверки вернул пустой ответ');
  return {
    kind: 'vin',
    provider: data.provider ?? 'Внешний провайдер',
    demo: false,
    vin: identifier.value,
    trafficLight: data.trafficLight ?? lightFrom(points),
    summary: data.summary ?? '',
    points,
    checkedAt: new Date().toISOString(),
  };
}

export async function checkByIdentifier(input: string): Promise<VinCheckResult> {
  const identifier = normalizeIdentifier(input);
  if (!identifier) {
    throw new Error('Введите корректный VIN (17 символов) или госномер в формате А123ВС45');
  }
  if (config.checkApiUrl) return providerCheck(identifier);
  if (config.demoCheck) return demoCheck(identifier.value);
  throw new Error('Провайдер проверки не настроен: задайте CHECK_API_URL или включите DEMO_CHECK');
}

export function checkProviderInfo(): { provider: string; demo: boolean; configured: boolean } {
  if (config.checkApiUrl) return { provider: 'Внешний провайдер', demo: false, configured: true };
  if (config.demoCheck) return { provider: 'Демо-режим (данные сгенерированы)', demo: true, configured: true };
  return { provider: 'Не настроен', demo: false, configured: false };
}
