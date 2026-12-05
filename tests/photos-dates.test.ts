import { describe, expect, it } from 'vitest';
import { isAllowedImageHost } from '../server/services/imageProxy';
import { needsProxy, photoUrl } from '../client/lib/photos';
import { publishedAgo, seenAgo } from '../client/lib/format';
import { imagePathFor, toBase64Url, fromBase64Url } from '../shared/imagePath';
import { cardPublishedAt } from '../server/parsers/autoru';
import { loadHtml } from '../server/parsers/html';

/**
 * Фотографии на площадках закрыты хотлинк-защитой: браузер, который приходит со
 * стороннего адреса, получает отказ, и фото «не открывается». Поэтому картинки
 * идут через `/api/image`, а сервер проверяет, что адрес принадлежит площадке.
 */
describe('прокси фотографий', () => {
  it('разрешает только хосты площадок', () => {
    expect(isAllowedImageHost('https://40.img.avito.st/image/1/abc.jpg')).toBe(true);
    expect(isAllowedImageHost('https://s31.auto.drom.ru/photo/v2/abc/gen600.jpg')).toBe(true);
    expect(isAllowedImageHost('https://avatars.avto.ru/get-autoru-vos/1/2/1200x900')).toBe(true);
    // Похожий домен — не площадка.
    expect(isAllowedImageHost('https://evil-drom.ru/photo.jpg')).toBe(false);
    expect(isAllowedImageHost('https://avito.st.evil.com/x.jpg')).toBe(false);
    expect(isAllowedImageHost('http://127.0.0.1:3000/secret')).toBe(false);
    expect(isAllowedImageHost('file:///etc/passwd')).toBe(false);
  });

  it('клиент проксирует фото площадок и не трогает локальные адреса', () => {
    const avito = 'https://40.img.avito.st/image/1/abc?cqp=1';
    expect(photoUrl(avito)).toBe(imagePathFor(avito));
    // Короткий адрес без query: длинный `?url=…` обрезают некоторые прокси.
    expect(photoUrl(avito)).toMatch(/^\/api\/i\/[A-Za-z0-9_-]+$/);
    expect(photoUrl('/api/demo-photo/demo-1.svg?body=седан')).toBe('/api/demo-photo/demo-1.svg?body=седан');
    expect(photoUrl('data:image/svg+xml;utf8,<svg/>')).toMatch(/^data:/);
    expect(photoUrl(null)).toBeNull();
    expect(needsProxy('https://example.com/car.jpg')).toBe(false);
    // Адрес переживает круговой обход кодирования.
    const signed = 'https://20.img.avito.st/image/1/1.abc?cqp=2.2LhnDdKx1gU5sZ7QAbwhSdJoeYt5K==';
    expect(fromBase64Url(toBase64Url(signed))).toBe(signed);
    expect(imagePathFor(signed)).not.toContain('?');
  });
});

describe('даты объявлений', () => {
  it('без даты площадки не выдаёт наше время за дату объявления', () => {
    expect(publishedAgo(null)).toBe('Дата размещения не указана');
    expect(publishedAgo('2026-01-01T10:00:00.000Z')).toMatch(/^Размещено /);
    // Наше время добавления показывается отдельно и с подписью.
    expect(seenAgo('2026-01-01T10:00:00.000Z')).toMatch(/^у нас /);
  });

  it('берёт дату из подписи карточки Авто.ру', () => {
    const card = loadHtml('<div class="ListingItemUniversal"><a>Volkswagen Golf</a><span>сегодня в 11:30</span></div>');
    expect(cardPublishedAt(card as never)).toBeTruthy();
    const dated = loadHtml('<div class="card"><span>3 декабря 2026</span></div>');
    expect(cardPublishedAt(dated as never)).toBe('2026-12-03T12:00:00.000Z');
    const none = loadHtml('<div class="card"><span>Волгоград</span></div>');
    expect(cardPublishedAt(none as never)).toBeNull();
  });
});

describe('дата объявления не из будущего', () => {
  it('сбитая дата площадки не выглядит как «размещено через сутки»', () => {
    const tomorrow = new Date(Date.now() + 24 * 3600_000).toISOString();
    expect(publishedAgo(tomorrow)).toBe('Размещено только что');
    expect(publishedAgo('не дата')).toBe('Дата размещения не указана');
  });
});
