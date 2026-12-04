// Журнал, который видно в интерфейсе: строки с уровнем и временем, кольцевой буфер на источник.
// Пишется и в консоль сервера, и отдаётся через GET /api/sources/:id/logs, поэтому по нажатию
// кнопки в интерфейсе видно, что именно происходило: адреса, ответы площадки, отказы прокси.
import { emit } from '../services/events';

export type LogLevel = 'info' | 'warn' | 'error' | 'ok';

export interface LogEntry {
  /** Время в ISO: интерфейс показывает часы и минуты. */
  at: string;
  level: LogLevel;
  message: string;
}

/** Сколько строк держим на источник. 200 было мало: один обход с прокси пишет десятки строк. */
export const MAX_LOGS = 1000;

const logs = new Map<string, LogEntry[]>();

function levelOf(message: string): LogLevel {
  if (/^Ошибка|^Заблокировано|Ошибка при загрузке|Сетевая ошибка/i.test(message)) return 'error';
  if (/^Пропуск|не удалось|не сработал|не ответил|429|таймаут|превышено/i.test(message)) return 'warn';
  if (/^(Готово|Успешно|Получено|Сохранено)/i.test(message)) return 'ok';
  return 'info';
}

/** Добавляет строку в журнал источника и рассылает её в открытые окна (SSE). */
export function pushLog(source: string, message: string, level?: LogLevel): void {
  const entry: LogEntry = {
    at: new Date().toISOString(),
    level: level ?? levelOf(message),
    message,
  };
  const list = logs.get(source) ?? [];
  list.push(entry);
  if (list.length > MAX_LOGS) list.splice(0, list.length - MAX_LOGS);
  logs.set(source, list);
  console.log(`[${source}] ${message}`);
  emit('source:log', { source, ...entry });
}

export function getSourceLogs(source: string): LogEntry[] {
  return logs.get(source) ?? [];
}

export function clearSourceLogs(source: string): void {
  logs.delete(source);
}

/** Совместимость со старым кодом: строка «[чч:мм:сс] текст». */
export function formatLogEntry(entry: LogEntry): string {
  return `[${entry.at.slice(11, 19)}] ${entry.message}`;
}
