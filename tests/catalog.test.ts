import { describe, expect, it } from 'vitest';
import { parseCityIndex, parseMakeCatalog } from '../server/parsers/catalog';
import { buildSearchUrls as buildAvitoUrls } from '../server/parsers/avito';
import { brandList } from '../server/parsers/autoru';
import type { SourceConfig } from '../server/parsers/types';
import * as drom from '../server/parsers/drom';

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

/**
 * Настоящие ссылки площадок (сняты с живых страниц 05.12.2026). Именно на них справочники
 * и ломались: у Авито идентификатор категории приклеен к марке через дефис, а у Дрома
 * марки собирались со страницы объявлений — и в «марки» попадали города и фильтры.
 */
describe('ссылки площадок такими, какие они есть', () => {
  it('Авито: идентификатор категории не остаётся в slug марки', () => {
    const html = `
      <a href="https://www.avito.ru/all/avtomobili/s_probegom/audi-ASgBAgICAkSGFMjmAeC2Dd6XKA?cd=1">Audi</a> 21 242
      <a href="https://www.avito.ru/all/avtomobili/s_probegom/vaz_lada-ASgBAgICAkSGFMjmAeC2DcaZKA?cd=1">ВАЗ (LADA)</a> 146 741
      <a href="https://www.avito.ru/all/avtomobili/s_probegom/mercedes-benz-ASgBAgICAkSGFMjmAeC2DeiYKA?cd=1">Mercedes-Benz</a>
      <a href="https://www.avito.ru/catalog/auto/audi-ASgBAgICAkTgtg3elyjQvA7~m9EB">Audi</a>`;
    const link = /\/avtomobili\/s_probegom\/([a-z0-9_-]+?)(?:-ASg[A-Za-z0-9]{2,})?(?:[/?#]|$)/i;
    const makes = parseMakeCatalog(html, link);
    expect(makes.map((m) => m.slug)).toEqual(['audi', 'mercedes-benz', 'vaz_lada']);
    // Страница технического каталога марками не считается: это не раздел объявлений.
    expect(makes.map((m) => m.slug)).not.toContain('auto');
  });

  it('Дром: города и фильтры выдачи — не марки', () => {
    // Страница объявлений (так собиралось раньше): города, фильтры, разделы.
    const listing = `
      <a href="https://auto.drom.ru/ufa/">Уфа</a>
      <a href="https://auto.drom.ru/chita/">Чита</a>
      <a href="https://auto.drom.ru/omsk/">Омск</a>
      <a href="https://auto.drom.ru/sochi/">Сочи</a>
      <a href="https://auto.drom.ru/region22/">Алтайский край</a>
      <a href="https://auto.drom.ru/suv/">Внедорожники</a>
      <a href="https://auto.drom.ru/gbo/">ГБО</a>
      <a href="https://auto.drom.ru/audi/">Audi</a>`;
    const bad = parseMakeCatalog(listing, /^https?:\/\/(?:www\.)?auto\.drom\.ru\/([a-z0-9_-]+)\/?(?:[?#]|$)/i);
    // Старый разбор действительно брал всё подряд — это и есть источник «марок» ufa, chita, suv.
    expect(bad.map((m) => m.slug)).toEqual(expect.arrayContaining(['ufa', 'chita', 'suv', 'gbo', 'region22']));

    // Новый: марки берутся только из технического каталога.
    const catalog = `
      <a href="https://www.drom.ru/catalog/audi/">Audi</a>
      <a href="https://www.drom.ru/catalog/mercedes-benz/">Mercedes-Benz</a>
      <a href="https://www.drom.ru/catalog/lada/">Лада</a>
      <a href="https://www.drom.ru/catalog/chinese/">Китайские авто</a>
      <a href="https://www.drom.ru/catalog/lcv/">Грузовики</a>`;
    // Проверяем настоящий разбор: каталог → марки, без баз и без служебных разделов.
    const makes = drom.parseDromCatalog(catalog, 'make', { makes: new Set(), cities: new Set() });
    expect(makes.map((m) => m.slug)).toEqual(['audi', 'lada', 'mercedes-benz']);
  });

  it('Дром: регионы — из списка «города», а не из объявлений', () => {
    const cities = `
      <a href="https://auto.drom.ru/region22/">Алтайский край</a>
      <a href="https://auto.drom.ru/moscow/">Москва</a>
      <a href="https://auto.drom.ru/spb/">Санкт-Петербург</a>
      <a href="https://auto.drom.ru/kia/">Kia</a>
      <a href="https://auto.drom.ru/rate_car/">Оценить автомобиль</a>`;
    const regions = parseCityIndex(cities, /^https?:\/\/(?:www\.)?auto\.drom\.ru\/((?:region\d+)|[a-z0-9_-]+)\/?(?:[?#]|$)/i);
    // «Оценить автомобиль» и марка Kia городом не считаются.
    expect(regions.map((r) => r.slug)).toEqual(['moscow', 'region22', 'spb']);
    expect(regions.find((r) => r.slug === 'region22')?.name).toBe('Алтайский край');
  });

  it('берёт название отдельной строкой — иначе в справочнике остаётся 43 города', () => {
    // Разметка страницы `/cities/` Дрома: подпись стоит не в ссылке, а рядом с ней
    // (`<li><a href="/region76/"></a><span>Ярославская область</span><i>4280</i></li>`).
    // Раньше такие области считались «без названия» и отбрасывались вместе с городами.
    const html = `
      <ul>
        <li><a href="https://auto.drom.ru/region76/"></a><span>Ярославская область</span><i>4280</i></li>
        <li><div><a href="https://auto.drom.ru/region50/"><b>Московская область</b></a>20539</div></li>
        <li><a href="https://auto.drom.ru/moscow/">Москва</a></li>
      </ul>`;
    const regions = parseCityIndex(html, /^https?:\/\/(?:www\.)?auto\.drom\.ru\/((?:region\d+)|[a-z0-9_-]+)\/?(?:[?#]|$)/i);
    expect(regions).toEqual([
      { slug: 'moscow', name: 'Москва' },
      { slug: 'region50', name: 'Московская область' },
      { slug: 'region76', name: 'Ярославская область' },
    ]);
  });
});
