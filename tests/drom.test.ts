import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildSearchUrlGroups,
  modelCountsFromUrls,
  modelSlugsFromUrls,
  modelStartPage,
  normalizeDromPhoto,
  parseDromDetail,
  parseDromSearch,
} from '../server/parsers/drom';
import type { SourceConfig } from '../server/parsers/types';

/**
 * Своя база на файл: тесты не должны видеть справочники, которые записали другие файлы тестов
 * (иначе план обхода зависит от порядка запуска — так и было: «город kazan» из чужого теста).
 */
// vi.hoisted выполняется до статических импортов: иначе config прочитает DB_PATH уже после
// того, как модуль drom загрузился, и тест возьмёт рабочую базу data/avtopotok.db.
const DB_FILE = vi.hoisted(() => {
  const file = `./tmp/test-drom-${process.pid}.db`;
  process.env.DB_PATH = file;
  return file;
});

afterAll(async () => {
  const { closeDb } = await import('../server/db');
  closeDb();
  const { rmSync } = await import('node:fs');
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_FILE}${suffix}`, { force: true });
});

const baseConfig: SourceConfig = {
  enabled: true,
  intervalMinutes: 20,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
};

const search = readFileSync(new URL('./fixtures/drom-search.html', import.meta.url), 'utf8');
const detail = readFileSync(new URL('./fixtures/drom-detail.html', import.meta.url), 'utf8');

describe('parseDromSearch', () => {
  const items = parseDromSearch(search, new Date('2025-05-10T12:00:00.000Z'));

  it('находит объявления на странице', () => {
    expect(items.length).toBe(3);
  });

  it('извлекает основные поля', () => {
    const first = items[0];
    expect(first.source).toBe('drom');
    expect(first.sourceId).toBe('597143576');
    expect(first.url).toBe('https://auto.drom.ru/moscow/toyota/camry/597143576.html');
    expect(first.brand).toBe('Toyota');
    expect(first.model).toBe('Camry');
    expect(first.year).toBe(2015);
    expect(first.price).toBe(1599000);
    expect(first.mileage).toBe(167000);
    expect(first.engineVolume).toBe(2.5);
    expect(first.enginePower).toBe(181);
    expect(first.engineType).toBe('бензин');
    expect(first.transmission).toBe('АКПП');
    expect(first.drive).toBe('передний');
    expect(first.city).toBe('Москва');
    expect(first.region).toBe('Москва');
    expect((first.photos ?? []).length).toBeGreaterThan(0);
    expect(first.publishedAt).toBe('2025-05-10T12:00:00.000Z');
  });

  it('берёт данные из JSON-LD, если их нет в карточке', () => {
    const second = items[1];
    expect(second.year).toBe(2017);
    expect(second.price).toBe(2250000);
    expect(second.mileage).toBe(209000);
    expect(second.city).toBe('Москва');
  });

  it('определяет регион по городу', () => {
    const third = items[2];
    expect(third.city).toBe('Курган');
    expect(third.region).toBe('Курганская область');
    expect(third.price).toBe(2350000);
  });
});

describe('parseDromDetail', () => {
  const details = parseDromDetail(detail);

  it('извлекает характеристики', () => {
    expect(details.year).toBe(2015);
    expect(details.engineType).toBe('бензин');
    expect(details.engineVolume).toBe(2.5);
    expect(details.enginePower).toBe(181);
    expect(details.transmission).toBe('АКПП');
    expect(details.drive).toBe('передний');
    expect(details.bodyType).toBe('седан');
    expect(details.color).toBe('белый');
    expect(details.mileage).toBe(167000);
    expect(details.owners).toBe(1);
    expect(details.generation).toContain('поколение');
  });

  it('извлекает описание, продавца и город', () => {
    expect(details.description).toBeTruthy();
    expect(details.description!.length).toBeGreaterThan(50);
    expect(details.sellerType).toBe('dealer');
    expect(details.sellerName).toContain('PROFFIT');
    expect(details.city).toBe('Москва');
  });

  it('собирает фотографии и отчёт по VIN', () => {
    expect(details.photos!.length).toBeGreaterThan(1);
    expect(details.photos!.every((p) => p.includes('/gen600.'))).toBe(true);
    expect(details.vin).toMatch(/\*/);
    expect(details.vinReport).toEqual([
      { text: 'Характеристики совпадают с ПТС', status: 'ok' },
      { text: '2 записи о регистрации', status: 'ok' },
    ]);
  });
});

describe('normalizeDromPhoto', () => {
  it('приводит размер изображения к 600px', () => {
    expect(normalizeDromPhoto('https://s31.auto.drom.ru/photo/v2/abc/gen1200.jpg')).toBe(
      'https://s31.auto.drom.ru/photo/v2/abc/gen600.jpg',
    );
    expect(normalizeDromPhoto('https://s31.auto.drom.ru/photo/v2/abc/gen272wb.jpg')).toBe(
      'https://s31.auto.drom.ru/photo/v2/abc/gen600.jpg',
    );
  });
});

describe('buildSearchUrlGroups', () => {
  it('использует пагинацию в пути и не добавляет query-параметры', () => {
    const groups = buildSearchUrlGroups({ ...baseConfig, brands: ['kia'], pages: 3 });
    expect(groups).toEqual([
      [
        'https://auto.drom.ru/kia/',
        'https://auto.drom.ru/kia/all/page2/',
        'https://auto.drom.ru/kia/all/page3/',
      ],
    ]);
    for (const url of groups.flat()) expect(url).not.toContain('?');
  });

  it('ограничивает число марок за запуск и продолжает по кругу', () => {
    const cfg = { ...baseConfig, brands: ['toyota', 'kia', 'hyundai', 'lada'], pages: 1, maxBrandsPerRun: 2 };
    const first = buildSearchUrlGroups(cfg, true).map((g) => g[0]);
    const second = buildSearchUrlGroups(cfg, true).map((g) => g[0]);
    const third = buildSearchUrlGroups(cfg, true).map((g) => g[0]);
    expect(first).toHaveLength(2);
    expect(second).not.toEqual(first);
    expect(third).toEqual(first);
    expect(new Set([...first, ...second]).size).toBe(4);
  });

  it('продолжает ротацию после перезапуска процесса', async () => {
    const cfg: SourceConfig = { ...baseConfig, brands: ['toyota', 'kia', 'hyundai', 'lada'], pages: 1, maxBrandsPerRun: 1 };
    vi.resetModules();
    const first = await import('../server/parsers/drom');
    expect(first.buildSearchUrlGroups(cfg, true)[0][0]).toBe('https://auto.drom.ru/toyota/');
    expect(cfg.brandCursor).toBe(1);

    // Новый процесс: модуль загружается заново и берёт курсор из конфигурации источника.
    vi.resetModules();
    const second = await import('../server/parsers/drom');
    expect(second.buildSearchUrlGroups(cfg, true)[0][0]).toBe('https://auto.drom.ru/kia/');
    expect(cfg.brandCursor).toBe(2);

    // План (advance = false) показывает следующую марку и не сдвигает курсор.
    expect(second.buildSearchUrlGroups(cfg, false)[0][0]).toBe('https://auto.drom.ru/hyundai/');
    expect(cfg.brandCursor).toBe(2);
  });

  it('берёт все марки при maxBrandsPerRun = 0', () => {
    const brands = ['toyota', 'kia', 'hyundai'];
    expect(buildSearchUrlGroups({ ...baseConfig, brands, pages: 1, maxBrandsPerRun: 0 })).toHaveLength(3);
  });
});

describe('parseDromDetail: встроенные стили', () => {
  it('не подмешивает текст <style> в описание', () => {
    const html = `
      <html><head><style>.css-abc{color:var(--text-secondary);}</style></head>
      <body>
        <div data-ftid="bulletin-description">
          <div data-ftid="info-full">
            <style>.css-1niffi6{color:var(--text-secondary);}</style>Дополнительно: Один владелец, обслуживался у дилера.
          </div>
        </div>
      </body></html>`;
    const parsed = parseDromDetail(html);
    expect(parsed.description).toBe('Один владелец, обслуживался у дилера.');
    expect(parsed.description).not.toContain('css-');
  });
});

describe('modelSlugsFromUrls', () => {
  const urls = [
    'https://auto.drom.ru/moscow/kia/sportage/926653992.html',
    'https://auto.drom.ru/toyota/camry/597143576.html',
    'https://auto.drom.ru/omsk/kia/sportage/930887505.html',
    'https://auto.drom.ru/kia/all/123.html',
    'https://auto.ru/cars/used/sale/bmw/x5/1130241703/',
    'https://auto.drom.ru/kia/rio/',
  ];

  it('достаёт марку и модель из URL с регионом и без него', () => {
    expect(modelCountsFromUrls(urls)).toEqual([
      { brand: 'kia', model: 'sportage', count: 2 },
      { brand: 'toyota', model: 'camry', count: 1 },
    ]);
  });

  it('сортирует модели по числу собранных объявлений', () => {
    expect(modelSlugsFromUrls(urls)).toEqual([
      ['kia', 'sportage'],
      ['toyota', 'camry'],
    ]);
  });

  it('вычисляет страницу, с которой нужно продолжать сбор модели', () => {
    expect(modelStartPage(0)).toBe(1);
    expect(modelStartPage(19)).toBe(1);
    expect(modelStartPage(20)).toBe(2);
    expect(modelStartPage(45)).toBe(3);
    expect(modelStartPage(200)).toBe(11);
  });
});

describe('buildSearchUrlGroups', () => {
  it('добавляет страницы моделей из настройки models', () => {
    const groups = buildSearchUrlGroups({
      ...baseConfig,
      brands: ['kia'],
      pages: 2,
      models: ['kia/rio', 'kia/sportage'],
      modelsPerRun: 1,
      modelPages: 2,
    });
    expect(groups).toEqual([
      ['https://auto.drom.ru/kia/', 'https://auto.drom.ru/kia/all/page2/'],
      ['https://auto.drom.ru/kia/rio/', 'https://auto.drom.ru/kia/rio/all/page2/'],
    ]);
  });

  it('не выходит за пределы 10 страниц модели', () => {
    const groups = buildSearchUrlGroups({
      ...baseConfig,
      brands: ['kia'],
      pages: 1,
      models: ['kia/rio/8'],
      modelsPerRun: 1,
      modelPages: 5,
    });
    expect(groups[1]).toEqual([
      'https://auto.drom.ru/kia/rio/all/page8/',
      'https://auto.drom.ru/kia/rio/all/page9/',
      'https://auto.drom.ru/kia/rio/all/page10/',
    ]);
  });
});
