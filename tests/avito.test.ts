import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SourceConfig } from '../server/parsers/types';
import {
  buildSearchUrls,
  parseAvitoDetail,
  parseAvitoLocation,
  parseAvitoSearch,
  parseAvitoTitle,
} from '../server/parsers/avito';

/**
 * Синтетический фрагмент вёрстки списка Авито по описанию 2026 года (не снимок живой страницы):
 * карточки `[data-marker="item"][data-item-id]`, цена в тексте и в `itemprop="price"`,
 * локация `item-location`, параметры `item-specific-params`, карусель рекомендаций
 * с теми же маркерами внутри сетки.
 */
const search = `
<html><body>
<div data-marker="items">
  <div data-marker="item" data-item-id="8123456789">
    <h3 data-marker="item-title"><a class="snippet-link" itemprop="url" href="/moskva/avtomobili/bmw_5_seriya_2013_8123456789">BMW 5 серия, 2013</a></h3>
    <span data-marker="item-price" itemprop="price" content="1157000">1 157 000 ₽</span>
    <div data-marker="item-specific-params">190 000 км, 2.0 л, 184 л.с., бензин, АКПП, седан, полный привод, чёрный</div>
    <div data-marker="item-location">Москва, р-н Центральный</div>
    <div data-marker="item-date">Сегодня</div>
    <img src="https://img.avito.st/image/1/abc/320x240" srcset="https://img.avito.st/image/1/abc/320x240 320w, https://img.avito.st/image/1/abc/1280x960 1280w" alt="BMW 5 серия, 2013">
  </div>
  <div data-marker="item" data-item-id="7987654321">
    <a data-marker="item-title" itemprop="url" href="/kazan/avtomobili/kia_rio_2018_7987654321">Kia Rio, 2018</a>
    <span itemprop="price" content="890000">890 000 ₽</span>
    <div data-marker="item-specific-params">75 000 км, 1.6 л, 123 л.с., бензин, МКПП, седан, передний привод, белый</div>
    <div data-marker="item-location">Казань</div>
    <img src="https://img.avito.st/image/1/def/320x240" alt="Kia Rio, 2018">
  </div>
  <div data-marker="itemsCarousel">
    <div data-marker="item" data-item-id="7000000000">
      <a data-marker="item-title" href="/moskva/avtomobili/lada_vesta_2021_7000000000">Lada Vesta, 2021</a>
      <span data-marker="item-price">1 000 000 ₽</span>
    </div>
  </div>
</div>
</body></html>`;

describe('parseAvitoSearch', () => {
  const items = parseAvitoSearch(search, new Date('2026-12-03T12:00:00.000Z'));

  it('разбирает карточки и пропускает карусель рекомендаций', () => {
    expect(items.map((i) => i.sourceId)).toEqual(['8123456789', '7987654321']);
  });

  it('берёт id, цену и параметры из карточки', () => {
    const bmw = items[0];
    expect(bmw).toMatchObject({
      source: 'avito',
      url: 'https://www.avito.ru/moskva/avtomobili/bmw_5_seriya_2013_8123456789',
      brand: 'BMW',
      model: '5 Серия',
      year: 2013,
      price: 1_157_000,
      mileage: 190_000,
      engineVolume: 2,
      enginePower: 184,
      engineType: 'бензин',
      transmission: 'АКПП',
      bodyType: 'седан',
      drive: 'полный',
      color: 'чёрный',
      city: 'Москва',
      region: 'Москва',
      publishedAt: '2026-12-03T12:00:00.000Z',
    });
    expect(bmw.photos?.[0]).toBe('https://img.avito.st/image/1/abc/1280x960');
  });

  it('понимает маркер на ссылке и цену только из микроразметки', () => {
    expect(items[1]).toMatchObject({ brand: 'Kia', model: 'Rio', year: 2018, price: 890_000, city: 'Казань' });
  });

  it('не считает станцию метро городом', () => {
    const metro = search.replace('Москва, р-н Центральный', 'Багратионовская, 6–10 мин.');
    expect(parseAvitoSearch(metro)[0]).toMatchObject({ city: null, region: null });
  });
});

