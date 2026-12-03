import { createHash } from 'node:crypto';
import { parse as parseCsv } from 'csv-parse/sync';
import type { ParsedListing } from '../parsers/types';
import {
  normalizeBodyType,
  normalizeBrand,
  normalizeColor,
  normalizeDrive,
  normalizeFuel,
  normalizeModel,
  normalizeRegion,
  normalizeTransmission,
  parseEngine,
  parseIntStrict,
  parseMileage,
  parsePrice,
  parseRelativeDate,
  regionFromCity,
  splitBrandModel,
} from '../parsers/normalize';
import { toIsoDate } from '../parsers/schemaorg';

const FIELD_ALIASES: Record<string, string[]> = {
  url: ['url', 'link', 'href', 'ссылка', 'адрес'],
  sourceId: ['sourceid', 'id', 'ид', 'номер'],
  title: ['title', 'name', 'название', 'заголовок'],
  brand: ['brand', 'make', 'марка'],
  model: ['model', 'модель'],
  generation: ['generation', 'поколение'],
  year: ['year', 'год', 'годвыпуска'],
  price: ['price', 'цена', 'стоимость'],
  mileage: ['mileage', 'пробег', 'km', 'км'],
  city: ['city', 'город'],
  region: ['region', 'регион', 'область'],
  description: ['description', 'описание', 'текст'],
  photos: ['photos', 'images', 'фото', 'картинки', 'photo'],
  sellerType: ['sellertype', 'продавец', 'типпродавца'],
  sellerName: ['sellername', 'имяпродавца', 'названиесалона'],
  publishedAt: ['publishedat', 'date', 'дата', 'датаразмещения', 'createdat'],
  vin: ['vin', 'вин'],
  engineType: ['enginetype', 'fuel', 'топливо', 'двигатель'],
  engineVolume: ['enginevolume', 'объем', 'объём', 'объемдвигателя'],
  enginePower: ['enginepower', 'power', 'мощность'],
  transmission: ['transmission', 'коробка', 'кпп'],
  drive: ['drive', 'привод'],
  bodyType: ['bodytype', 'кузов'],
  color: ['color', 'цвет'],
  owners: ['owners', 'владельцы', 'владельцев'],
};

const ALIAS_TO_FIELD = new Map<string, string>();
for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
  for (const alias of aliases) ALIAS_TO_FIELD.set(alias, field);
}

function keyOf(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
}

function normalizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const field = ALIAS_TO_FIELD.get(keyOf(key));
    if (field && (out[field] == null || out[field] === '')) out[field] = value;
  }
  return out;
}

function asString(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = asString(value);
  if (!s) return null;
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function parsePhotos(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => asString(v)).filter((v): v is string => !!v);
  const s = asString(value);
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map((v) => asString(v)).filter((v): v is string => !!v);
    } catch {
      // Игнорируем.
    }
  }
  return s
    .split(/[|;\n]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function parseSellerType(value: unknown): 'private' | 'dealer' | null {
  const s = asString(value)?.toLowerCase();
  if (!s) return null;
  if (/dealer|дилер|салон|компани|юл/.test(s)) return 'dealer';
  if (/private|частн|физ/.test(s)) return 'private';
  return null;
}

function toListing(record: Record<string, unknown>, index: number): ParsedListing | null {
  const r = normalizeRecord(record);

  const url = asString(r.url);
  const sourceId =
    asString(r.sourceId) ??
    (url ? createHash('sha1').update(url).digest('hex').slice(0, 16) : null);
  if (!sourceId) return null;

  const title = asString(r.title);
  let brand = normalizeBrand(asString(r.brand));
  let model = normalizeModel(asString(r.model));
  let year = asNumber(r.year) ?? parseIntStrict(asString(r.year));

  if ((!brand || !model) && title) {
    const parsed = splitBrandModel(title);
    brand = brand || parsed.brand;
    model = model || parsed.model;
    year = year ?? parsed.year;
  }

  const price = asNumber(r.price) ?? parsePrice(asString(r.price));
  if (!brand || !model || !year || !price) return null;

  const city = asString(r.city);
  const region = normalizeRegion(asString(r.region)) ?? regionFromCity(city);
  const engine = parseEngine([asString(r.engineType), asString(r.engineVolume)].filter(Boolean).join(' '));

  const publishedRaw = asString(r.publishedAt);
  const publishedAt = publishedRaw ? toIsoDate(publishedRaw) ?? parseRelativeDate(publishedRaw) : null;

  return {
    source: 'import',
    sourceId,
    url: url ?? `https://import.local/${encodeURIComponent(sourceId)}`,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: asString(r.generation),
    year,
    price,
    mileage: asNumber(r.mileage) ?? parseMileage(asString(r.mileage)),
    engineType: normalizeFuel(asString(r.engineType)),
    engineVolume: asNumber(r.engineVolume) ?? engine.volume,
    enginePower: asNumber(r.enginePower) ?? parseEngine(asString(r.enginePower)).power,
    transmission: normalizeTransmission(asString(r.transmission)),
    drive: normalizeDrive(asString(r.drive)),
    bodyType: normalizeBodyType(asString(r.bodyType)),
    color: normalizeColor(asString(r.color)),
    region,
    city,
    sellerType: parseSellerType(r.sellerType),
    sellerName: asString(r.sellerName),
    description: asString(r.description),
    photos: parsePhotos(r.photos),
    vin: asString(r.vin),
    owners: asNumber(r.owners),
    publishedAt,
  };
}

export interface ImportResult {
  listings: ParsedListing[];
  skipped: number;
  errors: string[];
}

/** Разбирает JSON или CSV с объявлениями. Поддерживаются русские и английские названия полей. */
export function parseImport(data: string, format: 'json' | 'csv'): ImportResult {
  let records: Record<string, unknown>[] = [];

  if (format === 'json') {
    const parsed = JSON.parse(data);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed?.listings) ? parsed.listings : null;
    if (!list) throw new Error('JSON должен быть массивом объектов или содержать поле items');
    records = list;
  } else {
    records = parseCsv(data, {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      bom: true,
      delimiter: [',', ';', '\t'],
      trim: true,
    }) as Record<string, unknown>[];
  }

  const listings: ParsedListing[] = [];
  const errors: string[] = [];
  let skipped = 0;

  records.forEach((record, index) => {
    try {
      const listing = toListing(record, index);
      if (listing) listings.push(listing);
      else {
        skipped++;
        if (errors.length < 10) errors.push(`Запись ${index + 1}: не хватает обязательных полей (марка, модель, год, цена)`);
      }
    } catch (err) {
      skipped++;
      if (errors.length < 10) errors.push(`Запись ${index + 1}: ${(err as Error).message}`);
    }
  });

  return { listings, skipped, errors };
}
