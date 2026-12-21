/**
 * In-memory implementations of Cloudflare D1Database, KVNamespace, and ExecutionContext
 * so the Worker API and batch engine run natively on Node.js without wrangler/workerd.
 */

import type { D1Database, D1PreparedStatement, ExecutionContext, KVNamespace } from '@cloudflare/workers-types';

interface JobRecord {
  id: string;
  mode: string;
  phase: string;
  run_token: string;
  started_at: string;
  updated_at: string;
  max_movie_pages: number;
  max_series_pages: number;
  movie_page: number;
  series_page: number;
  discovered_movie: number;
  discovered_series: number;
  title_cursor: string;
  processed_titles: number;
  processed_episodes: number;
  errors: number;
  finished: number;
  page_limit: number;
  meta: string | null;
  [key: string]: unknown;
}

interface DiscoveredRecord {
  key: string;
  type: string;
  slug: string;
  url: string;
  title: string;
  year: number | null;
  poster: string | null;
  rating: number | null;
  rating_raw: string | null;
}

interface TitleRecord {
  key: string;
  type: string;
  slug: string;
  title: string;
  title_norm: string;
  year: number | null;
  rating: number | null;
  poster: string | null;
  has_synopsis: number;
  server_count: number;
  data: string;
  url: string;
}

interface EpisodeRecord {
  id: number;
  title_key: string;
  season: number;
  number: number;
  fetched: number;
  server_count: number;
  data: string;
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface MemoryStorage {
  db: D1Database;
  kv: KVNamespace;
  store: Map<string, string>;
  tables: {
    jobs: Map<string, JobRecord>;
    discovered: Map<string, DiscoveredRecord>;
    titles: Map<string, TitleRecord>;
    episodes: Map<number, EpisodeRecord>;
  };
}

export function createMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const jobs = new Map<string, JobRecord>();
  const discovered = new Map<string, DiscoveredRecord>();
  const titles = new Map<string, TitleRecord>();
  const episodes = new Map<number, EpisodeRecord>();
  const episodeKeys = new Set<string>();
  let nextEpisodeId = 1;

  async function getValue(key: string, options?: unknown): Promise<unknown> {
    const val = store.get(key) ?? null;
    if (val === null) return null;
    const type = typeof options === 'string'
      ? options
      : (options && typeof options === 'object' && 'type' in options ? (options as { type?: string }).type : 'text');
    if (type === 'json') return JSON.parse(val);
    if (type === 'arrayBuffer') return new TextEncoder().encode(val).buffer;
    return val;
  }

  const kv = {
    get: getValue,
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) {
      if (typeof value === 'string') {
        store.set(key, value);
        return;
      }
      if (value instanceof ArrayBuffer) {
        store.set(key, new TextDecoder().decode(value));
        return;
      }
      if (ArrayBuffer.isView(value)) {
        store.set(key, new TextDecoder().decode(value));
        return;
      }
      const chunks: Uint8Array[] = [];
      const reader = value.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (chunk instanceof Uint8Array) chunks.push(chunk);
      }
      const total = chunks.reduce((sum, c) => sum + c.length, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      store.set(key, new TextDecoder().decode(merged));
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(options?: { prefix?: string; limit?: number }) {
      const prefix = options?.prefix ?? '';
      const limit = options?.limit ?? 1000;
      const keys = [...store.keys()]
        .filter((name) => name.startsWith(prefix))
        .sort(compareLex)
        .slice(0, limit)
        .map((name) => ({ name }));
      return { keys, list_complete: true, cacheStatus: null };
    },
    async getWithMetadata(key: string, options?: unknown) {
      const value = await getValue(key, options);
      return { value, metadata: null, cacheStatus: null };
    },
  } as unknown as KVNamespace;

