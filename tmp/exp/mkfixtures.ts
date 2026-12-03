// Готовит компактные фикстуры из живых страниц Авито (сняты браузером 3 декабря 2026).
import { readFileSync, writeFileSync } from 'node:fs';
import { loadHtml } from '../../server/parsers/html';

const dir = 'tmp/exp/pages';

// --- список: первые 4 карточки
{
  const $ = loadHtml(readFileSync(`${dir}/www_avito_ru_all_avtomobili_s_probegom.html`, 'utf8'));
  const cards = $('[data-marker="item"]').toArray().slice(0, 4);
  const parts = cards.map((el) => {
    const card = $(el).clone();
    card.find('script, style, noscript').remove();
    card.find('img').each((_, img) => {
      const node = $(img);
      node.removeAttr('srcset');
      node.removeAttr('style');
      node.removeAttr('class');
    });
    card.find('[style]').removeAttr('style');
    return $.html(card);
  });
  const html = `<!doctype html>\n<!-- Живая вёрстка Авито, 03.12.2026: /all/avtomobili/s_probegom, первые карточки. -->\n<html lang="ru"><body>\n<div data-marker="catalog-serp">\n${parts.join('\n')}\n</div>\n</body></html>\n`;
  writeFileSync('tests/fixtures/avito-search.html', html);
  console.log('avito-search.html', html.length);
}

// --- карточка объявления
{
  const $ = loadHtml(readFileSync(`${dir}/lkswagen_touareg_3_0_at_2014_179_500_km_8260413075.html`, 'utf8'));
  const markers = [
    'item-view/title-info',
    'item-view/item-price',
    'item-view/item-params',
    'item-view/item-description',
    'item-view/item-date',
    'item-view/seller-info',
    'seller-info/label',
  ];
  const parts: string[] = [];
  for (const marker of markers) {
    const el = $(`[data-marker="${marker}"]`).first().clone();
    if (el.length === 0) continue;
    el.find('script, style, noscript, svg').remove();
    el.find('[style]').removeAttr('style');
    el.find('img').removeAttr('srcset').removeAttr('style');
    // Описание продавца — длинное; для теста хватит начала.
    if (marker === 'item-view/item-description') {
      const text = el.text().replace(/\s+/g, ' ').trim().slice(0, 400);
      el.text(text);
    }
    parts.push($.html(el));
  }
  const html = `<!doctype html>\n<!-- Живая вёрстка карточки Авито, 03.12.2026. -->\n<html lang="ru"><body>\n${parts.join('\n')}\n</body></html>\n`;
  writeFileSync('tests/fixtures/avito-detail.html', html);
  console.log('avito-detail.html', html.length);
}
