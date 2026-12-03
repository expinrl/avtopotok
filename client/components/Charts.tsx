import { formatPrice } from '../lib/format';

export interface BarItem {
  label: string;
  value: number;
  hint?: string;
}

/** Простая столбчатая диаграмма (например, медианная цена по годам). */
export function BarChart({ items, height = 180 }: { items: BarItem[]; height?: number }) {
  if (items.length === 0) return <p className="text-sm text-slate-500">Нет данных</p>;
  const max = Math.max(...items.map((i) => i.value), 1);

  return (
    <div className="overflow-x-auto">
      <div className="flex min-w-full items-end gap-2" style={{ height }}>
        {items.map((item) => {
          const pct = Math.max(4, Math.round((item.value / max) * 100));
          return (
            <div key={item.label} className="group flex min-w-10 flex-1 flex-col items-center justify-end">
              <span className="mb-1 hidden text-[10px] font-medium text-slate-500 group-hover:block">
                {Math.round(item.value / 1000)} тыс.
              </span>
              <div
                title={item.hint ?? `${item.label}: ${formatPrice(item.value)}`}
                className="w-full rounded-t-md bg-indigo-500/85 transition group-hover:bg-indigo-600"
                style={{ height: `${pct}%` }}
              />
              <span className="mt-1.5 text-[11px] text-slate-500">{item.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface HistogramItem {
  from: number;
  to: number;
  count: number;
}

/** Горизонтальная гистограмма распределения цен. */
export function Histogram({ items }: { items: HistogramItem[] }) {
  if (items.length === 0) return <p className="text-sm text-slate-500">Нет данных</p>;
  const max = Math.max(...items.map((i) => i.count), 1);
  const label = (from: number, to: number) =>
    to >= 100_000_000 ? `от ${(from / 1_000_000).toFixed(1)} млн` : `${(from / 1_000_000).toFixed(1)}–${(to / 1_000_000).toFixed(1)} млн`;

  return (
    <div className="space-y-1.5">
      {items.map((item) => (
        <div key={item.from} className="flex items-center gap-3 text-xs">
          <span className="w-32 shrink-0 text-slate-500">{label(item.from, item.to)}</span>
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-indigo-500"
              style={{ width: `${Math.max(2, Math.round((item.count / max) * 100))}%` }}
            />
          </div>
          <span className="w-12 shrink-0 text-right font-medium text-slate-700">{item.count}</span>
        </div>
      ))}
    </div>
  );
}
