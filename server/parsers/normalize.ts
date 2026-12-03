import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------------
// Бренды
// ---------------------------------------------------------------------------

const BRAND_ALIASES: Record<string, string> = {
  toyota: 'Toyota', тойота: 'Toyota',
  kia: 'Kia', киа: 'Kia', кия: 'Kia',
  hyundai: 'Hyundai', хендай: 'Hyundai', хундай: 'Hyundai', хёндэ: 'Hyundai', хендэ: 'Hyundai',
  volkswagen: 'Volkswagen', фольксваген: 'Volkswagen', vw: 'Volkswagen', фв: 'Volkswagen',
  lada: 'Lada', лада: 'Lada', ваз: 'Lada', вазлада: 'Lada', ladaваз: 'Lada', вазlada: 'Lada', жигули: 'Lada', vaz: 'Lada',
  renault: 'Renault', рено: 'Renault',
  nissan: 'Nissan', ниссан: 'Nissan',
  skoda: 'Skoda', шкода: 'Skoda',
  ford: 'Ford', форд: 'Ford',
  mazda: 'Mazda', мазда: 'Mazda',
  bmw: 'BMW', бмв: 'BMW', бэмвэ: 'BMW',
  mercedesbenz: 'Mercedes-Benz', мерседесбенц: 'Mercedes-Benz', мерседес: 'Mercedes-Benz', mercedes: 'Mercedes-Benz', мерс: 'Mercedes-Benz',
  audi: 'Audi', ауди: 'Audi',
  chevrolet: 'Chevrolet', шевроле: 'Chevrolet', шевролет: 'Chevrolet',
  mitsubishi: 'Mitsubishi', мицубиси: 'Mitsubishi', митсубиси: 'Mitsubishi', мицубиши: 'Mitsubishi',
  honda: 'Honda', хонда: 'Honda',
  geely: 'Geely', джили: 'Geely', гили: 'Geely',
  chery: 'Chery', чери: 'Chery', черри: 'Chery',
  haval: 'Haval', хавал: 'Haval', хавейл: 'Haval',
  omoda: 'Omoda', омода: 'Omoda',
  exeed: 'Exeed', эксид: 'Exeed', cheryexeed: 'Exeed', чериэксид: 'Exeed',
  changan: 'Changan', чанган: 'Changan', чаньган: 'Changan',
  lifan: 'Lifan', лифан: 'Lifan', лифэн: 'Lifan',
  ssangyong: 'SsangYong', сангйонг: 'SsangYong', сангеленг: 'SsangYong', сангёнг: 'SsangYong',
  lexus: 'Lexus', лексус: 'Lexus',
  infiniti: 'Infiniti', инфинити: 'Infiniti',
  landrover: 'Land Rover', лендровер: 'Land Rover',
  porsche: 'Porsche', порше: 'Porsche', порш: 'Porsche',
  volvo: 'Volvo', вольво: 'Volvo',
  peugeot: 'Peugeot', пежо: 'Peugeot',
  citroen: 'Citroen', ситроен: 'Citroen',
  opel: 'Opel', опель: 'Opel',
  fiat: 'Fiat', фиат: 'Fiat',
  suzuki: 'Suzuki', сузуки: 'Suzuki',
  subaru: 'Subaru', субару: 'Subaru',
  jeep: 'Jeep', джип: 'Jeep',
  chrysler: 'Chrysler', крайслер: 'Chrysler',
  dodge: 'Dodge', додж: 'Dodge',
  cadillac: 'Cadillac', кадиллак: 'Cadillac',
  tesla: 'Tesla', тесла: 'Tesla',
  greatwall: 'Great Wall', грейтволл: 'Great Wall', греатволл: 'Great Wall',
  daewoo: 'Daewoo', дэу: 'Daewoo', део: 'Daewoo',
  ravon: 'Ravon', равон: 'Ravon',
  uaz: 'UAZ', уаз: 'UAZ',
  gaz: 'GAZ', газ: 'GAZ', волга: 'GAZ',
  moskvich: 'Moskvich', москвич: 'Moskvich',
  tagaz: 'TagAZ', тагаз: 'TagAZ',
  zaz: 'ZAZ', заз: 'ZAZ',
  mini: 'Mini', мини: 'Mini',
  seat: 'Seat', сеат: 'Seat',
  datsun: 'Datsun', датсун: 'Datsun',
  genesis: 'Genesis', генезис: 'Genesis', дженезис: 'Genesis',
  jaguar: 'Jaguar', ягуар: 'Jaguar',
  bentley: 'Bentley', бентли: 'Bentley',
  rollsroyce: 'Rolls-Royce', роллсройс: 'Rolls-Royce',
  maserati: 'Maserati', мазерати: 'Maserati',
  ferrari: 'Ferrari', феррари: 'Ferrari',
  lamborghini: 'Lamborghini', ламборджини: 'Lamborghini',
  astonmartin: 'Aston Martin', астонмартин: 'Aston Martin',
  alfaromeo: 'Alfa Romeo', альфаромео: 'Alfa Romeo',
  byd: 'BYD', бид: 'BYD', бюд: 'BYD',
  liauto: 'Li Auto', лиавто: 'Li Auto',
  zeekr: 'Zeekr', зикр: 'Zeekr',
  tank: 'Tank', танк: 'Tank',
  voyah: 'Voyah', войя: 'Voyah', войа: 'Voyah',
  gac: 'GAC', гак: 'GAC',
  dongfeng: 'Dongfeng', донгфенг: 'Dongfeng',
  faw: 'FAW', фав: 'FAW',
  jac: 'JAC', джак: 'JAC',
  baic: 'BAIC', баик: 'BAIC',
  belgee: 'Belgee', белджи: 'Belgee',
  jetour: 'Jetour', джетур: 'Jetour',
  kaiyi: 'Kaiyi', каи: 'Kaiyi',
  brilliance: 'Brilliance', бриллианс: 'Brilliance',
  foton: 'Foton', фотон: 'Foton',
  isuzu: 'Isuzu', исзузу: 'Isuzu',
  iveco: 'Iveco', ивеко: 'Iveco',
  man: 'MAN', ман: 'MAN',
  scania: 'Scania', скания: 'Scania',
  kamaz: 'KamAZ', камаз: 'KamAZ',
  bogdan: 'Bogdan', богдан: 'Bogdan',
  irankhodro: 'Iran Khodro', иранходро: 'Iran Khodro',
  luxgen: 'Luxgen', люксген: 'Luxgen',
  mercury: 'Mercury', меркури: 'Mercury',
  lincoln: 'Lincoln', линкольн: 'Lincoln',
  buick: 'Buick', бьюик: 'Buick',
  gmc: 'GMC', джиэмси: 'GMC',
  hummer: 'Hummer', хаммер: 'Hummer',
  pontiac: 'Pontiac', понтиак: 'Pontiac',
  acura: 'Acura', акура: 'Acura',
  scion: 'Scion', сион: 'Scion',
  daihatsu: 'Daihatsu', дайхатсу: 'Daihatsu',
  aito: 'AITO', аито: 'AITO',
  avatr: 'Avatr', аватр: 'Avatr',
  arcfox: 'Arcfox', аркфокс: 'Arcfox',
  aurus: 'Aurus', аурус: 'Aurus',
  baojun: 'Baojun', баоджун: 'Baojun',
  baw: 'BAW', бав: 'BAW',
  bydauto: 'BYD',
  fengon: 'Fengon',
  forthing: 'Forthing',
  gacmotor: 'GAC',
  jmc: 'JMC',
  livan: 'Livan', ливан: 'Livan',
  lynkco: 'Lynk & Co', линкко: 'Lynk & Co',
  ora: 'ORA', ора: 'ORA',
  skywell: 'Skywell',
  solaris: 'Solaris', солярис: 'Solaris',
  soueast: 'Soueast',
  vgv: 'VGV',
  wuling: 'Wuling', вулинг: 'Wuling',
  xcite: 'Xcite', иксит: 'Xcite',
  xpeng: 'XPeng', икспинг: 'XPeng',
  yema: 'Yema',
  zhidou: 'Zhidou',
};

