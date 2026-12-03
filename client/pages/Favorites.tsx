import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bookmark, Heart, Trash2 } from 'lucide-react';
import type { ListingFilters } from '../../shared/types';
import { api, filtersToQuery } from '../api';
import { formatDateTime } from '../lib/format';
import { useFavorites, useSavedSearches } from '../lib/storage';
import { ListingCard } from '../components/ListingCard';
import { EmptyState, LoadingBlock } from '../components/ui';

export function Favorites() {
  const { ids, clear, toggle } = useFavorites();
  const { items: searches, remove } = useSavedSearches();

  const favorites = useQuery({
    queryKey: ['favorites', ids.join(',')],
    queryFn: () => api.byIds(ids),
    enabled: ids.length > 0,
  });

  const applySearch = (filters: ListingFilters) => `/feed?${filtersToQuery({ ...filters, page: undefined })}`;

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
            <Heart className="h-6 w-6 text-rose-500" />
            Избранное
          </h1>
          <p className="text-sm text-slate-500">Сохранённые объявления и поиски хранятся в этом браузере</p>
        </div>
        {ids.length > 0 && (
          <button type="button" onClick={clear} className="btn-secondary text-rose-600">
            <Trash2 className="h-4 w-4" />
            Очистить
          </button>
        )}
      </div>

      <section>
        <h2 className="mb-3 text-lg font-semibold text-slate-900">Объявления ({ids.length})</h2>
        {ids.length === 0 ? (
          <EmptyState
            title="В избранном пока пусто"
            description="Нажмите на сердечко в карточке объявления, чтобы сохранить его сюда."
          />
        ) : favorites.isLoading ? (
          <LoadingBlock />
        ) : favorites.data && favorites.data.items.length > 0 ? (
          <div className="space-y-4">
            {favorites.data.items.map((card) => (
              <ListingCard key={card.id} card={card} />
            ))}
          </div>
        ) : (
          <EmptyState
            title="Сохранённые объявления не найдены"
            description="Возможно, они были сняты с публикации и удалены из базы."
          />
        )}
      </section>

      <section>
        <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-slate-900">
          <Bookmark className="h-5 w-5 text-indigo-600" />
          Сохранённые поиски ({searches.length})
        </h2>
        {searches.length === 0 ? (
          <EmptyState title="Нет сохранённых поисков" description="Настройте фильтры в ленте и нажмите «Сохранить поиск»." />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {searches.map((search) => (
              <div key={search.id} className="card flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <Link to={applySearch(search.filters)} className="block truncate text-sm font-medium text-slate-800 hover:text-indigo-600">
                    {search.name}
                  </Link>
                  <p className="mt-0.5 text-xs text-slate-400">Сохранён {formatDateTime(search.createdAt)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => remove(search.id)}
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                  aria-label="Удалить поиск"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <p className="text-xs text-slate-400">
        Избранное и поиски не синхронизируются между устройствами. Если вы удалите объявление из избранного, оно
        пропадёт из этого списка.
      </p>
    </div>
  );
}

export function FavoritesToggleButton({ id }: { id: string }) {
  const { has, toggle } = useFavorites();
  return (
    <button type="button" onClick={() => toggle(id)} className="btn-secondary">
      <Heart className={`h-4 w-4 ${has(id) ? 'fill-rose-500 text-rose-500' : ''}`} />
      {has(id) ? 'В избранном' : 'В избранное'}
    </button>
  );
}
