// Проверка парсера Авито на живых страницах списка (с пробегом) и карточки.
import { readFileSync } from 'node:fs';
import { parseAvitoSearch, parseAvitoDetail } from '../../server/parsers/avito';

for (const name of [
  'www_avito_ru_all_avtomobili_s_probegom.html',
  'www_avito_ru_all_avtomobili_s_probegom_p_2.html',
  'www_avito_ru_all_avtomobili_s_probegom_kia.html',
]) {
  const html = readFileSync(`tmp/exp/pages/${name}`, 'utf8');
  const items = parseAvitoSearch(html);
  console.log(`== ${name}: ${items.length} объявлений, с пробегом ${items.filter((i) => (i.mileage ?? 0) > 0).length}`);
  for (const i of items.slice(0, 3)) {
    console.log(
      `   ${i.brand} ${i.model}, ${i.year} | ${i.price} ₽ | ${i.mileage ?? '—'} км | ${i.engineVolume ?? '—'} л ${i.enginePower ?? '—'} л.с. ${i.engineType ?? ''} ${i.transmission ?? ''} ${i.drive ?? ''} ${i.bodyType ?? ''} | ${i.region} / ${i.city} | фото ${i.photos.length}`,
    );
  }
  const cities = new Map<string, number>();
  for (const i of items) cities.set(`${i.region} / ${i.city}`, (cities.get(`${i.region} / ${i.city}`) ?? 0) + 1);
  console.log('   регионы:', [...cities.entries()].slice(0, 6).map(([k, v]) => `${k} ×${v}`).join('; '));
}

const detail = readFileSync('tmp/exp/pages/lkswagen_touareg_3_0_at_2014_179_500_km_8260413075.html', 'utf8');
console.log('== карточка:', JSON.stringify(parseAvitoDetail(detail)));
