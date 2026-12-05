import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Gauge, Heart, MapPin, User } from 'lucide-react';
import type { ListingCard as ListingCardType } from '../../shared/types';
import { formatPrice, publishedAgo, relativeTime, specParts } from '../lib/format';
import { photoUrl } from '../lib/photos';
import { useFavorites } from '../lib/storage';
import { DeltaBadge, SourceBadge, TrafficDot } from './Badges';

const PLACEHOLDER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#e2e8f0"/><path d="M90 190 L100 160 Q110 140 150 134 L180 110 Q215 100 250 112 L290 136 Q320 142 326 162 L330 190 L330 205 L90 205 Z" fill="#94a3b8"/><circle cx="150" cy="205" r="22" fill="#475569"/><circle cx="280" cy="205" r="22" fill="#475569"/></svg>`,
  );

export function ListingCard({ card, view = 'list' }: { card: ListingCardType; view?: 'list' | 'grid' }) {
  const { has, toggle } = useFavorites();
  const [imgError, setImgError] = useState(false);
  const favorite = has(card.id);
  const photo = photoUrl(card.photos[0]);
  const specs = specParts(card);
  const detailUrl = `/listing/${encodeURIComponent(card.id)}`;

  const image = (
    <div className="relative aspect-[4/3] overflow-hidden bg-slate-100">
      <img
        src={!imgError && photo ? photo : PLACEHOLDER}
        alt={card.title}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
      />
      <div className="absolute left-2 top-2 flex items-center gap-1.5">
        <SourceBadge source={card.source} />
        {card.isDemo && (
          <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
            демо
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          toggle(card.id);
        }}
        aria-label={favorite ? 'Убрать из избранного' : 'Добавить в избранное'}
        className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-slate-600 shadow-sm backdrop-blur transition hover:bg-white hover:text-rose-600"
      >
        <Heart className={`h-4 w-4 ${favorite ? 'fill-rose-500 text-rose-500' : ''}`} />
      </button>
      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-full bg-white/90 px-2 py-1 shadow-sm backdrop-blur">
        <TrafficDot light={card.trafficLight} />
        <span className="text-[11px] font-medium text-slate-600">светофор</span>
      </div>
    </div>
  );

  const body = (
    <div className="flex flex-1 flex-col gap-1.5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={detailUrl} className="block truncate text-base font-semibold text-slate-900 hover:text-indigo-600">
            {card.title}
          </Link>
          {card.generation && <p className="truncate text-xs text-slate-500">{card.generation}</p>}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-lg font-bold text-slate-900">{formatPrice(card.price)}</div>
          <DeltaBadge delta={card.valuationBasis === 'brand' ? null : card.deltaPercent} />
        </div>
      </div>

      {specs.length > 0 && <p className="line-clamp-2 text-sm text-slate-600">{specs.join(' · ')}</p>}

      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3.5 w-3.5" />
          {card.city ?? card.region ?? '—'}
        </span>
        {/* Время объявления — площадочное. Если площадка дату не дала, так и пишем:
            наше время добавления в базу выдавать за дату объявления нельзя. */}
        <span
          title={
            card.publishedAt
              ? `Опубликовано на площадке, у нас в базе — ${relativeTime(card.firstSeenAt)}`
              : `Площадка не указала дату размещения; найдено нами ${relativeTime(card.firstSeenAt)}`
          }
        >
          {publishedAgo(card.publishedAt)}
        </span>
        <span className="inline-flex items-center gap-1">
          <User className="h-3.5 w-3.5" />
          {card.sellerType === 'dealer' ? card.sellerName ?? 'Автосалон' : card.sellerType === 'private' ? 'Частное лицо' : 'Продавец не указан'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-xs">
        {card.fairPrice != null ? (
          <span
            className="inline-flex items-center gap-1 text-slate-600"
            title={
              card.valuationBasis === 'brand'
                ? 'Ориентировочная оценка: аналогов этой модели мало, использованы другие модели марки'
                : undefined
            }
          >
            <Gauge className="h-3.5 w-3.5 text-indigo-500" />
            Рынок:{' '}
            <strong className="font-semibold text-slate-800">
              {card.valuationBasis === 'brand' ? '≈ ' : ''}
              {formatPrice(card.fairPrice)}
            </strong>
            {card.comparablesCount > 0 && <span className="text-slate-400">({card.comparablesCount} анал.)</span>}
            {card.valuationBasis === 'brand' && <span className="text-slate-400">· по марке</span>}
          </span>
        ) : (
          <span className="text-slate-400">Недостаточно аналогов для оценки</span>
        )}
        {card.duplicatesCount > 0 && (
          <span className="inline-flex items-center gap-1 text-amber-600">
            <Copy className="h-3.5 w-3.5" />
            ещё {card.duplicatesCount} похожих
          </span>
        )}
      </div>
    </div>
  );

  if (view === 'grid') {
    return (
      <article className="card group flex flex-col overflow-hidden transition hover:shadow-md">
        <Link to={detailUrl} className="block">
          {image}
        </Link>
        {body}
      </article>
    );
  }

  return (
    <article className="card group flex flex-col overflow-hidden transition hover:shadow-md sm:flex-row">
      <Link to={detailUrl} className="block shrink-0 sm:w-64">
        {image}
      </Link>
      {body}
    </article>
  );
}
