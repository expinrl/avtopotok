import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config';

let db: Database.Database | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  generation TEXT,
  year INTEGER NOT NULL,
  price INTEGER NOT NULL,
  mileage INTEGER,
  engine_type TEXT,
  engine_volume REAL,
  engine_power INTEGER,
  transmission TEXT,
  drive TEXT,
  body_type TEXT,
  color TEXT,
  region TEXT,
  city TEXT,
  seller_type TEXT,
  seller_name TEXT,
  description TEXT,
  photos TEXT NOT NULL DEFAULT '[]',
  vin TEXT,
  vin_report TEXT,
  owners INTEGER,
  published_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  is_demo INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT,
  detail_fetched_at TEXT,
  fair_price INTEGER,
  price_low INTEGER,
  price_high INTEGER,
  comparables_count INTEGER,
  delta_percent REAL,
  liquidity_score INTEGER,
  traffic_light TEXT,
  valuation_basis TEXT,
  check_json TEXT,
  metrics_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_listings_source ON listings(source, source_id);
CREATE INDEX IF NOT EXISTS idx_listings_feed ON listings(status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_brand_model ON listings(brand, model, year);
CREATE INDEX IF NOT EXISTS idx_listings_region ON listings(region);
CREATE INDEX IF NOT EXISTS idx_listings_fingerprint ON listings(fingerprint);
CREATE INDEX IF NOT EXISTS idx_listings_delta ON listings(delta_percent);
CREATE INDEX IF NOT EXISTS idx_listings_seen ON listings(source, status, last_seen_at);

CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_price_history_listing ON price_history(listing_id, changed_at);

CREATE TABLE IF NOT EXISTS source_state (
  source TEXT PRIMARY KEY,
  config TEXT NOT NULL,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_stats TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS source_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  fetched INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  price_changes INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_source_runs ON source_runs(source, started_at DESC);
-- Справочники площадок: каталог марок и список городов, снятые со страниц площадок.
-- kind: make — марка (models_count — число моделей), region — город.
-- Ключ (source, kind, slug): у марки и города может совпасть слаг (audi), и с ключом
-- (source, slug) они затирали друг друга: город audi вытеснял марку Audi, и план
-- обхода превращался в /audi/kia/ с 404.
CREATE TABLE IF NOT EXISTS make_catalog (
  source TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'make',
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  models_count INTEGER,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, kind, slug)
);
`;

/** Добавляет колонки, которых нет в старых базах. */
function migrate(db: Database.Database): void {
  const columns = new Set((db.prepare('PRAGMA table_info(listings)').all() as { name: string }[]).map((c) => c.name));
  if (!columns.has('valuation_basis')) {
    db.exec('ALTER TABLE listings ADD COLUMN valuation_basis TEXT');
  }
  // Справочники площадок (make_catalog) изначально хранили только марки. Теперь в той же
  // таблице лежат и города: разделяем их колонкой kind. В старых базах колонки нет.
  const catalogColumns = new Set(
    (db.prepare('PRAGMA table_info(make_catalog)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!catalogColumns.has('kind')) {
    db.exec("ALTER TABLE make_catalog ADD COLUMN kind TEXT NOT NULL DEFAULT 'make'");
  }
  // Ключ был (source, slug): марка и город с одним слагом затирали друг друга. В SQLite
  // первичный ключ не поменять — пересобираем таблицу. Данные переносятся как есть.
  const keyColumns = (db.prepare('PRAGMA table_info(make_catalog)').all() as { name: string; pk: number }[])
    .filter((c) => c.pk > 0)
    .map((c) => c.name)
    .sort();
  const wanted = ['kind', 'slug', 'source'];
  if (keyColumns.join(',') !== wanted.join(',')) {
    db.exec(`
      CREATE TABLE make_catalog_new (
        source TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'make',
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        models_count INTEGER,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (source, kind, slug)
      );
      INSERT OR REPLACE INTO make_catalog_new (source, kind, slug, name, models_count, fetched_at)
        SELECT source, kind, slug, name, models_count, fetched_at FROM make_catalog;
      DROP TABLE make_catalog;
      ALTER TABLE make_catalog_new RENAME TO make_catalog;
    `);
  }
}

/**
 * Повреждённый файл базы (обрыв записи, разбор на середине) должен лечиться сам, а не требовать
 * ручной чистки. На пустом файле проверка бесплатна; если база битая — файл удаляется и
 * создаётся заново пустым: справочники и объявления соберутся при следующем запуске.
 */
function openDb(): { db: Database.Database; recreated: boolean } {
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  let damaged = false;
  const connection = new Database(config.dbPath);
  try {
    const check = connection.pragma('quick_check', { simple: true });
    damaged = check !== 'ok';
  } catch {
    damaged = true;
  }
  if (damaged) {
    connection.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${config.dbPath}${suffix}`, { force: true });
  }
  const fresh = damaged ? new Database(config.dbPath) : connection;
  fresh.pragma('journal_mode = WAL');
  fresh.pragma('foreign_keys = ON');
  fresh.pragma('synchronous = NORMAL');
  fresh.exec(SCHEMA);
  migrate(fresh);
  return { db: fresh, recreated: damaged };
}

/**
 * Сообщение о том, что база была пересоздана (для журнала и интерфейса). Один раз: повторять
 * его при каждом запросе незачем.
 */
let damagedNotice: string | null = null;

export function takeDbNotice(): string | null {
  const notice = damagedNotice;
  damagedNotice = null;
  return notice;
}

export function getDb(): Database.Database {
  if (!db) {
    const opened = openDb();
    db = opened.db;
    if (opened.recreated) {
      damagedNotice =
        'Файл базы был повреждён и пересоздан пустым: объявления соберутся заново, справочники тоже';
    }
  }
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
