import { parseMakeCatalog } from '../../server/parsers/catalog';
const catalog = `
<html><body>
<div class="catalog">
  <a href="/catalog/cars/lada/">Lada 43 модели</a>
  <a href="/catalog/cars/bmw/">BMW 69 моделей</a>
  <a href="/catalog/cars/mercedes/">Mercedes-Benz 120 моделей</a>
  <a href="/catalog/cars/moskvich/">Москвич</a>
  <a href="/catalog/cars/all/">Все марки</a>
  <a href="/cars/used/">С пробегом</a>
  <a href="/cars/used/bmw/">BMW с пробегом</a>
</div>
</body></html>`;
console.log(JSON.stringify(parseMakeCatalog(catalog)));
