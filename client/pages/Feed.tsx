import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, LayoutGrid, List, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import type { ListingFilters, SortOption } from '../../shared/types';
import { api, filtersToQuery } from '../api';
import { countActiveFilters, describeFilters, paramsToFilters } from '../lib/filters';
import { pluralize } from '../lib/format';
import { useSavedSearches } from '../lib/storage';
import { FiltersPanel } from '../components/FiltersPanel';
import { ListingCard } from '../components/ListingCard';
import { EmptyState, ErrorBlock, LoadingBlock, Pagination } from '../components/ui';

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'new', label: 'Сначала новые' },
  { value: 'discount', label: 'Максимальная выгода' },
  { value: 'price_asc', label: 'Дешевле' },
  { value: 'price_desc', label: 'Дороже' },
  { value: 'year_desc', label: 'Новее по году' },
  { value: 'year_asc', label: 'Старше по году' },
  { value: 'mileage_asc', label: 'Меньше пробег' },
  { value: 'liquidity', label: 'Ликвиднее' },
];

const LIMIT = 20;

export function Feed() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const filters = useMemo(() => paramsToFilters(searchParams), [searchParams]);
  const [draft, setDraft] = useState<ListingFilters>(filters);
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [savedNotice, setSavedNotice] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const sinceRef = useRef(new Date().toISOString());
  const filtersRef = useRef(filters);
  const { add: addSearch } = useSavedSearches();

  filtersRef.current = filters;

  useEffect(() => {
    setDraft(filters);
    sinceRef.current = new Date().toISOString();
    setNewCount(0);
  }, [filters]);

  const applyImmediate = (next: ListingFilters, replace = false) => {
    window.clearTimeout(timerRef.current);
    setDraft(next);
    setSearchParams(new URLSearchParams(filtersToQuery(next)), { replace });
  };

  const handleDraftChange = (next: ListingFilters) => {
    setDraft(next);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setSearchParams(new URLSearchParams(filtersToQuery(next)), { replace: true });
    }, 350);
  };

  const brand = filters.brands?.[0];

  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ['listings', searchParams.toString()],
    queryFn: ({ signal }) => api.listings({ ...filters, limit: LIMIT }, signal),
    placeholderData: keepPreviousData,
  });

  const { data: facets } = useQuery({
    queryKey: ['facets', brand ?? ''],
    queryFn: ({ signal }) => api.facets(brand, signal),
    staleTime: 60_000,
  });

  const { data: sources } = useQuery({
    queryKey: ['sources'],
    queryFn: ({ signal }) => api.sources(signal),
    staleTime: 60_000,
  });
  const blockedSources = (sources?.items ?? []).filter((s) => s.enabled && s.lastStatus === 'blocked');
  // Отдельно от блокировки: сайт мог просто не отвечать (нет связи или прокси) — про капчу
  // в таком случае говорить нельзя, причина другая.
  const offlineSources = (sources?.items ?? []).filter((s) => s.enabled && s.lastStatus === 'offline');

  // Поток новых объявлений (SSE): считаем, сколько новых подходит под текущие фильтры.
  useEffect(() => {
    const source = new EventSource('/api/events');
    let debounce: number | undefined;
    source.addEventListener('listing:new', () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(async () => {
        try {
          // Считаем именно новые для нас объявления: дата площадки здесь не годится,
          // иначе кнопка предлагала бы «новые», которых мы только что и нашли.
          const res = await api.listings({ ...filtersRef.current, seenSince: sinceRef.current, limit: 1, page: 1 });
          setNewCount(res.total);
        } catch {
          // Игнорируем ошибки фонового запроса.
        }
      }, 2000);
    });
    return () => {
      source.close();
      window.clearTimeout(debounce);
    };
  }, []);

  const showNew = () => {
    sinceRef.current = new Date().toISOString();
    setNewCount(0);
    queryClient.invalidateQueries({ queryKey: ['listings'] });
    queryClient.invalidateQueries({ queryKey: ['facets'] });
  };

  const saveSearch = () => {
    addSearch({ name: describeFilters(filters), query: filtersToQuery({ ...filters, page: undefined }), filters });
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  const activeCount = countActiveFilters(filters);
  const total = data?.total ?? 0;

  const panel = (
    <FiltersPanel
      value={draft}
      onChange={handleDraftChange}
      facets={facets}
      models={facets?.models}
      onReset={() => applyImmediate({ sort: filters.sort }, true)}
      activeCount={activeCount}
    />
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Лента объявлений</h1>
          <p className="text-sm text-slate-500">
            {isLoading ? 'Загрузка…' : `${total.toLocaleString('ru-RU')} ${pluralize(total, ['объявление', 'объявления', 'объявлений'])}`}
            {isFetching && !isLoading && <span className="ml-2 text-xs text-slate-400">обновление…</span>}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setDrawerOpen(true)} className="btn-secondary lg:hidden">
            <SlidersHorizontal className="h-4 w-4" />
            Фильтры{activeCount > 0 && <span className="text-indigo-600">· {activeCount}</span>}
          </button>
          <select
            className="input w-auto"
            value={filters.sort ?? 'new'}
            onChange={(e) => applyImmediate({ ...filters, sort: e.target.value as SortOption, page: 1 }, true)}
            aria-label="Сортировка"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <div className="hidden rounded-xl border border-slate-200 bg-white p-1 sm:flex">
            <button
              type="button"
              onClick={() => setView('list')}
              className={`rounded-lg p-1.5 ${view === 'list' ? 'bg-indigo-50 text-indigo-600' : 'text-slate-500'}`}
              aria-label="Список"
            >
              <List className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setView('grid')}
              className={`rounded-lg p-1.5 ${view === 'grid' ? 'bg-indigo-50 text-indigo-600' : 'text-slate-500'}`}
              aria-label="Плитка"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
          </div>
          <button type="button" onClick={saveSearch} className="btn-secondary" title="Сохранить текущий поиск">
            <BookmarkPlus className="h-4 w-4" />
            <span className="hidden sm:inline">Сохранить поиск</span>
          </button>
        </div>
      </div>

      {offlineSources.length > 0 && (
        <div className="mb-4 rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800">
          <strong>{offlineSources.map((s) => s.name).join(', ')}</strong> не отвечает: последний сбор не смог открыть
          страницы. Проверьте связь и прокси в разделе «Источники» — ограничения доступа площадки здесь нет.
        </div>
      )}

      {blockedSources.length > 0 && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>{blockedSources.map((s) => s.name).join(', ')}</strong> временно ограничил доступ к объявлениям. Сбор
          продолжится автоматически, новые данные появятся после снятия ограничения. Подробности — в разделе
          «Источники».
        </div>
      )}

      {savedNotice && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">
          Поиск сохранён. Он доступен в разделе «Избранное».
        </div>
      )}

      {newCount > 0 && (
        <button
          type="button"
          onClick={showNew}
          className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700"
        >
          <RefreshCw className="h-4 w-4" />
          Показать новые объявления ({newCount})
        </button>
      )}

      <div className="flex gap-6">
        <aside className="hidden w-80 shrink-0 lg:block">
          <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-1">{panel}</div>
        </aside>

        <div className="min-w-0 flex-1">
          {isLoading ? (
            <LoadingBlock text="Загружаем объявления…" />
          ) : isError ? (
            <ErrorBlock message={(error as Error).message} onRetry={() => queryClient.invalidateQueries({ queryKey: ['listings'] })} />
          ) : data && data.items.length === 0 ? (
            // База совсем пустая и фильтров нет — это не «ничего не найдено», а «сбор ещё
            // не приносил объявлений». Раньше в обоих случаях было одно сообщение, и было
            // непонятно, что настраивать.
            activeCount === 0 && (sources?.items ?? []).every((s) => s.totalListings === 0) ? (
              <EmptyState
                title="Объявлений в базе пока нет"
                description="Включите источники и нажмите «Запустить» на странице «Источники» — объявления появятся здесь после первого сбора."
              />
            ) : (
              <EmptyState
                title="Ничего не найдено"
                description={
                  activeCount > 0
                    ? 'Попробуйте ослабить фильтры или изменить условия поиска.'
                    : 'Сбор ещё не приносил объявлений по этим площадкам — проверьте журнал на странице «Источники».'
                }
              />
            )
          ) : (
            <>
              <div className={view === 'grid' ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-4'}>
                {data?.items.map((card) => (
                  <ListingCard key={card.id} card={card} view={view} />
                ))}
              </div>
              <div className="mt-6">
                <Pagination
                  page={data?.page ?? 1}
                  limit={LIMIT}
                  total={total}
                  onPage={(page) => {
                    applyImmediate({ ...filters, page });
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setDrawerOpen(false)} />
          <div className="relative z-10 flex h-full w-full max-w-sm flex-col bg-slate-50 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
              <span className="font-semibold text-slate-900">Фильтры</span>
              <button type="button" onClick={() => setDrawerOpen(false)} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">{panel}</div>
            <div className="border-t border-slate-200 bg-white p-4">
              <button type="button" onClick={() => setDrawerOpen(false)} className="btn-primary w-full">
                Показать {total.toLocaleString('ru-RU')} {pluralize(total, ['объявление', 'объявления', 'объявлений'])}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
