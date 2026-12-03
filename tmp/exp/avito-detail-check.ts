// Проверка разбора живой карточки Авито и списка марок.
import { readFileSync, readdirSync } from 'node:fs';
import { parseAvitoDetail, parseAvitoSearch } from '../../server/parsers/avito';

const dir = 'tmp/exp/pages';
const detail = readdirSync(dir).find((f) => f.includes('touareg_3_0_at_2014'));
if (detail) {
  const html = readFileSync(`${dir}/${detail}`, 'utf8');
  console.log('карточка:', detail, html.length);
  console.log(JSON.stringify(parseAvitoDetail(html), null, 1));
}
for (const name of ['www_avito_ru_all_avtomobili_s_probegom.html', 'www_avito_ru_all_avtomobili_s_probegom_p_2.html', 'www_avito_ru_all_avtomobili_s_probegom_kia.html']) {
  try {
    const html = readFileSync(`${dir}/${name}`, 'utf8');
    const items = parseAvitoSearch(html);
    console.log(name, 'объявлений:', items.length, 'с пробегом:', items.filter((i) => (i.mileage ?? 0) > 0).length);
    const slugs = new Set<string>();
    for (const m of html.matchAll(/href="\/[a-z_]+\/avtomobili\/s_probegom\/([a-z0-9_-]+)(?:["/?])/g)) slugs.add(m[1]);
    console.log('  марки (slug):', [...slugs].sort().join(', ').slice(0, 900));
  } catch (err) {
    console.log(name, 'нет файла');
  }
}
