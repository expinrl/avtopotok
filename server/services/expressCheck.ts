import type { CheckPoint, CheckStatus, ExpressCheck, TrafficLight } from '../../shared/types';
import type { RawVinReportItem } from '../parsers/types';

/**
 * Экспресс-проверка объявления по данным, которые видны в самом объявлении:
 * цена относительно рынка, пробег, описание, фото, продавец, дубликаты и т. д.
 *
 * Важно: это НЕ юридическая проверка. Пункты «ДТП», «Залог», «Ограничения»
 * без отчёта по VIN остаются «не проверено» — они отмечаются только если
 * продавец сам написал об этом в описании.
 */

export interface ExpressCheckInput {
  price: number;
  fairPrice: number | null;
  deltaPercent: number | null;
  year: number;
  mileage: number | null;
  photos: string[];
  description: string | null;
  sellerType: string | null;
  sellerName: string | null;
  owners: number | null;
  duplicatesCount: number;
  vin: string | null;
  vinReport: RawVinReportItem[] | null;
  /** Точность оценки рынка: при низкой точности выводы по цене мягче. */
  confidence?: 'high' | 'medium' | 'low';
  basis?: 'model' | 'brand' | 'none';
  /** Загружена ли страница объявления. Если нет — описание и галерея считаются непроверенными. */
  detailsFetched?: boolean;
  now?: Date;
}

const BAD_PATTERNS: [RegExp, string][] = [
  [/не на ходу/, 'автомобиль не на ходу'],
  [/не заводится/, 'не заводится'],
  [/после дтп|после аварии/, 'упоминается ДТП'],
  [/(?<!не )бит(ая|ый|ое|ые|а)\b/, 'упоминается повреждение кузова'],
  [/под восстановлен/, 'продаётся под восстановление'],
  [/на запчасти|на разбор/, 'продаётся на запчасти'],
  [/без документов|документы утеряны|нет документов/, 'проблемы с документами'],
  [/скрут/, 'упоминается скрутка пробега'],
  [/утоплен|утонул/, 'упоминается затопление'],
  [/сгорел|сгорела/, 'упоминается возгорание'],
  [/стучит|стук в двигател|капиталка|капремонт/, 'упоминаются проблемы с двигателем'],
  [/требует ремонта|требуется ремонт|неисправен/, 'требуется ремонт'],
];

const LEGAL_PATTERNS: [RegExp, string][] = [
  [/(?<!не )в залоге|(?<!не )залогов(ый|ая|ое)|под залог|кредитный автомобиль/, 'упоминается залог'],
  [/запрет регистрационн|запрет на регистрац|под запретом|ограничение регистрационн/, 'упоминается запрет регистрационных действий'],
  [/арест/, 'упоминается арест'],
  [/без документов|документы утеряны|нет документов/, 'проблемы с документами'],
  [/перебит(ый|ая|ое)?\s*vin/, 'упоминается перебитый VIN'],
];

const ACCIDENT_PATTERNS: [RegExp, string][] = [
  [/после дтп|после аварии|бил(и|а|о) в/, 'упоминается ДТП'],
  [/(?<!не )бит(ая|ый|ое|ые|а)\b/, 'упоминается повреждение кузова'],
  [/утоплен|утонул/, 'упоминается затопление'],
  [/сгорел|сгорела/, 'упоминается возгорание'],
  [/под восстановлен/, 'продаётся под восстановление'],
];

const WARN_PATTERNS: [RegExp, string][] = [
  [/перекуп|подбор авто|перепродаж/, 'признаки перепродажи'],
  [/срочно/, 'срочная продажа'],
  [/обмен|рассмотрю варианты/, 'возможен обмен'],
  [/не битая не крашеная|не бита не крашена/, 'шаблонная фраза о состоянии'],
];

