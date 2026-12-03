import { buildSearchUrls } from '../../server/parsers/avito';
const cfg: any = { enabled: true, intervalMinutes: 60, fetchDetails: false, maxDetailsPerRun: 0, staleHours: 72, region: 'all', pages: 1, mode: 'direct', brands: ['all'], maxBrandsPerRun: 1 };
console.log('all:', buildSearchUrls({ ...cfg }, false).length, buildSearchUrls({ ...cfg }, false).slice(0, 3));
console.log('lada:', buildSearchUrls({ ...cfg, brands: ['lada'] }, false));
