import { readFileSync } from 'node:fs';
import { parseMakeCatalog } from '../../server/parsers/catalog';
const html = readFileSync('tests/catalog.test.ts', 'utf8');
const body = html.slice(html.indexOf('const catalog = `') + 17, html.indexOf('</body></html>') + 14);
console.log(JSON.stringify(parseMakeCatalog(body)));
