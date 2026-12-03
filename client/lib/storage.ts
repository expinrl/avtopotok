import { useSyncExternalStore } from 'react';
import type { ListingFilters } from '../../shared/types';

function createStore<T>(key: string, initial: T) {
  let cached: T | null = null;
  const listeners = new Set<() => void>();

  const get = (): T => {
    if (cached === null) {
      try {
        const raw = localStorage.getItem(key);
        cached = raw ? (JSON.parse(raw) as T) : initial;
      } catch {
        cached = initial;
      }
    }
    return cached;
  };

  const set = (value: T) => {
    cached = value;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Хранилище недоступно (приватный режим) — работаем в памяти.
    }
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return { get, set, subscribe };
}

export const favoritesStore = createStore<string[]>('avtopotok:favorites', []);

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  filters: ListingFilters;
  createdAt: string;
}

export const savedSearchesStore = createStore<SavedSearch[]>('avtopotok:searches', []);

export function useFavorites() {
  const ids = useSyncExternalStore(favoritesStore.subscribe, favoritesStore.get, () => [] as string[]);
  return {
    ids,
    count: ids.length,
    has: (id: string) => ids.includes(id),
    toggle: (id: string) => {
      const current = favoritesStore.get();
      favoritesStore.set(current.includes(id) ? current.filter((x) => x !== id) : [id, ...current]);
    },
    clear: () => favoritesStore.set([]),
  };
}

export function useSavedSearches() {
  const items = useSyncExternalStore(savedSearchesStore.subscribe, savedSearchesStore.get, () => [] as SavedSearch[]);
  return {
    items,
    add: (search: Omit<SavedSearch, 'id' | 'createdAt'>) => {
      const current = savedSearchesStore.get();
      const item: SavedSearch = {
        ...search,
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
      };
      savedSearchesStore.set([item, ...current].slice(0, 50));
      return item;
    },
    remove: (id: string) => savedSearchesStore.set(savedSearchesStore.get().filter((s) => s.id !== id)),
  };
}
