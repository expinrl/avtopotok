// Отладка: почему часть карточек Авито не разбирается.
import { readFileSync } from 'node:fs';
import { loadHtml } from '../../server/parsers/html';
import { cleanText, absoluteUrl, pickLargestFromSrcset } from '../../server/parsers/html';
import { parsePrice, splitBrandModel } from '../../server/parsers/normalize';

const html = readFileSync('tmp/exp/pages/avito_http_193_124_33_31_2052.html', 'utf8');
const $ = loadHtml(html);
let n = 0;
$('[data-marker="item"]').each((_, el) => {
  const card = $(el);
  n++;
  const titleEl = card.find('[data-marker="item-title"]').first();
  const link = titleEl.is('a') ? titleEl : titleEl.find('a').first();
  const href = link.attr('href') ?? card.find('a[itemprop="url"]').first().attr('href');
  const title = cleanText(titleEl.text() || card.find('[itemprop="name"]').first().text());
  const split = title ? splitBrandModel(title) : { brand: null, model: null, year: null };
  const priceText = cleanText(card.find('[data-marker="item-price"]').first().text());
  const priceMeta = card.find('[itemprop="price"]').first().attr('content');
  const price = parsePrice(priceText) ?? parsePrice(priceMeta);
  const ok = Boolean(href && split.brand && split.model && split.year && price);
  if (!ok || n <= 3) {
    console.log(
      `#${n} ok=${ok} id=${card.attr('data-item-id')} href=${href ? 'да' : 'нет'} title=${JSON.stringify(title).slice(0, 80)} split=${JSON.stringify(split)} priceText=${JSON.stringify(priceText).slice(0, 50)} priceMeta=${priceMeta} price=${price}`,
    );
    if (!ok) {
      console.log('   маркеры карточки:', [...new Set(card.find('[data-marker]').toArray().map((e) => $(e).attr('data-marker')))].join(', ').slice(0, 400));
      console.log('   текст:', cleanText(card.text()).slice(0, 260));
    }
  }
});
console.log('всего карточек:', n);