export function brandKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]/g, '');
}

/** Приводит название марки к каноническому виду. */
export function normalizeBrand(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const key = brandKey(trimmed);
  return BRAND_ALIASES[key] ?? titleCase(trimmed);
}

/** Возвращает каноническое название, только если марка известна. */
export function lookupBrand(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = brandKey(raw);
  return BRAND_ALIASES[key] ?? null;
}

/**
 * «Land Rover Discovery, 2015» → { brand: 'Land Rover', model: 'Discovery', year: 2015 }.
 * Если марка не найдена в словаре, берётся первое слово.
 */
export function splitBrandModel(title: string): { brand: string; model: string; year: number | null } {
  const cleaned = title.replace(/\s+/g, ' ').trim();
  const yearMatch = /,?\s*(\d{4})\s*$/.exec(cleaned);
  const year = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;
  const withoutYear = (yearMatch ? cleaned.slice(0, yearMatch.index) : cleaned).replace(/[,\s]+$/, '').trim();
  const words = withoutYear.split(' ').filter(Boolean);
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    const candidate = words.slice(0, n).join(' ');
    const known = lookupBrand(candidate);
    if (known) {
      return { brand: known, model: normalizeModel(words.slice(n).join(' ')), year };
    }
  }
  return {
    brand: normalizeBrand(words[0] ?? ''),
    model: normalizeModel(words.slice(1).join(' ')),
    year,
  };
}