function normalize(text: string | null | undefined): string {
  return (text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

function findMatches(text: string, patterns: [RegExp, string][]): string[] {
  return patterns.filter(([re]) => re.test(text)).map(([, label]) => label);
}

function worst(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes('bad')) return 'bad';
  if (statuses.includes('warn')) return 'warn';
  if (statuses.includes('ok')) return 'ok';
  return 'unknown';
}

function formatDelta(delta: number): string {
  const abs = Math.abs(delta).toFixed(1).replace(/\.0$/, '');
  return delta < 0 ? `ниже рынка на ${abs}%` : `выше рынка на ${abs}%`;
}

export function expressCheck(input: ExpressCheckInput): ExpressCheck {
  const now = input.now ?? new Date();
  const text = normalize(input.description);
  const points: CheckPoint[] = [];

  // 1. Цена относительно рынка
  if (input.fairPrice == null || input.deltaPercent == null) {
    points.push({
      key: 'price',
      label: 'Цена',
      status: 'unknown',
      value: 'нет данных для сравнения',
      comment: 'Недостаточно похожих объявлений, чтобы оценить рынок.',
    });
  } else {
    const d = input.deltaPercent;
    let status: CheckStatus = 'ok';
    let comment: string | null = null;
    const lowConfidence = input.confidence === 'low' || input.basis === 'brand';
    if (d <= -25) {
      status = lowConfidence ? 'warn' : 'bad';
      comment = lowConfidence
        ? 'Цена сильно ниже рынка, но оценка построена на небольшом числе аналогов. Проверьте автомобиль особенно тщательно.'
        : 'Слишком низкая цена — частый признак скрытых проблем. Проверяйте особенно тщательно.';
    } else if (d <= -8) {
      status = 'ok';
      comment = 'Выгодное предложение относительно рынка.';
    } else if (d <= 10) {
      status = 'ok';
      comment = 'Цена в пределах рынка.';
    } else if (d <= 20) {
      status = 'warn';
      comment = 'Цена выше средней по рынку — есть запас для торга.';
    } else {
      status = 'warn';
      comment = 'Цена заметно выше рынка.';
    }
    points.push({ key: 'price', label: 'Цена', status, value: formatDelta(d), comment });
  }

  // 2. Пробег
  const age = Math.max(0, now.getFullYear() - input.year);
  if (input.mileage == null) {
    points.push({ key: 'mileage', label: 'Пробег', status: 'unknown', value: 'не указан', comment: null });
  } else {
    const perYear = input.mileage / Math.max(age, 1);
    let status: CheckStatus = 'ok';
    let comment: string | null = null;
    if (/скрут/.test(text)) {
      status = 'bad';
      comment = 'В описании упоминается скрутка пробега.';
    } else if (age >= 5 && perYear < 4000) {
      status = 'bad';
      comment = `В среднем ${Math.round(perYear)} км в год — подозрительно мало для возраста ${age} лет. Возможна скрутка.`;
    } else if (age >= 3 && perYear < 7000) {
      status = 'warn';
      comment = `В среднем ${Math.round(perYear)} км в год — ниже типичного. Стоит проверить пробег по отчёту.`;
    } else if (input.mileage === 0 && age > 1) {
      status = 'warn';
      comment = 'Указан пробег 0 км у автомобиля старше года.';
    } else {
      comment = `В среднем ${Math.round(perYear).toLocaleString('ru-RU')} км в год — типичный показатель.`;
    }
    points.push({
      key: 'mileage',
      label: 'Пробег',
      status,
      value: `${input.mileage.toLocaleString('ru-RU')} км`,
      comment,
    });
  }

  // 3. Описание
  const badMatches = findMatches(text, BAD_PATTERNS);
  const warnMatches = findMatches(text, WARN_PATTERNS);
  if (badMatches.length > 0) {
    points.push({
      key: 'description',
      label: 'Описание',
      status: 'bad',
      value: badMatches.join(', '),
      comment: 'В тексте объявления есть прямые указания на проблемы.',
    });
  } else if (warnMatches.length > 0) {
    points.push({
      key: 'description',
      label: 'Описание',
      status: 'warn',
      value: warnMatches.join(', '),
      comment: 'Есть формулировки, на которые стоит обратить внимание.',
    });
  } else if (!input.description && input.detailsFetched === false) {
    points.push({
      key: 'description',
      label: 'Описание',
      status: 'unknown',
      value: 'не загружено',
      comment: 'Страница объявления ещё не загружена — описание появится позже.',
    });
  } else if (!input.description || input.description.trim().length < 40) {
    points.push({
      key: 'description',
      label: 'Описание',
      status: 'warn',
      value: 'мало информации',
      comment: 'Продавец почти ничего не рассказал об автомобиле.',
    });
  } else {
    points.push({
      key: 'description',
      label: 'Описание',
      status: 'ok',
      value: 'подробное',
      comment: 'В тексте нет явных упоминаний проблем.',
    });
  }

  // 4. Фотографии
  const photoCount = input.photos.length;
  if (input.detailsFetched === false && photoCount <= 1) {
    points.push({
      key: 'photos',
      label: 'Фотографии',
      status: 'unknown',
      value: 'не проверено',
      comment: 'В списке видна только обложка — полная галерея загрузится со страницы объявления.',
    });
  } else {
    points.push({
      key: 'photos',
      label: 'Фотографии',
      status: photoCount >= 4 ? 'ok' : photoCount >= 1 ? 'warn' : 'bad',
      value: `${photoCount} шт.`,
      comment:
        photoCount >= 4
          ? null
          : photoCount >= 1
            ? 'Мало фотографий — попросите дополнительные снимки кузова и салона.'
            : 'Фотографий нет — высокий риск.',
    });
  }

  // 5. Продавец
  if (input.sellerType === 'private') {
    points.push({
      key: 'seller',
      label: 'Продавец',
      status: 'ok',
      value: 'частное лицо',
      comment: input.sellerName ? null : 'Имя продавца не указано.',
    });
  } else if (input.sellerType === 'dealer') {
    points.push({
      key: 'seller',
      label: 'Продавец',
      status: 'ok',
      value: input.sellerName ? `автосалон «${input.sellerName}»` : 'автосалон',
      comment: 'Проверьте репутацию дилера и условия продажи.',
    });
  } else {
    points.push({ key: 'seller', label: 'Продавец', status: 'unknown', value: 'не определён', comment: null });
  }

  // 6. Владельцы
  if (input.owners == null) {
    points.push({ key: 'owners', label: 'Владельцы', status: 'unknown', value: 'не указано', comment: null });
  } else {
    points.push({
      key: 'owners',
      label: 'Владельцы',
      status: input.owners <= 2 ? 'ok' : input.owners === 3 ? 'warn' : 'bad',
      value: `${input.owners}`,
      comment:
        input.owners <= 2
          ? null
          : input.owners === 3
            ? 'Три владельца — уточните причины продаж.'
            : 'Большое число владельцев — повышенный риск.',
    });
  }

  // 7. Дубликаты
  points.push({
    key: 'duplicates',
    label: 'Дубликаты',
    status: input.duplicatesCount > 0 ? 'warn' : 'ok',
    value: input.duplicatesCount > 0 ? `ещё ${input.duplicatesCount} похожих` : 'не найдено',
    comment:
      input.duplicatesCount > 0
        ? 'Похожие объявления есть на других площадках — сравните цены.'
        : null,
  });

  // 8. VIN и отчёт
  if (input.vinReport && input.vinReport.length > 0) {
    const status = worst(input.vinReport.map((i) => i.status));
    points.push({
      key: 'vin',
      label: 'Отчёт по VIN',
      status,
      value: input.vinReport.map((i) => i.text).join('; '),
      comment: 'Данные предпросмотра отчёта, которые площадка показывает в объявлении.',
    });
  } else if (input.vin) {
    points.push({
      key: 'vin',
      label: 'Отчёт по VIN',
      status: 'unknown',
      value: 'VIN скрыт площадкой',
      comment: 'Для полной проверки нужен полный VIN или госномер.',
    });
  } else {
    points.push({ key: 'vin', label: 'Отчёт по VIN', status: 'unknown', value: 'VIN не указан', comment: null });
  }

  // 9. Юридическая чистота
  const legalMatches = findMatches(text, LEGAL_PATTERNS);
  if (legalMatches.length > 0) {
    points.push({
      key: 'legal',
      label: 'Юридическая чистота',
      status: 'bad',
      value: legalMatches.join(', '),
      comment: 'Продавец упоминает юридические ограничения.',
    });
  } else {
    points.push({
      key: 'legal',
      label: 'Юридическая чистота',
      status: 'unknown',
      value: 'не проверено',
      comment: 'Залог, запреты и аресты нельзя определить по тексту объявления — нужна проверка по VIN.',
    });
  }

  // 10. ДТП
  const accidentMatches = findMatches(text, ACCIDENT_PATTERNS);
  if (accidentMatches.length > 0) {
    points.push({
      key: 'accident',
      label: 'ДТП',
      status: 'bad',
      value: accidentMatches.join(', '),
      comment: 'В описании есть упоминания аварий или повреждений.',
    });
  } else {
    points.push({
      key: 'accident',
      label: 'ДТП',
      status: 'unknown',
      value: 'не проверено',
      comment: 'История ДТП доступна только в отчёте по VIN.',
    });
  }

  let trafficLight: TrafficLight;
  if (points.some((p) => p.status === 'bad')) trafficLight = 'red';
  else if (points.some((p) => p.status === 'warn')) trafficLight = 'yellow';
  // Зелёный ставим только когда страница объявления загружена и проверены все пункты.
  else if (points.find((p) => p.key === 'price')?.status === 'ok' && input.detailsFetched !== false) trafficLight = 'green';
  else trafficLight = 'gray';

  const summary =
    trafficLight === 'red'
      ? 'Есть критичные замечания — проверьте автомобиль особенно тщательно'
      : trafficLight === 'yellow'
        ? 'Есть замечания, на которые стоит обратить внимание'
        : trafficLight === 'green'
          ? 'По основным пунктам предпроверки всё хорошо'
          : 'Недостаточно данных для оценки';

  const flags = points
    .filter((p) => p.status === 'bad' || p.status === 'warn')
    .map((p) => `${p.label}: ${p.value}`);

  return { kind: 'express', trafficLight, summary, points, flags, checkedAt: now.toISOString() };
}
