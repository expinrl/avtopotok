import { afterAll, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import type { ParsedListing } from '../server/parsers/types';

/**
 * База объявлений: то, что видно в ленте после каждого сбора.
 *
 * Здесь собраны ошибки, которые находились только «глазами»: объявление, вернувшееся
 * в выдачу после снятия, давало ложное изменение цены; импортированное объявление
 * оставалось с источником от прошлой записи. Такие вещи ломают ленту незаметно.
 */
const DB_FILE = vi.hoisted(() => {
  const file = `./tmp/test-repo-${process.pid}.db`;
  process.env.DB_PATH = file;
  return file;
});

afterAll(async () => {
  const { closeDb } = await import('../server/db');
  closeDb();
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_FILE}${suffix}`, { force: true });
});

function listing(patch: Partial<ParsedListing> = {}): ParsedListing {
  return {
    source: 'drom',
    sourceId: '123',
    url: 'https://auto.drom.ru/123.html',
    title: 'Toyota Camry, 2020',
    brand: 'Toyota',
    model: 'Camry',
    year: 2020,
    price: 2_000_000,
    ...patch,
  } as ParsedListing;
}

async function repo() {
  return import('../server/db/repo');
}

/** Помечает объявление снятым напрямую: `markStaleAsRemoved` смотрит на время с точностью до мс. */
async function markRemoved(id: string): Promise<void> {
  const { getDb } = await import('../server/db');
  getDb().prepare("UPDATE listings SET status = 'removed' WHERE id = ?").run(id);
}

describe('upsertListings', () => {
  it('вернувшееся в продажу объявление не считается изменением цены', async () => {
    const { upsertListings, getListingRow, getPriceHistory } = await repo();
    upsertListings([listing({ sourceId: 'back', price: 2_000_000 })]);
    // Объявление пропало из выдачи и было помечено снятым.
    await markRemoved('drom:back');
    expect(getListingRow('drom:back')?.status).toBe('removed');
    // Вернулось по той же цене: это не «подешевело/подорожало».
    const result = upsertListings([listing({ sourceId: 'back', price: 2_000_000 })]);
    expect(result.priceChanges).toBe(0);
    expect(getListingRow('drom:back')?.status).toBe('active');
    // Вернулось уже с другой ценой — вот это изменение, и оно попадает в историю.
    await markRemoved('drom:back');
    const changed = upsertListings([listing({ sourceId: 'back', price: 1_900_000 })]);
    expect(changed.priceChanges).toBe(1);
    expect(getPriceHistory('drom:back').at(-1)?.price).toBe(1_900_000);
  });

  it('повторная запись обновляет источник и ссылку, а не оставляет старые', async () => {
    const { upsertListings, getListingRow } = await repo();
    upsertListings([listing({ source: 'avito', sourceId: 'imp', url: 'https://www.avito.ru/imp', price: 500_000 })]);
    expect(getListingRow('avito:imp')?.source).toBe('avito');
    // Импорт с тем же id: источник и адрес должны стать новыми, иначе карточка ведёт
    // на старую площадку и показывает чужой бейдж.
    upsertListings([listing({ source: 'import', sourceId: 'imp', url: 'https://import.local/imp', price: 500_000 })]);
    const row = getListingRow('import:imp');
    expect(row?.source).toBe('import');
    expect(row?.url).toBe('https://import.local/imp');
  });
});
