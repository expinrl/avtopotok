import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Car, Flame, Gauge, TrendingDown, Users } from 'lucide-react';
import { SOURCE_NAMES, type SourceId, type TrafficLight } from '../../shared/types';
import { api } from '../api';
import { daysLabel, formatMileage, formatNumber, formatPrice } from '../lib/format';
import { TRAFFIC_INFO } from '../components/Badges';
import { BarChart, Histogram } from '../components/Charts';
import { ListingCard } from '../components/ListingCard';
import { EmptyState, ErrorBlock, LoadingBlock } from '../components/ui';

const TRAFFIC_ORDER: TrafficLight[] = ['green', 'yellow', 'red', 'gray'];

export function Market() {
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');

  const overview = useQuery({
    queryKey: ['market'],
    queryFn: ({ signal }) => api.marketOverview(signal),
    refetchInterval: 60_000,
  });

  const models = useQuery({
    queryKey: ['models'],
    queryFn: ({ signal }) => api.models(signal),
    staleTime: 60_000,
  });

  const brands = useMemo(() => {
    const set = new Set((models.data?.items ?? []).map((m) => m.brand));
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [models.data]);

  const modelOptions = useMemo(
    () => (models.data?.items ?? []).filter((m) => m.brand === brand),
    [models.data, brand],
  );

  const stats = useQuery({
    queryKey: ['modelStats', brand, model],
    queryFn: ({ signal }) => api.modelStats(brand, model, signal),
    enabled: Boolean(brand && model),
  });

  if (overview.isLoading) return <LoadingBlock text="Считаем аналитику рынка…" />;
  if (overview.isError || !overview.data) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-10">
        <ErrorBlock message={(overview.error as Error)?.message ?? 'Не удалось загрузить аналитику'} onRetry={() => overview.refetch()} />
      </div>
    );
  }

  const data = overview.data;
  const trafficTotal = TRAFFIC_ORDER.reduce((sum, key) => sum + (data.traffic[key] ?? 0), 0) || 1;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Рынок</h1>
        <p className="text-sm text-slate-500">
          Аналитика по активным объявлениям: цены, ликвидность и выгодные предложения.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
        <StatCard icon={<Car className="h-4 w-4" />} label="Активных объявлений" value={formatNumber(data.activeListings)} />
        <StatCard icon={<Flame className="h-4 w-4" />} label="Размещено сегодня" value={formatNumber(data.newToday)} />
        <StatCard icon={<BarChart3 className="h-4 w-4" />} label="Медианная цена" value={formatPrice(data.medianPrice)} />
        <StatCard icon={<Gauge className="h-4 w-4" />} label="Медианный пробег" value={formatMileage(data.medianMileage)} />
        <StatCard icon={<Users className="h-4 w-4" />} label="Частные продавцы" value={`${data.privateShare.toFixed(0)}%`} />
        <StatCard icon={<TrendingDown className="h-4 w-4" />} label="Ниже рынка на 10%+" value={formatNumber(data.belowMarketCount)} />
      </div>

      {data.bestDeals.length > 0 && (
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Лучшие предложения</h2>
              <p className="text-sm text-slate-500">Объявления с наибольшей скидкой относительно рынка</p>
            </div>
            <Link to="/feed?sort=discount&belowMarket=10" className="text-sm font-medium text-indigo-600 hover:underline">
              Все выгодные
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.bestDeals.slice(0, 6).map((card) => (
              <ListingCard key={card.id} card={card} view="grid" />
            ))}
          </div>
        </section>
      )}

      <section className="card p-5">
        <h2 className="mb-1 text-lg font-semibold text-slate-900">Аналитика по модели</h2>
        <p className="mb-4 text-sm text-slate-500">Выберите марку и модель, чтобы увидеть цены по годам, регионы и ликвидность</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:w-2/3">
          <label className="block">
            <span className="label">Марка</span>
            <select
              className="input"
              value={brand}
              onChange={(e) => {
                setBrand(e.target.value);
                setModel('');
              }}
            >
              <option value="">Выберите марку</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Модель</span>
            <select className="input" value={model} onChange={(e) => setModel(e.target.value)} disabled={!brand}>
              <option value="">{brand ? 'Выберите модель' : 'Сначала марка'}</option>
              {modelOptions.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.model} ({m.count})
                </option>
              ))}
            </select>
          </label>
        </div>

        {stats.isLoading && <LoadingBlock text="Считаем статистику модели…" />}
        {stats.isError && <p className="mt-4 text-sm text-rose-600">{(stats.error as Error).message}</p>}
        {stats.data && (
          <div className="mt-5 space-y-6">
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
              <MiniStat label="Объявлений" value={formatNumber(stats.data.count)} />
              <MiniStat label="Медианная цена" value={formatPrice(stats.data.medianPrice)} />
              <MiniStat
                label="Диапазон цен"
                value={`${Math.round(stats.data.minPrice / 1000)}–${Math.round(stats.data.maxPrice / 1000)} тыс.`}
              />
              <MiniStat label="Медианный пробег" value={formatMileage(stats.data.medianMileage)} />
              <MiniStat
                label="Ликвидность"
                value={`${stats.data.liquidityLabel} · ${daysLabel(stats.data.daysOnMarket)}`}
              />
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div>
                <h3 className="mb-3 text-sm font-semibold text-slate-800">Медианная цена по годам</h3>
                <BarChart
                  items={[...stats.data.years]
                    .sort((a, b) => a.year - b.year)
                    .map((y) => ({
                      label: String(y.year),
                      value: y.medianPrice,
                      hint: `${y.year}: ${formatPrice(y.medianPrice)} (${y.count} объявл.)`,
                    }))}
                />
              </div>
              <div>
                <h3 className="mb-3 text-sm font-semibold text-slate-800">Средняя цена по регионам</h3>
                <div className="space-y-1.5">
                  {stats.data.regions.map((region) => (
                    <div key={region.region} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                      <span className="truncate text-slate-600">
                        {region.region} <span className="text-xs text-slate-400">({region.count})</span>
                      </span>
                      <span className="font-medium text-slate-800">{formatPrice(region.avgPrice)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {stats.data.recent.length > 0 && (
              <div>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-800">Свежие объявления</h3>
                  <Link
                    to={`/feed?brands=${encodeURIComponent(brand)}&models=${encodeURIComponent(model)}`}
                    className="text-sm font-medium text-indigo-600 hover:underline"
                  >
                    Открыть в ленте
                  </Link>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {stats.data.recent.slice(0, 6).map((card) => (
                    <ListingCard key={card.id} card={card} view="grid" />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="card p-5 lg:col-span-2">
          <h2 className="mb-4 text-lg font-semibold text-slate-900">Популярные марки</h2>
          {data.brands.length === 0 ? (
            <EmptyState title="Пока нет данных" description="Дождитесь окончания сбора объявлений." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="pb-2">Марка</th>
                    <th className="pb-2 text-right">Объявлений</th>
                    <th className="pb-2 text-right">Медианная цена</th>
                    <th className="pb-2 text-right">Пробег</th>
                    <th className="pb-2 text-right">Год</th>
                    <th className="pb-2 text-right">Частные</th>
                    <th className="pb-2 text-right">Ниже рынка</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.brands.slice(0, 20).map((b) => (
                    <tr key={b.brand} className="hover:bg-slate-50">
                      <td className="py-2">
                        <Link to={`/feed?brands=${encodeURIComponent(b.brand)}`} className="font-medium text-slate-800 hover:text-indigo-600">
                          {b.brand}
                        </Link>
                      </td>
                      <td className="py-2 text-right text-slate-600">{b.count}</td>
                      <td className="py-2 text-right font-medium text-slate-800">{formatPrice(b.medianPrice)}</td>
                      <td className="py-2 text-right text-slate-600">{formatMileage(b.medianMileage)}</td>
                      <td className="py-2 text-right text-slate-600">{b.medianYear ?? '—'}</td>
                      <td className="py-2 text-right text-slate-600">{b.privateShare.toFixed(0)}%</td>
                      <td className="py-2 text-right text-emerald-600">{b.belowMarketShare.toFixed(0)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="space-y-6">
          <section className="card p-5">
            <h2 className="mb-4 text-lg font-semibold text-slate-900">Распределение цен</h2>
            <Histogram items={data.priceHistogram} />
          </section>

          <section className="card p-5">
            <h2 className="mb-4 text-lg font-semibold text-slate-900">Светофор предпроверки</h2>
            <div className="space-y-2.5">
              {TRAFFIC_ORDER.map((light) => {
                const count = data.traffic[light] ?? 0;
                return (
                  <div key={light} className="flex items-center gap-3 text-sm">
                    <span className={`h-3 w-3 shrink-0 rounded-full ${TRAFFIC_INFO[light].color}`} />
                    <span className="w-20 shrink-0 text-slate-600">{TRAFFIC_INFO[light].label}</span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${TRAFFIC_INFO[light].color}`}
                        style={{ width: `${Math.max(1, Math.round((count / trafficTotal) * 100))}%` }}
                      />
                    </div>
                    <span className="w-12 shrink-0 text-right font-medium text-slate-700">{count}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="card p-5">
            <h2 className="mb-4 text-lg font-semibold text-slate-900">Площадки</h2>
            <ul className="space-y-2">
              {data.sources.map((s) => (
                <li key={s.source} className="flex items-center justify-between text-sm">
                  <Link to={`/feed?sources=${s.source}`} className="text-slate-600 hover:text-indigo-600">
                    {SOURCE_NAMES[s.source as SourceId] ?? s.source}
                  </Link>
                  <span className="font-medium text-slate-800">{s.count}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 text-indigo-600">{icon}</div>
      <p className="mt-2 text-xl font-bold text-slate-900">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{label}</p>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-sm font-semibold text-slate-900">{value}</p>
    </div>
  );
}
