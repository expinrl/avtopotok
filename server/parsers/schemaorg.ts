import type { SourceId } from '../../shared/types';
import type { ParsedListing } from './types';
import { absoluteUrl } from './html';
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
  parseMileage,
  parsePrice,
  regionFromCity,
  splitBrandModel,
} from './normalize';

function toNumber(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toImages(value: unknown): string[] {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object' && typeof (item as any).url === 'string') out.push((item as any).url);
  }
  return out;
}

function toIsoDate(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'number') {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Универсальный маппинг объекта schema.org (Car / Product / Vehicle) в ParsedListing.
 * Используется как первый уровень извлечения для площадок с JSON-LD.
 */
export function listingFromSchemaOrg(node: any, source: SourceId, baseUrl: string): ParsedListing | null {
  if (!node || typeof node !== 'object') return null;

  const rawUrl = node.url ?? node.offers?.url ?? node['@id'];
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const url = absoluteUrl(rawUrl, baseUrl);

  const price = toNumber(node.offers?.price ?? node.price ?? node.offers?.lowPrice);
  if (!price) return null;

  const sourceId =
    String(node.identifier ?? node.sku ?? node.productID ?? node['@id'] ?? '').replace(/\D/g, '') ||
    /(\d{6,})(?:[/?#]|$)/.exec(url)?.[1] ||
    /\/(\d+)\.html/.exec(url)?.[1];
  if (!sourceId) return null;

  const name = String(node.name ?? node.title ?? '').trim();
  const fromTitle = splitBrandModel(name);
  const brand = normalizeBrand(
    (typeof node.brand === 'string' ? node.brand : node.brand?.name) ?? node.manufacturer?.name ?? fromTitle.brand,
  );
  const model = normalizeModel(
    (typeof node.model === 'string' ? node.model : node.model?.name) ?? fromTitle.model,
  );
  const year = toNumber(node.vehicleModelDate ?? node.productionDate ?? node.releaseDate) ?? fromTitle.year;
  if (!brand || !model || !year) return null;

  const engineText = [node.vehicleEngine?.name, node.vehicleEngine?.engineDisplacement, node.vehicleEngine?.enginePower]
    .filter(Boolean)
    .join(' ');
  const engine = parseEngine(engineText || name);
  const engineVolume = engine.volume ?? toNumber(node.vehicleEngine?.engineDisplacement);
  const enginePower = engine.power ?? toNumber(node.vehicleEngine?.enginePower);

  const mileage =
    toNumber(node.mileageFromOdometer?.value ?? node.mileageFromOdometer) ?? parseMileage(name) ?? null;

  const city =
    node.address?.addressLocality ??
    node.areaServed?.name ??
    node.location?.name ??
    node.location?.address?.addressLocality ??
    null;
  const region =
    normalizeRegion(node.address?.addressRegion ?? node.location?.address?.addressRegion ?? null) ??
    regionFromCity(city);

  const seller = node.seller ?? node.offeredBy ?? null;
  const sellerName = typeof seller === 'string' ? seller : seller?.name ?? null;
  const sellerType =
    /dealer|organization|company|store/i.test(String(seller?.['@type'] ?? '')) ? 'dealer' : sellerName ? 'private' : null;

  return {
    source,
    sourceId,
    url,
    title: `${brand} ${model}, ${year}`,
    brand,
    model,
    generation: node.vehicleConfiguration ?? node.version ?? null,
    year,
    price,
    mileage,
    engineType: normalizeFuel(node.fuelType ?? node.vehicleEngine?.fuelType ?? engineText),
    engineVolume: engineVolume && engineVolume < 20 ? engineVolume : null,
    enginePower,
    transmission: normalizeTransmission(node.vehicleTransmission),
    drive: normalizeDrive(node.driveWheelConfiguration),
    bodyType: normalizeBodyType(node.bodyType),
    color: normalizeColor(node.color),
    region,
    city,
    sellerType,
    sellerName,
    description: typeof node.description === 'string' ? node.description : null,
    photos: toImages(node.image),
    vin: typeof node.vehicleIdentificationNumber === 'string' ? node.vehicleIdentificationNumber : null,
    owners: toNumber(node.numberOfPreviousOwners),
    publishedAt: toIsoDate(node.datePosted ?? node.availabilityStarts ?? node.validFrom ?? node.dateCreated),
  };
}

/** Собирает объявления из всех JSON-LD узлов страницы (включая вложенные ItemList). */
export function listingsFromJsonLd(nodes: any[], source: SourceId, baseUrl: string): ParsedListing[] {
  const out: ParsedListing[] = [];
  const seen = new Set<string>();
  const visit = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const direct = listingFromSchemaOrg(node, source, baseUrl);
    if (direct && !seen.has(direct.sourceId)) {
      seen.add(direct.sourceId);
      out.push(direct);
    }
    for (const key of ['itemListElement', 'item', 'offers', 'mainEntity', 'hasPart']) {
      if (node[key]) visit(node[key], depth + 1);
    }
    if (Array.isArray(node.offers?.offers)) visit(node.offers.offers, depth + 1);
  };
  visit(nodes, 0);
  return out;
}

export { toNumber, toIsoDate, toImages };
