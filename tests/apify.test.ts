import { describe, expect, it } from 'vitest';
import {
  ApifyError,
  autoruMakeSlug,
  avitoMakeName,
  buildAutoRuInput,
  buildAvitoInput,
  colorFromHex,
  mapAutoRuItem,
  mapAvitoItem,
  pickBrands,
  runActor,
  type FetchLike,
} from '../server/parsers/apify';
import type { SourceConfig } from '../server/parsers/types';

const cfg = (extra: Record<string, unknown> = {}): SourceConfig => ({
  enabled: true,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
  ...extra,
});

/** Пример записи актора zen-studio/avito-auto-scraper (из README актора). */
const avitoSample = {
  id: 8545194527,
  title: 'Hyundai Solaris 1.6 AT, 2016, 123 029 км',
  url: 'https://www.avito.ru/moskva/avtomobili/hyundai_solaris_1.6_at_2016_123_029_km_8545194527',
  status: 'active',
  price: 849000,
  make: 'Hyundai',
  model: 'Solaris',
  generation: 'I рестайлинг (2014—2017)',
  modification: '1.6 AT (123 л.с.)',
  year: 2016,
  mileageKm: 123029,
  engineVolumeL: 1.6,
  enginePowerHp: 123,
  fuelType: 'Бензин',
  transmission: 'Автомат',
  drivetrain: 'Передний',
  bodyType: 'Седан',
  color: 'Чёрный',
  owners: 2,
  vin: 'Z94C*************',
  description: 'Kомплeктация:',
  address: 'Москва, Волгоградский пр-т, 41с1',
  postedTimestamp: 1791317736,
  images: ['https://20.img.avito.st/image/1/1.aaa', 'https://20.img.avito.st/image/1/1.bbb'],
  parameters: [
    { name: 'Год выпуска', value: '2016' },
    { name: 'Пробег', value: '123 029 км' },
    { name: 'История пробега', value: '5 записей в Автотеке' },
    { name: 'Владельцев по ПТС', value: '2' },
  ],
  seller: { name: 'АВИЛОН АВТОМОБИЛИ С ПРОБЕГОМ', isShop: true, sellerType: 'shop' },
  sellerAccountType: 'company',
};

/** Пример записи актора getascraper/autoru-scraper (из README актора). */
const autoruSample = {
  listingId: '1130241703',
  url: 'https://auto.ru/cars/used/sale/bmw/x5/1130241703-ad689956/',
  title: 'BMW X5 40i IV (G05/G18) Рестайлинг',
  make: 'BMW',
  model: 'X5',
  year: 2024,
  price: 12800000,
  currency: 'RUR',
  mileageKm: 30900,
  transmission: 'AUTOMATIC',
  drivetrain: 'ALL_WHEEL_DRIVE',
  fuelType: 'GASOLINE',
  bodyType: 'ALLROAD_5_DOORS',
  condition: 'CONDITION_OK',
  ownersCount: 2,
  vinPartial: 'WBA**************',
  sellerType: 'private',
  sellerAccountRegisteredDate: '2026-05-13',
  city: 'Москва',
  predictedPriceMin: 9973000,
  predictedPriceMax: 11432000,
  predictedPriceCurrency: 'RUR',
  priceHistory: [{ price: 12800000, currency: 'RUR', date: '2026-08-23T17:12:15.000Z' }],
  imagesCount: 20,
  scrapedAt: '2026-09-14T06:11:41.686Z',
};

