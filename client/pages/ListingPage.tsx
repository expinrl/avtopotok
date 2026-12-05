import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Calendar,
  Copy,
  Gauge,
  Heart,
  MapPin,
  ShieldCheck,
  TrendingDown,
  User,
} from 'lucide-react';
import { SOURCE_NAMES } from '../../shared/types';
import { api } from '../api';
import { photoUrl } from '../lib/photos';
import { useFavorites } from '../lib/storage';
import {
  daysLabel,
  formatDateTime,
  formatMileage,
  formatNumber,
  formatPrice,
  formatVolume,
  publishedAgo,
  relativeTime,
} from '../lib/format';
import { DeltaBadge, SourceBadge, TrafficPill } from '../components/Badges';
import { CheckPoints, ErrorBlock, LoadingBlock, PhotoGallery } from '../components/ui';

const CONFIDENCE_LABEL: Record<string, string> = {
  high: 'высокая',
  medium: 'средняя',
  low: 'низкая',
};

const DAYS_SOURCE_LABEL: Record<string, string> = {
  sold: 'по снятым объявлениям',
  active: 'по сроку размещения активных',
  heuristic: 'ориентировочно',
};

export function ListingPage() {
  const { id } = useParams<{ id: string }>();
  const { has, toggle } = useFavorites();

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['listing', id],
    queryFn: ({ signal }) => api.listing(id!, signal),
    enabled: Boolean(id),
  });

  if (isLoading) return <LoadingBlock text="Загружаем объявление…" />;
  if (isError || !data) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-10">
        <ErrorBlock message={(error as Error)?.message ?? 'Объявление не найдено'} />
        <div className="mt-4 text-center">
          <Link to="/feed" className="btn-secondary">
            Вернуться в ленту
          </Link>
        </div>
      </div>
    );
  }

  const favorite = has(data.id);
  const valuation = data.valuation;
  const isExternal = /^https?:\/\//.test(data.url) && data.source !== 'demo';

  const specs: [string, string | null][] = [
    ['Год выпуска', String(data.year)],
    ['Пробег', data.mileage != null ? formatMileage(data.mileage) : null],
    ['Двигатель', data.engineType ? `${data.engineType}${data.engineVolume ? `, ${formatVolume(data.engineVolume)}` : ''}` : formatVolume(data.engineVolume)],
    ['Мощность', data.enginePower ? `${data.enginePower} л.с.` : null],
    ['Коробка передач', data.transmission],
    ['Привод', data.drive],
    ['Тип кузова', data.bodyType],
    ['Цвет', data.color],
    ['Владельцы', data.owners != null ? String(data.owners) : null],
    ['Поколение', data.generation],
    ['VIN', data.vin],
  ].filter((row): row is [string, string] => !!row[1]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <nav className="mb-4 flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
        <Link to="/feed" className="hover:text-indigo-600">
          Лента
        </Link>
        <span>/</span>
        <Link to={`/feed?brands=${encodeURIComponent(data.brand)}`} className="hover:text-indigo-600">
          {data.brand}
        </Link>
        <span>/</span>
        <Link
          to={`/feed?brands=${encodeURIComponent(data.brand)}&models=${encodeURIComponent(data.model)}`}
          className="hover:text-indigo-600"
        >
          {data.model}
        </Link>
      </nav>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <div>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <SourceBadge source={data.source} />
              {data.isDemo && (
                <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                  демо-объявление
                </span>
              )}
              {data.status !== 'active' && (
                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600">
                  Объявление снято с публикации
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">{data.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-4 w-4" />
                {data.city ?? data.region ?? '—'}
              </span>
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-4 w-4" />
                {publishedAgo(data.publishedAt)}
              </span>
              <span className="inline-flex items-center gap-1">
                <User className="h-4 w-4" />
                {data.sellerType === 'dealer'
                  ? data.sellerName ?? 'Автосалон'
                  : data.sellerType === 'private'
                    ? 'Частное лицо'
                    : 'Продавец не указан'}
              </span>
            </div>
          </div>

          <PhotoGallery photos={data.photos} title={data.title} />

          <section className="card p-5">
            <h2 className="mb-3 text-lg font-semibold text-slate-900">Характеристики</h2>
            <dl className="grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-2">
              {specs.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 border-b border-slate-100 py-2 text-sm">
                  <dt className="text-slate-500">{label}</dt>
                  <dd className="text-right font-medium text-slate-800">{value}</dd>
                </div>
              ))}
            </dl>
          </section>

          {data.description && (
            <section className="card p-5">
              <h2 className="mb-3 text-lg font-semibold text-slate-900">Описание</h2>
              <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700">{data.description}</p>
            </section>
          )}

          {data.check && (
            <section className="card p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
                    <ShieldCheck className="h-5 w-5 text-indigo-600" />
                    Экспресс-проверка по объявлению
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">{data.check.summary}</p>
                </div>
                <TrafficPill light={data.check.trafficLight} />
              </div>
              <CheckPoints points={data.check.points} />
              <p className="mt-4 rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-500">
                Это предварительная проверка по данным объявления. Она не заменяет проверку юридической чистоты и
                истории автомобиля по VIN —{' '}
                <Link to="/check" className="font-medium text-indigo-600 hover:underline">
                  проверьте автомобиль
                </Link>{' '}
                перед покупкой.
              </p>
            </section>
          )}

          {valuation && valuation.fairPrice != null && (
            <section className="card p-5">
              <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-slate-900">
                <Gauge className="h-5 w-5 text-indigo-600" />
                Оценка рыночной стоимости
              </h2>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-xl bg-indigo-50 p-4">
                  <p className="text-xs font-medium text-indigo-700">Рыночная цена</p>
                  <p className="mt-1 text-2xl font-bold text-indigo-900">{formatPrice(valuation.fairPrice)}</p>
                  <p className="mt-1 text-xs text-indigo-700">
                    {valuation.comparablesCount} {valuation.comparablesCount === 1 ? 'аналог' : 'аналогов'} · точность{' '}
                    {CONFIDENCE_LABEL[valuation.confidence]}
                    {valuation.basis === 'brand' && ' · оценка по марке'}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-4">
                  <p className="text-xs font-medium text-slate-500">Диапазон рынка</p>
                  <p className="mt-1 text-lg font-semibold text-slate-800">
                    {formatPrice(valuation.low)} — {formatPrice(valuation.high)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">25–75% аналогов</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-4">
                  <p className="text-xs font-medium text-slate-500">Ликвидность</p>
                  <p className="mt-1 text-lg font-semibold text-slate-800">
                    {valuation.liquidityLabel} · {valuation.liquidityScore}/100
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Срок продажи ≈ {daysLabel(valuation.daysOnMarket)} ({DAYS_SOURCE_LABEL[valuation.daysOnMarketSource]})
                  </p>
                </div>
              </div>

              {valuation.daysToSellAtPrice != null && (
                <p className="mt-4 text-sm text-slate-600">
                  По текущей цене объявление, скорее всего, продастся за{' '}
                  <strong className="font-semibold text-slate-900">{daysLabel(valuation.daysToSellAtPrice)}</strong>.
                </p>
              )}

              {valuation.regions.length > 0 && (
                <div className="mt-5">
                  <h3 className="mb-2 text-sm font-semibold text-slate-800">Где выгоднее продавать</h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {valuation.regions.slice(0, 6).map((region) => (
                      <div
                        key={region.region}
                        className="flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2 text-sm"
                      >
                        <span className="truncate text-slate-600">
                          {region.region} <span className="text-xs text-slate-400">({region.count})</span>
                        </span>
                        <span className="font-medium text-slate-800">{formatPrice(region.avgPrice)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {valuation.comparables.length > 0 && (
                <div className="mt-5">
                  <h3 className="mb-2 text-sm font-semibold text-slate-800">Похожие объявления</h3>
                  <div className="divide-y divide-slate-100">
                    {valuation.comparables.map((comp) => (
                      <div key={comp.id} className="flex items-center gap-3 py-2">
                        {comp.photo ? (
                          <img
                            src={photoUrl(comp.photo) ?? comp.photo}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="h-12 w-16 shrink-0 rounded-lg object-cover"
                          />
                        ) : (
                          <div className="h-12 w-16 shrink-0 rounded-lg bg-slate-100" />
                        )}
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/listing/${encodeURIComponent(comp.id)}`}
                            className="block truncate text-sm font-medium text-slate-800 hover:text-indigo-600"
                          >
                            {comp.title}
                          </Link>
                          <p className="truncate text-xs text-slate-500">
                            {comp.mileage != null ? formatMileage(comp.mileage) : '—'} · {comp.region ?? '—'}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-sm font-semibold text-slate-900">{formatPrice(comp.price)}</p>
                          <p className="text-[11px] text-slate-400">с поправкой {formatPrice(comp.adjustedPrice)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {data.priceHistory.length > 0 && (
            <section className="card p-5">
              <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-slate-900">
                <TrendingDown className="h-5 w-5 text-indigo-600" />
                История цены
              </h2>
              <ul className="divide-y divide-slate-100">
                {data.priceHistory.map((point, index) => {
                  const previous = data.priceHistory[index - 1];
                  const diff = previous ? point.price - previous.price : null;
                  return (
                    <li key={`${point.changedAt}-${index}`} className="flex items-center justify-between py-2 text-sm">
                      <span className="text-slate-500">{formatDateTime(point.changedAt)}</span>
                      <span className="flex items-center gap-2">
                        {diff != null && diff !== 0 && (
                          <span className={diff < 0 ? 'text-emerald-600' : 'text-rose-600'}>
                            {diff < 0 ? '−' : '+'}
                            {formatNumber(Math.abs(diff))} ₽
                          </span>
                        )}
                        <strong className="font-semibold text-slate-900">{formatPrice(point.price)}</strong>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {data.duplicates.length > 0 && (
            <section className="card p-5">
              <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-slate-900">
                <Copy className="h-5 w-5 text-amber-600" />
                Похожие объявления на других площадках
              </h2>
              <div className="divide-y divide-slate-100">
                {data.duplicates.map((dup) => (
                  <div key={dup.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="flex items-center gap-2">
                      <SourceBadge source={dup.source} />
                      <span className="text-sm text-slate-600">
                        {dup.publishedAt ? `Размещено ${relativeTime(dup.publishedAt)}` : 'Дата размещения не указана'}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <strong className="text-sm font-semibold text-slate-900">{formatPrice(dup.price)}</strong>
                      <Link to={`/listing/${encodeURIComponent(dup.id)}`} className="text-sm text-indigo-600 hover:underline">
                        Открыть
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <div className="card p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-3xl font-bold text-slate-900">{formatPrice(data.price)}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <DeltaBadge delta={data.valuationBasis === 'brand' ? null : data.deltaPercent} />
                  {data.fairPrice != null && (
                    <span className="text-xs text-slate-500">рынок {formatPrice(data.fairPrice)}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => toggle(data.id)}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 text-slate-500 transition hover:border-rose-200 hover:text-rose-600"
                aria-label={favorite ? 'Убрать из избранного' : 'Добавить в избранное'}
              >
                <Heart className={`h-5 w-5 ${favorite ? 'fill-rose-500 text-rose-500' : ''}`} />
              </button>
            </div>

            <div className="mt-4 space-y-2">
              {isExternal && (
                <a href={data.url} target="_blank" rel="noopener noreferrer" className="btn-primary w-full">
                  Открыть на {SOURCE_NAMES[data.source]}
                  <ArrowUpRight className="h-4 w-4" />
                </a>
              )}
              <Link to={`/feed?brands=${encodeURIComponent(data.brand)}&models=${encodeURIComponent(data.model)}`} className="btn-secondary w-full">
                Смотреть все {data.brand} {data.model}
              </Link>
            </div>

            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              Контакты продавца доступны в оригинальном объявлении. АвтоПоток не хранит номера телефонов.
            </p>
          </div>

          <div className="card p-5">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Светофор предпроверки</h3>
            <TrafficPill light={data.trafficLight} />
            {data.check && data.check.flags.length > 0 && (
              <ul className="mt-3 space-y-1.5 text-sm text-slate-600">
                {data.check.flags.map((flag) => (
                  <li key={flag} className="flex gap-2">
                    <span className="text-amber-500">•</span>
                    {flag}
                  </li>
                ))}
              </ul>
            )}
            {data.vinReport && data.vinReport.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <p className="mb-1.5 text-xs font-medium text-slate-500">Отчёт по VIN от площадки</p>
                <ul className="space-y-1 text-sm text-slate-700">
                  {data.vinReport.map((item) => (
                    <li key={item.text}>• {item.text}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="card p-5 text-sm">
            <h3 className="mb-2 font-semibold text-slate-900">Источник</h3>
            <p className="text-slate-600">
              Площадка: <strong className="font-medium text-slate-800">{SOURCE_NAMES[data.source]}</strong>
            </p>
            <p className="mt-1 text-slate-600">
              Впервые увидено нами: {formatDateTime(data.firstSeenAt)}
              <span className="text-slate-400"> (наше время, не дата размещения)</span>
            </p>
            <p className="mt-1 text-slate-600">Обновлено: {formatDateTime(data.lastSeenAt)}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