  function makeResult<T>(results: T[]) {
    return {
      results,
      success: true as const,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: results.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  function makeStatement(sql: string, bound: unknown[] = []): D1PreparedStatement {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    const stmt = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },

      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        let row: Record<string, unknown> | null = null;

        if (/^SELECT \* FROM jobs WHERE id = \?/i.test(normalized)) {
          const found = jobs.get(String(bound[0]));
          row = found ? { ...found } : null;
        } else if (/^SELECT data FROM titles WHERE key = \?/i.test(normalized)) {
          const found = titles.get(String(bound[0]));
          row = found ? { data: found.data } : null;
        } else if (/^SELECT id, data, fetched FROM episodes WHERE title_key = \? AND season = \? AND number = \?/i.test(normalized)) {
          const [tk, s, n] = bound;
          const found = [...episodes.values()].find(
            (ep) => ep.title_key === String(tk) && ep.season === Number(s) && ep.number === Number(n),
          );
          row = found ? { id: found.id, data: found.data, fetched: found.fetched } : null;
        } else if (/COUNT\(\*\) AS count, SUM\(server_count\) AS servers FROM episodes/i.test(normalized)) {
          let servers = 0;
          for (const ep of episodes.values()) servers += ep.server_count || 0;
          row = { count: episodes.size, servers };
        }

        if (!row) return null;
        if (colName) return (row[colName] ?? null) as T | null;
        return row as T;
      },

      async all<T = Record<string, unknown>>() {
        if (/^SELECT \* FROM jobs ORDER BY started_at DESC LIMIT \?/i.test(normalized)) {
          const limit = Number(bound[0] ?? 20);
          const results = [...jobs.values()]
            .sort((a, b) => compareLex(b.started_at, a.started_at))
            .slice(0, limit)
            .map((row) => ({ ...row }));
          return makeResult(results as unknown as T[]);
        }

        if (/^SELECT title_key, season, number, data FROM episodes WHERE fetched = 1/i.test(normalized)) {
          const results = [...episodes.values()]
            .filter((ep) => ep.fetched === 1)
            .sort((a, b) => a.id - b.id)
            .map((ep) => ({
              title_key: ep.title_key,
              season: ep.season,
              number: ep.number,
              data: ep.data,
            }));
          return makeResult(results as unknown as T[]);
        }

        if (/^SELECT season, number, data FROM episodes WHERE title_key = \? AND fetched = 1/i.test(normalized)) {
          const tk = String(bound[0] ?? '');
          const results = [...episodes.values()]
            .filter((ep) => ep.title_key === tk && ep.fetched === 1)
            .sort((a, b) => a.season - b.season || a.number - b.number)
            .map((ep) => ({
              season: ep.season,
              number: ep.number,
              data: ep.data,
            }));
          return makeResult(results as unknown as T[]);
        }

        if (/FROM discovered WHERE key > \? ORDER BY key LIMIT \?/i.test(normalized)) {
          const cursor = String(bound[0] ?? '');
          const limit = Number(bound[1] ?? 0);
          const results = [...discovered.values()]
            .filter((row) => compareLex(row.key, cursor) > 0)
            .sort((a, b) => compareLex(a.key, b.key))
            .slice(0, limit)
            .map((row) => ({ ...row }));
          return makeResult(results as unknown as T[]);
        }

        if (/FROM episodes e JOIN titles t ON t\.key = e\.title_key WHERE e\.fetched = 0 ORDER BY e\.id LIMIT \?/i.test(normalized)) {
          const limit = Number(bound[0] ?? 0);
          const results = [...episodes.values()]
            .filter((ep) => ep.fetched === 0)
            .sort((a, b) => a.id - b.id)
            .slice(0, limit)
            .map((ep) => {
              const title = titles.get(ep.title_key);
              const disc = discovered.get(ep.title_key);
              return {
                id: ep.id,
                title_key: ep.title_key,
                season: ep.season,
                number: ep.number,
                data: ep.data,
                url: title?.url || disc?.url || '',
              };
            });
          return makeResult(results as unknown as T[]);
        }

        if (/^SELECT type, slug, data FROM titles ORDER BY type, slug/i.test(normalized)) {
          const results = [...titles.values()]
            .sort((a, b) => compareLex(a.type, b.type) || compareLex(a.slug, b.slug))
            .map((row) => ({ type: row.type, slug: row.slug, data: row.data }));
          return makeResult(results as unknown as T[]);
        }

        if (/FROM titles GROUP BY type/i.test(normalized)) {
          const map = new Map<string, { type: string; count: number; synopsis: number; servers: number; posters: number }>();
          for (const t of titles.values()) {
            const prev = map.get(t.type) ?? { type: t.type, count: 0, synopsis: 0, servers: 0, posters: 0 };
            prev.count++;
            if (t.has_synopsis) prev.synopsis++;
            prev.servers += t.server_count || 0;
            if (t.poster) prev.posters++;
            map.set(t.type, prev);
          }
          return makeResult([...map.values()] as unknown as T[]);
        }

        return makeResult([] as T[]);
      },

      async run() {
        if (/^INSERT INTO jobs/i.test(normalized)) {
          const [id, mode, run_token, started_at, updated_at] = bound;
          jobs.set(String(id), {
            id: String(id),
            mode: String(mode),
            phase: 'discover',
            run_token: String(run_token),
            started_at: String(started_at),
            updated_at: String(updated_at),
            max_movie_pages: 0,
            max_series_pages: 0,
            movie_page: 2,
            series_page: 2,
            discovered_movie: 0,
            discovered_series: 0,
            title_cursor: '',
            processed_titles: 0,
            processed_episodes: 0,
            errors: 0,
            finished: 0,
            page_limit: 0,
            meta: null,
          });
          return makeResult([]);
        }

        if (/^UPDATE jobs SET (.+) WHERE id = \?/i.test(normalized)) {
          const match = /^UPDATE jobs SET (.+) WHERE id = \?/i.exec(normalized);
          const id = String(bound[bound.length - 1]);
          const row = jobs.get(id);
          if (row && match) {
            const cols = match[1]!
              .split(',')
              .map((part) => part.split('=')[0]!.trim());
            cols.forEach((col, idx) => {
              row[col] = bound[idx];
            });
          }
          return makeResult([]);
        }

        if (/^INSERT OR IGNORE INTO discovered/i.test(normalized)) {
          const [key, type, slug, url, title, year, poster, rating, rating_raw] = bound;
          const k = String(key);
          if (!discovered.has(k)) {
            discovered.set(k, {
              key: k,
              type: String(type),
              slug: String(slug),
              url: String(url),
              title: String(title),
              year: year == null ? null : Number(year),
              poster: poster == null ? null : String(poster),
              rating: rating == null ? null : Number(rating),
              rating_raw: rating_raw == null ? null : String(rating_raw),
            });
          }
          return makeResult([]);
        }

        if (/^INSERT OR REPLACE INTO titles/i.test(normalized)) {
          const hasUrlCol = /\(key, type, slug, url,/i.test(normalized);
          let key: unknown;
          let type: unknown;
          let slug: unknown;
          let urlVal: unknown;
          let title: unknown;
          let title_norm: unknown;
          let year: unknown;
          let rating: unknown;
          let poster: unknown;
          let has_synopsis: unknown;
          let server_count: unknown;
          let data: unknown;
          if (hasUrlCol) {
            [
              key, type, slug, urlVal, title, title_norm, year, rating, poster,
              has_synopsis, server_count, data,
            ] = bound;
          } else {
            [
              key, type, slug, title, title_norm, year, rating, poster,
              has_synopsis, server_count, data,
            ] = bound;
          }
          const k = String(key);
          let url = typeof urlVal === 'string' && urlVal ? urlVal : (discovered.get(k)?.url ?? '');
          if (!url && typeof data === 'string') {
            try {
              const parsed = JSON.parse(data) as { url?: string };
              if (typeof parsed.url === 'string') url = parsed.url;
            } catch { /* ignore */ }
          }
          titles.set(k, {
            key: k,
            type: String(type),
            slug: String(slug),
            title: String(title),
            title_norm: String(title_norm),
            year: year == null ? null : Number(year),
            rating: rating == null ? null : Number(rating),
            poster: poster == null ? null : String(poster),
            has_synopsis: Number(has_synopsis ?? 0),
            server_count: Number(server_count ?? 0),
            data: String(data),
            url,
          });
          return makeResult([]);
        }

        if (/^INSERT OR IGNORE INTO episodes/i.test(normalized)) {
          const [title_key, season, number, data] = bound;
          const uniq = `${title_key}:${season}:${number}`;
          if (!episodeKeys.has(uniq)) {
            episodeKeys.add(uniq);
            const id = nextEpisodeId++;
            episodes.set(id, {
              id,
              title_key: String(title_key),
              season: Number(season),
              number: Number(number),
              fetched: 0,
              server_count: 0,
              data: String(data),
            });
          }
          return makeResult([]);
        }

        if (/^UPDATE episodes SET data = \?, fetched = 1, server_count = \? WHERE id = \?/i.test(normalized)) {
          const [data, server_count, id] = bound;
          const ep = episodes.get(Number(id));
          if (ep) {
            ep.data = String(data);
            ep.fetched = 1;
            ep.server_count = Number(server_count ?? 0);
          }
          return makeResult([]);
        }

        if (/^INSERT INTO episodes \(title_key, season, number, fetched, server_count, data\) VALUES \(\?, \?, \?, 1, \?, \?\) ON CONFLICT/i.test(normalized)) {
          const [title_key, season, number, server_count, data] = bound;
          const tk = String(title_key);
          const s = Number(season);
          const n = Number(number);
          const existing = [...episodes.values()].find(
            (ep) => ep.title_key === tk && ep.season === s && ep.number === n,
          );
          if (existing) {
            existing.fetched = 1;
            existing.server_count = Number(server_count ?? 0);
            existing.data = String(data);
          } else {
            const uniq = `${tk}:${s}:${n}`;
            episodeKeys.add(uniq);
            const id = nextEpisodeId++;
            episodes.set(id, {
              id,
              title_key: tk,
              season: s,
              number: n,
              fetched: 1,
              server_count: Number(server_count ?? 0),
              data: String(data),
            });
          }
          return makeResult([]);
        }

        if (/^UPDATE titles SET data = \?, server_count = \? WHERE key = \?/i.test(normalized)) {
          const [data, server_count, key] = bound;
          const found = titles.get(String(key));
          if (found) {
            found.data = String(data);
            found.server_count = Number(server_count ?? 0);
          }
          return makeResult([]);
        }

        if (/^UPDATE titles SET data = \? WHERE key = \?/i.test(normalized)) {
          const [data, key] = bound;
          const found = titles.get(String(key));
          if (found) found.data = String(data);
          return makeResult([]);
        }

        if (/^UPDATE episodes SET fetched = 1 WHERE id = \?/i.test(normalized)) {
          const ep = episodes.get(Number(bound[0]));
          if (ep) ep.fetched = 1;
          return makeResult([]);
        }

        if (/^DELETE FROM discovered$/i.test(normalized)) {
          discovered.clear();
          return makeResult([]);
        }

        if (/^DELETE FROM titles$/i.test(normalized)) {
          titles.clear();
          return makeResult([]);
        }

        if (/^DELETE FROM episodes$/i.test(normalized)) {
          episodes.clear();
          episodeKeys.clear();
          nextEpisodeId = 1;
          return makeResult([]);
        }

        return makeResult([]);
      },

      async raw<T = unknown[]>() {
        const res = await stmt.all();
        return res.results.map((r) => Object.values(r as Record<string, unknown>)) as T[];
      },
    };

    return stmt as unknown as D1PreparedStatement;
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results as unknown as Awaited<ReturnType<D1Database['batch']>>;
    },
    async exec(_sql: string) {
      return { count: 0, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return {
    db,
    kv,
    store,
    tables: { jobs, discovered, titles, episodes },
  };
}

export function createExecutionContext(): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      Promise.resolve(promise).catch((err) => {
        console.error('[waitUntil]', err);
      });
    },
    passThroughOnException() {
      // no-op in Node runtime
    },
  } as unknown as ExecutionContext;
}
