import { Link } from 'react-router-dom';
import { ArrowRight, BarChart3, Filter, Gauge, ShieldCheck } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { formatNumber } from '../lib/format';
import { ListingCard } from '../components/ListingCard';
import { LoadingBlock } from '../components/ui';

const FEATURES = [
  {
    icon: <Filter className="h-5 w-5" />,
    title: 'Профессиональные фильтры',
    text: 'Марка, модель, год, цена, пробег, регион, продавец, цена ниже рынка и светофор предпроверки.',
  },
  {
    icon: <Gauge className="h-5 w-5" />,
    title: 'Оценка и ликвидность',
    text: 'Рыночная стоимость по аналогам, отклонение цены и прогноз срока продажи.',
  },
  {
    icon: <ShieldCheck className="h-5 w-5" />,
    title: 'Экспресс-проверка',
    text: 'Десять пунктов проверки объявления и наглядный светофор: зелёный, жёлтый или красный.',
  },
  {
    icon: <BarChart3 className="h-5 w-5" />,
    title: 'Аналитика рынка',
    text: 'Медианные цены по маркам и моделям, регионы, распределение цен и лучшие предложения.',
  },
];

export function Home() {
  const market = useQuery({
    queryKey: ['market'],
    queryFn: ({ signal }) => api.marketOverview(signal),
  });
  const deals = market.data?.bestDeals.slice(0, 6) ?? [];
  const stats = useQuery({ queryKey: ['stats'], queryFn: ({ signal }) => api.stats(signal) });

  return (
    <div className="mx-auto max-w-7xl space-y-12 px-4 py-10 sm:px-6">
      <section className="card overflow-hidden bg-gradient-to-br from-indigo-600 via-indigo-700 to-slate-900 p-8 text-white sm:p-12">
        <div className="max-w-2xl space-y-5">
          <span className="inline-block rounded-full bg-white/15 px-3 py-1 text-xs font-medium">
            Агрегатор автомобилей с пробегом
          </span>
          <h1 className="text-3xl font-bold leading-tight sm:text-4xl">
            Все объявления о продаже авто — в одном окне
          </h1>
          <p className="text-base leading-relaxed text-indigo-100">
            АвтоПоток собирает объявления с площадок, сравнивает цены с рынком, проверяет объявления по десяти
            пунктам и помогает найти выгодные варианты.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link to="/feed" className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-50">
              Открыть ленту
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/market"
              className="inline-flex items-center gap-2 rounded-xl border border-white/30 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10"
            >
              Аналитика рынка
            </Link>
          </div>
          {stats.data && (
            <p className="text-xs text-indigo-200">
              Сейчас в базе {formatNumber(stats.data.active)} активных объявлений из {formatNumber(stats.data.total)}.
            </p>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((feature) => (
          <div key={feature.title} className="card p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">{feature.icon}</div>
            <h2 className="mt-4 text-base font-semibold text-slate-900">{feature.title}</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-500">{feature.text}</p>
          </div>
        ))}
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Выгодные предложения</h2>
            <p className="text-sm text-slate-500">Объявления с наибольшей скидкой относительно рынка</p>
          </div>
          <Link to="/feed?sort=discount" className="text-sm font-medium text-indigo-600 hover:underline">
            Смотреть все
          </Link>
        </div>
        {market.isLoading ? (
          <LoadingBlock />
        ) : deals.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {deals.map((card) => (
              <ListingCard key={card.id} card={card} view="grid" />
            ))}
          </div>
        ) : (
          <div className="card px-6 py-10 text-center text-sm text-slate-500">
            Пока нет объявлений. Запустите сбор в разделе «Источники».
          </div>
        )}
      </section>
    </div>
  );
}
