import type { Response } from 'express';

const clients = new Set<Response>();

/** Подключает клиента к потоку событий (Server-Sent Events). */
export function addSseClient(res: Response): void {
  clients.add(res);
  res.on('close', () => {
    clients.delete(res);
  });
}

export function emit(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

export function sseClientCount(): number {
  return clients.size;
}

/** keep-alive: раз в 25 секунд отправляем комментарий, чтобы прокси не закрывали соединение. */
setInterval(() => {
  for (const res of clients) {
    try {
      res.write(': ping\n\n');
    } catch {
      clients.delete(res);
    }
  }
}, 25000).unref();
