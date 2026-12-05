import type { ListingFilters, SortOption } from '../../shared/types';

const LIST_KEYS = [
  'sources',
  'brands',
  'models',
  'regions',
  'bodyTypes',
  'transmissions',
  'engineTypes',
  'drives',
  'traffic',
  'ids',
] as const;

const NUM_KEYS = [
  'yearFrom',
  'yearTo',
  'priceFrom',
  'priceTo',
  'mileageFrom',
  'mileageTo',
  'belowMarket',
  'page',
  'limit',
] as const;

/** Читает фильтры из query-параметров адресной строки. */
export function paramsToFilters(sp: URLSearchParams): ListingFilters {
  const f: ListingFilters = {};

  const query = sp.get('query');
  if (query) f.query = query;

  for (const key of LIST_KEYS) {
    const value = sp.get(key);
    if (value) (f as Record<string, unknown>)[key] = value.split(',').filter(Boolean);
  }
  for (const key of NUM_KEYS) {
    const value = sp.get(key);
    if (value != null && value !== '' && Number.isFinite(Number(value))) {
      (f as Record<string, unknown>)[key] = Number(value);
    }
  }

  const sellerType = sp.get('sellerType');
  if (sellerType === 'private' || sellerType === 'dealer') f.sellerType = sellerType;

  const status = sp.get('status');
  if (status === 'active' || status === 'removed' || status === 'sold') f.status = status;

  const since = sp.get('since');
  if (since) f.since = since;

  const seenSince = sp.get('seenSince');
  if (seenSince) f.seenSince = seenSince;

  const sort = sp.get('sort');
  if (sort) f.sort = sort as SortOption;

  return f;
}

/** Количество активных фильтров (для отображения в интерфейсе). */
export function countActiveFilters(f: ListingFilters): number {
  let count = 0;
  const listKeys: (keyof ListingFilters)[] = [
    'sources', 'brands', 'models', 'regions', 'bodyTypes', 'transmissions', 'engineTypes', 'drives', 'traffic',
  ];
  for (const key of listKeys) if ((f[key] as unknown[] | undefined)?.length) count++;
  const scalarKeys: (keyof ListingFilters)[] = [
    'query', 'yearFrom', 'yearTo', 'priceFrom', 'priceTo', 'mileageFrom', 'mileageTo', 'sellerType', 'belowMarket', 'status',
  ];
  for (const key of scalarKeys) if (f[key] != null && f[key] !== '') count++;
  return count;
}

/** Короткое человекочитаемое описание поиска. */
export function describeFilters(f: ListingFilters): string {
  const parts: string[] = [];
  if (f.brands?.length) parts.push(f.brands.join(', '));
  if (f.models?.length) parts.push(f.models.join(', '));
  if (f.yearFrom || f.yearTo) parts.push(`год ${f.yearFrom ?? '—'}–${f.yearTo ?? '—'}`);
  if (f.priceFrom || f.priceTo) {
    const from = f.priceFrom ? `${Math.round(f.priceFrom / 1000)} тыс.` : '—';
    const to = f.priceTo ? `${Math.round(f.priceTo / 1000)} тыс.` : '—';
    parts.push(`цена ${from}–${to}`);
  }
  if (f.mileageTo) parts.push(`до ${Math.round(f.mileageTo / 1000)} тыс. км`);
  if (f.regions?.length) parts.push(f.regions.join(', '));
  if (f.sellerType === 'private') parts.push('частные');
  if (f.sellerType === 'dealer') parts.push('дилеры');
  if (f.belowMarket) parts.push(`ниже рынка от ${f.belowMarket}%`);
  if (f.traffic?.length) parts.push(`светофор: ${f.traffic.join(', ')}`);
  if (f.sources?.length) parts.push(`площадки: ${f.sources.join(', ')}`);
  if (f.query) parts.push(`«${f.query}»`);
  return parts.join(' · ') || 'Все объявления';
}