describe('mapAvitoItem', () => {
  it('преобразует запись актора Авито в объявление', () => {
    const item = mapAvitoItem(avitoSample)!;
    expect(item.source).toBe('avito');
    expect(item.sourceId).toBe('8545194527');
    expect(item.brand).toBe('Hyundai');
    expect(item.model).toBe('Solaris');
    expect(item.year).toBe(2016);
    expect(item.price).toBe(849000);
    expect(item.mileage).toBe(123029);
    expect(item.engineType).toBe('бензин');
    expect(item.engineVolume).toBe(1.6);
    expect(item.enginePower).toBe(123);
    expect(item.transmission).toBe('АКПП');
    expect(item.drive).toBe('передний');
    expect(item.bodyType).toBe('седан');
    expect(item.color).toBe('чёрный');
    expect(item.city).toBe('Москва');
    expect(item.region).toBe('Москва');
    expect(item.sellerType).toBe('dealer');
    expect(item.sellerName).toBe('АВИЛОН АВТОМОБИЛИ С ПРОБЕГОМ');
    expect(item.photos).toHaveLength(2);
    expect(item.vin).toBe('Z94C*************');
    expect(item.owners).toBe(2);
    expect(item.publishedAt).toBe(new Date(1791317736 * 1000).toISOString());
    expect(item.vinReport).toEqual([{ text: 'История пробега: 5 записей в Автотеке', status: 'unknown' }]);
  });

  it('определяет частного продавца и регион по адресу', () => {
    const item = mapAvitoItem({
      ...avitoSample,
      address: 'Краснодарский край, Краснодар, ул. Красная, 1',
      seller: { name: 'Иван', isShop: false, sellerType: 'private' },
      sellerAccountType: 'private',
      parameters: [],
    })!;
    expect(item.sellerType).toBe('private');
    expect(item.region).toBe('Краснодарский край');
    expect(item.city).toBe('Краснодар');
    expect(item.vinReport).toBeNull();
  });

  it('отмечает проблемы в параметрах отчёта', () => {
    const item = mapAvitoItem({
      ...avitoSample,
      parameters: [{ name: 'ДТП', value: 'найдено 2 ДТП' }],
    })!;
    expect(item.vinReport).toEqual([{ text: 'ДТП: найдено 2 ДТП', status: 'warn' }]);
  });

  it('отклоняет записи без цены, марки или года', () => {
    expect(mapAvitoItem(null)).toBeNull();
    expect(mapAvitoItem({ ...avitoSample, price: 0 })).toBeNull();
    expect(mapAvitoItem({ ...avitoSample, make: '' })).toBeNull();
    expect(mapAvitoItem({ ...avitoSample, year: null })).toBeNull();
    expect(mapAvitoItem({ ...avitoSample, url: '' })).toBeNull();
  });
});

describe('mapAutoRuItem', () => {
  it('преобразует запись актора Авто.ру в объявление', () => {
    const item = mapAutoRuItem(autoruSample)!;
    expect(item.source).toBe('autoru');
    expect(item.sourceId).toBe('1130241703');
    expect(item.brand).toBe('BMW');
    expect(item.model).toBe('X5');
    expect(item.year).toBe(2024);
    expect(item.price).toBe(12800000);
    expect(item.mileage).toBe(30900);
    expect(item.transmission).toBe('АКПП');
    expect(item.drive).toBe('полный');
    expect(item.engineType).toBe('бензин');
    expect(item.bodyType).toBe('внедорожник');
    expect(item.city).toBe('Москва');
    expect(item.region).toBe('Москва');
    expect(item.sellerType).toBe('private');
    expect(item.vin).toBe('WBA**************');
    expect(item.owners).toBe(2);
    expect(item.photos).toEqual([]);
    expect(item.priceHistory).toEqual([{ price: 12800000, date: '2026-08-23T17:12:15.000Z' }]);
  });

  it('использует детальные поля, если они получены', () => {
    const item = mapAutoRuItem({
      ...autoruSample,
      generation: 'IV (G05/G18)',
      engineVolumeCc: 2998,
      enginePowerHp: 340,
      color: '000000',
      sellerType: 'dealer',
      dealerName: 'Автодом',
      tags: ['Один владелец'],
      photos: ['https://images.auto.ru/1.jpg', 'https://images.auto.ru/2.jpg'],
      description: 'Автомобиль в отличном состоянии, обслуживался у дилера.',
    })!;
    expect(item.generation).toBe('IV (G05/G18)');
    expect(item.engineVolume).toBe(3);
    expect(item.enginePower).toBe(340);
    expect(item.color).toBe('чёрный');
    expect(item.sellerType).toBe('dealer');
    expect(item.sellerName).toBe('Автодом');
    expect(item.photos).toHaveLength(2);
    expect(item.vinReport).toEqual([{ text: 'Один владелец', status: 'unknown' }]);
  });

  it('отклоняет записи без цены или идентификатора', () => {
    expect(mapAutoRuItem({ ...autoruSample, listingId: '' })).toBeNull();
    expect(mapAutoRuItem({ ...autoruSample, price: null })).toBeNull();
  });
});

