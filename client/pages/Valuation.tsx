import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gauge } from 'lucide-react';
import { api } from '../api';
import { daysLabel, formatMileage, formatPrice } from '../lib/format';
import { photoUrl } from '../lib/photos';
import { DeltaBadge } from '../components/Badges';
import { LoadingBlock } from '../components/ui';

export function Valuation() {
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState(new Date().getFullYear() - 5);
  const [mileage, setMileage] = useState(100000);
  const [price, setPrice] = useState<string>('');
  const [submitted, setSubmitted] = useState(false);

  const models = useQuery({ queryKey: ['models'], queryFn: ({ signal }) => api.models(signal), staleTime: 60_000 });
  const brands = [...new Set((models.data?.items ?? []).map((m) => m.brand))].sort((a, b) => a.localeCompare(b, 'ru'));
  const modelOptions = (models.data?.items ?? []).filter((m) => m.brand === brand);

  const valuation = useQuery({
    queryKey: ['valuation', brand, model, year, mileage, price, submitted],
    queryFn: () =>
      api.valuation({
        brand,
        model,
        year,
        mileage,
        price: price ? Number(price) : null,
      }),
    enabled: submitted && Boolean(brand && model && year),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!brand || !model) return;
    setSubmitted(true);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Онлайн-оценка автомобиля</h1>
        <p className="text-sm text-slate-500">
          Рассчитайте рыночную стоимость и срок продажи по актуальным объявлениям из базы.
        </p>
      </div>

      <form onSubmit={submit} className="card grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <label className="block">
          <span className="label">Марка</span>
          <select
            className="input"
            value={brand}
            onChange={(e) => {
              setBrand(e.target.value);
              setModel('');
              setSubmitted(false);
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
          <select
            className="input"
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setSubmitted(false);
            }}
            disabled={!brand}
          >
            <option value="">{brand ? 'Выберите модель' : 'Сначала марка'}</option>
            {modelOptions.map((m) => (
              <option key={m.model} value={m.model}>
                {m.model}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="label">Год выпуска</span>
          <input
            type="number"
            className="input"
            min={1970}
            max={new Date().getFullYear() + 1}
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          />
        </label>

        <label className="block">
          <span className="label">Пробег, км</span>
          <input type="number" className="input" min={0} step={5000} value={mileage} onChange={(e) => setMileage(Number(e.target.value))} />
        </label>

        <label className="block">
          <span className="label">Ваша цена, ₽ (необязательно)</span>
          <input
            type="number"
            className="input"
            min={0}
            step={10000}
            placeholder="Например, 1 250 000"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>

        <div className="flex items-end">
          <button type="submit" className="btn-primary w-full" disabled={!brand || !model}>
            <Gauge className="h-4 w-4" />
            Оценить
          </button>
        </div>
      </form>

      {valuation.isLoading && <LoadingBlock text="Подбираем аналоги…" />}
      {valuation.isError && <p className="text-sm text-rose-600">{(valuation.error as Error).message}</p>}

      {valuation.data && (
        <div className="card space-y-5 p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl bg-indigo-50 p-4">
              <p className="text-xs font-medium text-indigo-700">Рыночная стоимость</p>
              <p className="mt-1 text-2xl font-bold text-indigo-900">
                {valuation.data.basis === 'brand' ? '≈ ' : ''}
                {formatPrice(valuation.data.fairPrice)}
              </p>
              <p className="mt-1 text-xs text-indigo-700">
                {valuation.data.comparablesCount} аналогов в базе
                {valuation.data.basis === 'brand' && ' · по другим моделям марки'}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4">
              <p className="text-xs font-medium text-slate-500">Диапазон рынка</p>
              <p className="mt-1 text-lg font-semibold text-slate-800">
                {formatPrice(valuation.data.low)} — {formatPrice(valuation.data.high)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {valuation.data.basis === 'brand' ? 'широкий ориентир' : '25–75% аналогов'}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-4">
              <p className="text-xs font-medium text-slate-500">Ликвидность</p>
              <p className="mt-1 text-lg font-semibold text-slate-800">
                {valuation.data.liquidityLabel} · {valuation.data.liquidityScore}/100
              </p>
              <p className="mt-1 text-xs text-slate-500">Средний срок продажи ≈ {daysLabel(valuation.data.daysOnMarket)}</p>
            </div>
          </div>

          {valuation.data.deltaPercent != null && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-4">
              <span className="text-sm text-slate-600">Ваша цена {formatPrice(Number(price))} относительно рынка:</span>
              <DeltaBadge delta={valuation.data.deltaPercent} suffix="" />
              {valuation.data.daysToSellAtPrice != null && (
                <span className="text-sm text-slate-600">
                  Ожидаемый срок продажи: <strong>{daysLabel(valuation.data.daysToSellAtPrice)}</strong>
                </span>
              )}
            </div>
          )}

          {valuation.data.regions.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-800">Средние цены по регионам</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {valuation.data.regions.slice(0, 8).map((region) => (
                  <div key={region.region} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    <span className="truncate text-slate-600">
                      {region.region} <span className="text-xs text-slate-400">({region.count})</span>
                    </span>
                    <span className="font-medium text-slate-800">{formatPrice(region.avgPrice)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {valuation.data.comparables.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-slate-800">Аналоги, на которых построена оценка</h3>
              <div className="divide-y divide-slate-100">
                {valuation.data.comparables.map((comp) => (
                  <div key={comp.id} className="flex items-center gap-3 py-2">
                    {comp.photo ? (
                      <img src={photoUrl(comp.photo) ?? comp.photo} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <div className="h-12 w-16 shrink-0 rounded-lg bg-slate-100" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-800">{comp.title}</p>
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
        </div>
      )}
    </div>
  );
}
