/**
 * Адреса фотографий объявлений.
 *
 * Снимки лежат на площадках (Авито, Дром, Авто.ру), и браузер не может взять их
 * напрямую: у площадок включена защита от хотлинка, а запрос идёт не с их страницы
 * и часто не из России — вместо фото приходит отказ. Поэтому все картинки
 * показываются через `/api/i/<адрес>` (см. shared/imagePath.ts), а сервер забирает
 * их так же, как страницы объявлений.
 */

import { imagePathFor } from '../../shared/imagePath';

/** Хосты площадок, чьи картинки умеет проксировать сервер (см. server/services/imageProxy.ts). */
const PROXIED_HOSTS = ['drom.ru', 'avito.ru', 'avito.st', 'avto.ru', 'autoru.ru', 'yandex.net', 'yandex.ru'];

/** Проксировать ли адрес: только внешние картинки площадок. */
export function needsProxy(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return PROXIED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

/**
 * Адрес картинки для `<img src>`. Демо-заглушки (`/api/demo-photo/…`), локальные
 * файлы и data-URL остаются как есть; фото площадок идут через прокси.
 */
export function photoUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('data:') || url.startsWith('/')) return url;
  if (!needsProxy(url)) return url;
  return imagePathFor(url);
}