export interface SpecFields {
  engineVolume: number | null;
  enginePower: number | null;
  engineType: string | null;
  transmission: string | null;
  drive: string | null;
  bodyType: string | null;
  color: string | null;
  mileage: number | null;
}

function emptySpecs(): SpecFields {
  return {
    engineVolume: null,
    enginePower: null,
    engineType: null,
    transmission: null,
    drive: null,
    bodyType: null,
    color: null,
    mileage: null,
  };
}

/**
 * Разбирает строку характеристик вида
 * «2015, 167 000 км, 2.5 л (181 л.с.), бензин, АКПП, седан».
 */
export function parseSpecText(text: string | null | undefined): SpecFields {
  const out = emptySpecs();
  if (!text) return out;
  const parts = text
    .split(/[,;·•|]/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const engine = parseEngine(part);
    if (engine.volume != null && out.engineVolume == null) out.engineVolume = engine.volume;
    if (engine.power != null && out.enginePower == null) out.enginePower = engine.power;
    if (out.engineType == null && part.length < 24) out.engineType = normalizeFuel(part);
    if (out.transmission == null && part.length < 24) out.transmission = normalizeTransmission(part);
    if (out.drive == null && part.length < 24) out.drive = normalizeDrive(part);
    if (out.bodyType == null && part.length < 30) out.bodyType = normalizeBodyType(part);
    if (out.color == null && part.length < 30) out.color = normalizeColor(part);
    if (out.mileage == null && /км|km/i.test(part)) out.mileage = parseMileage(part);
  }
  return out;
}

/**
 * «Московская область, Химки» → { region: 'Московская область', city: 'Химки' }.
 * «Москва» → { region: 'Москва', city: 'Москва' }.
 */
export function parseLocation(raw: string | null | undefined): { region: string | null; city: string | null } {
  if (!raw) return { region: null, city: null };
  // «Китай → Москва»: автомобиль ввозится, продаётся в конечной точке.
  const arrow = raw.lastIndexOf('\u2192');
  if (arrow >= 0) raw = raw.slice(arrow + 1);
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { region: null, city: null };
  const looksLikeRegion = (p: string) =>
    /область|край|республика|округ|автономн/i.test(p) || /^(москва|санкт-петербург|севастополь)$/i.test(p);
  if (parts.length >= 2 && looksLikeRegion(parts[0])) {
    return { region: normalizeRegion(parts[0]), city: parts[1] };
  }
  const city = parts[0];
  return { region: regionFromCity(city), city };
}

