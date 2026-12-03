import { RotateCcw } from 'lucide-react';
import { SOURCE_NAMES, type FacetItem, type FacetsResponse, type ListingFilters, type SourceId, type TrafficLight } from '../../shared/types';
import { TRAFFIC_INFO } from './Badges';

interface Props {
  value: ListingFilters;
  onChange: (next: ListingFilters) => void;
  facets?: FacetsResponse;
  models?: FacetItem[];
  onReset: () => void;
  activeCount: number;
}

const TRAFFIC_ORDER: TrafficLight[] = ['green', 'yellow', 'red', 'gray'];

function NumberField({
  label,
  value,
  onChange,
  placeholder,
  min,
  step,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  placeholder?: string;
  min?: number;
  step?: number;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        type="number"
        className="input"
        value={value ?? ''}
        min={min}
        step={step}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value;
          onChange(raw === '' ? undefined : Number(raw));
        }}
      />
    </label>
  );
}

function SelectField({
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  placeholder: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function FiltersPanel({ value, onChange, facets, models, onReset, activeCount }: Props) {
  const update = (patch: Partial<ListingFilters>) => onChange({ ...value, ...patch, page: 1 });

  const toggleInList = <T extends string>(list: T[] | undefined, item: T): T[] => {
    const current = list ?? [];
    return current.includes(item) ? current.filter((x) => x !== item) : [...current, item];
  };

  const facetOptions = (items: FacetItem[] | undefined) =>
    (items ?? []).map((f) => ({ value: f.value, label: `${f.value} (${f.count})` }));

  return (
    <div className="card space-y-5 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">
          Фильтры{activeCount > 0 && <span className="ml-1.5 text-indigo-600">· {activeCount}</span>}
        </h2>
        <button
          type="button"
          onClick={onReset}
          disabled={activeCount === 0}
          className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Сбросить
        </button>
      </div>

      <label className="block">
        <span className="label">Поиск по тексту</span>
        <input
          type="search"
          className="input"
          placeholder="Марка, модель, город…"
          value={value.query ?? ''}
          onChange={(e) => update({ query: e.target.value || undefined })}
        />
      </label>

      <div>
        <span className="label">Площадки</span>
        <div className="flex flex-wrap gap-1.5">
          {(facets?.sources ?? []).map((f) => {
            const active = value.sources?.includes(f.value as SourceId) ?? false;
            return (
              <button
                key={f.value}
                type="button"
                onClick={() => update({ sources: toggleInList(value.sources, f.value as SourceId) })}
                className={`chip ${active ? 'chip-active' : ''}`}
              >
                {SOURCE_NAMES[f.value as SourceId] ?? f.value}
                <span className="text-[10px] text-slate-400">{f.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
        <SelectField
          label="Марка"
          value={value.brands?.[0] ?? ''}
          placeholder="Все марки"
          options={facetOptions(facets?.brands)}
          onChange={(v) => update({ brands: v ? [v] : undefined, models: undefined })}
        />
        <SelectField
          label="Модель"
          value={value.models?.[0] ?? ''}
          placeholder={value.brands?.[0] ? 'Все модели' : 'Сначала выберите марку'}
          options={facetOptions(models)}
          onChange={(v) => update({ models: v ? [v] : undefined })}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <NumberField label="Год от" value={value.yearFrom} min={1970} onChange={(v) => update({ yearFrom: v })} />
        <NumberField label="Год до" value={value.yearTo} min={1970} onChange={(v) => update({ yearTo: v })} />
        <NumberField label="Цена от, ₽" value={value.priceFrom} min={0} step={50000} onChange={(v) => update({ priceFrom: v })} />
        <NumberField label="Цена до, ₽" value={value.priceTo} min={0} step={50000} onChange={(v) => update({ priceTo: v })} />
        <NumberField label="Пробег от, км" value={value.mileageFrom} min={0} step={10000} onChange={(v) => update({ mileageFrom: v })} />
        <NumberField label="Пробег до, км" value={value.mileageTo} min={0} step={10000} onChange={(v) => update({ mileageTo: v })} />
      </div>

      <SelectField
        label="Регион"
        value={value.regions?.[0] ?? ''}
        placeholder="Вся Россия"
        options={facetOptions(facets?.regions)}
        onChange={(v) => update({ regions: v ? [v] : undefined })}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
        <SelectField
          label="Кузов"
          value={value.bodyTypes?.[0] ?? ''}
          placeholder="Любой"
          options={facetOptions(facets?.bodyTypes)}
          onChange={(v) => update({ bodyTypes: v ? [v] : undefined })}
        />
        <SelectField
          label="Коробка"
          value={value.transmissions?.[0] ?? ''}
          placeholder="Любая"
          options={facetOptions(facets?.transmissions)}
          onChange={(v) => update({ transmissions: v ? [v] : undefined })}
        />
        <SelectField
          label="Двигатель"
          value={value.engineTypes?.[0] ?? ''}
          placeholder="Любой"
          options={facetOptions(facets?.engineTypes)}
          onChange={(v) => update({ engineTypes: v ? [v] : undefined })}
        />
        <SelectField
          label="Привод"
          value={value.drives?.[0] ?? ''}
          placeholder="Любой"
          options={facetOptions(facets?.drives)}
          onChange={(v) => update({ drives: v ? [v] : undefined })}
        />
      </div>

      <div>
        <span className="label">Продавец</span>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          {(
            [
              ['', 'Все'],
              ['private', 'Частные'],
              ['dealer', 'Дилеры'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val || 'all'}
              type="button"
              onClick={() => update({ sellerType: val ? val : undefined })}
              className={`rounded-lg py-1.5 text-xs font-medium transition ${
                (value.sellerType ?? '') === val ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <label className="block">
        <span className="label">Цена относительно рынка</span>
        <select
          className="input"
          value={value.belowMarket ?? ''}
          onChange={(e) => update({ belowMarket: e.target.value ? Number(e.target.value) : undefined })}
        >
          <option value="">Любая</option>
          <option value="10">Ниже рынка от 10%</option>
          <option value="15">Ниже рынка от 15%</option>
          <option value="20">Ниже рынка от 20%</option>
          <option value="30">Ниже рынка от 30%</option>
        </select>
      </label>

      <div>
        <span className="label">Светофор предпроверки</span>
        <div className="flex flex-wrap gap-1.5">
          {TRAFFIC_ORDER.map((light) => {
            const active = value.traffic?.includes(light) ?? false;
            return (
              <button
                key={light}
                type="button"
                onClick={() => update({ traffic: toggleInList(value.traffic, light) })}
                className={`chip ${active ? 'chip-active' : ''}`}
              >
                <span className={`h-2.5 w-2.5 rounded-full ${TRAFFIC_INFO[light].color}`} />
                {TRAFFIC_INFO[light].label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
