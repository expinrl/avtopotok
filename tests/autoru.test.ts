import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { SourceConfig } from '../server/parsers/types';
import { AUTORU_FALLBACK_CITIES, buildSearchUrls, parseAutoRuSearch, splitGeneration } from '../server/parsers/autoru';

const search = readFileSync(new URL('./fixtures/autoru-search.html', import.meta.url), 'utf8');

const baseConfig: SourceConfig = {
  enabled: true,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
};

describe('parseAutoRuSearch: текущая вёрстка списка', () => {
  const items = parseAutoRuSearch(search);

  it('находит все карточки и не дублирует их из JSON-LD', () => {
    expect(items).toHaveLength(3);
    expect(new Set(items.map((i) => i.sourceId)).size).toBe(3);
  });

  it('разбирает подержанный автомобиль', () => {
    const golf = items.find((i) => i.sourceId === '1133655660')!;
    expect(golf).toMatchObject({
      source: 'autoru',
      url: 'https://auto.ru/cars/used/sale/volkswagen/golf/1133655660-33749aad/',
      brand: 'Volkswagen',
      model: 'Golf',
      generation: 'IV',
      year: 1998,
      price: 180_000,
      mileage: 235_000,
      engineType: 'бензин',
      engineVolume: 1.6,
      enginePower: 101,
      transmission: 'АКПП',
      drive: 'передний',
      bodyType: 'хэтчбек',
      color: 'красный',
      city: 'Коломна',
      sellerName: 'Профессиональный продавец',
      sellerType: 'dealer',
    });
    // Из srcset берётся самое большое изображение, протокол относительный.
    expect(golf.photos?.[0]).toMatch(/^https:\/\/avatars\.avto\.ru\/.+\/1200x900$/);
  });

  it('разбирает новый автомобиль по цене со скидкой', () => {
    const kgm = items.find((i) => i.sourceId === '1133146781')!;
    expect(kgm).toMatchObject({
      brand: 'KGM',
      model: 'Korando',
      generation: null,
      year: 2025,
      price: 3_490_000,
      mileage: 0,
      engineVolume: 1.5,
      enginePower: 163,
      bodyType: 'внедорожник',
      drive: 'полный',
      color: 'чёрный',
      city: 'Калуга',
      sellerName: 'Автоград KGM Калуга',
      sellerType: 'dealer',
    });
  });

  it('отделяет поколение от модели и не приписывает тип продавца без признаков', () => {
    const camry = items.find((i) => i.sourceId === '1130983814')!;
    expect(camry).toMatchObject({
      brand: 'Toyota',
      model: 'Camry',
      generation: 'IX (XV80) China Market',
      year: 2025,
      price: 4_200_000,
      city: 'Назрань',
      sellerName: 'Рустам',
      sellerType: null,
    });
  });

  it('на пустой странице возвращает пустой список', () => {
    expect(parseAutoRuSearch('<html><body><div>Ничего не найдено</div></body></html>')).toEqual([]);
  });
});

describe('splitGeneration', () => {
  it('отделяет поколение от модели', () => {
    expect(splitGeneration('Golf IV')).toEqual({ model: 'Golf', generation: 'IV' });
    expect(splitGeneration('Camry IX (XV80) China Market')).toEqual({ model: 'Camry', generation: 'IX (XV80) China Market' });
    expect(splitGeneration('Octavia A7')).toEqual({ model: 'Octavia', generation: 'A7' });
    expect(splitGeneration('Solaris 4')).toEqual({ model: 'Solaris', generation: '4' });
    expect(splitGeneration('Trumpchi GS4 II')).toEqual({ model: 'Trumpchi GS4', generation: 'II' });
    expect(splitGeneration('Outlander XL')).toEqual({ model: 'Outlander', generation: 'XL' });
  });

  it('не трогает названия без поколения и особые случаи', () => {
    for (const model of ['Land Cruiser Prado', 'Land Cruiser 300', 'Rio X-Line', 'Tiggo 7 Pro', 'Vesta SW Cross', 'X5 xDrive', 'Model 3', 'Model Y', '3 серия', 'E 200']) {
      expect(splitGeneration(model)).toEqual({ model, generation: null });
    }
  });
});

describe('buildSearchUrls', () => {
  it('берёт первую страницу марок в городах и не использует параметры адреса', () => {
    const urls = buildSearchUrls({ ...baseConfig, brands: ['toyota', 'kia'], cities: ['moskva', 'kazan'], maxBrandsPerRun: 5 }, false);
    expect(urls).toEqual([
      'https://auto.ru/moskva/cars/toyota/used/',
      'https://auto.ru/moskva/cars/kia/used/',
      'https://auto.ru/kazan/cars/toyota/used/',
      'https://auto.ru/kazan/cars/kia/used/',
    ]);
    for (const url of urls) expect(url).not.toContain('?');
  });

  it('заменяет адреса марок и идёт по городам, если справочник не собран', () => {
    // Раньше без городов сбор шёл на `/rossiya/…`, то есть по регионам: в справочнике
    // оставалось три города, и объявления приходили не из городов. Теперь берётся
    // встроенный список городов Авто.ру.
    const urls = buildSearchUrls({ ...baseConfig, brands: ['lada', 'mercedes-benz'], region: 'rossiya', maxBrandsPerRun: 5 }, false);
    expect(urls[0]).toBe('https://auto.ru/moskva/cars/vaz/used/');
    expect(urls[1]).toBe('https://auto.ru/moskva/cars/mercedes/used/');
    expect(urls.length).toBe(AUTORU_FALLBACK_CITIES.length * 2);
    expect(urls.some((url) => url.includes('/rossiya/'))).toBe(false);
  });

  it('продолжает ротацию марок, в том числе после перезапуска процесса', async () => {
    const cfg: SourceConfig = { ...baseConfig, brands: ['toyota', 'kia', 'hyundai', 'lada'], cities: ['moskva'], maxBrandsPerRun: 2 };
    vi.resetModules();
    const first = await import('../server/parsers/autoru');
    expect(first.buildSearchUrls(cfg)).toEqual([
      'https://auto.ru/moskva/cars/toyota/used/',
      'https://auto.ru/moskva/cars/kia/used/',
    ]);
    expect(cfg.brandCursor).toBe(2);
    // План без сдвига курсора.
    expect(first.buildSearchUrls(cfg, false)[0]).toBe('https://auto.ru/moskva/cars/hyundai/used/');
    expect(cfg.brandCursor).toBe(2);

    vi.resetModules();
    const second = await import('../server/parsers/autoru');
    expect(second.buildSearchUrls(cfg)).toEqual([
      'https://auto.ru/moskva/cars/hyundai/used/',
      'https://auto.ru/moskva/cars/vaz/used/',
    ]);
    expect(cfg.brandCursor).toBe(0);
  });
});