/** «land_cruiser» → «Land Cruiser», «cx-5» → «CX-5», «x5» → «X5». */
export function slugToModel(slug: string): string {
  return slug
    .split('_')
    .filter(Boolean)
    .map((part) => {
      if (/\d/.test(part) || part.length <= 2) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

export function normalizeModel(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  if (/[A-ZА-Я]/.test(trimmed)) return trimmed;
  return slugToModel(trimmed.replace(/[\s-]+/g, '_'));
}

function titleCase(value: string): string {
  return value
    .split(' ')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

// ---------------------------------------------------------------------------
// Технические характеристики
// ---------------------------------------------------------------------------

export function normalizeFuel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/ё/g, 'е');
  if (t.includes('электро')) return 'электро';
  if (t.includes('гибрид') || t.includes('plug-in') || t.includes('plug in')) return 'гибрид';
  if (t.includes('дизел')) return 'дизель';
  if (t.includes('газ')) return 'газ';
  if (t.includes('бензин')) return 'бензин';
  return null;
}

export function normalizeTransmission(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/ё/g, 'е').trim();
  if (/вариатор|cvt/.test(t)) return 'вариатор';
  if (/робот|dsg|ркпп|s-tronic|powershift|getrag/.test(t)) return 'робот';
  if (/мкпп|механ|mt\b|^мт$/.test(t)) return 'МКПП';
  if (/акпп|автомат|automatic|^ат$|^at$/.test(t)) return 'АКПП';
  return null;
}

export function normalizeDrive(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/ё/g, 'е').trim();
  if (/полн|4wd|awd|4x4|4х4|quattro|xdrive/.test(t)) return 'полный';
  if (/перед|fwd|2wd/.test(t)) return 'передний';
  if (/задн|rwd/.test(t)) return 'задний';
  return null;
}

const BODY_TYPES: [RegExp, string][] = [
  [/внедорожник|кроссовер|паркетник|suv/, 'внедорожник'],
  [/х[эе]тчб[эе]к/, 'хэтчбек'],
  [/универсал/, 'универсал'],
  [/лифтб[эе]к/, 'лифтбек'],
  [/фастб[эе]к/, 'фастбэк'],
  [/седан/, 'седан'],
  [/купе/, 'купе'],
  [/кабриолет/, 'кабриолет'],
  [/родстер/, 'родстер'],
  [/минивэн|микроавтобус|компактвэн/, 'минивэн'],
  [/фургон/, 'фургон'],
  [/пикап/, 'пикап'],
  [/тарга/, 'тарга'],
];

export function normalizeBodyType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/ё/g, 'е');
  for (const [re, value] of BODY_TYPES) if (re.test(t)) return value;
  return null;
}

export const COLORS = [
  'белый', 'чёрный', 'серебристый', 'серый', 'синий', 'красный', 'зелёный', 'коричневый',
  'бежевый', 'жёлтый', 'оранжевый', 'фиолетовый', 'голубой', 'золотистый', 'розовый',
  'бордовый', 'вишнёвый', 'графитовый', 'тёмно-синий', 'тёмно-зелёный', 'тёмно-серый',
  'светло-зелёный', 'светло-серый', 'песочный', 'оливковый', 'бирюзовый', 'хамелеон',
  'пурпурный', 'салатовый', 'горчичный', 'малиновый', 'сиреневый', 'мокрый асфальт',
];

export function normalizeColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase().replace(/ё/g, 'е').trim();
  for (const c of COLORS) {
    if (t === c.replace(/ё/g, 'е') || t.includes(c.replace(/ё/g, 'е'))) return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Числа и даты
// ---------------------------------------------------------------------------

/** «1 599 000 ₽» → 1599000 */
export function parsePrice(text: string | null | undefined): number | null {
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** «167 000 км» → 167000, «без пробега» → 0 */
export function parseMileage(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/без пробега|новый/.test(t)) return 0;
  const m = /([\d\s\u00a0]+)\s*(?:км|km)/i.exec(t);
  if (!m) return null;
  const digits = m[1].replace(/\D/g, '');
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) ? value : null;
}

export function parseIntStrict(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /(\d[\d\s\u00a0]*)/.exec(text);
  if (!m) return null;
  const value = Number.parseInt(m[1].replace(/\D/g, ''), 10);
  return Number.isFinite(value) ? value : null;
}

