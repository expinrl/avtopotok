// Встроенные списки марок и перевод slug'ов между площадками.
//
// Обход идёт по каталогу площадки (таблица `make_catalog`, см. catalog.ts), а эти списки —
// запасной вариант: они нужны, когда каталог ещё не собран, и задают порядок очереди
// (сначала марки, которых на площадке заведомо много, затем остальные по алфавиту).
// Slug'и записаны так, как их понимает Авто.ру; для Авито и Дрома они переводятся
// функциями ниже.

/** Встроенный список марок: популярные вперёд, дальше — по алфавиту. */
export const DEFAULT_BRANDS = [
  'toyota', 'kia', 'hyundai', 'volkswagen', 'lada', 'renault', 'nissan', 'skoda', 'ford', 'mazda',
  'bmw', 'mercedes-benz', 'audi', 'chevrolet', 'mitsubishi', 'honda', 'geely', 'chery', 'haval', 'omoda',
  'changan', 'lifan', 'ssang_yong', 'lexus', 'infiniti', 'land_rover', 'volvo', 'peugeot', 'citroen', 'opel',
  'suzuki', 'subaru', 'jeep', 'great_wall', 'daewoo', 'uaz', 'gaz', 'moscvitch', 'tesla', 'genesis',
  'porsche', 'mini', 'seat', 'datsun', 'jaguar', 'byd', 'zeekr', 'tank', 'voyah', 'gac',
  'dongfeng', 'faw', 'jac', 'baic', 'belgee', 'jetour', 'kaiyi', 'cheryexeed',
];

/** Города Авто.ру по умолчанию, если в настройках источника ничего не задано. */
/**
 * Города Авто.ру по умолчанию — `['all']`: города берутся из справочника площадки, а пока
 * он не собран — из встроенного списка (AUTORU_FALLBACK_CITIES).
 *
 * Раньше здесь лежали шесть городов, и это же значение сохранялось в настройки источника —
 * справочник городов со страницы «города» не собирался никогда, а в панели висело «3 города».
 * Старое значение из базы (ровно эти шесть) при загрузке настроек заменяется на `all`
 * (см. DEFAULTS_RAISED в registry.ts).
 */
export const AUTORU_CITIES = ['all'];


/** Slug'и марок на Авито, которые отличаются от slug'ов в настройках. */
const AVITO_MAKE_SLUGS: Record<string, string> = {
  lada: 'vaz_lada',
  vaz: 'vaz_lada',
  moscvitch: 'moskvich',
  moskvitch: 'moskvich',
  cheryexeed: 'exeed',
  'land-rover': 'land_rover',
  'ssang-yong': 'ssang_yong',
  'great-wall': 'great_wall',
  mercedes: 'mercedes-benz',
};

/** Slug'и марок на Авто.ру, которые отличаются от slug'ов в настройках. */
const AUTORU_MAKE_SLUGS: Record<string, string> = {
  lada: 'vaz',
  'mercedes-benz': 'mercedes',
  moscvitch: 'moskvitch',
  moskvitch: 'moskvitch',
  cheryexeed: 'exeed',
};

function clean(slug: string): string {
  return slug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

/** Марка в адресе Авито: `lada` → `vaz_lada`, `mercedes` → `mercedes-benz`. */
export function avitoMakeSlug(slug: string): string {
  const key = clean(slug);
  return AVITO_MAKE_SLUGS[key] ?? key;
}

/** Марка в адресе Авто.ру: `lada` → `vaz`, `mercedes-benz` → `mercedes`. */
export function autoruMakeSlug(slug: string): string {
  const key = clean(slug);
  return AUTORU_MAKE_SLUGS[key] ?? key;
}

/** Марка в адресе Дрома: slug'и Дрома совпадают с нашими, меняются только дефисы. */
export function dromMakeSlug(slug: string): string {
  return clean(slug).replace(/-/g, '_');
}