describe('parseAvitoDetail', () => {
  const detail = `
  <html><body>
    <h1 data-marker="item-view/title-info">BMW 5 серия, 2013</h1>
    <span data-marker="item-view/item-price" content="1157000"></span>
    <ul data-marker="item-view/params-list">
      <li>Год выпуска: 2013</li>
      <li>Пробег: 190 000 км</li>
      <li>Тип кузова: седан</li>
      <li>Цвет: чёрный</li>
      <li>Двигатель: 2.0 л, 184 л.с., бензин</li>
      <li>Коробка передач: автомат</li>
      <li>Привод: полный</li>
      <li>Владельцев: 2</li>
    </ul>
    <div data-marker="item-view/item-description">Собственник, вложений не требует.</div>
    <div data-marker="item-view/item-address">Москва, ул. Тверская</div>
    <div data-marker="item-view/seller-info"><span data-marker="seller-info/name">Автосалон</span></div>
    <div data-marker="image-frame/gallery"><img src="https://img.avito.st/image/1/abc/1280x960"></div>
  </body></html>`;

  it('собирает характеристики, описание, адрес и продавца', () => {
    const item = parseAvitoDetail(detail);
    expect(item).toMatchObject({
      year: 2013,
      mileage: 190_000,
      bodyType: 'седан',
      color: 'чёрный',
      engineVolume: 2,
      enginePower: 184,
      engineType: 'бензин',
      transmission: 'АКПП',
      drive: 'полный',
      owners: 2,
      price: 1_157_000,
      description: 'Собственник, вложений не требует.',
      city: 'Москва',
      sellerName: 'Автосалон',
      sellerType: 'dealer',
    });
    expect(item.photos).toEqual(['https://img.avito.st/image/1/abc/1280x960']);
  });
});

describe('встроенное состояние страницы (data-mfe-state)', () => {
  const state = {
    loaderData: {
      data: {
        catalog: {
          items: [
            {
              id: 7987654321,
              images: [
                { '636x636': 'https://img.avito.st/image/1/def/636x636', '208x208': 'https://img.avito.st/image/1/def/208x208' },
                { '472x472': 'https://img.avito.st/image/1/ghi/472x472' },
              ],
              userLogo: { link: '/brands/avtostradamsk?iid=7987654321' },
              // Дата размещения на площадке: в DOM её у этой карточки нет.
              sortTimeStamp: 1795000000,
            },
            { id: 8123456789, images: [], userLogo: null },
            { type: 'banner', code: 'context_4' },
          ],
        },
      },
    },
  };
  // У карточки Kia нет снимков в DOM (ленивая загрузка) — они есть только в состоянии страницы.
  const withState = search.replace(
    '<img src="https://img.avito.st/image/1/def/320x240" alt="Kia Rio, 2018">',
    '',
  ).replace('</body>', `<script type="mime/invalid" data-mfe-state="true">${JSON.stringify(state)}</script></body>`);

  it('добавляет снимки и тип продавца, которых нет в карточке', () => {
    const items = parseAvitoSearch(withState, new Date('2026-12-03T12:00:00.000Z'));
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ sourceId: '7987654321', sellerType: 'dealer' });
    expect(items[1].photos).toEqual(['https://img.avito.st/image/1/def/636x636', 'https://img.avito.st/image/1/ghi/472x472']);
    // Время публикации — площадочное (из состояния страницы), а не время нашего сбора.
    expect(items[1].publishedAt).toBe(new Date(1795000000 * 1000).toISOString());
    // У BMW снимки уже есть в DOM, и пустой список из состояния их не стирает.
    expect(items[0].photos?.[0]).toBe('https://img.avito.st/image/1/abc/1280x960');
    expect(items[0].sellerType).toBeNull();
  });

  it('не ломается на некорректном JSON', () => {
    const broken = search.replace('</body>', '<script data-mfe-state="true">{not json</script></body>');
    expect(parseAvitoSearch(broken)).toHaveLength(2);
  });
});

describe('parseAvitoTitle', () => {
  it('отделяет год и пробег, убирает объём и коробку из модели', () => {
    expect(parseAvitoTitle('Volkswagen Touareg 3.0 AT, 2014, 179 500 км')).toEqual({
      brand: 'Volkswagen',
      model: 'Touareg',
      year: 2014,
      mileage: 179_500,
    });
    expect(parseAvitoTitle('BMW X7 4.4 AT, 2021, битый, 180 000 км')).toEqual({
      brand: 'BMW',
      model: 'X7',
      year: 2021,
      mileage: 180_000,
    });
    expect(parseAvitoTitle('Porsche 911 Turbo S 3.6 AMT, 2026')).toEqual({
      brand: 'Porsche',
      model: '911 Turbo S',
      year: 2026,
      mileage: null,
    });
  });

  it('не разбирает заголовок без года', () => {
    expect(parseAvitoTitle('Автомобиль')).toEqual({ brand: '', model: '', year: null, mileage: null });
  });
});

