import { describe, expect, it } from 'vitest';
import type { MetricsRow } from '../server/db/repo';
import { adjustPrice, estimateLiquidity, estimateValue, median } from '../server/services/valuation';

const NOW = new Date('2026-12-02T12:00:00.000Z');

function row(over: Partial<MetricsRow> & { id: string }): MetricsRow {
  return {
    source: 'drom',
    source_id: over.id,
    url: `https://example.com/${over.id}`,
    brand: 'Toyota',
    model: 'Camry',
    generation: null,
    year: 2020,
    price: 2_000_000,
    mileage: 80_000,
    engine_type: 'бензин',
    engine_volume: 2.5,
    engine_power: 181,
    transmission: 'АКПП',
    drive: 'передний',
    body_type: 'седан',
    color: null,
    city: 'Москва',
    region: 'Москва',
    seller_type: 'private',
    seller_name: null,
    description: null,
    vin: null,
    vin_report: null,
    photos: '[]',
    owners: null,
    published_at: null,
    first_seen_at: '2026-12-01T12:00:00.000Z',
    last_seen_at: '2026-12-02T12:00:00.000Z',
    status: 'active',
    duplicates_count: 0,
    ...over,
  } as MetricsRow;
}

describe('median / adjustPrice', () => {
  it('считает медиану', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it('приводит цену аналога к году и пробегу', () => {
    // Аналог старше на 2 года и с большим пробегом должен стоить дороже после поправки.
    const adjusted = adjustPrice(1_000_000, 2018, 150_000, 2020, 80_000);
    expect(adjusted).toBeGreaterThan(1_100_000);
    expect(adjusted).toBeLessThan(1_500_000);
  });
});

describe('estimateLiquidity', () => {
  it('по свежим объявлениям использует эвристику', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })];
    const result = estimateLiquidity(rows, [], NOW);
    expect(result.source).toBe('heuristic');
    expect(result.daysOnMarket).toBe(45);
  });

  it('по снятым объявлениям считает медиану срока', () => {
    const removed = [
      row({ id: 'a', status: 'removed', first_seen_at: '2026-11-01T12:00:00.000Z', last_seen_at: '2026-11-11T12:00:00.000Z' }),
      row({ id: 'b', status: 'removed', first_seen_at: '2026-11-01T12:00:00.000Z', last_seen_at: '2026-11-21T12:00:00.000Z' }),
      row({ id: 'c', status: 'removed', first_seen_at: '2026-11-01T12:00:00.000Z', last_seen_at: '2026-11-16T12:00:00.000Z' }),
    ];
    const result = estimateLiquidity([], removed, NOW);
    expect(result.source).toBe('sold');
    expect(result.daysOnMarket).toBe(15);
  });

  it('по возрасту активных объявлений', () => {
    const active = ['2026-11-12T12:00:00.000Z', '2026-11-17T12:00:00.000Z', '2026-11-22T12:00:00.000Z'].map((d, i) =>
      row({ id: `a${i}`, first_seen_at: d }),
    );
    const result = estimateLiquidity(active, [], NOW);
    expect(result.source).toBe('active');
    expect(result.daysOnMarket).toBe(23); // медиана 15 дней × 1.5 = 22.5
  });
});

describe('estimateValue', () => {
  const input = { brand: 'Toyota', model: 'Camry', year: 2020, mileage: 80_000, price: 2_000_000 };

  it('оценка по модели с достаточным числом аналогов', () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      row({ id: `m${i}`, price: 1_900_000 + i * 20_000, year: 2019 + (i % 3) }),
    );
    const result = estimateValue(input, rows, [], [], NOW);
    expect(result.basis).toBe('model');
    expect(result.confidence).toBe('high');
    expect(result.fairPrice).toBeGreaterThan(1_800_000);
    expect(result.fairPrice).toBeLessThan(2_400_000);
    expect(result.deltaPercent).not.toBeNull();
  });

  it('расширяет окно по годам, но снижает точность', () => {
    const rows = [2012, 2013, 2014, 2015].map((year, i) => row({ id: `w${i}`, year, price: 1_200_000 }));
    const result = estimateValue(input, rows, [], [], NOW);
    expect(result.basis).toBe('model');
    expect(result.comparablesCount).toBe(4);
    expect(result.confidence).toBe('low');
    expect(result.fairPrice).toBeGreaterThan(1_500_000); // поправка на возраст
  });

  const brandRows = (count: number, over: Partial<MetricsRow> = {}) =>
    Array.from({ length: count }, (_, i) =>
      row({ id: `b${i}`, model: i % 2 ? 'RAV4' : 'Land Cruiser', price: 2_500_000 + i * 100_000, ...over }),
    );

  it('запасной вариант по марке — низкая точность, широкий диапазон, без отклонения', () => {
    const result = estimateValue(input, [row({ id: 'only' })], brandRows(8), [], NOW);
    expect(result.basis).toBe('brand');
    expect(result.confidence).toBe('low');
    expect(result.comparablesCount).toBe(8);
    expect(result.low!).toBeLessThanOrEqual(Math.ceil(result.fairPrice! * 0.7));
    expect(result.high!).toBeGreaterThanOrEqual(Math.floor(result.fairPrice! * 1.3));
    // Отклонение от оценки по марке не показываем — оно не говорит о выгодности.
    expect(result.deltaPercent).toBeNull();
    expect(result.daysToSellAtPrice).toBeNull();
  });

  it('по марке нужно не меньше пяти близких аналогов', () => {
    const result = estimateValue(input, [], brandRows(4), [], NOW);
    expect(result.basis).toBe('none');
    expect(result.fairPrice).toBeNull();
  });

  it('по марке не смешивает разные кузова и далёкие годы', () => {
    const otherBody = estimateValue({ ...input, bodyType: 'седан' }, [], brandRows(8, { body_type: 'внедорожник' }), [], NOW);
    expect(otherBody.basis).toBe('none');
    const sameBody = estimateValue({ ...input, bodyType: 'седан' }, [], brandRows(8, { body_type: 'седан' }), [], NOW);
    expect(sameBody.basis).toBe('brand');
    const otherYears = estimateValue(input, [], brandRows(8, { year: 2016 }), [], NOW);
    expect(otherYears.basis).toBe('none');
  });

  it('без аналогов — пустая оценка', () => {
    const result = estimateValue(input, [], [], [], NOW);
    expect(result.basis).toBe('none');
    expect(result.fairPrice).toBeNull();
    expect(result.deltaPercent).toBeNull();
  });
});
