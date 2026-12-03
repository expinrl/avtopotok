// Проверка парсеров на живых страницах, сохранённых браузером.
import { readFileSync } from 'node:fs';
import { parseAvitoSearch } from '../../server/parsers/avito';
import { parseAutoRuSearch } from '../../server/parsers/autoru';

const avito = parseAvitoSearch(readFileSync('tmp/exp/pages/avito_http_193_124_33_31_2052.html', 'utf8'));
console.log('АВИТО:', avito.length);
for (const item of avito.slice(0, 4)) console.log(JSON.stringify(item));
const missing = (key: keyof (typeof avito)[number]) => avito.filter((i) => !i[key]).length;
console.log('Авито без полей:', {
  brand: missing('brand'),
  model: missing('model'),
  year: missing('year'),
  price: missing('price'),
  city: missing('city'),
  photos: missing('photos'),
  mileage: missing('mileage'),
});

const autoru = parseAutoRuSearch(readFileSync('tmp/exp/pages/autoru_rossiya_cars_bmw_used_.html', 'utf8'));
console.log('АВТО.РУ:', autoru.length);
for (const item of autoru.slice(0, 4)) console.log(JSON.stringify(item));
const missing2 = (key: keyof (typeof autoru)[number]) => autoru.filter((i) => !i[key]).length;
console.log('Авто.ру без полей:', {
  brand: missing2('brand'),
  model: missing2('model'),
  year: missing2('year'),
  price: missing2('price'),
  city: missing2('city'),
  photos: missing2('photos'),
  mileage: missing2('mileage'),
});