describe('parseAvitoLocation', () => {
  it('понимает адреса, где регион стоит впереди', () => {
    expect(parseAvitoLocation('Московская обл., Одинцовский г.о., пгт. Новоивановское')).toEqual({
      region: 'Московская область',
      city: 'Новоивановское',
    });
    expect(parseAvitoLocation('Нижегородская обл., Нижний Новгород')).toEqual({
      region: 'Нижегородская область',
      city: 'Нижний Новгород',
    });
  });

  it('не считает район или округ городом', () => {
    expect(parseAvitoLocation('Ставропольский край, Минераловодский муниципальный округ')).toEqual({
      region: 'Ставропольский край',
      city: null,
    });
  });

  it('понимает город с районом и станцию метро', () => {
    expect(parseAvitoLocation('Москва, р-н Центральный')).toEqual({ region: 'Москва', city: 'Москва' });
    expect(parseAvitoLocation('Багратионовская, 6–10 мин.')).toEqual({ region: null, city: null });
  });
});

const baseConfig: SourceConfig = {
  enabled: false,
  intervalMinutes: 60,
  fetchDetails: false,
  maxDetailsPerRun: 0,
  staleHours: 72,
};

describe('buildSearchUrls', () => {
  it('строит адреса списка с пробегом по марке и страницам', () => {
    const cfg: SourceConfig = { ...baseConfig, brands: ['lada', 'kia'], maxBrandsPerRun: 1, pages: 2, region: 'all' };
    expect(buildSearchUrls(cfg, false)).toEqual([
      'https://www.avito.ru/all/avtomobili/s_probegom/vaz_lada',
      'https://www.avito.ru/all/avtomobili/s_probegom/vaz_lada?p=2',
    ]);
  });

  it('без марок — весь каталог; «россия» заменяется на «all»', () => {
    // Пустой список марок означает «все марки»: первый адрес — первая марка каталога, не общий список.
    const urls = buildSearchUrls({ ...baseConfig, brands: [], pages: 1, region: 'rossiya' }, false);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^https:\/\/www\.avito\.ru\/all\/avtomobili\/s_probegom\/[a-z0-9_]+$/);
    // Явно заданная марка по-прежнему даёт её адрес.
    expect(buildSearchUrls({ ...baseConfig, brands: ['kia'], pages: 1 }, false)).toEqual([
      'https://www.avito.ru/all/avtomobili/s_probegom/kia',
    ]);
  });
});

describe('живая вёрстка списка (03.12.2026)', () => {
  const items = parseAvitoSearch(readFileSync(new URL('./fixtures/avito-search.html', import.meta.url), 'utf8'));

  it('разбирает все карточки', () => {
    expect(items.map((i) => i.sourceId)).toEqual(['8260413075', '8392800143', '8358376223', '8549558314']);
  });

  it('берёт марку, модель, год, пробег, параметры и адрес без параметров навигации', () => {
    expect(items[0]).toMatchObject({
      brand: 'Volkswagen',
      model: 'Touareg',
      year: 2014,
      price: 2_079_000,
      mileage: 179_500,
      engineVolume: 3,
      enginePower: 245,
      engineType: 'дизель',
      transmission: 'АКПП',
      drive: 'полный',
      bodyType: 'внедорожник',
      region: 'Московская область',
      city: 'Новоивановское',
    });
    expect(items[0].url).toBe('https://www.avito.ru/novoivanovskoe/avtomobili/volkswagen_touareg_3.0_at_2014_179_500_km_8260413075');
    expect(items[0].photos?.length).toBeGreaterThan(1);
  });

  it('не считает район городом', () => {
    expect(items[1]).toMatchObject({ brand: 'Kia', model: 'Rio', year: 2016, region: 'Ставропольский край', city: null });
  });
});

describe('живая вёрстка карточки (03.12.2026)', () => {
  const detail = parseAvitoDetail(readFileSync(new URL('./fixtures/avito-detail.html', import.meta.url), 'utf8'));

  it('собирает характеристики, описание, цену и продавца', () => {
    expect(detail).toMatchObject({
      year: 2014,
      mileage: 179_500,
      generation: 'II (2010—2014)',
      engineVolume: 3,
      enginePower: 245,
      engineType: 'дизель',
      transmission: 'АКПП',
      drive: 'полный',
      bodyType: 'внедорожник',
      color: 'синий',
      owners: 3,
      price: 2_079_000,
      sellerName: 'AVTOSTRADA || Автомобили с пробегом',
      sellerType: 'dealer',
    });
    expect(detail.description?.length).toBeGreaterThan(100);
    expect(detail.vin).toBeUndefined();
  });
});
