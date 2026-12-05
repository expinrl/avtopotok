import type { CheerioAPI } from 'cheerio';
import { loadHtml } from './html';
import { parseRelativeDate } from './normalize';

/**
 * Разбор страницы объявления Авто.ру. Нужны поля, которых нет в списке: описание продавца,
 * число владельцев, VIN (если раскрыт) и точная дата публикации.
 */
export function parseAutoRuDetail(html: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (!html || html.length < 5_000) return null;

  // 1. JSON-LD: описание и дата публикации.
  const jsonLd = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  let match: RegExpExecArray | null;
  while ((match = jsonLd.exec(html))) {
    try {
      const data = JSON.parse(match[1].trim());
      for (const node of Array.isArray(data) ? data : [data]) {
        if (!node || typeof node !== 'object') continue;
        const type = String((node as { '@type'?: unknown })['@type'] ?? '');
        if (!/Product|Car|Vehicle|Offer/i.test(type)) continue;
        const description = (node as { description?: unknown }).description;
        if (typeof description === 'string' && description.length > 20) out.description = description;
        const datePublished = (node as { datePublished?: unknown }).datePublished;
        if (typeof datePublished === 'string' && !out.publishedAt) {
          const date = new Date(datePublished);
          if (!Number.isNaN(date.getTime())) out.publishedAt = date.toISOString();
        }
      }
    } catch {
      // некорректный JSON-LD — пропускаем
    }
  }

  // 2. Встроенное состояние страницы: описание, владельцы, VIN.
  const state = extractState(html);
  if (state) {
    const offer = findOffer(state);
    if (offer) {
      const description = offer.description;
      if (typeof description === 'string' && description.length > (String(out.description ?? '').length)) {
        out.description = description;
      }
      const owners = toNumber(offer.ownersCount ?? offer.owners_count ?? offer.owners);
      if (owners != null) out.owners = owners;
      const vin = offer.vin ?? offer.vinByLicensePlate;
      if (typeof vin === 'string' && vin.trim().length >= 11) out.vin = vin.trim().toUpperCase();
      if (!out.publishedAt) {
        const date = offer.createdAt ?? offer.publishedAt ?? offer.updateDate;
        if (typeof date === 'string') {
          const parsed = new Date(date);
          if (!Number.isNaN(parsed.getTime())) out.publishedAt = parsed.toISOString();
        }
      }
    }
  }

  // 3. DOM: владельцы и VIN, если состояние не отдало.
  const $ = loadHtml(html);
  if (out.owners == null) {
    const text = $('[class*="CardInfo"], [class*="OfferSummary"], [class*="VehicleInfo"]').text();
    const owners = /(\d+)\s*владел/i.exec(text);
    if (owners) out.owners = Number(owners[1]);
  }
  if (!out.vin) {
    const vin = /\b([A-HJ-NPR-Z0-9]{17})\b/.exec($('body').text());
    if (vin) out.vin = vin[1];
  }
  if (!out.publishedAt) {
    // Запасной путь: «Размещено 3 декабря» / «3 декабря 2026» в тексте страницы.
    const text = $('body').text().replace(/\s+/g, ' ');
    const match = /(?:размещено|опубликовано)[^0-9]{0,12}([0-9]{1,2}\s+[а-яё]+(?:\s+[0-9]{4})?(?:[^а-яё]{0,6}[0-9]{1,2}:[0-9]{2})?)/i.exec(text);
    const parsed = match ? parseRelativeDate(match[1]) : null;
    if (parsed) out.publishedAt = parsed;
  }
  if (typeof out.description === 'string') out.description = String(out.description).replace(/\s+/g, ' ').trim();

  return Object.keys(out).length > 0 ? out : null;
}

function toNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Состояние страницы: `window.__PRELOADED_STATE__`, `__INITIAL_STATE__` и подобные. */
function extractState(html: string): unknown | null {
  const patterns = [
    /window\.__PRELOADED_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/,
    /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/,
    /<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (!match) continue;
    try {
      return JSON.parse(match[1]);
    } catch {
      // пробуем следующий вариант
    }
  }
  return null;
}

/** Ищет в состоянии объект объявления (у него есть цена и описание либо владельцы). */
function findOffer(node: unknown, depth = 0): Record<string, unknown> | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findOffer(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = node as Record<string, unknown>;
  const looksLikeOffer =
    ('description' in record || 'ownersCount' in record || 'vin' in record) &&
    ('price' in record || 'priceDetailed' in record || 'offerId' in record || 'id' in record);
  if (looksLikeOffer) return record;
  for (const value of Object.values(record)) {
    const found = findOffer(value, depth + 1);
    if (found) return found;
  }
  return null;
}

export type { CheerioAPI };
