import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  Database,
  ExternalLink,
  Play,
  Radio,
  RefreshCw,
  Settings2,
  Shield,
  Square,
  Terminal,
  Upload,
} from 'lucide-react';
import type { SourceStatus } from '../../shared/types';
import { api, type CatalogNote, type CatalogState, type LogEntry, type ProbeResult, type VpnState } from '../api';
import { formatDateTime, relativeTime } from '../lib/format';
import { LoadingBlock } from '../components/ui';

const SOURCE_TITLE: Record<string, string> = {
  drom: 'Дром',
  avito: 'Авито',
  autoru: 'Авто.ру',
  db: 'База',
};

const STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  ok: { label: 'Работает', cls: 'bg-emerald-100 text-emerald-700' },
  running: { label: 'Идёт сбор', cls: 'bg-indigo-100 text-indigo-700' },
  error: { label: 'Ошибка', cls: 'bg-rose-100 text-rose-700' },
  blocked: { label: 'Заблокирован', cls: 'bg-amber-100 text-amber-700' },
  // Сайт не отвечает по сети — это не блокировка площадки, и формулировка не должна пугать.
  offline: { label: 'Нет связи с сайтом', cls: 'bg-orange-100 text-orange-700' },
  idle: { label: 'Ожидание', cls: 'bg-slate-100 text-slate-600' },
};

function num(config: Record<string, unknown>, key: string, fallback: number): number {
  const value = config[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function bool(config: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = config[key];
  return typeof value === 'boolean' ? value : fallback;
}

function strList(config: Record<string, unknown>, key: string): string[] {
  const value = config[key];
  return Array.isArray(value) ? value.map(String) : [];
}

function str(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === 'string' ? value : '';
}

/** Числовая настройка: отправляется на сервер только после потери фокуса или Enter. */
function NumberSetting({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const commit = () => {
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n) || n === value) {
      setText(String(value));
      return;
    }
    onCommit(n);
  };

  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        type="number"
        className="input"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </label>
  );
}

/**
 * Переключает панель одной карточки, не трогая остальные: ключ — id площадки.
 * Одна общая переменная здесь была ошибкой: журнал открывался только у одной площадки,
 * и нажатие «Журнал» у Дрома закрывало его у Авито.
 */
export function togglePanel(
  setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
  id: string,
): void {
  setter((prev) => ({ ...prev, [id]: !prev[id] }));
}