/** «2.5 л (181 л.с.)» → { volume: 2.5, power: 181 } */
export function parseEngine(text: string | null | undefined): { volume: number | null; power: number | null } {
  const result: { volume: number | null; power: number | null } = { volume: null, power: null };
  if (!text) return result;
  // «2.5 л», но не «181 л.с.» (мощность).
  const volume = /(\d+(?:[.,]\d+)?)\s*л(?![.\s]*с)/i.exec(text);
  if (volume) {
    const v = Number.parseFloat(volume[1].replace(',', '.'));
    if (Number.isFinite(v) && v > 0 && v < 20) result.volume = v;
  }
  const power = /(\d{2,4})\s*л\.?\s*с/i.exec(text) ?? /\((\d{2,4})\)/.exec(text);
  if (power) {
    const p = Number.parseInt(power[1], 10);
    if (Number.isFinite(p) && p > 10 && p < 3000) result.power = p;
  }
  return result;
}

/**
 * Парсит относительные даты площадок: «сегодня», «вчера», «1 час назад», «3 дня назад»,
 * «12.11.2024», «12 ноября».
 */
export function parseRelativeDate(text: string | null | undefined, now: Date = new Date()): string | null {
  if (!text) return null;
  const t = text.toLowerCase().replace(/ё/g, 'е').trim();
  const at = (d: Date) => d.toISOString();

  const timeMatch = /(\d{1,2}):(\d{2})/.exec(t);
  const withTime = (d: Date): Date => {
    if (timeMatch) d.setHours(Number(timeMatch[1]), Number(timeMatch[2]), 0, 0);
    return d;
  };

  if (/^сегодня|^только что|^только что/.test(t)) return at(withTime(new Date(now)));
  if (/^вчера/.test(t)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return at(withTime(d));
  }

  const rel = /(\d+)\s*(минут|мин\b|час|дн|день|дня|дней|недел|месяц|год|лет)/.exec(t);
  if (rel && /назад/.test(t)) {
    const n = Number.parseInt(rel[1], 10);
    const unit = rel[2];
    const d = new Date(now);
    if (unit.startsWith('мин')) d.setMinutes(d.getMinutes() - n);
    else if (unit.startsWith('час')) d.setHours(d.getHours() - n);
    else if (unit.startsWith('дн') || unit.startsWith('день') || unit.startsWith('дня') || unit.startsWith('дней'))
      d.setDate(d.getDate() - n);
    else if (unit.startsWith('недел')) d.setDate(d.getDate() - n * 7);
    else if (unit.startsWith('месяц')) d.setMonth(d.getMonth() - n);
    else d.setFullYear(d.getFullYear() - n);
    return at(d);
  }

  const numeric = /(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/.exec(t);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    let year = numeric[3] ? Number(numeric[3]) : now.getFullYear();
    if (year < 100) year += 2000;
    const d = new Date(year, month - 1, day, 12, 0, 0);
    if (!numeric[3] && d.getTime() > now.getTime()) d.setFullYear(d.getFullYear() - 1);
    return at(d);
  }

  const months = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];
  for (let i = 0; i < months.length; i++) {
    if (t.includes(months[i])) {
      const dayMatch = /(\d{1,2})\s/.exec(t);
      const day = dayMatch ? Number(dayMatch[1]) : 1;
      const d = new Date(now.getFullYear(), i, day, 12, 0, 0);
      if (d.getTime() > now.getTime()) d.setFullYear(d.getFullYear() - 1);
      return at(d);
    }
  }

  const iso = Date.parse(text);
  if (!Number.isNaN(iso)) return new Date(iso).toISOString();
  return null;
}

// ---------------------------------------------------------------------------
// Регионы
// ---------------------------------------------------------------------------

