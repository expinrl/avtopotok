import type { ListingCard } from '../../shared/types';

export function formatNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('ru-RU');
}

export function formatPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.round(value).toLocaleString('ru-RU')} ₽`;
}

export function formatMileage(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.round(value).toLocaleString('ru-RU')} км`;
}

export function formatEngine(volume: number | null, power: number | null): string | null {
  if (!volume && !power) return null;
  const parts: string[] = [];
  if (volume) parts.push(`${String(volume).replace('.', ',')} л`);
  if (power) parts.push(`(${power} л.с.)`);
  return parts.join(' ');
}

/** Строка характеристик: «2,5 л (181 л.с.) · бензин · АКПП · передний». */
export function specParts(card: ListingCard): string[] {
  const parts: (string | null)[] = [
    formatEngine(card.engineVolume, card.enginePower),
    card.engineType,
    card.transmission,
    card.drive,
    card.bodyType,
    card.mileage != null ? formatMileage(card.mileage) : null,
  ];
  return parts.filter((p): p is string => !!p);
}

export function pluralize(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(n) % 100;
  const n10 = abs % 10;
  if (n10 === 1 && abs !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (abs < 12 || abs > 14)) return forms[1];
  return forms[2];
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = (Date.now() - date.getTime()) / 1000;
  if (diff < 0) return 'только что';
  if (diff < 60) return 'только что';
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    return `${m} ${pluralize(m, ['минуту', 'минуты', 'минут'])} назад`;
  }
  if (diff < 86400) {
    const h = Math.floor(diff / 3600);
    return `${h} ${pluralize(h, ['час', 'часа', 'часов'])} назад`;
  }
  if (diff < 86400 * 30) {
    const d = Math.floor(diff / 86400);
    return `${d} ${pluralize(d, ['день', 'дня', 'дней'])} назад`;
  }
  return date.toLocaleDateString('ru-RU');
}

/**
 * Когда объявление появилось на площадке — то есть дата самого объявления.
 *
 * Раньше, если площадка дату не отдала, подставлялась наша дата добавления в базу,
 * и объявление недельной давности выглядело как «только что». Теперь при отсутствии
 * даты площадки честно пишем «дата не указана», а наше время добавления показывается
 * отдельно и с подписью (`seenAgo`).
 */
export function publishedAgo(publishedAt: string | null | undefined): string {
  if (!publishedAt) return 'Дата размещения не указана';
  // Дата «из будущего» — это сбитые часы у источника или неверно разобранная дата.
  // «Размещено через 3 часа» в ленте читается как ошибка, лучше показать «только что».
  const at = new Date(publishedAt).getTime();
  if (Number.isNaN(at)) return 'Дата размещения не указана';
  if (at - Date.now() > 60_000) return 'Размещено только что';
  return `Размещено ${relativeTime(publishedAt)}`;
}

/** Наше время добавления — только как справка, не как дата объявления. */
export function seenAgo(firstSeenAt: string | null | undefined): string {
  return firstSeenAt ? `у нас ${relativeTime(firstSeenAt)}` : '';
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatDelta(delta: number | null | undefined): { text: string; tone: 'good' | 'bad' | 'neutral' } | null {
  if (delta == null || !Number.isFinite(delta)) return null;
  const abs = Math.abs(delta).toFixed(1).replace(/\.0$/, '').replace('.', ',');
  const text = delta < 0 ? `−${abs}%` : `+${abs}%`;
  const tone = delta <= -8 ? 'good' : delta >= 10 ? 'bad' : 'neutral';
  return { text, tone };
}

export function formatVolume(value: number | null): string | null {
  if (!value) return null;
  return `${String(value).replace('.', ',')} л`;
}

export function daysLabel(days: number): string {
  return `${days} ${pluralize(days, ['день', 'дня', 'дней'])}`;
}
