import type { D1Database } from '@cloudflare/workers-types';

/**
 * Sentencias DDL en una sola línea cada una.
 * Cloudflare D1 `exec()` divide por salto de línea; usar `batch(prepare(...))`
 * además evita errores de `incomplete input: SQLITE_ERROR` y garantiza portabilidad.
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, mode TEXT NOT NULL, phase TEXT NOT NULL, run_token TEXT NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, max_movie_pages INTEGER NOT NULL DEFAULT 0, max_series_pages INTEGER NOT NULL DEFAULT 0, movie_page INTEGER NOT NULL DEFAULT 2, series_page INTEGER NOT NULL DEFAULT 2, discovered_movie INTEGER NOT NULL DEFAULT 0, discovered_series INTEGER NOT NULL DEFAULT 0, title_cursor TEXT NOT NULL DEFAULT '', processed_titles INTEGER NOT NULL DEFAULT 0, processed_episodes INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0, page_limit INTEGER NOT NULL DEFAULT 0, incremental INTEGER NOT NULL DEFAULT 0, discover_done_pages INTEGER NOT NULL DEFAULT 0, total_episodes INTEGER NOT NULL DEFAULT 0, assemble_claimed_at INTEGER NOT NULL DEFAULT 0, meta TEXT);",
  'CREATE TABLE IF NOT EXISTS discovered (key TEXT PRIMARY KEY, type TEXT NOT NULL, slug TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, year INTEGER, poster TEXT, rating REAL, rating_raw TEXT, status INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER NOT NULL DEFAULT 0);',
  "CREATE TABLE IF NOT EXISTS titles (key TEXT PRIMARY KEY, type TEXT NOT NULL, slug TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, title_norm TEXT NOT NULL, year INTEGER, rating REAL, poster TEXT, has_synopsis INTEGER NOT NULL DEFAULT 0, server_count INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);",
  'CREATE TABLE IF NOT EXISTS episodes (id INTEGER PRIMARY KEY AUTOINCREMENT, title_key TEXT NOT NULL, season INTEGER NOT NULL, number INTEGER NOT NULL, fetched INTEGER NOT NULL DEFAULT 0, server_count INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, UNIQUE(title_key, season, number));',
  'CREATE INDEX IF NOT EXISTS idx_discovered_status ON discovered(status, key);',
  'CREATE INDEX IF NOT EXISTS idx_titles_type ON titles(type);',
  'CREATE INDEX IF NOT EXISTS idx_titles_norm ON titles(title_norm);',
  'CREATE INDEX IF NOT EXISTS idx_episodes_pending ON episodes(fetched, id);',
];

/** Versión plana de una sentencia por línea para compatibilidad con herramientas CLI / D1 exec(). */
export const SCHEMA_SQL = SCHEMA_STATEMENTS.join('\n');

/** Migraciones aditivas idempotentes para bases D1 creadas con versiones anteriores. */
const MIGRATION_STATEMENTS: readonly string[] = [
  'ALTER TABLE jobs ADD COLUMN page_limit INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE jobs ADD COLUMN incremental INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE jobs ADD COLUMN discover_done_pages INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE jobs ADD COLUMN total_episodes INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE jobs ADD COLUMN assemble_claimed_at INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE discovered ADD COLUMN status INTEGER NOT NULL DEFAULT 0;',
  'ALTER TABLE discovered ADD COLUMN claimed_at INTEGER NOT NULL DEFAULT 0;',
  "ALTER TABLE titles ADD COLUMN url TEXT NOT NULL DEFAULT '';",
  'ALTER TABLE episodes ADD COLUMN claimed_at INTEGER NOT NULL DEFAULT 0;',
];

function isDuplicateColumnError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /duplicate column/i.test(msg);
}

const initializedDbs = new WeakSet<object>();

export async function ensureSchema(db: D1Database): Promise<void> {
  if (typeof db === 'object' && db !== null && initializedDbs.has(db)) {
    return;
  }
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  for (const sql of MIGRATION_STATEMENTS) {
    try {
      await db.prepare(sql).run();
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
  }
  if (typeof db === 'object' && db !== null) {
    initializedDbs.add(db);
  }
}
