import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import type { SourceConfig } from '../server/parsers/types';

/**
 * Справочник Дрома: марки не должны смешиваться с городами и разделами.
 * Именно из-за такого смешения обход запрашивал `/audi/toyota/` и получал 404.
 * Тест работает на своём файле базы: справочники пишутся в SQLite.
 */
const DB_FILE = `./tmp/test-drom-catalog-${process.pid}.db`;
process.env.DB_PATH = DB_FILE;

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

    // После чистки план обхода — только настоящая марка.
    const groups = drom.buildSearchUrlGroups({ ...base, brands: ['all'], region: 'all', maxBrandsPerRun: 0 });
    expect(groups).toEqual([['https://auto.drom.ru/toyota/']]);
  });

  it('адрес, отдавший 404, больше не запрашивается', () => {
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
