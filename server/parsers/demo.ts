import { config } from '../config';
import type { ParseContext, ParsedListing, ProbeResult, SourceAdapter, SourceConfig } from './types';
import { COLORS } from './normalize';

interface DemoModel {
  name: string;
  basePrice: number; // цена за автомобиль 2021 года с пробегом 80 000 км
  body: string;
  engines: number[];
  powers: number[];
  transmissions: string[];
  drives: string[];
}

const CATALOG: Record<string, DemoModel[]> = {
  Toyota: [
    { name: 'Camry', basePrice: 2_450_000, body: 'седан', engines: [2.0, 2.5, 3.5], powers: [150, 181, 249], transmissions: ['АКПП'], drives: ['передний'] },
    { name: 'Corolla', basePrice: 1_600_000, body: 'седан', engines: [1.6, 1.8], powers: [122, 140], transmissions: ['АКПП', 'МКПП', 'вариатор'], drives: ['передний'] },
    { name: 'RAV4', basePrice: 2_750_000, body: 'внедорожник', engines: [2.0, 2.5], powers: [150, 199], transmissions: ['АКПП', 'вариатор'], drives: ['полный', 'передний'] },
    { name: 'Land Cruiser', basePrice: 6_800_000, body: 'внедорожник', engines: [4.5, 4.6], powers: [249, 309], transmissions: ['АКПП'], drives: ['полный'] },
    { name: 'Hilux', basePrice: 3_500_000, body: 'пикап', engines: [2.8], powers: [200], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  Kia: [
    { name: 'Rio', basePrice: 1_250_000, body: 'седан', engines: [1.4, 1.6], powers: [100, 123], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Creta', basePrice: 1_750_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [123, 150], transmissions: ['АКПП', 'МКПП'], drives: ['полный', 'передний'] },
    { name: 'Optima', basePrice: 2_100_000, body: 'седан', engines: [2.0, 2.4], powers: [150, 188], transmissions: ['АКПП'], drives: ['передний'] },
    { name: 'Sportage', basePrice: 2_300_000, body: 'внедорожник', engines: [2.0, 2.4], powers: [150, 184], transmissions: ['АКПП'], drives: ['полный', 'передний'] },
    { name: 'Sorento', basePrice: 3_100_000, body: 'внедорожник', engines: [2.2, 2.5], powers: [199, 180], transmissions: ['АКПП', 'робот'], drives: ['полный'] },
  ],
  Hyundai: [
    { name: 'Solaris', basePrice: 1_300_000, body: 'седан', engines: [1.4, 1.6], powers: [100, 123], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Creta', basePrice: 1_800_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [123, 150], transmissions: ['АКПП'], drives: ['полный', 'передний'] },
    { name: 'Elantra', basePrice: 1_650_000, body: 'седан', engines: [1.6, 2.0], powers: [128, 150], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Tucson', basePrice: 2_350_000, body: 'внедорожник', engines: [2.0, 2.4], powers: [150, 184], transmissions: ['АКПП', 'робот'], drives: ['полный', 'передний'] },
    { name: 'Santa Fe', basePrice: 3_300_000, body: 'внедорожник', engines: [2.2, 2.5], powers: [199, 180], transmissions: ['АКПП', 'робот'], drives: ['полный'] },
  ],
  Volkswagen: [
    { name: 'Polo', basePrice: 1_350_000, body: 'седан', engines: [1.4, 1.6], powers: [90, 110], transmissions: ['АКПП', 'МКПП', 'робот'], drives: ['передний'] },
    { name: 'Tiguan', basePrice: 2_500_000, body: 'внедорожник', engines: [1.4, 2.0], powers: [150, 180], transmissions: ['робот', 'АКПП'], drives: ['полный', 'передний'] },
    { name: 'Passat', basePrice: 2_200_000, body: 'седан', engines: [1.4, 1.8, 2.0], powers: [150, 180, 190], transmissions: ['робот', 'АКПП'], drives: ['передний', 'полный'] },
    { name: 'Golf', basePrice: 1_700_000, body: 'хэтчбек', engines: [1.4, 1.6], powers: [110, 125], transmissions: ['робот', 'МКПП', 'АКПП'], drives: ['передний'] },
  ],
  Lada: [
    { name: 'Granta', basePrice: 750_000, body: 'седан', engines: [1.6], powers: [87, 98, 106], transmissions: ['МКПП', 'АКПП'], drives: ['передний'] },
    { name: 'Vesta', basePrice: 1_100_000, body: 'седан', engines: [1.6, 1.8], powers: [106, 122], transmissions: ['МКПП', 'АКПП', 'вариатор'], drives: ['передний'] },
    { name: 'XRAY', basePrice: 1_150_000, body: 'хэтчбек', engines: [1.6, 1.8], powers: [106, 122], transmissions: ['МКПП', 'АКПП'], drives: ['передний'] },
    { name: 'Niva Travel', basePrice: 1_050_000, body: 'внедорожник', engines: [1.7], powers: [80], transmissions: ['МКПП'], drives: ['полный'] },
  ],
  Renault: [
    { name: 'Logan', basePrice: 850_000, body: 'седан', engines: [1.4, 1.6], powers: [75, 102], transmissions: ['МКПП', 'АКПП'], drives: ['передний'] },
    { name: 'Duster', basePrice: 1_450_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [114, 143], transmissions: ['МКПП', 'АКПП'], drives: ['полный', 'передний'] },
    { name: 'Sandero', basePrice: 900_000, body: 'хэтчбек', engines: [1.4, 1.6], powers: [75, 102], transmissions: ['МКПП', 'АКПП'], drives: ['передний'] },
    { name: 'Kaptur', basePrice: 1_650_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [114, 143], transmissions: ['АКПП', 'вариатор', 'МКПП'], drives: ['полный', 'передний'] },
  ],
  Nissan: [
    { name: 'Qashqai', basePrice: 2_150_000, body: 'внедорожник', engines: [1.3, 2.0], powers: [150, 144], transmissions: ['вариатор', 'МКПП', 'робот'], drives: ['полный', 'передний'] },
    { name: 'X-Trail', basePrice: 2_350_000, body: 'внедорожник', engines: [2.0, 2.5], powers: [144, 171], transmissions: ['вариатор'], drives: ['полный', 'передний'] },
    { name: 'Almera', basePrice: 1_050_000, body: 'седан', engines: [1.6], powers: [102], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Note', basePrice: 1_150_000, body: 'хэтчбек', engines: [1.6], powers: [110], transmissions: ['вариатор', 'МКПП'], drives: ['передний'] },
  ],
  Skoda: [
    { name: 'Octavia', basePrice: 1_950_000, body: 'лифтбек', engines: [1.4, 1.6, 1.8], powers: [150, 110, 180], transmissions: ['робот', 'АКПП', 'МКПП'], drives: ['передний', 'полный'] },
    { name: 'Rapid', basePrice: 1_400_000, body: 'лифтбек', engines: [1.4, 1.6], powers: [90, 110], transmissions: ['МКПП', 'АКПП', 'робот'], drives: ['передний'] },
    { name: 'Karoq', basePrice: 2_300_000, body: 'внедорожник', engines: [1.4, 2.0], powers: [150, 180], transmissions: ['робот', 'АКПП'], drives: ['полный', 'передний'] },
    { name: 'Kodiaq', basePrice: 3_000_000, body: 'внедорожник', engines: [1.4, 2.0], powers: [150, 180], transmissions: ['робот', 'АКПП'], drives: ['полный'] },
  ],
  Ford: [
    { name: 'Focus', basePrice: 1_250_000, body: 'хэтчбек', engines: [1.6, 1.5], powers: [105, 125, 150], transmissions: ['МКПП', 'робот', 'АКПП'], drives: ['передний'] },
    { name: 'EcoSport', basePrice: 1_500_000, body: 'внедорожник', engines: [1.5, 1.6], powers: [123, 122], transmissions: ['МКПП', 'АКПП', 'робот'], drives: ['передний', 'полный'] },
    { name: 'Mondeo', basePrice: 1_800_000, body: 'седан', engines: [2.0, 2.5], powers: [145, 149, 200], transmissions: ['АКПП', 'МКПП', 'робот'], drives: ['передний'] },
    { name: 'Transit', basePrice: 2_600_000, body: 'фургон', engines: [2.2], powers: [125, 155], transmissions: ['МКПП'], drives: ['передний', 'полный'] },
  ],
  Mazda: [
    { name: 'CX-5', basePrice: 2_550_000, body: 'внедорожник', engines: [2.0, 2.5], powers: [150, 194], transmissions: ['АКПП'], drives: ['полный', 'передний'] },
    { name: 'Mazda3', basePrice: 1_750_000, body: 'седан', engines: [1.5, 2.0], powers: [120, 150], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Mazda6', basePrice: 2_300_000, body: 'седан', engines: [2.0, 2.5], powers: [150, 194], transmissions: ['АКПП'], drives: ['передний'] },
    { name: 'CX-9', basePrice: 3_900_000, body: 'внедорожник', engines: [2.5], powers: [231], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  BMW: [
    { name: '3 серия', basePrice: 3_100_000, body: 'седан', engines: [2.0], powers: [184, 258], transmissions: ['АКПП', 'робот'], drives: ['задний', 'полный'] },
    { name: '5 серия', basePrice: 4_300_000, body: 'седан', engines: [2.0, 3.0], powers: [190, 249], transmissions: ['АКПП'], drives: ['задний', 'полный'] },
    { name: 'X5', basePrice: 5_600_000, body: 'внедорожник', engines: [2.0, 3.0], powers: [249, 340], transmissions: ['АКПП'], drives: ['полный'] },
    { name: 'X3', basePrice: 4_000_000, body: 'внедорожник', engines: [2.0], powers: [184, 249], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  'Mercedes-Benz': [
    { name: 'C-Class', basePrice: 3_400_000, body: 'седан', engines: [1.5, 2.0], powers: [156, 197], transmissions: ['АКПП'], drives: ['задний', 'полный'] },
    { name: 'E-Class', basePrice: 4_600_000, body: 'седан', engines: [2.0], powers: [197, 245], transmissions: ['АКПП'], drives: ['задний', 'полный'] },
    { name: 'GLC', basePrice: 4_500_000, body: 'внедорожник', engines: [2.0], powers: [197, 249], transmissions: ['АКПП'], drives: ['полный'] },
    { name: 'GLE', basePrice: 6_200_000, body: 'внедорожник', engines: [2.0, 3.0], powers: [249, 367], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  Audi: [
    { name: 'A4', basePrice: 2_900_000, body: 'седан', engines: [1.4, 2.0], powers: [150, 190], transmissions: ['робот', 'АКПП'], drives: ['передний', 'полный'] },
    { name: 'A6', basePrice: 3_900_000, body: 'седан', engines: [2.0], powers: [190, 245], transmissions: ['робот'], drives: ['полный', 'передний'] },
    { name: 'Q5', basePrice: 4_100_000, body: 'внедорожник', engines: [2.0], powers: [190, 249], transmissions: ['робот'], drives: ['полный'] },
    { name: 'Q7', basePrice: 5_800_000, body: 'внедорожник', engines: [2.0, 3.0], powers: [249, 340], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  Chevrolet: [
    { name: 'Cruze', basePrice: 950_000, body: 'седан', engines: [1.4, 1.8], powers: [140, 141], transmissions: ['АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'Niva', basePrice: 900_000, body: 'внедорожник', engines: [1.7], powers: [80], transmissions: ['МКПП'], drives: ['полный'] },
    { name: 'Lacetti', basePrice: 800_000, body: 'седан', engines: [1.4, 1.6], powers: [94, 109], transmissions: ['МКПП', 'АКПП'], drives: ['передний'] },
    { name: 'Tahoe', basePrice: 6_500_000, body: 'внедорожник', engines: [5.3, 6.2], powers: [360, 409], transmissions: ['АКПП'], drives: ['полный'] },
  ],
  Mitsubishi: [
    { name: 'Outlander', basePrice: 2_200_000, body: 'внедорожник', engines: [2.0, 2.4], powers: [146, 167], transmissions: ['вариатор', 'АКПП'], drives: ['полный', 'передний'] },
    { name: 'ASX', basePrice: 1_650_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [117, 150], transmissions: ['вариатор', 'МКПП'], drives: ['передний', 'полный'] },
    { name: 'Lancer', basePrice: 1_050_000, body: 'седан', engines: [1.6, 2.0], powers: [117, 150], transmissions: ['вариатор', 'МКПП', 'АКПП'], drives: ['передний', 'полный'] },
    { name: 'Pajero Sport', basePrice: 3_300_000, body: 'внедорожник', engines: [2.4, 3.0], powers: [181, 250], transmissions: ['АКПП', 'МКПП'], drives: ['полный'] },
  ],
  Honda: [
    { name: 'Civic', basePrice: 1_600_000, body: 'седан', engines: [1.5, 1.8], powers: [182, 141], transmissions: ['вариатор', 'АКПП', 'МКПП'], drives: ['передний'] },
    { name: 'CR-V', basePrice: 2_600_000, body: 'внедорожник', engines: [1.5, 2.0, 2.4], powers: [193, 150, 186], transmissions: ['вариатор', 'АКПП'], drives: ['полный', 'передний'] },
    { name: 'Accord', basePrice: 2_300_000, body: 'седан', engines: [2.0, 2.4], powers: [201, 188], transmissions: ['АКПП', 'вариатор'], drives: ['передний'] },
  ],
  Geely: [
    { name: 'Coolray', basePrice: 1_850_000, body: 'внедорожник', engines: [1.5], powers: [150, 177], transmissions: ['робот'], drives: ['передний'] },
    { name: 'Atlas', basePrice: 2_150_000, body: 'внедорожник', engines: [1.8, 2.0], powers: [184, 200], transmissions: ['АКПП', 'робот'], drives: ['полный', 'передний'] },
    { name: 'Monjaro', basePrice: 3_600_000, body: 'внедорожник', engines: [2.0], powers: [238], transmissions: ['АКПП'], drives: ['полный'] },
    { name: 'Emgrand', basePrice: 1_450_000, body: 'седан', engines: [1.5], powers: [122], transmissions: ['АКПП'], drives: ['передний'] },
  ],
  Chery: [
    { name: 'Tiggo 4', basePrice: 1_550_000, body: 'внедорожник', engines: [1.5, 2.0], powers: [113, 122], transmissions: ['МКПП', 'вариатор', 'робот'], drives: ['передний', 'полный'] },
    { name: 'Tiggo 7 Pro', basePrice: 2_100_000, body: 'внедорожник', engines: [1.5], powers: [147], transmissions: ['вариатор'], drives: ['передний'] },
    { name: 'Tiggo 8 Pro', basePrice: 2_750_000, body: 'внедорожник', engines: [1.6, 2.0], powers: [186, 170], transmissions: ['робот', 'вариатор'], drives: ['полный', 'передний'] },
  ],
  Haval: [
    { name: 'Jolion', basePrice: 1_950_000, body: 'внедорожник', engines: [1.5], powers: [143, 150], transmissions: ['робот', 'МКПП'], drives: ['передний', 'полный'] },
    { name: 'F7', basePrice: 2_350_000, body: 'внедорожник', engines: [1.5, 2.0], powers: [150, 190], transmissions: ['робот'], drives: ['полный', 'передний'] },
    { name: 'F7x', basePrice: 2_450_000, body: 'внедорожник', engines: [1.5, 2.0], powers: [150, 190], transmissions: ['робот'], drives: ['полный', 'передний'] },
  ],
};

const CITIES: [string, string, number][] = [
  ['Москва', 'Москва', 10],
  ['Санкт-Петербург', 'Санкт-Петербург', 5],
  ['Краснодар', 'Краснодарский край', 3],
  ['Екатеринбург', 'Свердловская область', 3],
  ['Новосибирск', 'Новосибирская область', 3],
  ['Казань', 'Республика Татарстан', 2],
  ['Нижний Новгород', 'Нижегородская область', 2],
  ['Самара', 'Самарская область', 2],
  ['Ростов-на-Дону', 'Ростовская область', 2],
  ['Уфа', 'Республика Башкортостан', 2],
  ['Челябинск', 'Челябинская область', 2],
  ['Красноярск', 'Красноярский край', 2],
  ['Воронеж', 'Воронежская область', 2],
  ['Пермь', 'Пермский край', 1],
  ['Волгоград', 'Волгоградская область', 1],
  ['Тюмень', 'Тюменская область', 1],
  ['Иркутск', 'Иркутская область', 1],
  ['Владивосток', 'Приморский край', 1],
  ['Хабаровск', 'Хабаровский край', 1],
  ['Омск', 'Омская область', 1],
  ['Саратов', 'Саратовская область', 1],
  ['Ярославль', 'Ярославская область', 1],
  ['Кемерово', 'Кемеровская область', 1],
  ['Барнаул', 'Алтайский край', 1],
  ['Ставрополь', 'Ставропольский край', 1],
  ['Оренбург', 'Оренбургская область', 1],
  ['Владимир', 'Владимирская область', 1],
  ['Тула', 'Тульская область', 1],
  ['Калуга', 'Калужская область', 1],
  ['Тверь', 'Тверская область', 1],
  ['Рязань', 'Рязанская область', 1],
  ['Белгород', 'Белгородская область', 1],
  ['Липецк', 'Липецкая область', 1],
  ['Иваново', 'Ивановская область', 1],
  ['Кострома', 'Костромская область', 1],
  ['Вологда', 'Вологодская область', 1],
  ['Архангельск', 'Архангельская область', 1],
  ['Мурманск', 'Мурманская область', 1],
  ['Калининград', 'Калининградская область', 1],
  ['Махачкала', 'Республика Дагестан', 1],
  ['Сочи', 'Краснодарский край', 1],
  ['Тольятти', 'Самарская область', 1],
  ['Набережные Челны', 'Республика Татарстан', 1],
  ['Ижевск', 'Удмуртская Республика', 1],
  ['Ульяновск', 'Ульяновская область', 1],
  ['Пенза', 'Пензенская область', 1],
  ['Киров', 'Кировская область', 1],
  ['Чебоксары', 'Чувашская Республика', 1],
  ['Томск', 'Томская область', 1],
  ['Курган', 'Курганская область', 1],
  ['Чита', 'Забайкальский край', 1],
  ['Улан-Удэ', 'Республика Бурятия', 1],
  ['Благовещенск', 'Амурская область', 1],
  ['Южно-Сахалинск', 'Сахалинская область', 1],
  ['Сургут', 'Ханты-Мансийский автономный округ', 1],
  ['Нижневартовск', 'Ханты-Мансийский автономный округ', 1],
  ['Новый Уренгой', 'Ямало-Ненецкий автономный округ', 1],
  ['Симферополь', 'Республика Крым', 1],
  ['Севастополь', 'Севастополь', 1],
];

const CITY_WEIGHTS: [[string, string], number][] = CITIES.map(([city, region, weight]) => [[city, region], weight]);

export const DEMO_COLOR_HEX: Record<string, string> = {
  белый: '#f1f5f9',
  чёрный: '#1f2937',
  серебристый: '#cbd5e1',
  серый: '#94a3b8',
  синий: '#2563eb',
  красный: '#dc2626',
  зелёный: '#16a34a',
  коричневый: '#78350f',
  бежевый: '#e7d3b0',
  жёлтый: '#eab308',
  оранжевый: '#f97316',
  фиолетовый: '#7c3aed',
  голубой: '#38bdf8',
  золотистый: '#d4af37',
  розовый: '#ec4899',
  бордовый: '#7f1d1d',
  вишнёвый: '#881337',
  графитовый: '#374151',
  'тёмно-синий': '#1e3a8a',
  'тёмно-зелёный': '#14532d',
  'тёмно-серый': '#4b5563',
  'светло-зелёный': '#86efac',
  'светло-серый': '#d1d5db',
  песочный: '#d6c39a',
  оливковый: '#65743a',
  бирюзовый: '#14b8a6',
  хамелеон: '#6366f1',
  пурпурный: '#a21caf',
  салатовый: '#84cc16',
  горчичный: '#ca8a04',
  малиновый: '#be123c',
  сиреневый: '#c4b5fd',
  'мокрый асфальт': '#475569',
};

const DEALER_NAMES = [
  'Автосалон «Прайм Авто»', 'Автоцентр «Восток»', 'ГК «АвтоСфера»', 'Автосалон «Мотор Лэнд»',
  'Автодилер «Сигма»', 'Автосалон «Колесо»', 'Автоцентр «Лада Плюс»', 'Автосалон «Респект»',
];

const DESCRIPTION_TEMPLATES = [
  'Собственник по ПТС. Обслуживание по регламенту, все чеки на руках. Салон чистый, не прокурен. Вложений не требует. Торг у капота.',
  'Автомобиль в отличном состоянии. Оригинальный ПТС, два ключа. Комплектация {complect}. Зимняя резина в комплекте. Возможен обмен на авто с доплатой.',
  'Продаю семейный автомобиль. Кузов без коррозии, двигатель и коробка обслужены. Пробег родной, подтверждён сервисной книжкой. {complect}.',
  'Честный пробег. Один владелец. В ДТП не участвовал. Полная комплектация: {complect}. Готов на любые проверки.',
  'Автомобиль на ходу, сел и поехал. Замена масла и фильтров 2 000 км назад. {complect}. Небольшой торг.',
  'Состояние сел и поехал. Кузов в родной краске. Двигатель без нареканий. {complect}. Документы чистые.',
];

const COMPLECTS = [
  'кондиционер, подогрев сидений, мультимедиа с навигацией, камера заднего вида',
  'климат-контроль, круиз-контроль, парктроники, датчики света и дождя',
  'кожаный салон, люк, электропривод сидений, светодиодная оптика',
  'подогрев руля, бесключевой доступ, запуск с кнопки, обогрев лобового стекла',
];

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

function pickWeighted<T>(rng: () => number, items: [T, number][]): T {
  const total = items.reduce((sum, [, w]) => sum + w, 0);
  let r = rng() * total;
  for (const [item, weight] of items) {
    r -= weight;
    if (r <= 0) return item;
  }
  return items[items.length - 1][0];
}

export interface DemoOptions {
  idPrefix?: string;
  publishedWithinHours?: number;
  now?: Date;
}

/** Генерирует набор демонстрационных объявлений (детерминированно по seed). */
export function generateDemoListings(seed: number, count: number, options: DemoOptions = {}): ParsedListing[] {
  const rng = mulberry32(seed);
  const now = options.now ?? new Date();
  const prefix = options.idPrefix ?? `seed${seed}`;
  const withinHours = options.publishedWithinHours ?? 24 * 14;

  const brands = Object.keys(CATALOG);
  const brandWeights: [string, number][] = brands.map((b) => [b, CATALOG[b].length]);
  const out: ParsedListing[] = [];

  for (let i = 0; i < count; i++) {
    const brand = pickWeighted(rng, brandWeights);
    const spec = pick(rng, CATALOG[brand]);
    const model = spec.name;
    const currentYear = now.getFullYear();
    const year = Math.min(currentYear, 2007 + Math.floor(rng() * 17));
    const age = Math.max(0, currentYear - year);

    // Пробег: в среднем 13 тыс. км в год, разброс ±40%; изредка «скрученный».
    let mileage = Math.round((age * 13000 * (0.6 + rng() * 0.8)) / 1000) * 1000;
    if (age >= 6 && rng() < 0.08) mileage = Math.round((age * 3500 * (0.7 + rng() * 0.6)) / 1000) * 1000;
    if (age === 0) mileage = 0;

    const engineIndex = Math.floor(rng() * spec.engines.length);
    const engineVolume = spec.engines[engineIndex];
    const enginePower = spec.powers[Math.min(engineIndex, spec.powers.length - 1)];
    const transmission = pick(rng, spec.transmissions);
    const drive = pick(rng, spec.drives);
    const color = pick(rng, COLORS);
    const [city, region] = pickWeighted(rng, CITY_WEIGHTS);

    const yearFactor = Math.pow(1.07, year - 2021);
    const mileageFactor = Math.max(0.7, Math.min(1.25, 1 - 0.012 * ((mileage - 80000) / 10000)));
    const noise = 0.88 + rng() * 0.24;
    const price = Math.max(150_000, Math.round((spec.basePrice * yearFactor * mileageFactor * noise) / 5000) * 5000);

    const sellerType = rng() < 0.68 ? 'private' : 'dealer';
    const sellerName = sellerType === 'dealer' ? pick(rng, DEALER_NAMES) : null;
    const owners = 1 + Math.floor(rng() * Math.min(4, 1 + age / 4));

    const publishedAt = new Date(now.getTime() - rng() * withinHours * 3600 * 1000).toISOString();
    const sourceId = `${prefix}-${i}`;
    const hex = DEMO_COLOR_HEX[color] ?? '#94a3b8';
    const label = `${brand} ${model}`;
    const photos = [1, 2, 3].map(
      (view) =>
        `/api/demo-photo/${encodeURIComponent(sourceId)}-${view}.svg?body=${encodeURIComponent(spec.body)}&color=${encodeURIComponent(hex)}&label=${encodeURIComponent(label)}&view=${view}`,
    );

    const description = pick(rng, DESCRIPTION_TEMPLATES).replace('{complect}', pick(rng, COMPLECTS));

    out.push({
      source: 'demo',
      sourceId,
      url: `/listing/${encodeURIComponent(`demo:${sourceId}`)}`,
      title: `${brand} ${model}, ${year}`,
      brand,
      model,
      generation: null,
      year,
      price,
      mileage,
      engineType: rng() < 0.86 ? 'бензин' : rng() < 0.6 ? 'дизель' : 'гибрид',
      engineVolume,
      enginePower,
      transmission,
      drive,
      bodyType: spec.body,
      color,
      region,
      city,
      sellerType,
      sellerName,
      description,
      photos,
      vin: null,
      owners,
      publishedAt,
    });
  }

  return out;
}

export const demoAdapter: SourceAdapter = {
  id: 'demo',
  name: 'Демо-данные',
  siteUrl: 'https://example.org/demo',
  note: 'Сгенерированные объявления для демонстрации интерфейса. Это не реальные предложения о продаже.',
  defaultConfig: {
    enabled: config.demoSource,
    intervalMinutes: 5,
    fetchDetails: false,
    maxDetailsPerRun: 0,
    staleHours: 24 * 365,
    baseCount: 300,
    newPerRun: 6,
  },

  async probe(): Promise<ProbeResult> {
    const sample = generateDemoListings(1, 1)[0];
    return { ok: true, status: 'ok', message: 'Демо-источник всегда доступен', itemsFound: 1, sample };
  },

  async fetchListings(ctx: ParseContext) {
    const now = new Date();
    const baseCount = Math.min(Math.max(Number(ctx.config.baseCount ?? 300), 0), 5000);
    const newPerRun = Math.min(Math.max(Number(ctx.config.newPerRun ?? 6), 0), 100);
    const intervalMs = Math.max(1, Number(ctx.config.intervalMinutes ?? 5)) * 60 * 1000;
    const bucket = Math.floor(now.getTime() / intervalMs);

    const base = generateDemoListings(1, baseCount, { idPrefix: 'base', publishedWithinHours: 24 * 14, now });
    const fresh = generateDemoListings(1000 + bucket, newPerRun, {
      idPrefix: `live-${bucket}`,
      publishedWithinHours: Math.max(1, intervalMs / 3600000),
      now,
    });

    // Имитация изменений цен: несколько объявлений меняют цену на ±5%.
    const rng = mulberry32(5000 + bucket);
    for (const item of base) {
      if (rng() < 0.03) {
        item.price = Math.max(100_000, Math.round((item.price * (0.95 + rng() * 0.08)) / 5000) * 5000);
      }
    }

    ctx.log(`Демо: ${base.length} постоянных и ${fresh.length} новых объявлений`);
    return { listings: [...fresh, ...base], pages: 0, errors: [] };
  },
};
