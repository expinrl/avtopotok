import { readFileSync } from 'node:fs';
import { parseAvitoSearch, parseAvitoDetail } from '../../server/parsers/avito';
const items = parseAvitoSearch(readFileSync('tests/fixtures/avito-search.html', 'utf8'));
for (const i of items) {
  console.log(JSON.stringify({ id: i.sourceId, url: i.url, brand: i.brand, model: i.model, year: i.year, price: i.price, mileage: i.mileage, vol: i.engineVolume, power: i.enginePower, fuel: i.engineType, tr: i.transmission, drive: i.drive, body: i.bodyType, region: i.region, city: i.city, photos: i.photos.length }));
}
console.log(JSON.stringify(parseAvitoDetail(readFileSync('tests/fixtures/avito-detail.html', 'utf8'))));
