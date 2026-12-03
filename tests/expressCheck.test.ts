import { describe, expect, it } from 'vitest';
import { expressCheck, type ExpressCheckInput } from '../server/services/expressCheck';

const base: ExpressCheckInput = {
  price: 1_500_000,
  fairPrice: 1_500_000,
  deltaPercent: 0,
  year: 2018,
  mileage: 90_000,
  photos: ['a', 'b', 'c', 'd'],
  description: 'Автомобиль в отличном состоянии, обслуживался у официального дилера, вложений не требует.',
  sellerType: 'private',
  sellerName: null,
  owners: 1,
  duplicatesCount: 0,
  vin: null,
  vinReport: null,
  detailsFetched: true,
  now: new Date('2026-12-02T12:00:00.000Z'),
};

function point(check: ReturnType<typeof expressCheck>, key: string) {
  return check.points.find((p) => p.key === key)!;
}

describe('expressCheck', () => {
  it('зелёный светофор для аккуратного объявления', () => {
    const check = expressCheck({ ...base, confidence: 'high', basis: 'model' });
    expect(check.trafficLight).toBe('green');
    expect(check.flags).toEqual([]);
  });

  it('низкая цена при точной оценке — критичное замечание', () => {
    const check = expressCheck({ ...base, deltaPercent: -30, confidence: 'high', basis: 'model' });
    expect(point(check, 'price').status).toBe('bad');
    expect(check.trafficLight).toBe('red');
  });

  it('низкая цена при оценке по марке — только предупреждение', () => {
    const check = expressCheck({ ...base, deltaPercent: -30, confidence: 'low', basis: 'brand' });
    expect(point(check, 'price').status).toBe('warn');
    expect(check.trafficLight).toBe('yellow');
  });

  it('одна фотография — предупреждение, отсутствие фото — критично', () => {
    expect(point(expressCheck({ ...base, photos: ['a'] }), 'photos').status).toBe('warn');
    expect(point(expressCheck({ ...base, photos: [] }), 'photos').status).toBe('bad');
  });

  it('упоминание ДТП в описании делает светофор красным', () => {
    const check = expressCheck({ ...base, description: 'Продаю автомобиль после ДТП, требуется ремонт.' });
    expect(point(check, 'description').status).toBe('bad');
    expect(point(check, 'accident').status).toBe('bad');
    expect(check.trafficLight).toBe('red');
  });

  it('юридические пункты без отчёта по VIN остаются непроверенными', () => {
    const check = expressCheck(base);
    expect(point(check, 'legal').status).toBe('unknown');
    expect(point(check, 'vin').status).toBe('unknown');
  });

  it('отчёт по VIN с проблемами делает светофор красным', () => {
    const check = expressCheck({
      ...base,
      vinReport: [
        { text: 'ДТП: найдено 2', status: 'bad' },
        { text: 'Залог: не найден', status: 'ok' },
      ],
    });
    expect(point(check, 'vin').status).toBe('bad');
    expect(check.trafficLight).toBe('red');
  });

  it('пока страница объявления не загружена — серый светофор и непроверенные пункты', () => {
    const check = expressCheck({ ...base, description: null, photos: ['a'], detailsFetched: false });
    expect(point(check, 'description').status).toBe('unknown');
    expect(point(check, 'photos').status).toBe('unknown');
    expect(check.trafficLight).toBe('gray');
  });

  it('после загрузки страницы отсутствие описания — предупреждение', () => {
    const check = expressCheck({ ...base, description: null, photos: ['a'], detailsFetched: true });
    expect(point(check, 'description').status).toBe('warn');
    expect(point(check, 'photos').status).toBe('warn');
    expect(check.trafficLight).toBe('yellow');
  });

  it('без данных о рынке — серый светофор', () => {
    const check = expressCheck({ ...base, fairPrice: null, deltaPercent: null });
    expect(point(check, 'price').status).toBe('unknown');
    expect(check.trafficLight).toBe('gray');
  });
});
