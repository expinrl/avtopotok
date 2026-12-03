import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Car, Heart, Menu, X } from 'lucide-react';
import { useFavorites } from '../lib/storage';

const NAV = [
  { to: '/feed', label: 'Лента' },
  { to: '/market', label: 'Рынок' },
  { to: '/valuation', label: 'Оценка' },
  { to: '/check', label: 'Проверка' },
  { to: '/sources', label: 'Источники' },
];

export function Layout() {
  const { count } = useFavorites();
  const [menuOpen, setMenuOpen] = useState(false);

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-lg px-3 py-2 text-sm font-medium transition ${
      isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Car className="h-5 w-5" />
            </span>
            <span className="text-lg font-bold tracking-tight text-slate-900">
              Авто<span className="text-indigo-600">Поток</span>
            </span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to} className={linkClass}>
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <NavLink
              to="/favorites"
              className={({ isActive }) =>
                `inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  isActive ? 'bg-rose-50 text-rose-700' : 'text-slate-600 hover:bg-slate-100'
                }`
              }
            >
              <Heart className={`h-4 w-4 ${count > 0 ? 'fill-rose-500 text-rose-500' : ''}`} />
              <span className="hidden sm:inline">Избранное</span>
              {count > 0 && (
                <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white">
                  {count}
                </span>
              )}
            </NavLink>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden"
              aria-label="Меню"
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {menuOpen && (
          <nav className="border-t border-slate-200 bg-white px-4 py-2 md:hidden">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMenuOpen(false)}
                className={({ isActive }) => `${linkClass({ isActive })} block`}
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        )}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="mt-12 border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
          <div className="flex flex-col gap-4 text-sm text-slate-500 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-semibold text-slate-700">АвтоПоток — агрегатор автомобилей с пробегом</p>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed">
                Объявления собираются из открытых источников. Оценка и экспресс-проверка носят информационный
                характер и не являются юридической проверкой автомобиля. Перед покупкой проверяйте документы и
                историю по VIN.
              </p>
            </div>
            <div className="flex flex-wrap gap-4 text-xs">
              {NAV.map((item) => (
                <Link key={item.to} to={item.to} className="hover:text-indigo-600">
                  {item.label}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
