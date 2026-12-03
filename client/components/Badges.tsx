import { AlertTriangle, Check, HelpCircle, X } from 'lucide-react';
import { SOURCE_COLORS, SOURCE_NAMES, type CheckStatus, type SourceId, type TrafficLight } from '../../shared/types';
import { formatDelta } from '../lib/format';

export function SourceBadge({ source }: { source: SourceId }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-medium text-slate-700 shadow-sm backdrop-blur">
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: SOURCE_COLORS[source] ?? '#64748b' }} />
      {SOURCE_NAMES[source] ?? source}
    </span>
  );
}

export const TRAFFIC_INFO: Record<TrafficLight, { color: string; label: string; text: string }> = {
  green: { color: 'bg-emerald-500', label: 'Зелёный', text: 'По основным пунктам всё хорошо' },
  yellow: { color: 'bg-amber-400', label: 'Жёлтый', text: 'Есть замечания' },
  red: { color: 'bg-rose-500', label: 'Красный', text: 'Критичные замечания' },
  gray: { color: 'bg-slate-300', label: 'Серый', text: 'Недостаточно данных' },
};

export function TrafficDot({ light, title }: { light: TrafficLight; title?: string }) {
  const info = TRAFFIC_INFO[light] ?? TRAFFIC_INFO.gray;
  return (
    <span
      title={title ?? `Светофор: ${info.label.toLowerCase()} — ${info.text}`}
      className={`inline-block h-3 w-3 rounded-full ring-2 ring-white ${info.color}`}
    />
  );
}

export function TrafficPill({ light }: { light: TrafficLight }) {
  const info = TRAFFIC_INFO[light] ?? TRAFFIC_INFO.gray;
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700">
      <span className={`h-2.5 w-2.5 rounded-full ${info.color}`} />
      {info.text}
    </span>
  );
}

export function DeltaBadge({
  delta,
  suffix = 'к рынку',
  approximate = false,
}: {
  delta: number | null | undefined;
  suffix?: string;
  /** Оценка построена по аналогам других моделей марки — показываем как ориентировочную. */
  approximate?: boolean;
}) {
  const d = formatDelta(delta);
  if (!d) return null;
  const cls = approximate
    ? 'bg-slate-100 text-slate-600 border-slate-200'
    : d.tone === 'good'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : d.tone === 'bad'
        ? 'bg-rose-50 text-rose-700 border-rose-200'
        : 'bg-slate-100 text-slate-600 border-slate-200';
  return (
    <span
      title={approximate ? 'Ориентировочно: оценка по аналогам других моделей марки' : undefined}
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${cls}`}
    >
      {approximate ? '≈ ' : ''}
      {d.text} {suffix}
    </span>
  );
}

export function CheckStatusIcon({ status }: { status: CheckStatus }) {
  switch (status) {
    case 'ok':
      return (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
          <Check className="h-3.5 w-3.5" strokeWidth={3} />
        </span>
      );
    case 'warn':
      return (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
          <AlertTriangle className="h-3.5 w-3.5" />
        </span>
      );
    case 'bad':
      return (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700">
          <X className="h-3.5 w-3.5" strokeWidth={3} />
        </span>
      );
    default:
      return (
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500">
          <HelpCircle className="h-3.5 w-3.5" />
        </span>
      );
  }
}