describe('входные параметры акторов', () => {
  it('формирует запрос к актору Авито', () => {
    expect(buildAvitoInput(cfg({ maxItemsPerRun: 150, location: 'Москва' }), 'lada')).toEqual({
      make: 'ВАЗ (LADA)',
      location: 'Москва',
      maxResults: 150,
      includeDetails: true,
      carType: 'used',
    });
    expect(buildAvitoInput(cfg({ includeDetails: false }), 'mercedes-benz').make).toBe('Mercedes-Benz');
    expect(buildAvitoInput(cfg(), 'ssang_yong').make).toBe('SsangYong');
  });

  it('формирует запрос к актору Авто.ру', () => {
    expect(buildAutoRuInput(cfg({ maxItemsPerRun: 40 }), 'mercedes-benz', 'moskva')).toEqual({
      makeSlug: 'mercedes',
      maxItems: 40,
      scrapeDetails: true,
      citySlug: 'moskva',
    });
    expect(buildAutoRuInput(cfg({ maxItemsPerRun: 5000 }), 'bmw')).toEqual({
      makeSlug: 'bmw',
      maxItems: 200,
      scrapeDetails: true,
    });
  });

  it('переводит слаги марок', () => {
    expect(avitoMakeName('moscvitch')).toBe('Москвич');
    expect(avitoMakeName('land_rover')).toBe('Land Rover');
    expect(autoruMakeSlug('moscvitch')).toBe('moskvitch');
    expect(autoruMakeSlug('cheryexeed')).toBe('exeed');
    expect(autoruMakeSlug('toyota')).toBe('toyota');
  });

  it('подбирает название цвета по HEX-коду', () => {
    expect(colorFromHex('ffffff')).toBe('белый');
    expect(colorFromHex('#c0c0c0')).toBe('серебристый');
    expect(colorFromHex('ff0000')).toBe('красный');
    expect(colorFromHex('чёрный')).toBe('чёрный');
    expect(colorFromHex(null)).toBeNull();
  });

  it('ротирует марки между запусками', () => {
    const c = cfg({ brands: ['a', 'b', 'c', 'd'], maxBrandsPerRun: 2 });
    expect(pickBrands('test', c, [], true)).toEqual(['a', 'b']);
    expect(pickBrands('test', c, [], true)).toEqual(['c', 'd']);
    expect(pickBrands('test', c, [], true)).toEqual(['a', 'b']);
    expect(pickBrands('test', cfg({ maxBrandsPerRun: 0 }), ['x', 'y'], false)).toEqual(['x', 'y']);
  });
});

describe('runActor', () => {
  function fakeFetch(pages: any[][]): { f: FetchLike; calls: { url: string; init: any }[] } {
    const calls: { url: string; init: any }[] = [];
    const f: FetchLike = async (url, init) => {
      calls.push({ url, init });
      const json = (data: any) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
      if (init?.method === 'POST') {
        return json({ data: { id: 'run1', status: 'RUNNING', defaultDatasetId: 'ds1' } });
      }
      if (url.includes('/v2/actor-runs/run1')) {
        return json({ data: { id: 'run1', status: 'SUCCEEDED', defaultDatasetId: 'ds1', usageTotalUsd: 0.12 } });
      }
      if (url.includes('/v2/datasets/ds1/items')) {
        const offset = Number(/offset=(\d+)/.exec(url)?.[1] ?? 0);
        return json(pages[offset / 1000] ?? []);
      }
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}), text: async () => '' };
    };
    return { f, calls };
  }

  it('запускает актор, дожидается завершения и забирает записи', async () => {
    const { f, calls } = fakeFetch([[{ id: 1 }, { id: 2 }]]);
    const result = await runActor({
      actor: 'zen-studio/avito-auto-scraper',
      input: { make: 'BMW', maxResults: 2 },
      token: 'secret',
      fetchImpl: f,
      pollIntervalMs: 0,
    });
    expect(result.items).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.usageUsd).toBe(0.12);
    expect(calls[0].url).toContain('/v2/acts/zen-studio~avito-auto-scraper/runs');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe('Bearer secret');
    expect(JSON.parse(calls[0].init.body)).toEqual({ make: 'BMW', maxResults: 2 });
  });

  it('забирает несколько страниц датасета', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => ({ id: i }));
    const { f } = fakeFetch([first, [{ id: 1000 }]]);
    const result = await runActor({ actor: 'a/b', input: {}, token: 't', fetchImpl: f, pollIntervalMs: 0 });
    expect(result.items).toHaveLength(1001);
  });

  it('сообщает понятную ошибку, если токен не задан', async () => {
    await expect(runActor({ actor: 'a/b', input: {}, token: null, fetchImpl: fakeFetch([]).f })).rejects.toThrow(
      /APIFY_TOKEN/,
    );
  });

  it('возвращает ошибку API', async () => {
    const f: FetchLike = async () => ({ ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}), text: async () => 'no token' });
    await expect(runActor({ actor: 'a/b', input: {}, token: 'bad', fetchImpl: f })).rejects.toBeInstanceOf(ApifyError);
  });

  it('возвращает ошибку, если актор завершился со статусом FAILED', async () => {
    const f: FetchLike = async (url, init) => {
      const data = init?.method === 'POST'
        ? { data: { id: 'run1', status: 'FAILED', statusMessage: 'Unknown make', defaultDatasetId: 'ds1' } }
        : { data: {} };
      return { ok: true, status: 200, json: async () => data, text: async () => '' };
    };
    await expect(runActor({ actor: 'a/b', input: {}, token: 't', fetchImpl: f, pollIntervalMs: 0 })).rejects.toThrow(
      /Unknown make/,
    );
  });
});