const CITY_REGION_PAIRS = `
Москва|Москва
Зеленоград|Москва
Троицк|Москва
Щербинка|Москва
Химки|Московская область
Балашиха|Московская область
Люберцы|Московская область
Мытищи|Московская область
Красногорск|Московская область
Подольск|Московская область
Королёв|Московская область
Одинцово|Московская область
Домодедово|Московская область
Электросталь|Московская область
Колпино|Санкт-Петербург
Пушкин|Санкт-Петербург
Петергоф|Санкт-Петербург
Краснодар|Краснодарский край
Сочи|Краснодарский край
Новороссийск|Краснодарский край
Армавир|Краснодарский край
Анапа|Краснодарский край
Екатеринбург|Свердловская область
Нижний Тагил|Свердловская область
Каменск-Уральский|Свердловская область
Новосибирск|Новосибирская область
Бердск|Новосибирская область
Казань|Республика Татарстан
Набережные Челны|Республика Татарстан
Нижнекамск|Республика Татарстан
Альметьевск|Республика Татарстан
Нижний Новгород|Нижегородская область
Дзержинск|Нижегородская область
Арзамас|Нижегородская область
Самара|Самарская область
Тольятти|Самарская область
Сызрань|Самарская область
Ростов-на-Дону|Ростовская область
Таганрог|Ростовская область
Шахты|Ростовская область
Новочеркасск|Ростовская область
Волгодонск|Ростовская область
Уфа|Республика Башкортостан
Стерлитамак|Республика Башкортостан
Салават|Республика Башкортостан
Челябинск|Челябинская область
Магнитогорск|Челябинская область
Златоуст|Челябинская область
Миасс|Челябинская область
Красноярск|Красноярский край
Ачинск|Красноярский край
Канск|Красноярский край
Воронеж|Воронежская область
Борисоглебск|Воронежская область
Пермь|Пермский край
Березники|Пермский край
Соликамск|Пермский край
Волгоград|Волгоградская область
Волжский|Волгоградская область
Камышин|Волгоградская область
Тюмень|Тюменская область
Тобольск|Тюменская область
Иркутск|Иркутская область
Братск|Иркутская область
Ангарск|Иркутская область
Усолье-Сибирское|Иркутская область
Владивосток|Приморский край
Уссурийск|Приморский край
Находка|Приморский край
Артём|Приморский край
Хабаровск|Хабаровский край
Комсомольск-на-Амуре|Хабаровский край
Омск|Омская область
Саратов|Саратовская область
Энгельс|Саратовская область
Балаково|Саратовская область
Ярославль|Ярославская область
Рыбинск|Ярославская область
Кемерово|Кемеровская область
Новокузнецк|Кемеровская область
Прокопьевск|Кемеровская область
Барнаул|Алтайский край
Бийск|Алтайский край
Рубцовск|Алтайский край
Ставрополь|Ставропольский край
Пятигорск|Ставропольский край
Кисловодск|Ставропольский край
Невинномысск|Ставропольский край
Оренбург|Оренбургская область
Орск|Оренбургская область
Владимир|Владимирская область
Ковров|Владимирская область
Муром|Владимирская область
Тула|Тульская область
Новомосковск|Тульская область
Калуга|Калужская область
Обнинск|Калужская область
Тверь|Тверская область
Рязань|Рязанская область
Белгород|Белгородская область
Старый Оскол|Белгородская область
Губкин|Белгородская область
Липецк|Липецкая область
Елец|Липецкая область
Тамбов|Тамбовская область
Курск|Курская область
Железногорск|Курская область
Брянск|Брянская область
Смоленск|Смоленская область
Орёл|Орловская область
Иваново|Ивановская область
Кострома|Костромская область
Вологда|Вологодская область
Череповец|Вологодская область
Архангельск|Архангельская область
Северодвинск|Архангельская область
Мурманск|Мурманская область
Апатиты|Мурманская область
Великий Новгород|Новгородская область
Псков|Псковская область
Калининград|Калининградская область
Петрозаводск|Республика Карелия
Сыктывкар|Республика Коми
Ухта|Республика Коми
Махачкала|Республика Дагестан
Дербент|Республика Дагестан
Каспийск|Республика Дагестан
Грозный|Чеченская Республика
Назрань|Республика Ингушетия
Нальчик|Кабардино-Балкарская Республика
Черкесск|Карачаево-Черкесская Республика
Владикавказ|Республика Северная Осетия — Алания
Майкоп|Республика Адыгея
Симферополь|Республика Крым
Севастополь|Севастополь
Керчь|Республика Крым
Евпатория|Республика Крым
Ялта|Республика Крым
Астрахань|Астраханская область
Ульяновск|Ульяновская область
Димитровград|Ульяновская область
Пенза|Пензенская область
Киров|Кировская область
Ижевск|Удмуртская Республика
Чебоксары|Чувашская Республика
Новочебоксарск|Чувашская Республика
Йошкар-Ола|Республика Марий Эл
Саранск|Республика Мордовия
Чита|Забайкальский край
Улан-Удэ|Республика Бурятия
Благовещенск|Амурская область
Южно-Сахалинск|Сахалинская область
Петропавловск-Камчатский|Камчатский край
Магадан|Магаданская область
Якутск|Республика Саха (Якутия)
Сургут|Ханты-Мансийский автономный округ
Нижневартовск|Ханты-Мансийский автономный округ
Нефтеюганск|Ханты-Мансийский автономный округ
Ханты-Мансийск|Ханты-Мансийский автономный округ
Новый Уренгой|Ямало-Ненецкий автономный округ
Ноябрьск|Ямало-Ненецкий автономный округ
Салехард|Ямало-Ненецкий автономный округ
Томск|Томская область
Северск|Томская область
Курган|Курганская область
Шадринск|Курганская область
Гатчина|Ленинградская область
Выборг|Ленинградская область
Всеволожск|Ленинградская область
Сосновый Бор|Ленинградская область
Кстово|Нижегородская область
Бор|Нижегородская область
Пятигорск|Ставропольский край
Минеральные Воды|Ставропольский край
Геленджик|Краснодарский край
Туапсе|Краснодарский край
Ейск|Краснодарский край
Кропоткин|Краснодарский край
Славянск-на-Кубани|Краснодарский край
`.trim();

