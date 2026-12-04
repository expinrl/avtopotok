import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import type { SourceConfig } from '../server/parsers/types';

/**
 * Справочник Дрома: марки не должны смешиваться с городами и разделами.
 * Именно из-за такого смешения обход запрашивал `/audi/toyota/` и получал 404.
 * Тест работает на своём файле базы: справочники пишутся в SQLite.
 */
// vi.hoisted — до статических импортов, иначе config прочитает DB_PATH слишком поздно.
const DB_FILE = vi.hoisted(() => {
  const file = `./tmp/test-drom-catalog-${process.pid}.db`;
  process.env.DB_PATH = file;
  return file;
});

type DromModule = typeof import('../server/parsers/drom');
type CatalogModule = typeof import('../server/parsers/catalog');

let drom: DromModule;
let catalog: CatalogModule;

beforeAll(async () => {
  catalog = await import('../server/parsers/catalog');
  drom = await import('../server/parsers/drom');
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
  pages: 1,
  modelsPerRun: 0,
};

describe('справочник марок Дрома', () => {
  it('города из «гео» не попадают в марки', () => {
    catalog.saveCatalog('drom', 'region', [{ slug: 'moscow', name: 'Москва' }]);
    catalog.saveCatalog('drom', 'make', [
      { slug: 'toyota', name: 'Toyota', modelsCount: 42 },
      { slug: 'moscow', name: 'Москва', modelsCount: null },
      { slug: 'news', name: 'Новости', modelsCount: null },
    ]);

    expect(drom.cleanMakeCatalog()).toBe(1);
    expect(catalog.loadMakeCatalog('drom').map((m) => m.slug)).toEqual(['toyota']);

    // После чистки в марках только настоящая марка, а город берётся из справочника городов.
    const groups = drom.buildSearchUrlGroups({ ...base, brands: ['all'], region: 'all', maxBrandsPerRun: 0 });
    expect(groups).toEqual([['https://auto.drom.ru/moscow/toyota/']]);
  });

  it('марка не может стать городом обхода', () => {
    // Ровно случай из журнала: в справочнике городов лежат марки, план обхода — /audi/kia/.
    catalog.saveCatalog('drom', 'make', [
      { slug: 'audi', name: 'Audi', modelsCount: 20 },
      { slug: 'kia', name: 'Kia', modelsCount: 25 },
    ]);
    catalog.saveCatalog('drom', 'region', [
      { slug: 'kazan', name: 'Казань' },
      { slug: 'moscow', name: 'Москва' },
      { slug: 'audi', name: 'audi' },
      { slug: 'rate_car', name: 'rate car' },
    ]);

    // До чистки список городов всё равно годный: марки отсекаются на лету по справочнику марок
    // и по названию (город у Дрома — кириллицей, марка — латиницей).
    expect(drom.regionList({ ...base, region: 'all' })).toEqual(['kazan', 'moscow']);
    expect(drom.cleanRegionCatalog()).toBe(2);
    expect(catalog.loadRegionCatalog('drom').map((r) => r.slug)).toEqual(['kazan', 'moscow']);

    const groups = drom.buildSearchUrlGroups({ ...base, brands: ['kia'], region: 'all', modelsPerRun: 0 });
    expect(groups[0][0]).toBe('https://auto.drom.ru/kazan/kia/');
    for (const url of groups.flat()) expect(url).not.toMatch(/\/audi\//);
  });

  it('адрес, отдавший 404, больше не запрашивается', () => {
    drom.resetDromCaches();
    catalog.saveCatalog('drom', 'region', []);
    catalog.saveCatalog('drom', 'make', [
      { slug: 'toyota', name: 'Toyota', modelsCount: 42 },
      { slug: 'kia', name: 'Kia', modelsCount: 30 },
    ]);
    // `kia/toyota` — битая модель, которую площадка не отдаёт.
    expect(drom.rememberNotFound('https://auto.drom.ru/kia/toyota/all/page2/')).toBe('kia/toyota');

    const groups = drom.buildSearchUrlGroups({
      ...base,
      brands: ['all'],
      models: ['kia/toyota', 'kia/rio'],
      modelsPerRun: 5,
      modelPages: 1,
      maxBrandsPerRun: 0,
    });
    const urls = groups.flat();
    expect(urls).toContain('https://auto.drom.ru/toyota/');
    expect(urls).not.toContain('https://auto.drom.ru/kia/toyota/');
    // Обычная модель не задета.
    expect(urls).toContain('https://auto.drom.ru/kia/rio/');
  });
});
