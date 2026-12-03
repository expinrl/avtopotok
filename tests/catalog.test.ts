import { describe, expect, it } from 'vitest';
import { parseMakeCatalog } from '../server/parsers/catalog';
import { buildSearchUrls as buildAvitoUrls } from '../server/parsers/avito';
import { brandList } from '../server/parsers/autoru';
import type { SourceConfig } from '../server/parsers/types';

/** Каталог авто.ру: карточки-ссылки вида `/catalog/cars/<марка>/`. */
const catalog = `
<html><body>
<div class="catalog">
  <a href="/catalog/cars/lada/">Lada 43 модели</a>
  <a href="/catalog/cars/bmw/">BMW 69 моделей</a>
  <a href="/catalog/cars/mercedes/">Mercedes-Benz 120 моделей</a>
  <a href="/catalog/cars/moskvich/">Москвич</a>
  <a href="/catalog/cars/all/">Все марки</a>
  <a href="/cars/used/">С пробегом</a>
  <a href="/cars/used/bmw/">BMW с пробегом</a>
</div>
</body></html>`;

describe('parseMakeCatalog', () => {
  it('достаёт марки из каталога и отбрасывает служебные ссылки', () => {
    const makes = parseMakeCatalog(catalog).map((m) => m.slug);
    expect(makes).toEqual(['bmw', 'lada', 'mercedes', 'moskvich']);
  });

  it('берёт счётчик моделей и название без числа', () => {
    const bmw = parseMakeCatalog(catalog).find((m) => m.slug === 'bmw');
    expect(bmw).toMatchObject({ name: 'BMW', modelsCount: 69 });
    const moskvich = parseMakeCatalog(catalog).find((m) => m.slug === 'moskvich');
    expect(moskvich).toMatchObject({ name: 'Москвич', modelsCount: null });
  });

  it('разбирает марки из состояния страницы, если ссылок нет', () => {
    const state = `<script>window.__INITIAL_STATE__ = {"marks":[{"code":"audi","name":"Audi"},{"code":"kia","name":"Kia"}]};</script>`;
    expect(parseMakeCatalog(state).map((m) => m.slug)).toEqual(['audi', 'kia']);
  });

  it('на пустой странице возвращает пустой список', () => {
    expect(parseMakeCatalog('<html></html>')).toEqual([]);
  });
});

const autoruConfig: SourceConfig = {
  enabled: true,
  intervalMinutes: 30,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
  region: 'rossiya',
  pages: 1,
  mode: 'direct',
  brands: ['all'],
  cities: ['rossiya'],
  maxBrandsPerRun: 1,
};

const avitoConfig: SourceConfig = {
  enabled: true,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
  region: 'all',
  pages: 1,
  mode: 'direct',
  brands: ['all'],
  maxBrandsPerRun: 1,
};

describe('обход по всему каталогу', () => {
  it('«все марки» — это не список из настроек, а каталог', () => {
    // В тестовой базе каталога нет, поэтому берётся встроенный список марок Авто.ру.
    const brands = brandList(autoruConfig);
    expect(brands.length).toBeGreaterThan(40);
    expect(brands).toContain('toyota');
    expect(brands).not.toContain('all');
  });

  it('явный список марок имеет приоритет над каталогом', () => {
    expect(brandList({ ...autoruConfig, brands: ['kia', 'bmw'] })).toEqual(['kia', 'bmw']);
  });

  it('Авито: марки переводятся в свои slug\'и, «all» не попадает в адрес', () => {
    // Каталог пуст → берётся встроенный список марок, но «all» в адрес не попадает.
    const urls = buildAvitoUrls({ ...avitoConfig, brands: ['all'] }, false);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/s_probegom\/[a-z0-9_]+$/);
    // Сколько марок за запуск: `maxBrandsPerRun: 0` — все марки сразу.
    const everything = buildAvitoUrls({ ...avitoConfig, brands: ['all'], maxBrandsPerRun: 0 }, false);
    expect(everything.length).toBeGreaterThan(40);
    const lada = buildAvitoUrls({ ...avitoConfig, brands: ['lada'] }, false);
    expect(lada[0]).toBe('https://www.avito.ru/all/avtomobili/s_probegom/vaz_lada');
  });
});
