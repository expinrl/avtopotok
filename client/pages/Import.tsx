import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Upload } from 'lucide-react';
import { api } from '../api';

export function Import() {
  const queryClient = useQueryClient();
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [text, setText] = useState('');

  const importMutation = useMutation({
    mutationFn: () => api.importData(format, text),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['listings'] });
      queryClient.invalidateQueries({ queryKey: ['facets'] });
      queryClient.invalidateQueries({ queryKey: ['market'] });
    },
  });

  const onFile = async (file: File) => {
    const content = await file.text();
    setText(content);
    setFormat(file.name.toLowerCase().endsWith('.json') ? 'json' : 'csv');
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
          <Upload className="h-6 w-6 text-indigo-600" />
          Импорт объявлений
        </h1>
        <p className="text-sm text-slate-500">
          Загрузите объявления из файла CSV или JSON. Дубликаты обновляются по сочетанию «источник + ID объявления».
        </p>
      </div>

      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="btn-secondary cursor-pointer">
            <FileUp className="h-4 w-4" />
            Выбрать файл
            <input
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onFile(file);
              }}
            />
          </label>
          <div className="flex rounded-xl border border-slate-200 p-1">
            {(['csv', 'json'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFormat(f)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium uppercase ${
                  format === f ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="label">Содержимое файла</span>
          <textarea
            className="input h-72 font-mono text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              format === 'csv'
                ? 'brand,model,year,price,mileage,city,url\nToyota,Camry,2015,1599000,167000,Москва,https://example.com/1'
                : '[{"brand":"Toyota","model":"Camry","year":2015,"price":1599000,"mileage":167000,"city":"Москва","url":"https://example.com/1"}]'
            }
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            Поддерживаемые поля: brand, model, year, price, mileage, city, region, url, vin, description, sellerType,
            sellerName, photos, transmission, engineType, engineVolume, enginePower, drive, bodyType, color, owners.
          </p>
          <button
            type="button"
            className="btn-primary"
            disabled={!text.trim() || importMutation.isPending}
            onClick={() => importMutation.mutate()}
          >
            {importMutation.isPending ? 'Импортируем…' : 'Импортировать'}
          </button>
        </div>
      </div>

      {importMutation.isError && <p className="text-sm text-rose-600">{(importMutation.error as Error).message}</p>}

      {importMutation.data && (
        <div className="card space-y-3 p-5">
          <h2 className="text-base font-semibold text-slate-900">Результат импорта</h2>
          <div className="flex flex-wrap gap-4 text-sm text-slate-600">
            <span>Получено: {importMutation.data.received}</span>
            <span>Создано: {importMutation.data.created}</span>
            <span>Обновлено: {importMutation.data.updated}</span>
            <span>Пропущено: {importMutation.data.skipped}</span>
            <span>Пересчитано оценок: {importMutation.data.metricsUpdated}</span>
          </div>
          {importMutation.data.errors.length > 0 && (
            <ul className="max-h-48 space-y-1 overflow-y-auto rounded-xl bg-rose-50 p-3 text-xs text-rose-700">
              {importMutation.data.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
