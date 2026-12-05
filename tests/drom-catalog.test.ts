import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import type { SourceConfig } from '../server/parsers/types';
import * as drom from '../server/parsers/drom';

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

let catalog: CatalogModule;

beforeAll(async () => {
  catalog = await import('../server/parsers/catalog');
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

  it('город обхода меняется от запуска к запуску и курсор сохраняется', () => {
    catalog.saveCatalog('drom', 'region', [
      { slug: 'kazan', name: 'Казань' },
      { slug: 'moscow', name: 'Москва' },
    ]);
    catalog.saveCatalog('drom', 'make', [{ slug: 'kia', name: 'Kia', modelsCount: 30 }]);
    const cfg = { ...base, brands: ['kia'], region: 'all', modelsPerRun: 0, pages: 1 };
    // Каждый запуск берёт следующий город: иначе второй город не собирался бы никогда.
    const first = drom.buildSearchUrlGroups(cfg, true)[0][0];
    const second = drom.buildSearchUrlGroups(cfg, true)[0][0];
    expect(first).toMatch(/^https:\/\/auto\.drom\.ru\/(kazan|moscow)\/kia\/$/);
    expect(second).not.toBe(first);
    // Курсор лежит в конфигурации: именно его runSource сохраняет между запусками.
    expect(typeof (cfg as Record<string, unknown>).regionCursor).toBe('number');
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

describe('регионы Дрома', () => {
  it('Москва и Петербург — города, а не служебные пути', () => {
    // Их вычёркивал общий список «не марка»: в справочник они не попадали вообще.
    const html = `
      <a href="https://auto.drom.ru/moscow/">Москва</a>
      <a href="https://auto.drom.ru/spb/">Санкт-Петербург</a>
      <a href="https://auto.drom.ru/region22/">Алтайский край</a>
      <a href="https://auto.drom.ru/kia/">Kia</a>
      <a href="https://auto.drom.ru/markets/">Автомобильные рынки</a>
      <a href="https://auto.drom.ru/region701/">Минск</a>
      <a href="https://auto.drom.ru/region502/">Алматы</a>`;
    const regions = drom.parseDromCatalog(html, 'region', { makes: new Set(['kia']), cities: new Set() });
    // Казахстан (region5xx) и Беларусь (region7xx) в обход России не идут.
    expect(regions.map((r) => r.slug)).toEqual(['moscow', 'region22', 'spb']);
  });

  it('план обхода — город/область + марка, без «города из марки»', () => {
    catalog.saveCatalog('drom', 'region', [
      { slug: 'moscow', name: 'Москва' },
      { slug: 'region22', name: 'Алтайский край' },
    ]);
    catalog.saveCatalog('drom', 'make', [{ slug: 'kia', name: 'Kia', modelsCount: 30 }]);
    // Порядок — по названию, а не по slug: словарь города смотрит по человеческому имени.
    expect(drom.regionList({ ...base, region: 'all' })).toEqual(['region22', 'moscow']);
    const groups = drom.buildSearchUrlGroups({ ...base, brands: ['kia'], region: 'all', modelsPerRun: 0 });
    expect(groups[0][0]).toMatch(/^https:\/\/auto\.drom\.ru\/(moscow|region22)\/kia\/$/);
  });
});
