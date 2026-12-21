import type { D1Database } from '@cloudflare/workers-types';

/** Esquema D1. Se crea una sola vez al iniciar un job. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  run_token TEXT NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  max_movie_pages INTEGER NOT NULL DEFAULT 0,
  max_series_pages INTEGER NOT NULL DEFAULT 0,
  movie_page INTEGER NOT NULL DEFAULT 2,
  series_page INTEGER NOT NULL DEFAULT 2,
  discovered_movie INTEGER NOT NULL DEFAULT 0,
  discovered_series INTEGER NOT NULL DEFAULT 0,
  title_cursor TEXT NOT NULL DEFAULT '',
  processed_titles INTEGER NOT NULL DEFAULT 0,
  processed_episodes INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  finished INTEGER NOT NULL DEFAULT 0,
  page_limit INTEGER NOT NULL DEFAULT 0,
  meta TEXT
);

CREATE TABLE IF NOT EXISTS discovered (
  key TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  slug TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  year INTEGER,
  poster TEXT,
  rating REAL,
  rating_raw TEXT
);

CREATE TABLE IF NOT EXISTS titles (
  key TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  slug TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL,
  year INTEGER,
  rating REAL,
  poster TEXT,
  has_synopsis INTEGER NOT NULL DEFAULT 0,
  server_count INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_key TEXT NOT NULL,
  season INTEGER NOT NULL,
  number INTEGER NOT NULL,
  fetched INTEGER NOT NULL DEFAULT 0,
  server_count INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  UNIQUE(title_key, season, number)
);

CREATE INDEX IF NOT EXISTS idx_titles_type ON titles(type);
CREATE INDEX IF NOT EXISTS idx_titles_norm ON titles(title_norm);
CREATE INDEX IF NOT EXISTS idx_episodes_pending ON episodes(fetched, id);
`;

export async function ensureSchema(db: D1Database): Promise<void> {
  await db.exec(SCHEMA_SQL);
}
