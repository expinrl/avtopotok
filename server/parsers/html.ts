import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';

/** Все JSON-LD объекты со страницы. */
export function extractJsonLd($: CheerioAPI): any[] {
  const out: any[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) out.push(...parsed);
      else out.push(parsed);
    } catch {
      // Некорректный JSON-LD игнорируем.
    }
  });
  return out;
}

/** Текст элемента с сохранением переносов строк (<br>, <p>, <div>). */
export function textWithBreaks($: CheerioAPI, el: ReturnType<CheerioAPI>): string {
  const clone = el.clone();
  clone.find('style, script, noscript').remove();
  clone.find('br').replaceWith('\n');
  clone.find('p, div, li, tr, h1, h2, h3').each((_, node) => {
    $(node).append('\n');
  });
  return clone
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Наибольшее изображение из атрибута srcset. */
export function pickLargestFromSrcset(srcset: string | undefined | null): string | null {
  if (!srcset) return null;
  let best: { url: string; weight: number } | null = null;
  for (const part of srcset.split(',')) {
    const [url, descriptor] = part.trim().split(/\s+/);
    if (!url) continue;
    const weight = descriptor?.endsWith('w') ? Number.parseFloat(descriptor) : descriptor?.endsWith('x') ? Number.parseFloat(descriptor) * 1000 : 0;
    if (!best || weight > best.weight) best = { url, weight };
  }
  return best?.url ?? null;
}

export function absoluteUrl(href: string, base: string): string {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

export function cleanText(value: string | null | undefined): string {
  return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Обходит JSON-дерево в ширину и собирает объекты, удовлетворяющие предикату.
 * Используется для извлечения объявлений из встроенного состояния страницы.
 */
export function findObjects(root: unknown, predicate: (node: any) => boolean, limit = 2000): any[] {
  const result: any[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [root];
  let visited = 0;

  while (queue.length > 0 && result.length < limit && visited < 500_000) {
    const node = queue.shift();
    visited++;
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) continue;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) queue.push(item);
      continue;
    }

    if (predicate(node)) result.push(node);
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return result;
}

/** Достаёт JSON, присвоенный window-переменной, из содержимого <script>. */
export function extractWindowJson(scriptContent: string, names: string[]): any | null {
  for (const name of names) {
    const idx = scriptContent.indexOf(name);
    if (idx < 0) continue;
    const eq = scriptContent.indexOf('=', idx + name.length);
    if (eq < 0) continue;
    const start = scriptContent.indexOf('{', eq);
    const end = scriptContent.lastIndexOf('}');
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(scriptContent.slice(start, end + 1));
    } catch {
      // Пробуем следующее имя.
    }
  }
  return null;
}

export function loadHtml(html: string): CheerioAPI {
  const $ = cheerio.load(html);
  // Emotion-стили встроены прямо в разметку: их текст не должен попадать в поля объявления.
  $('style, noscript').remove();
  return $;
}
