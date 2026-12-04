import { describe, expect, it } from 'vitest';
import {
  avitoMakeSlug,
  autoruMakeSlug,
  DEFAULT_BRANDS,
  dromMakeSlug,
} from '../server/parsers/brands';
import { buildSearchUrls as buildAvitoUrls } from '../server/parsers/avito';
import { buildSearchUrls as buildAutoruUrls, brandList } from '../server/parsers/autoru';
import { buildSearchUrlGroups } from '../server/parsers/drom';
import type { SourceConfig } from '../server/parsers/types';

const base: SourceConfig = {
  enabled: true,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
  region: 'all',
  pages: 1,
  brands: ['all'],
  maxBrandsPerRun: 1,
};

describe('перевод slug-ов марок', () => {
  it('Авито: lada → vaz_lada, mercedes → mercedes-benz', () => {
    expect(avitoMakeSlug('lada')).toBe('vaz_lada');
    expect(avitoMakeSlug('mercedes')).toBe('mercedes-benz');
    expect(avitoMakeSlug('moscvitch')).toBe('moskvich');
    expect(avitoMakeSlug('toyota')).toBe('toyota');
  });

  it('Авто.ру: lada → vaz, mercedes-benz → mercedes', () => {
    expect(autoruMakeSlug('lada')).toBe('vaz');
    expect(autoruMakeSlug('mercedes-benz')).toBe('mercedes');
    expect(autoruMakeSlug('cheryexeed')).toBe('exeed');
    expect(autoruMakeSlug('toyota')).toBe('toyota');
  });

  it('Дром: дефисы заменяются подчёркиваниями, посторонние символы отбрасываются', () => {
    expect(dromMakeSlug('mercedes-benz')).toBe('mercedes_benz');
    expect(dromMakeSlug('land-rover')).toBe('land_rover');
    expect(dromMakeSlug(' BMW ')).toBe('bmw');
    expect(dromMakeSlug('кириллица')).toBe('');
  });

  it('встроенный список не содержит «all» и повторов', () => {
    expect(DEFAULT_BRANDS).not.toContain('all');
    expect(new Set(DEFAULT_BRANDS).size).toBe(DEFAULT_BRANDS.length);
    expect(DEFAULT_BRANDS.length).toBeGreaterThan(40);
  });
});

describe('адреса каталога у каждой площадки', () => {
  it('Авито: марки из каталога переводятся в свои slug-и', () => {
    const urls = buildAvitoUrls({ ...base, brands: ['land-rover', 'ssang-yong'], maxBrandsPerRun: 0 }, false);
    expect(urls).toEqual([
      'https://www.avito.ru/all/avtomobili/s_probegom/land_rover',
      'https://www.avito.ru/all/avtomobili/s_probegom/ssang_yong',
    ]);
  });

  it('Авто.ру: марки из каталога переводятся в свои slug-и', () => {
    const urls = buildAutoruUrls({ ...base, cities: ['rossiya'], brands: ['lada', 'mercedes'], maxBrandsPerRun: 0 }, false);
    expect(urls).toEqual([
      'https://auto.ru/rossiya/cars/vaz/used/',
      'https://auto.ru/rossiya/cars/mercedes/used/',
    ]);
  });

  it('Дром: марки из каталога не ломают адрес (дефис → подчёркивание)', () => {
    const groups = buildSearchUrlGroups({ ...base, brands: ['mercedes-benz'], maxBrandsPerRun: 1, pages: 1 });
    const urls = groups.flat();
    expect(urls.length).toBeGreaterThan(0);
    expect(urls[0]).toContain('mercedes_benz');
    expect(urls[0]).not.toContain('mercedes-benz');
  });

  it('«все марки» дают очередь не только из настроек', () => {
    // Каталога в тестовой базе нет — берётся встроенный список, и он больше явного списка.
    expect(brandList({ ...base, brands: ['all'] }).length).toBe(DEFAULT_BRANDS.length);
    expect(buildAvitoUrls({ ...base, brands: ['all'], maxBrandsPerRun: 0 }, false).length).toBeGreaterThan(40);
  });
});

describe('настройки источника после отказа от Apify', () => {
  it('у Авито и Авто.ру нет режима и токена, но есть лимит объявлений', async () => {
    const { avitoAdapter } = await import('../server/parsers/avito');
    const { autoruAdapter } = await import('../server/parsers/autoru');
    for (const adapter of [avitoAdapter, autoruAdapter]) {
      expect(adapter.defaultConfig).not.toHaveProperty('mode');
      expect(adapter.defaultConfig).not.toHaveProperty('actor');
      expect(adapter.defaultConfig).not.toHaveProperty('includeDetails');
      expect(adapter.defaultConfig).toHaveProperty('maxItemsPerRun');
      expect(adapter.defaultConfig.brands).toBe(DEFAULT_BRANDS);
    }
  });

  it('источник доступен без токена: нужен только браузер и прокси', async () => {
    const { avitoAdapter } = await import('../server/parsers/avito');
    const availability = avitoAdapter.availability?.(base);
    expect(availability?.ok).toBe(true);
    expect(availability?.hint).toBeTruthy();
  });
});
