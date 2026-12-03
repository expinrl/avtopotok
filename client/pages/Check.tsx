import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { formatDateTime } from '../lib/format';
import { CheckPoints, LoadingBlock } from '../components/ui';
import { TrafficPill } from '../components/Badges';

export function Check() {
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState('');

  const info = useQuery({ queryKey: ['checkInfo'], queryFn: ({ signal }) => api.checkInfo(signal) });

  const check = useQuery({
    queryKey: ['check', submitted],
    queryFn: () => api.check(submitted),
    enabled: submitted.length > 0,
    retry: false,
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = input.trim().toUpperCase();
    if (value.length < 8) return;
    setSubmitted(value);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
          <ShieldCheck className="h-6 w-6 text-indigo-600" />
          Проверка автомобиля
        </h1>
        <p className="text-sm text-slate-500">Введите VIN (17 символов) или российский госномер.</p>
      </div>

      <form onSubmit={submit} className="card flex flex-col gap-3 p-5 sm:flex-row">
        <input
          className="input flex-1 font-mono uppercase"
          placeholder="XW7BF4FK60S123456 или А123ВС77"
          value={input}
          maxLength={20}
          onChange={(e) => setInput(e.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={input.trim().length < 8}>
          <Search className="h-4 w-4" />
          Проверить
        </button>
      </form>

      {info.data?.demo && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>Демо-режим.</strong> Внешний провайдер проверок не подключён, поэтому результат сгенерирован
          детерминированно и не отражает реальную историю автомобиля. Подключите провайдера через переменные
          окружения <code>CHECK_API_URL</code> и <code>CHECK_API_KEY</code>.
        </div>
      )}

      {info.data && !info.data.configured && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          Провайдер проверки не настроен. Задайте <code>CHECK_API_URL</code> и <code>CHECK_API_KEY</code> или включите
          демо-режим через <code>DEMO_CHECK</code>.
        </div>
      )}

      {check.isLoading && <LoadingBlock text="Запрашиваем данные…" />}
      {check.isError && <p className="text-sm text-rose-600">{(check.error as Error).message}</p>}

      {check.data && (
        <div className="card space-y-5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-mono text-lg font-semibold text-slate-900">{check.data.vin}</p>
              <p className="text-sm text-slate-600">Идентификатор: {check.data.kind === 'vin' ? 'VIN' : 'госномер'}</p>
            </div>
            <TrafficPill light={check.data.trafficLight} />
          </div>

          <p className="text-sm text-slate-700">{check.data.summary}</p>

          <CheckPoints points={check.data.points} />

          <div className="border-t border-slate-100 pt-3 text-xs text-slate-400">
            Источник: {check.data.provider} · проверено {formatDateTime(check.data.checkedAt)}
            {check.data.demo && ' · демо-данные'}
          </div>
        </div>
      )}
    </div>
  );
}
