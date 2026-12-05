import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { CheckPoint } from '../../shared/types';
import { photoUrl } from '../lib/photos';
import { CheckStatusIcon } from './Badges';

export function Spinner({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <div
      className={`animate-spin rounded-full border-2 border-slate-200 border-t-indigo-600 ${className}`}
      role="status"
      aria-label="Загрузка"
    />
  );
}

export function LoadingBlock({ text = 'Загрузка…' }: { text?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-slate-500">
      <Spinner />
      <p className="text-sm">{text}</p>
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="card flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <p className="text-base font-semibold text-slate-800">{title}</p>
      {description && <p className="max-w-md text-sm text-slate-500">{description}</p>}
    </div>
  );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card border-rose-200 bg-rose-50/60 px-6 py-8 text-center">
      <p className="text-sm font-medium text-rose-700">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary mt-4">
          Повторить
        </button>
      )}
    </div>
  );
}

export function Pagination({
  page,
  limit,
  total,
  onPage,
}: {
  page: number;
  limit: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.ceil(total / limit);
  if (pages <= 1) return null;

  const start = Math.max(1, page - 2);
  const end = Math.min(pages, page + 2);
  const window: number[] = [];
  for (let i = start; i <= end; i++) window.push(i);

  const buttonClass = (active: boolean) =>
    `min-w-9 rounded-lg px-3 py-2 text-sm font-medium transition ${
      active ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  return (
    <nav className="flex flex-wrap items-center justify-center gap-1">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="btn-ghost px-2 disabled:opacity-40"
        aria-label="Предыдущая страница"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      {start > 1 && (
        <>
          <button type="button" onClick={() => onPage(1)} className={buttonClass(false)}>
            1
          </button>
          {start > 2 && <span className="px-1 text-slate-400">…</span>}
        </>
      )}
      {window.map((p) => (
        <button key={p} type="button" onClick={() => onPage(p)} className={buttonClass(p === page)}>
          {p}
        </button>
      ))}
      {end < pages && (
        <>
          {end < pages - 1 && <span className="px-1 text-slate-400">…</span>}
          <button type="button" onClick={() => onPage(pages)} className={buttonClass(false)}>
            {pages}
          </button>
        </>
      )}
      <button
        type="button"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="btn-ghost px-2 disabled:opacity-40"
        aria-label="Следующая страница"
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </nav>
  );
}

export function CheckPoints({ points }: { points: CheckPoint[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {points.map((point) => (
        <li key={point.key} className="flex gap-3 py-3 first:pt-0 last:pb-0">
          <CheckStatusIcon status={point.status} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-sm font-medium text-slate-800">{point.label}</span>
              <span className="text-sm text-slate-600">{point.value}</span>
            </div>
            {point.comment && <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{point.comment}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

const GALLERY_PLACEHOLDER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="#e2e8f0"/><path d="M180 380 L200 320 Q220 280 300 268 L360 220 Q430 200 500 224 L580 272 Q640 284 652 324 L660 380 L660 410 L180 410 Z" fill="#94a3b8"/><circle cx="300" cy="410" r="44" fill="#475569"/><circle cx="560" cy="410" r="44" fill="#475569"/></svg>`,
  );

export function PhotoGallery({ photos, title }: { photos: string[]; title: string }) {
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const [zoomed, setZoomed] = useState(false);

  // Фото показываются через серверный прокси: напрямую с площадок браузер их не получает.
  const sources = photos.map((photo) => photoUrl(photo) ?? photo);

  useEffect(() => {
    setIndex(0);
    setFailed({});
    setZoomed(false);
  }, [photos]);

  useEffect(() => {
    if (photos.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + photos.length) % photos.length);
      if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % photos.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [photos.length]);

  // Полноэкранный просмотр: Esc закрывает, стрелки листают, прокрутка страницы блокируется.
  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomed(false);
      if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + photos.length) % photos.length);
      if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % photos.length);
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [zoomed, photos.length]);

  if (photos.length === 0) {
    return (
      <div className="overflow-hidden rounded-2xl bg-slate-100">
        <img src={GALLERY_PLACEHOLDER} alt={title} className="aspect-[4/3] w-full object-cover" />
        <p className="px-4 py-3 text-center text-xs text-slate-500">Продавец не добавил фотографии</p>
      </div>
    );
  }

  const current = failed[index] ? GALLERY_PLACEHOLDER : sources[index];
  const currentSource = failed[index] ? null : photos[index];

  return (
    <div>
      <div className="relative overflow-hidden rounded-2xl bg-slate-100">
        <button
          type="button"
          onClick={() => currentSource && setZoomed(true)}
          className="block w-full cursor-zoom-in"
          aria-label="Открыть фото на весь экран"
          disabled={!currentSource}
        >
          <img
            src={current}
            alt={`${title} — фото ${index + 1}`}
            referrerPolicy="no-referrer"
            onError={() => setFailed((prev) => ({ ...prev, [index]: true }))}
            className="aspect-[4/3] w-full object-cover"
          />
        </button>
        {failed[index] && (
          <span className="pointer-events-none absolute inset-x-3 bottom-3 mx-auto w-fit rounded-full bg-slate-900/70 px-2.5 py-1 text-xs text-white">
            Фото не загрузилось — откройте объявление на площадке
          </span>
        )}
        {currentSource && (
          <a
            href={currentSource}
            target="_blank"
            rel="noreferrer noopener"
            className="absolute right-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-xs font-medium text-slate-700 shadow hover:bg-white"
          >
            Оригинал
          </a>
        )}
        {photos.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => setIndex((i) => (i - 1 + photos.length) % photos.length)}
              className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-700 shadow hover:bg-white"
              aria-label="Предыдущее фото"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setIndex((i) => (i + 1) % photos.length)}
              className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-700 shadow hover:bg-white"
              aria-label="Следующее фото"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
            <span className="absolute bottom-3 right-3 rounded-full bg-slate-900/70 px-2.5 py-1 text-xs font-medium text-white">
              {index + 1} / {photos.length}
            </span>
          </>
        )}
      </div>

      {photos.length > 1 && (
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          {photos.map((photo, i) => (
            <button
              key={`${photo}-${i}`}
              type="button"
              onClick={() => setIndex(i)}
              className={`h-16 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                i === index ? 'border-indigo-600' : 'border-transparent opacity-70 hover:opacity-100'
              }`}
            >
              <img
                src={failed[i] ? GALLERY_PLACEHOLDER : sources[i]}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFailed((prev) => ({ ...prev, [i]: true }))}
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}

      {zoomed &&
        currentSource &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex flex-col bg-slate-950/90 p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Фотографии: ${title}`}
            onClick={() => setZoomed(false)}
          >
            <div className="mb-2 flex items-center justify-between text-sm text-white/80">
              <span className="truncate">{title}</span>
              <button
                type="button"
                onClick={() => setZoomed(false)}
                className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/20"
              >
                <X className="h-4 w-4" /> Закрыть
              </button>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center">
              <img
                src={failed[index] ? GALLERY_PLACEHOLDER : sources[index]}
                alt={`${title} — фото ${index + 1}`}
                referrerPolicy="no-referrer"
                onError={() => setFailed((prev) => ({ ...prev, [index]: true }))}
                onClick={(e) => e.stopPropagation()}
                className="max-h-full max-w-full cursor-zoom-out rounded-lg object-contain"
              />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIndex((i) => (i - 1 + photos.length) % photos.length);
                    }}
                    className="absolute left-2 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
                    aria-label="Предыдущее фото"
                  >
                    <ChevronLeft className="h-6 w-6" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIndex((i) => (i + 1) % photos.length);
                    }}
                    className="absolute right-2 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
                    aria-label="Следующее фото"
                  >
                    <ChevronRight className="h-6 w-6" />
                  </button>
                </>
              )}
            </div>
            <p className="mt-2 text-center text-xs text-white/60">
              {index + 1} из {photos.length} · стрелки листают, Esc закрывает
            </p>
          </div>,
          document.body,
        )}
    </div>
  );
}