const CITY_TO_REGION = new Map<string, string>();
for (const line of CITY_REGION_PAIRS.split('\n')) {
  const [city, region] = line.split('|');
  if (city && region) CITY_TO_REGION.set(city.trim().toLowerCase().replace(/ё/g, 'е'), region.trim());
}

/**
 * Определяет регион по городу. Если город неизвестен, регионом считается сам город.
 */
export function regionFromCity(city: string | null | undefined): string | null {
  if (!city) return null;
  const cleaned = city
    .replace(/^г\.\s*/i, '')
    .replace(/^город\s+/i, '')
    .split(',')[0]
    .trim();
  if (!cleaned) return null;
  const key = cleaned.toLowerCase().replace(/ё/g, 'е');
  return CITY_TO_REGION.get(key) ?? cleaned;
}

/** Нормализует название региона (для разных площадок). */
export function normalizeRegion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const key = cleaned.toLowerCase().replace(/ё/g, 'е');
  for (const [city, region] of CITY_TO_REGION) {
    if (region.toLowerCase().replace(/ё/g, 'е') === key) return region;
  }
  return regionFromCity(cleaned);
}

// ---------------------------------------------------------------------------
// Дедупликация
// ---------------------------------------------------------------------------

/**
 * Ключ для поиска возможных дубликатов одного автомобиля на разных площадках.
 * VIN используется, только если он полный (не маскированный).
 */
export function computeFingerprint(input: {
  brand: string;
  model: string;
  year: number;
  mileage?: number | null;
  city?: string | null;
  vin?: string | null;
}): string {
  const vin = input.vin?.trim();
  if (vin && vin.length >= 17 && !vin.includes('*')) {
    return `vin:${vin.toUpperCase()}`;
  }
  const mileage = input.mileage == null ? 'na' : String(Math.floor(input.mileage / 5000));
  const city = (input.city ?? '').toLowerCase().replace(/ё/g, 'е').trim();
  const raw = `${brandKey(input.brand)}|${brandKey(input.model)}|${input.year}|${mileage}|${city}`;
  return createHash('sha1').update(raw).digest('hex').slice(0, 20);
}
