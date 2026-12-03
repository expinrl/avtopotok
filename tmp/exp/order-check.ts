import { buildSearchUrls } from '../../server/parsers/avito';
const cfg: any = { enabled: true, intervalMinutes: 60, fetchDetails: false, maxDetailsPerRun: 0, staleHours: 72, region: 'all', pages: 1, mode: 'direct', brands: ['all'], maxBrandsPerRun: 0 };
const urls = buildSearchUrls({ ...cfg }, false).map((u) => u.split('/').pop());
console.log('всего марок в очереди:', urls.length);
console.log('первые 12:', urls.slice(0, 12).join(', '));
console.log('хвост:', urls.slice(-5).join(', '));
console.log('дубликатов:', urls.length - new Set(urls).size);