export function Sources() {
  const queryClient = useQueryClient();
  /**
   * Раскрытые панели — отдельно по каждой карточке: журнал и настройки у разных площадок
   * живут своей жизнью. Раньше это был один общий `string | null`, и открытие журнала
   * у Дрома закрывало его у Авито (нажатие в одной карточке меняло другую).
   */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [journal, setJournal] = useState<Record<string, boolean>>({});
  const [runMessage, setRunMessage] = useState<string | null>(null);

  const sources = useQuery({ queryKey: ['sources'], queryFn: ({ signal }) => api.sources(signal), refetchInterval: 10_000 });

  useEffect(() => {
    const source = new EventSource('/api/events');
    const refresh = () => queryClient.invalidateQueries({ queryKey: ['sources'] });
    for (const event of ['source:started', 'source:finished']) source.addEventListener(event, refresh);
    return () => source.close();
  }, [queryClient]);

  const run = useMutation({
    mutationFn: (id: string) => api.runSource(id),
    onSuccess: (_data, id) => {
      const name = sources.data?.items.find((s) => s.id === id)?.name ?? id;
      setRunMessage(`Сбор для «${name}» запущен`);
      window.setTimeout(() => setRunMessage((current) => (current === `Сбор для «${name}» запущен` ? null : current)), 4000);
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });

  const probe = useMutation({
    mutationFn: (id: string) => api.probeSource(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sources'] }),
  });

  // Отмена сбора: не нужно ждать, пока пройдут все марки и паузы.
  const stop = useMutation({
    mutationFn: (id: string) => api.stopSource(id),
    onSuccess: (_data, id) => {
      const name = sources.data?.items.find((s) => s.id === id)?.name ?? id;
      setRunMessage(`Сбор для «${name}» остановлен`);
      window.setTimeout(() => setRunMessage((current) => (current === `Сбор для «${name}» остановлен` ? null : current)), 4000);
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });

  const patch = useMutation({
    mutationFn: ({ id, patch: body }: { id: string; patch: Record<string, unknown> }) => api.updateSource(id, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sources'] }),
  });

  /**
   * Запуск и остановка всех площадок сразу: раньше нужно было нажимать кнопку в каждой
   * карточке. Каждый источник запускается своим запросом — сбой у одного не мешает другим,
   * а итог виден строкой под заголовком (что запущено, что уже шло, что недоступно).
   */
  const runAll = useMutation({
    mutationFn: async () => {
      const items = (sources.data?.items ?? []).filter((s) => s.available && !s.running);
      const results = await Promise.allSettled(items.map((s) => api.runSource(s.id)));
      const failed = results
        .map((result, index) => ({ result, item: items[index] }))
        .filter(({ result }) => result.status === 'rejected');
      return { started: items.length - failed.length, failed, skipped: (sources.data?.items ?? []).length - items.length };
    },
    onSuccess: ({ started, failed, skipped }) => {
      const parts = [`Запущено: ${started}`];
      if (skipped > 0) parts.push(`уже идут или недоступны: ${skipped}`);
      if (failed.length > 0) parts.push(`ошибки: ${failed.map(({ item }) => item?.name).join(', ')}`);
      setRunMessage(parts.join(' · '));
      window.setTimeout(() => setRunMessage(null), 6000);
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });
  const stopAll = useMutation({
    mutationFn: async () => {
      const items = (sources.data?.items ?? []).filter((s) => s.running);
      await Promise.allSettled(items.map((s) => api.stopSource(s.id)));
      return items.length;
    },
    onSuccess: (count) => {
      setRunMessage(count > 0 ? `Остановлено сборов: ${count}` : 'Сборов не было');
      window.setTimeout(() => setRunMessage(null), 6000);
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });
  const anyoneRunning = (sources.data?.items ?? []).some((s) => s.running);

  // Перепроверка пула по кнопке: цифры «доступно» должны обновляться, а не застывать.
  const proxyRecheck = useMutation({
    mutationFn: () => api.recheckProxy(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sources'] }),
  });

  const catalogs = useQuery({ queryKey: ['catalogs'], queryFn: () => api.catalogs() });

  if (sources.isLoading) return <LoadingBlock text="Загружаем источники…" />;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
            <Database className="h-6 w-6 text-indigo-600" />
            Источники данных
          </h1>
          <p className="text-sm text-slate-500">Управление парсерами площадок, расписанием и импортом</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary"
            onClick={() => runAll.mutate()}
            disabled={runAll.isPending}
            title="Запустить сбор у всех доступных площадок сразу"
          >
            <Play className={runAll.isPending ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'} />
            {runAll.isPending ? 'Запускаю…' : 'Запустить все'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => stopAll.mutate()}
            disabled={!anyoneRunning || stopAll.isPending}
            title="Остановить все идущие сборы"
          >
            <Square className="h-4 w-4" />
            Остановить все
          </button>
          <Link to="/import" className="btn-secondary">
            <Upload className="h-4 w-4" />
            Импорт из файла
          </Link>
        </div>
      </div>

      {sources.data && sources.data.proxy.total > 0 && (
        <ProxyPanel
          proxy={sources.data.proxy}
          sources={sources.data.proxySources ?? []}
          onRecheck={() => proxyRecheck.mutate()}
          rechecking={proxyRecheck.isPending}
          error={proxyRecheck.isError ? (proxyRecheck.error as Error).message : null}
        />
      )}

      {/* Справочники и выходы — информационные блоки: информации в них меньше, чем
          длина строки, поэтому ставим их рядом (на узком экране — друг под другом),
          а не растягиваем каждый на всю ширину страницы. */}
      {(catalogs.data || sources.data?.vpn?.enabled) && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          {catalogs.data && (
            <CatalogPanel items={catalogs.data.items} problems={catalogs.data.problems ?? []} />
          )}
          {sources.data?.vpn?.enabled && <VpnPanel state={sources.data.vpn} />}
        </div>
      )}

      {sources.data && !sources.data.respectRobots && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Проверка <code>robots.txt</code> отключена. Это может привести к блокировке парсера площадкой.
        </div>
      )}

      {runMessage && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm text-indigo-700">{runMessage}</div>
      )}
      {run.isError && <p className="text-sm text-rose-600">{(run.error as Error).message}</p>}
      {runAll.isError && <p className="text-sm text-rose-600">{(runAll.error as Error).message}</p>}
      {stopAll.isError && <p className="text-sm text-rose-600">{(stopAll.error as Error).message}</p>}
      {patch.isError && <p className="text-sm text-rose-600">{(patch.error as Error).message}</p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {sources.data?.items.map((source) => (
          <SourceCard
            key={source.id}
            source={source}
            expanded={expanded[source.id] === true}
            onToggle={() => togglePanel(setExpanded, source.id)}
            onRun={() => run.mutate(source.id)}
            onStop={() => stop.mutate(source.id)}
            stopping={stop.isPending && stop.variables === source.id}
            // Занятость и результат проверки — только своей карточки: нажатие «Проверить доступ»
            // у Дрома не должно блокировать кнопки Авито.
            saving={patch.isPending && patch.variables?.id === source.id}
            runningBusy={run.isPending && run.variables === source.id}
            probing={probe.isPending && probe.variables === source.id}
            probingAvailable={source.available}
            onProbe={() => probe.mutate(source.id)}
            onPatch={(body) => patch.mutate({ id: source.id, patch: body })}
            probeResult={probe.isSuccess && probe.variables === source.id ? probe.data : null}
            journalOpen={journal[source.id] === true}
            onToggleJournal={() => togglePanel(setJournal, source.id)}
          />
        ))}
      </div>
    </div>
  );
}

/** `https://www.drom.ru/catalog/` → `drom.ru/catalog` — коротко и без схемы. */
function hostPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host.replace(/^www\./, '')}${parsed.pathname.replace(/\/$/, '')}`;
  } catch {
    return url;
  }
}

/**
 * Пул прокси: через какие адреса идут запросы к площадкам и живые ли они.
 *
 * Раньше здесь было «доступно 0 из 2», хотя рядом же стояло «туннель встаёт у 2»:
 * счётчик считал отказы площадки за смерть выхода, а обновить цифры было нечем —
 * только ждать фонового цикла или перезапускать сервер. Теперь видно, когда проверяли
 * в последний раз, и есть кнопка «Проверить сейчас».
 */
function ProxyPanel({
  proxy,
  sources,
  onRecheck,
  rechecking,
  error,
}: {
  proxy: {
    total: number;
    healthy: number;
    checkedAt?: number;
    proxies: { url: string; ok: boolean; note?: string; tunnel?: boolean; site?: boolean; checkedAt?: number }[];
  };
  sources: string[];
  onRecheck: () => void;
  rechecking: boolean;
  error: string | null;
}) {
  const alive = proxy.proxies.filter((p) => p.tunnel || p.site || p.ok).length;
  const refused = proxy.proxies.filter((p) => (p.tunnel || p.ok) && !p.site && p.note);
  const dead = proxy.proxies.filter((p) => !p.tunnel && !p.ok);
  const checked = proxy.checkedAt ? formatDateTime(new Date(proxy.checkedAt).toISOString()) : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Radio className="h-4 w-4 text-indigo-600" />
          Пул прокси
        </div>
        <div className="flex items-center gap-3">
          {checked && <span className="text-xs text-slate-500">проверено {checked}</span>}
          <button type="button" className="btn-secondary" onClick={onRecheck} disabled={rechecking}>
            <RefreshCw className={rechecking ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            Проверить сейчас
          </button>
        </div>
      </div>

      <p className="mt-1 text-slate-600">
        Запросы к площадкам идут через пул: живых выходов{' '}
        <strong className={alive > 0 ? 'text-emerald-700' : 'text-rose-600'}>
          {alive} из {proxy.total}
        </strong>
        {sources.length > 0 && <> · через пул ходят: {sources.map((id) => SOURCE_TITLE[id] ?? id).join(', ')}</>}
        {alive === 0 && ' — все адреса не отвечают, запросы идут напрямую.'}
      </p>

      {/* Каждый адрес своей строкой: видно, что именно проверяли и с каким итогом,
          а не общую фразу «не отвечают 127.0.0.1:37186 (Авито отвечает по туннелю)». */}
      <ul className="mt-2 space-y-1 text-xs">
        {proxy.proxies.map((item) => {
          const ok = item.tunnel || item.site || item.ok;
          return (
            <li key={item.url} className="flex flex-wrap items-baseline gap-x-2 rounded-lg bg-slate-50 px-2 py-1.5">
              <span className="font-mono text-[11px] text-slate-700">{item.url.replace(/^https?:\/\//, '')}</span>
              <span className={ok ? 'text-emerald-700' : 'text-rose-600'}>
                {ok ? (item.site ? 'работает' : 'туннель есть') : 'не отвечает'}
              </span>
              {item.note && <span className="text-slate-500">{item.note}</span>}
            </li>
          );
        })}
      </ul>

      {refused.length > 0 && (
        <p className="mt-2 text-xs text-amber-700">
          Площадка отказала {refused.length} из {proxy.total} (капча или «проблема с IP») — такие выходы
          пробуются снова при каждом запросе.
        </p>
      )}
      {dead.length > 0 && (
        <p className="mt-1 text-xs text-slate-500">
          Не отвечают: {dead.map((p) => p.url.replace(/^https?:\/\//, '')).join(', ')}.
        </p>
      )}
      {error && <p className="mt-2 text-rose-600">Не удалось проверить: {error}</p>}
    </div>
  );
}

/**
 * Справочники площадок: марки и города, снятые со страниц самих площадок. Именно по этим
 * спискам идёт обход объявлений — кнопка снимает их заново.
 */
function CatalogPanel({ items, problems }: { items: CatalogState[]; problems: CatalogNote[] }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = useMutation({
    mutationFn: (source: string) => api.refreshCatalog(source as 'drom' | 'avito' | 'autoru', 'all'),
    onMutate: (source) => setBusy(source),
    onSettled: () => setBusy(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['catalogs'] }),
  });

  if (items.length === 0) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm shadow-sm">
      <div className="flex items-center gap-2 font-semibold text-slate-900">
        <Database className="h-4 w-4 text-indigo-600" />
        Справочники площадок
      </div>
      <p className="mt-1 text-slate-600">
        Перед сбором марки и города снимаются со страниц самой площадки, и объявления запрашиваются уже по этим
        спискам. Встроенный список используется, только пока справочник не собран.
      </p>
      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <li key={item.source} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
            <div>
              <span className="font-medium text-slate-800">{SOURCE_TITLE[item.source] ?? item.source}</span>{' '}
              <span className={item.makes > 0 ? 'text-slate-600' : 'text-amber-700'}>
                марок: {item.makes || 'нет — используется встроенный список'}
                {item.regions > 0 ? `, городов: ${item.regions}` : ''}
                {/* Сбор идёт не только по справочнику: пока он пуст, города берутся из
                    встроенного списка — важно видеть, сколько их на самом деле. */}
                {item.citiesInUse != null && item.citiesInUse !== item.regions
                  ? ` (в обходе ${item.citiesInUse})`
                  : ''}
              </span>
              <div className="text-xs text-slate-500">
                {item.makesFetchedAt ? `обновлено ${formatDateTime(new Date(item.makesFetchedAt).toISOString())}` : 'ещё не собирался'}
                {item.sampleMakes.length > 0 && ` · например: ${item.sampleMakes.slice(0, 6).join(', ')}…`}
              </div>
              <div className="text-xs text-slate-400">
                {/* Откуда именно снят список: по адресу видно, страница это каталога или выдачи. */}
                марки: {item.makesUrl ? hostPath(item.makesUrl) : '—'}
                {' · '}города: {item.regionsUrl ? hostPath(item.regionsUrl) : '—'}
              </div>
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={refresh.isPending && busy === item.source}
              onClick={() => refresh.mutate(item.source)}
            >
              <RefreshCw className={refresh.isPending && busy === item.source ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
              Обновить справочник
            </button>
          </li>
        ))}
      </ul>
      {problems.length > 0 && (
        <div className="mt-2 space-y-1 text-xs">
          {/* Пояснение («ещё не собраны») — обычный серый текст: это не поломка.
              Оранжевым остаётся только то, что действительно требует действия. */}
          {problems.map((problem, index) => (
            <p
              key={`${problem.source}-${index}`}
              className={problem.level === 'warn' ? 'text-amber-700' : 'text-slate-500'}
            >
              {`${SOURCE_TITLE[problem.source] ?? problem.source}: ${problem.text}`}
            </p>
          ))}
        </div>
      )}
      {refresh.isError && <p className="mt-2 text-rose-600">{(refresh.error as Error).message}</p>}
      {refresh.isSuccess && !refresh.data.ok && (
        <p className="mt-2 text-amber-700">
          Часть справочников не обновилась:{' '}
          {refresh.data.items.filter((r) => !r.ok).map((r) => `${r.source}/${r.kind}`).join(', ')}
        </p>
      )}
    </div>
  );
}

/**
 * Бесплатные российские выходы: список файлов подписок. Все файлы загружаются сразу,
 * проверка — кнопкой у каждого файла: счётчики «найдено / на проверке / проверено / рабочих»
 * растут по ходу проверки, а не появляются одним числом в конце.
 */
function VpnPanel({ state }: { state: VpnState }) {
  const queryClient = useQueryClient();
  /**
   * Проверка одного файла идёт в фоне (сервер отвечает сразу). Пока она идёт, состояние
   * подтягиваем по таймеру — иначе «проверено / рабочих» у файла стояли бы на месте,
   * и было не видно, что кнопка сработала. Остальные файлы это не трогает: сервер
   * обновляет счётчики только у проверяемого файла.
   */
  const oneFile = useMutation({
    mutationFn: (url: string) => api.refreshVpnFile(url),
    // Сразу после ответа «запущено» перечитываем состояние: у файла должна появиться
    // отметка «проверяется», не дожидаясь таймера.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sources'] }),
  });
  const activeFile = oneFile.isPending ? oneFile.variables : null;
  // Тот же запрос, что у страницы выше (['sources']): таймер обновляет именно его,
  // поэтому и карточка источников, и счётчики файлов видят один и тот же прогресс.
  // Условие — «состояние говорит, что что-то проверяется» (своя кнопка, другой файл,
  // общий цикл) или нажатая кнопка ещё ждёт ответа сервера.
  useQuery({
    queryKey: ['sources'],
    queryFn: ({ signal }) => api.sources(signal),
    enabled: oneFile.isPending || state.running || state.subscriptionsInfo.some((info) => info.checking),
    refetchInterval: 3000,
    staleTime: 0,
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshVpn(),
    onSuccess: (data) => {
      queryClient.setQueryData(['sources'], (old: { vpn?: VpnState } | undefined) =>
        old ? { ...old, vpn: data } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Shield className="h-4 w-4 text-emerald-600" />
          Бесплатные российские выходы
        </div>
        {/* Крутится только своя проверка (все файлы) или общий цикл сервера.
            Проверка одного файла — это не «Проверить все»: она не должна
            выглядеть как обновление всей карточки. */}
        <button className="btn-secondary" onClick={() => refresh.mutate()} disabled={refresh.isPending || state.running}>
          <RefreshCw
            className={refresh.isPending || (state.running && !activeFile) ? 'h-4 w-4 animate-spin' : 'h-4 w-4'}
          />
          Проверить все
        </button>
      </div>

      {state.subscriptionsInfo.length === 0 ? (
        <p className="mt-2 text-slate-500">
          {state.enabled ? 'Загружаю список файлов подписок…' : 'Подписки не заданы (VPN_SUBSCRIPTIONS).'}
        </p>
      ) : (
        <ul className="mt-2 space-y-1">
          {state.subscriptionsInfo.map((info) => {
            const name = info.url.split('/').pop() ?? info.url;
            const mine = state.checks.filter((c) => c.ok && c.file === info.url);
            const busy = oneFile.isPending && oneFile.variables === info.url;
            const checking = info.checking || busy;
            return (
              <li key={info.url} className="rounded-lg bg-slate-50 px-2 py-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <details className="min-w-0 flex-1">
                    <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3">
                      <span className="font-medium text-slate-700">{name}</span>
                      {info.ok ? (
                        <span className="text-slate-500">
                          найдено: <strong className="text-slate-700">{info.parsed}</strong>
                          {info.duplicates ? (
                            <span className="text-slate-400" title="Эти серверы уже есть в других файлах — они не потеряны">
                              {' '}(+{info.duplicates} уже есть в других файлах)
                            </span>
                          ) : null}
                          {checking ? (
                            <>
                              {' '}· на проверке: <strong className="text-indigo-700">{info.checked}</strong> · проверено:{' '}
                              <strong className="text-slate-700">{info.done}</strong> · рабочих:{' '}
                              <strong className="text-emerald-700">{info.working}</strong>
                            </>
                          ) : (
                            <>
                              {' '}· рабочих: <strong className={info.working > 0 ? 'text-emerald-700' : 'text-rose-600'}>{info.working}</strong>
                              {info.checkedAt && (
                                <span className="text-slate-400"> · проверен {relativeTime(new Date(info.checkedAt).toISOString())}</span>
                              )}
                            </>
                          )}
                        </span>
                      ) : (
                        <span className="text-rose-600">не скачался: {info.error}</span>
                      )}
                    </summary>
                    {info.ok && (
                      <ul className="mt-1.5 space-y-0.5 border-t border-slate-200 pt-1.5 text-slate-600">
                        {mine.length === 0 ? (
                          <li className="text-slate-400">из этого файла рабочих выходов пока нет</li>
                        ) : (
                          mine.map((c) => (
                            <li key={c.port} className="flex flex-wrap gap-x-2">
                              <span className="font-mono text-[11px] text-slate-700">127.0.0.1:{c.port}</span>
                              <span className="text-slate-500">{prettyExitName(c.name)}</span>
                              <span className={c.note.startsWith('туннель есть, браузером') ? 'text-amber-600' : 'text-emerald-700'}>
                                {c.note}
                              </span>
                            </li>
                          ))
                        )}
                      </ul>
                    )}
                  </details>
                  <button
                    type="button"
                    className="btn-ghost shrink-0"
                    title={`Проверить этот файл: ${name}`}
                    // Проверка другого файла или общий цикл по чужим файлам не должны
                    // гасить эту кнопку: нажатие относится только к своему файлу.
                    disabled={checking || (state.running && !activeFile)}
                    onClick={() => oneFile.mutate(info.url)}
                  >
                    <RefreshCw className={checking ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Ошибка именно этой кнопки — у своего файла, а не «что-то не так со всей карточкой». */}
      {oneFile.isError && (
        <p className="mt-1 text-rose-600">
          Не удалось проверить файл {(oneFile.variables ?? '').split('/').pop() ?? ''}:{' '}
          {(oneFile.error as Error).message}
        </p>
      )}
      {state.lastError && <p className="mt-1 text-rose-600">Ошибка: {state.lastError}</p>}
      <p className="mt-1 text-xs text-slate-500">
        Последняя проверка: {state.lastRunAt ? formatDateTime(new Date(state.lastRunAt).toISOString()) : 'ещё не было'}
        {state.lastRunMs ? ` (${Math.round(state.lastRunMs / 1000)} с)` : ''}
        {state.nextRunAt ? ` · следующая автоматически ${formatDateTime(new Date(state.nextRunAt).toISOString())}` : ''}
      </p>
    </div>
  );
}

function prettyExitName(name: string): string {
  const match = /^(\S+)\s+(\S+)$/.exec(name.trim());
  return match ? `${match[2]} (sni ${match[1]})` : name;
}

function SourceCard({
  source,
  expanded,
  onToggle,
  onRun,
  onProbe,
  onPatch,
  probeResult,
  journalOpen,
  onToggleJournal,
  onStop,
  stopping,
  saving,
  runningBusy,
  probing,
  probingAvailable,
}: {
  source: SourceStatus;
  expanded: boolean;
  onToggle: () => void;
  onRun: () => void;
  onProbe: () => void;
  onPatch: (patch: Record<string, unknown>) => void;
  probeResult: ProbeResult | null;
  journalOpen: boolean;
  onToggleJournal: () => void;
  onStop: () => void;
  stopping: boolean;
  /** Сохраняются настройки именно этой карточки. */
  saving: boolean;
  /** Запуск/остановка сбора именно этой карточки. */
  runningBusy: boolean;
  /** Проверка доступности именно этой карточки. */
  probing: boolean;
  probingAvailable: boolean;
}) {
  const statusKey = source.running ? 'running' : source.lastStatus ?? 'idle';
  const status = STATUS_LABEL[statusKey] ?? STATUS_LABEL.idle;
  const stats = source.lastStats;
  const brands = strList(source.config, 'brands');
  const cities = strList(source.config, 'cities');
  const hasModels = typeof source.config.modelsPerRun === 'number';
  const pacing = source.config.pacing as { spacingMs?: number; cooldownMs?: number } | undefined;

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-slate-900">{source.name}</h2>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${status.cls}`}>{status.label}</span>
            {!source.enabled && (
              <span
                className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600"
                title="В расписании не участвует; кнопка «Запустить» собирает объявления вручную"
              >
                отключён в расписании
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Активных объявлений: <strong className="font-medium text-slate-700">{source.activeListings}</strong> из{' '}
            {source.totalListings}
            {source.lastRunAt && <> · последний запуск {relativeTime(source.lastRunAt)}</>}
          </p>
          {source.siteUrl && (
            <a
              href={source.siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
            >
              {source.siteUrl}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {source.running ? (
            <button
              type="button"
              onClick={onStop}
              disabled={stopping || !source.available}
              title={!source.available ? source.unavailableReason ?? 'Источник недоступен' : 'Остановить сбор этой площадки'}
              className="btn-secondary text-rose-700"
            >
              <Square className="h-4 w-4" />
              {stopping ? 'Останавливаю…' : 'Отменить сбор'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onRun}
              disabled={runningBusy || probing || !source.available}
              title={
                !source.available
                  ? source.unavailableReason ?? 'Источник недоступен'
                  : source.enabled
                    ? 'Запустить сбор этой площадки'
                    : 'Источник выключен (в расписании не участвует) — запуск по кнопке всё равно соберёт объявления'
              }
              className="btn-primary"
            >
              <Play className="h-4 w-4" />
              {runningBusy ? 'Запускаю…' : 'Запустить'}
            </button>
          )}
          <button
            type="button"
            onClick={onProbe}
            disabled={probing || runningBusy || !probingAvailable}
            title={!probingAvailable ? source.unavailableReason ?? 'Источник недоступен' : 'Проверить доступ к площадке'}
            className="btn-secondary"
          >
            <Radio className={probing ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'} />
            {probing ? 'Проверяю…' : 'Проверить доступ'}
          </button>
          <button
            type="button"
            onClick={onToggleJournal}
            className={journalOpen ? 'btn-primary' : 'btn-secondary'}
            title="Подробный журнал: что запрошено, что ответила площадка"
          >
            <Terminal className="h-4 w-4" />
            Журнал
          </button>
          <button type="button" onClick={onToggle} className="btn-ghost" aria-label="Настройки">
            <Settings2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/*
        Статические объяснялки (note/hint) убраны: они дублировали друг друга и устаревали.
        Вместо них — итог последнего действия и журнал: что запросили, что ответила площадка.
      */}
      {source.unavailableReason && (
        <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Источник сейчас недоступен: {source.unavailableReason}
        </p>
      )}

      {source.lastError && (
        <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">Ошибка: {source.lastError}</p>
      )}

      {source.consecutiveFailures > 0 && (
        <p className="mt-2 text-xs text-amber-700">
          Неудачных запусков подряд: {source.consecutiveFailures}. Следующая попытка будет отложена.
        </p>
      )}

      {probeResult && (
        <p
          className={`mt-3 rounded-xl px-3 py-2 text-sm ${
            probeResult.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
          }`}
        >
          {/* «Доступ ограничен» — это про антибот площадки. Сбой связи (сайт не отвечает,
              прокси не поднялся) — другая причина, и путать их нельзя. */}
          {probeResult.ok
            ? 'Доступ есть'
            : probeResult.status === 'blocked'
              ? 'Доступ ограничен площадкой'
              : probeResult.status === 'disallowed'
                ? 'Запрещено robots.txt'
                : probeResult.status === 'empty'
                  ? 'Страница открылась, но объявлений нет'
                  : 'Проверка не прошла'}: {probeResult.message}
          {probeResult.itemsFound != null && ` · найдено объявлений: ${probeResult.itemsFound}`}
          {probeResult.httpStatus != null && ` · HTTP ${probeResult.httpStatus}`}
        </p>
      )}

      {stats && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
          <span>Получено: {stats.fetched ?? 0}</span>
          <span>Новых: {stats.created ?? 0}</span>
          <span>Обновлено: {stats.updated ?? 0}</span>
          <span>Изменений цены: {stats.priceChanges ?? 0}</span>
          <span>Деталей: {stats.detailsFetched ?? 0}</span>
          <span>Страниц: {stats.pages ?? 0}</span>
          <span>Длительность: {((stats.durationMs ?? 0) / 1000).toFixed(1)} с</span>
        </div>
      )}

      {pacing && typeof pacing.spacingMs === 'number' && (
        <p className="mt-2 text-xs text-slate-500">
          Текущий темп запросов: интервал {Math.round(pacing.spacingMs / 1000)} с
          {typeof pacing.cooldownMs === 'number' && pacing.cooldownMs > 0
            ? `, пауза после 429 — ${Math.round(pacing.cooldownMs / 60_000)} мин`
            : ''}
          .
        </p>
      )}

      {journalOpen && <SourceJournal sourceId={source.id} running={source.running} />}

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
          {saving && (
            <p className="text-xs text-indigo-600">Сохраняю настройки этой площадки…</p>
          )}
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={source.enabled}
              onChange={(e) => onPatch({ enabled: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Источник включён
          </label>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <NumberSetting label="Интервал, мин" value={source.intervalMinutes} min={1} onCommit={(v) => onPatch({ intervalMinutes: v })} />
            <NumberSetting label="Страниц за запуск" value={num(source.config, 'pages', 1)} min={1} max={10} onCommit={(v) => onPatch({ pages: v })} />
            <NumberSetting label="Объявлений за запуск (0 — все)" value={num(source.config, 'maxItemsPerRun', 100)} min={0} max={1000} onCommit={(v) => onPatch({ maxItemsPerRun: v })} />
            <NumberSetting label="Деталей за запуск" value={num(source.config, 'maxDetailsPerRun', 0)} min={0} max={2000} onCommit={(v) => onPatch({ maxDetailsPerRun: v })} />
            <NumberSetting label="Марок за запуск (0 — все)" value={num(source.config, 'maxBrandsPerRun', 0)} min={0} max={500} onCommit={(v) => onPatch({ maxBrandsPerRun: v })} />
            <NumberSetting label="Пауза между запросами, мс" value={num(source.config, 'requestDelayMs', 2500)} min={500} max={300000} step={1000} onCommit={(v) => onPatch({ requestDelayMs: v })} />
            {hasModels && (
              <>
                <NumberSetting label="Моделей за запуск" value={num(source.config, 'modelsPerRun', 0)} min={0} max={500} onCommit={(v) => onPatch({ modelsPerRun: v })} />
                <NumberSetting label="Страниц модели" value={num(source.config, 'modelPages', 1)} min={1} max={10} onCommit={(v) => onPatch({ modelPages: v })} />
              </>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={bool(source.config, 'fetchDetails', false)}
              onChange={(e) => onPatch({ fetchDetails: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Загружать страницы объявлений (описание, характеристики, отчёт)
          </label>

          {brands.length > 0 && (
            <div>
              <span className="label">Марки ({brands.length})</span>
              <p className="text-sm text-slate-600">{brands.join(', ')}</p>
            </div>
          )}

          {cities.length > 0 && (
            <div>
              <span className="label">Города ({cities.length})</span>
              <p className="text-sm text-slate-600">{cities.join(', ')}</p>
            </div>
          )}

          {source.lastRunAt && <p className="text-xs text-slate-400">Последний запуск: {formatDateTime(source.lastRunAt)}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * Журнал источника: каждая строка — что именно происходило (адрес, ответ площадки, отказ прокси).
 * Обновляется сам: строки приходят по SSE при сборе и проверке доступности, плюс опрос раз в 5 с,
 * пока идёт запуск. Кнопка «копировать» отдаёт всё в буфер — удобно приложить к вопросу.
 */
function SourceJournal({ sourceId, running }: { sourceId: string; running: boolean }) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [copied, setCopied] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [follow, setFollow] = useState(true);

  const logs = useQuery({
    queryKey: ['source-logs', sourceId],
    queryFn: () => api.sourceLogs(sourceId),
    refetchInterval: running ? 3000 : 10_000,
  });

  useEffect(() => {
    if (logs.data?.entries) setEntries(logs.data.entries);
  }, [logs.data]);

  // Новые строки приходят сразу по SSE — не ждём опроса.
  useEffect(() => {
    const source = new EventSource('/api/events');
    const onLog = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data) as LogEntry & { source: string };
        if (data.source !== sourceId) return;
        setEntries((prev) => [...prev.slice(-999), { at: data.at, level: data.level, message: data.message }]);
      } catch {
        // строка не по нашему формату — пропускаем
      }
    };
    source.addEventListener('source:log', onLog);
    return () => source.close();
  }, [sourceId]);

  useEffect(() => {
    if (follow) bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [entries, follow]);

  const copy = () => {
    const text = entries.map((e) => `[${e.at.slice(11, 19)}] ${e.message}`).join('\n');
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  const color = (level: LogEntry['level']) =>
    level === 'error'
      ? 'text-rose-600'
      : level === 'warn'
        ? 'text-amber-700'
        : level === 'ok'
          ? 'text-emerald-700'
          : 'text-slate-600';

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-900/[0.03]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Terminal className="h-3.5 w-3.5" />
          Журнал: что происходило ({entries.length} строк)
        </span>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-slate-500">
            <input
              type="checkbox"
              checked={follow}
              onChange={(e) => setFollow(e.target.checked)}
              className="h-3 w-3 rounded border-slate-300 text-indigo-600"
            />
            прокручивать
          </label>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={copy} disabled={entries.length === 0}>
            <Copy className="h-3.5 w-3.5" />
            {copied ? 'скопировано' : 'копировать'}
          </button>
        </div>
      </div>
      <div className="max-h-72 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
        {entries.length === 0 && (
          <p className="py-2 text-slate-500">
            Пока пусто. Нажмите «Проверить доступ» или «Запустить» — здесь появятся адреса, ответы площадки и отказы
            прокси.
          </p>
        )}
        {entries.map((entry, index) => (
          <div key={`${entry.at}-${index}`} className="flex gap-2">
            <span className="shrink-0 text-slate-400">{entry.at.slice(11, 19)}</span>
            <span className={`break-words ${color(entry.level)}`}>{entry.message}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
