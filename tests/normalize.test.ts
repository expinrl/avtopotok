import { describe, expect, it } from 'vitest';
import {
  computeFingerprint,
  lookupBrand,
  normalizeBrand,
  normalizeTransmission,
  parseEngine,
  parseLocation,
  parseMileage,
  parsePrice,
  parseRelativeDate,
  parseSpecText,
  regionFromCity,
  slugToModel,
  splitBrandModel,
} from '../server/parsers/normalize';

describe('normalizeBrand', () => {
  it('приводит русские названия к каноническим', () => {
    expect(normalizeBrand('тойота')).toBe('Toyota');
    expect(normalizeBrand('Мерседес-Бенц')).toBe('Mercedes-Benz');
    expect(normalizeBrand('ВАЗ (Lada)')).toBe('Lada');
    expect(normalizeBrand('БМВ')).toBe('BMW');
    expect(normalizeBrand('Ssang Yong')).toBe('SsangYong');
  });

  it('сохраняет неизвестные марки', () => {
    expect(normalizeBrand('some brand')).toBe('Some Brand');
    expect(lookupBrand('some brand')).toBeNull();
  });
});

describe('slugToModel', () => {
  it('преобразует slug модели', () => {
    expect(slugToModel('land_cruiser')).toBe('Land Cruiser');
    expect(slugToModel('cx-5')).toBe('CX-5');
    expect(slugToModel('x5')).toBe('X5');
    expect(slugToModel('camry')).toBe('Camry');
  });
});

describe('splitBrandModel', () => {
  it('разбирает заголовок с годом', () => {
    expect(splitBrandModel('Toyota Camry, 2015')).toEqual({ brand: 'Toyota', model: 'Camry', year: 2015 });
    expect(splitBrandModel('Land Rover Discovery, 2018')).toEqual({
      brand: 'Land Rover',
      model: 'Discovery',
      year: 2018,
    });
    expect(splitBrandModel('BMW X5, 2020')).toEqual({ brand: 'BMW', model: 'X5', year: 2020 });
  });
});

describe('числа', () => {
  it('парсит цену', () => {
    expect(parsePrice('1 599 000 ₽')).toBe(1599000);
    expect(parsePrice('2\u00a0250\u00a0000 руб.')).toBe(2250000);
    expect(parsePrice('без цены')).toBeNull();
  });

  it('парсит пробег', () => {
    expect(parseMileage('167 000 км')).toBe(167000);
    expect(parseMileage('без пробега')).toBe(0);
    expect(parseMileage('—')).toBeNull();
  });

  it('парсит двигатель', () => {
    expect(parseEngine('2.5 л (181 л.с.)')).toEqual({ volume: 2.5, power: 181 });
    expect(parseEngine('бензин, 2.0 л')).toEqual({ volume: 2, power: null });
    expect(parseEngine('181 л.с., налог')).toEqual({ volume: null, power: 181 });
  });
});

describe('parseRelativeDate', () => {
  const now = new Date('2025-05-10T12:00:00.000Z');

  it('понимает «сегодня» и «вчера»', () => {
    expect(parseRelativeDate('сегодня', now)).toBe('2025-05-10T12:00:00.000Z');
    expect(parseRelativeDate('вчера', now)).toBe('2025-05-09T12:00:00.000Z');
  });

  it('понимает относительные интервалы', () => {
    expect(parseRelativeDate('1 час назад', now)).toBe('2025-05-10T11:00:00.000Z');
    expect(parseRelativeDate('3 дня назад', now)).toBe('2025-05-07T12:00:00.000Z');
    expect(parseRelativeDate('2 недели назад', now)).toBe('2025-04-26T12:00:00.000Z');
  });

  it('понимает абсолютные даты', () => {
    expect(parseRelativeDate('01.05.2025', now)).toBe('2025-05-01T12:00:00.000Z');
    expect(parseRelativeDate('25 декабря', now)).toBe('2024-12-25T12:00:00.000Z');
  });
});

describe('локации', () => {
  it('определяет регион по городу', () => {
    expect(regionFromCity('Москва')).toBe('Москва');
    expect(regionFromCity('Химки')).toBe('Московская область');
    expect(regionFromCity('Краснодар')).toBe('Краснодарский край');
    expect(regionFromCity('Неизвестный город')).toBe('Неизвестный город');
  });

  it('разбирает «регион, город»', () => {
    expect(parseLocation('Московская область, Химки')).toEqual({ region: 'Московская область', city: 'Химки' });
    expect(parseLocation('Казань')).toEqual({ region: 'Республика Татарстан', city: 'Казань' });
  });
});

describe('parseSpecText', () => {
  it('разбирает строку характеристик', () => {
    const specs = parseSpecText('2015, 167 000 км, 2.5 л (181 л.с.), бензин, АКПП, седан');
    expect(specs.mileage).toBe(167000);
    expect(specs.engineVolume).toBe(2.5);
    expect(specs.enginePower).toBe(181);
    expect(specs.engineType).toBe('бензин');
    expect(specs.transmission).toBe('АКПП');
    expect(specs.bodyType).toBe('седан');
  });

  it('понимает синонимы коробки', () => {
    expect(normalizeTransmission('автомат')).toBe('АКПП');
    expect(normalizeTransmission('механика')).toBe('МКПП');
    expect(normalizeTransmission('CVT')).toBe('вариатор');
    expect(normalizeTransmission('DSG')).toBe('робот');
  });
});

describe('computeFingerprint', () => {
  it('одинаков для одного автомобиля', () => {
    const a = computeFingerprint({ brand: 'Toyota', model: 'Camry', year: 2015, mileage: 167000, city: 'Москва' });
    const b = computeFingerprint({ brand: 'toyota', model: 'camry', year: 2015, mileage: 166800, city: 'москва' });
    expect(a).toBe(b);
  });

  it('различается для разных автомобилей', () => {
    const a = computeFingerprint({ brand: 'Toyota', model: 'Camry', year: 2015, mileage: 167000, city: 'Москва' });
    const b = computeFingerprint({ brand: 'Toyota', model: 'Camry', year: 2015, mileage: 99000, city: 'Москва' });
    expect(a).not.toBe(b);
  });

  it('использует полный VIN', () => {
    const a = computeFingerprint({ brand: 'Toyota', model: 'Camry', year: 2015, mileage: 167000, vin: 'XW7BF4FK60S123456' });
    expect(a).toBe('vin:XW7BF4FK60S123456');
  });

  it('игнорирует маскированный VIN', () => {
    const a = computeFingerprint({ brand: 'Toyota', model: 'Camry', year: 2015, mileage: 167000, vin: 'XW7**************' });
    expect(a.startsWith('vin:')).toBe(false);
  });
});

describe('parseLocation: импорт', () => {
  it('берёт конечную точку маршрута «Китай → Москва»', () => {
    expect(parseLocation('Китай → Москва')).toEqual({ region: 'Москва', city: 'Москва' });
    expect(parseLocation('Япония → Владивосток')).toEqual({ region: 'Приморский край', city: 'Владивосток' });
  });
});
