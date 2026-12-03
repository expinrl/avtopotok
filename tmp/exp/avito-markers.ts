// Разбор одной карточки Авито с пробегом: все data-marker и их текст.
import { readFileSync } from 'node:fs';
import { loadHtml, cleanText } from '../../server/parsers/html';

const html = readFileSync('tmp/exp/pages/avito_http_193_124_33_31_2052.html', 'utf8');
const $ = loadHtml(html);
const cards = $('[data-marker="item"]').toArray();
const card = $(cards[5]);
const seen = new Set<string>();
card.find('[data-marker]').each((_, el) => {
  const marker = $(el).attr('data-marker') ?? '';
  const key = marker.replace(/image-https.*/, 'image-…');
  if (seen.has(key)) return;
  seen.add(key);
  const text = cleanText($(el).text()).slice(0, 120);
  const own = $(el).children().length === 0 ? cleanText($(el).text()).slice(0, 120) : '';
  console.log(`${key.padEnd(34)} | ${text} ${own && own !== text ? '|| leaf: ' + own : ''}`);
});
console.log('--- itemprop ---');
card.find('[itemprop]').each((_, el) => {
  const p = $(el).attr('itemprop');
  if (seen.has('ip:' + p)) return;
  seen.add('ip:' + p);
  console.log(p, '|', cleanText($(el).text()).slice(0, 80), '|', $(el).attr('content') ?? $(el).attr('href') ?? '');
});
console.log('--- ссылки ---');
card.find('a[href]').each((_, el) => console.log(($(el).attr('href') ?? '').slice(0, 120)));
