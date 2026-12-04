import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import type { SourceConfig } from '../server/parsers/types';

/**
 * Тест пишет справочники в базу, поэтому работает на своём файле SQLite: иначе остальные
 * тесты (адреса Дрома, Авито и Авто.ру) увидели бы чужие марки и города.
 */
const DB_FILE = `./tmp/test-catalog-source-${process.pid}.db`;
process.env.DB_PATH = DB_FILE;

type CatalogModule = typeof import('../server/parsers/catalog');
type AvitoModule = typeof import('../server/parsers/avito');
type AutoruModule = typeof import('../server/parsers/autoru');
type DromModule = typeof import('../server/parsers/drom');

let catalog: CatalogModule;
let avito: AvitoModule;
let autoru: AutoruModule;
let drom: DromModule;
let DEFAULT_BRANDS: string[];

beforeAll(async () => {
  // Импорты — после установки DB_PATH: config читает путь при загрузке модуля.
  catalog = await import('../server/parsers/catalog');
  avito = await import('../server/parsers/avito');
  autoru = await import('../server/parsers/autoru');
  drom = await import('../server/parsers/drom');
  DEFAULT_BRANDS = (await import('../server/parsers/brands')).DEFAULT_BRANDS;
});

afterAll(async () => {
  const { closeDb } = await import('../server/db');
  closeDb();
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_FILE}${suffix}`, { force: true });
});

const base: SourceConfig = {
  enabled: true,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
  region: 'all',
  pages: 1,
  brands: ['all'],
  maxBrandsPerRun: 0,
};

describe('каталог марок площадки', () => {
  it('Авто.ру: ссылки вида /catalog/cars/<марка>/', () => {
    const html = `
      <a href="/catalog/cars/bmw/">BMW 69 моделей</a>
      <a href="/catalog/cars/lada/">Lada 43 модели</a>
      <a href="/catalog/cars/all/">Все марки</a>
      <a href="/catalog/cars/used/">С пробегом</a>`;
    const makes = catalog.parseMakeCatalog(html, /\/catalog\/cars\/([a-z0-9_-]+)\//i);
    expect(makes.map((m) => m.slug)).toEqual(['bmw', 'lada']);
    expect(makes.find((m) => m.slug === 'bmw')).toMatchObject({ name: 'BMW', modelsCount: 69 });
  });

  it('Авито: марки берутся из адресов раздела «Автомобили с пробегом»', () => {
    const html = `
      <a href="/all/avtomobili/s_probegom/bmw">BMW</a>
      <a href="/all/avtomobili/s_probegom/vaz_lada">LADA (ВАЗ)</a>
      <a href="/all/avtomobili/s_probegom/mercedes-benz?p=2">Mercedes-Benz</a>
      <a href="/all/avtomobili/s_probegom">Все марки</a>`;
    const makes = catalog.parseMakeCatalog(html, /\/avtomobili\/s_probegom\/([a-z0-9_-]+)\/?(?:[?#]|$)/i);
    expect(makes.map((m) => m.slug)).toEqual(['bmw', 'mercedes-benz', 'vaz_lada']);
  });

  it('Дром: марки берутся из адресов каталога, служебные разделы отбрасываются', () => {
    const html = `
      <a href="https://auto.drom.ru/toyota/">Toyota</a>
      <a href="https://auto.drom.ru/mercedes_benz/">Mercedes-Benz</a>
      <a href="https://auto.drom.ru/geo/">Города</a>`;
    // Разбор ссылок общий; фильтр служебных путей — в адаптере Дрома (NOT_A_MAKE).
    const makes = catalog.parseMakeCatalog(html, /^https?:\/\/(?:www\.)?auto\.drom\.ru\/([a-z0-9_-]+)\/?/i);
    expect(makes.map((m) => m.slug)).toEqual(['geo', 'mercedes_benz', 'toyota']);
  });

  it('дубли и мусорные ссылки в каталог не попадают', () => {
    const html = `
      <a href="/catalog/cars/bmw/">BMW</a>
      <a href="/catalog/cars/bmw/3er/">BMW 3 серия</a>
      <a href="/catalog/cars/new/">Новые</a>`;
    expect(catalog.parseMakeCatalog(html, /\/catalog\/cars\/([a-z0-9_-]+)\//i).map((m) => m.slug)).toEqual(['bmw']);
  });
});

describe('справочник городов площадки', () => {
  it('Авто.ру: город — первый сегмент адреса списка', () => {
    const html = `
      <a href="https://auto.ru/moskva/cars/">Москва</a>
      <a href="https://auto.ru/sankt-peterburg/cars/">Санкт-Петербург</a>
      <a href="https://auto.ru/cars/used/">Все объявления</a>`;
    const cities = catalog.parseRegionCatalog(html, /auto\.ru\/([a-z0-9_-]+)\/cars\//i);
    expect(cities.map((c) => c.slug)).toEqual(['moskva', 'sankt-peterburg']);
  });

  it('Авито: город — первый сегмент пути списка', () => {
    const html = `
      <a href="/moskva/avtomobili">Москва</a>
      <a href="/kazan/avtomobili?s=1">Казань</a>
      <a href="/brands/avtostradamsk">Дилер</a>`;
    const regions = catalog.parseRegionCatalog(html, /^https?:\/\/(?:www\.)?avito\.ru\/([a-z0-9_-]+)\/avtomobili\//i);
    // Относительные пути домена не имеют — их приводит к абсолютным вызывающая сторона.
    expect(regions).toHaveLength(0);
    const absolute = catalog.parseRegionCatalog(html.replace(/href="\//g, 'href="https://www.avito.ru/'), /^https?:\/\/(?:www\.)?avito\.ru\/([a-z0-9_-]+)\/avtomobili/i);
    expect(absolute.map((r) => r.slug)).toEqual(['kazan', 'moskva']);
  });
});

describe('обход идёт по спискам площадки, а не по встроенным', () => {
  it('сохранённый каталог подменяет встроенный список марок', () => {
    catalog.saveCatalog('autoru', 'make', [
      { slug: 'bmw', name: 'BMW' },
      { slug: 'kia', name: 'Kia' },
    ]);
    const brands = autoru.brandList({ ...base, brands: ['all'] });
    expect(brands).toEqual(['bmw', 'kia']);
    expect(brands).not.toEqual(DEFAULT_BRANDS);
    expect(catalog.loadMakeCatalog('autoru').map((m) => m.slug)).toEqual(['bmw', 'kia']);
  });

  it('сохранённые города подменяют встроенный список городов', () => {
    catalog.saveCatalog('autoru', 'region', [
      { slug: 'moskva', name: 'Москва' },
      { slug: 'kazan', name: 'Казань' },
    ]);
    expect(autoru.cityList({ ...base, cities: [] })).toEqual(['kazan', 'moskva']);
    const urls = autoru.buildSearchUrls({ ...base, cities: [], brands: ['kia'] }, false);
    expect(urls).toEqual(['https://auto.ru/kazan/cars/kia/used/', 'https://auto.ru/moskva/cars/kia/used/']);

    catalog.saveCatalog('avito', 'region', [{ slug: 'kazan', name: 'Казань' }]);
    expect(avito.regionList({ ...base, region: 'all' })).toEqual(['kazan']);
    expect(avito.buildSearchUrls({ ...base, region: 'all', brands: ['kia'] }, false)[0]).toBe(
      'https://www.avito.ru/kazan/avtomobili/s_probegom/kia',
    );

    catalog.saveCatalog('drom', 'region', [{ slug: 'moscow', name: 'Москва' }]);
    expect(drom.regionList({ ...base, region: 'all' })).toEqual(['moscow']);
    expect(drom.buildSearchUrlGroups({ ...base, region: 'all', brands: ['kia'], pages: 1, modelsPerRun: 0 })[0][0]).toBe(
      'https://auto.drom.ru/moscow/kia/',
    );
    expect(catalog.loadRegionCatalog('drom')).toHaveLength(1);
  });

  it('явный город в настройках важнее справочника', () => {
    catalog.saveCatalog('autoru', 'region', [{ slug: 'moskva', name: 'Москва' }]);
    expect(autoru.cityList({ ...base, cities: ['spb'] })).toEqual(['spb']);
    expect(avito.regionList({ ...base, region: 'kazan' })).toEqual(['kazan']);
    expect(drom.regionList({ ...base, region: 'sochi' })).toEqual(['sochi']);
  });

  it('без справочника работают встроенные значения', () => {
    // В тестовой базе справочники других площадок не заполнялись — проверяем на demo.
    expect(catalog.loadMakeCatalog('demo')).toEqual([]);
    expect(catalog.loadRegionCatalog('demo')).toEqual([]);
  });
});
