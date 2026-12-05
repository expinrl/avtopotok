/**
 * Адрес картинки объявления — один и тот же на клиенте и на сервере.
 *
 * Площадки закрывают фото хотлинк-защитой, поэтому браузер берёт снимки у нас:
 * `/api/i/<адрес в base64url>`. Адрес короткий и без query-параметров — длинные
 * `?url=…` (с подписью Авито) обрезаются некоторыми прокси и превью-окружениями.
 */

/** Строка → base64url. Работает и в браузере (`btoa`), и в Node (`Buffer`). */
export function toBase64Url(value: string): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(value, 'utf8').toString('base64url');
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url → строка (обратное к `toBase64Url`). */
export function fromBase64Url(token: string): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(token, 'base64url').toString('utf8');
  const binary = atob(token.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function imagePathFor(originalUrl: string): string {
  return `/api/i/${toBase64Url(originalUrl)}`;
}
