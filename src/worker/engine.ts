/**
 * Pipeline para Cloudflare Workers (plan gratuito) y Node.js.
 * Cada llamada a advanceJob() ejecuta exactamente una unidad acotada de trabajo
 * (sin self-fetch ni cron), persistiendo progreso en D1 y publicando artefactos en KV.
 */

import type { D1Database, D1PreparedStatement, ExecutionContext } from '@cloudflare/workers-types';
import { LIST_ENDPOINTS, SOURCE_ORIGIN } from '../core/config.ts';
import { normalizeSearch } from '../core/html.ts';
import { fetchJson, fetchText, mapLimit } from '../core/http.ts';
import { makeTitle, serializeArtifacts, sortTitles } from '../core/normalize.ts';
import { parseDetail, parseEpisodePayload, parseListPage } from '../core/parse.ts';
import type { ListingItem } from '../core/parse.ts';
import { resolveServers } from '../core/servers.ts';
import type {
  Catalog, CatalogManifest, CatalogMeta, Episode, ManifestFile, Title, TitleType,
} from '../core/types.ts';
import { SCHEMA_VERSION } from '../core/types.ts';
import { KV_KEYS, type Env } from './env.ts';
import { ensureSchema } from './schema.ts';

/** Lotes seguros para límites de Cloudflare Workers Free (50 subrequests por invocación). */
const LIST_BATCH = 6;
const TITLE_BATCH = 6;
const EPISODE_BATCH = 10;
const LIST_CONCURRENCY = 4;
const TITLE_CONCURRENCY = 4;
const EPISODE_CONCURRENCY = 4;
const KV_CONCURRENCY = 6;
const D1_BATCH_CHUNK = 50;

type Phase = 'discover' | 'enrichTitles' | 'enrichEpisodes' | 'assemble' | 'done' | 'cancelled' | 'error';

export interface JobRow {
  id: string;
  mode: 'full' | 'lite';
  phase: Phase;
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
  page_limit?: number;
  meta?: string | null;
}

interface DiscoveredRow {
  key: string;
  type: TitleType;
  slug: string;
  url: string;
  title: string;
  year: number | null;
  poster: string | null;
  rating: number | null;
  rating_raw: string | null;
}

interface PendingEpisodeRow {
  id: number;
  title_key: string;
  season: number;
  number: number;
  data: string;
  url: string;
}

const UPDATABLE = new Set([
  'phase', 'updated_at', 'max_movie_pages', 'max_series_pages', 'movie_page',
  'series_page', 'discovered_movie', 'discovered_series', 'title_cursor',
  'processed_titles', 'processed_episodes', 'errors', 'finished', 'page_limit', 'meta',
  'run_token',
]);

async function readJob(db: D1Database, jobId: string): Promise<JobRow | null> {
  return await db.prepare('SELECT * FROM jobs WHERE id = ?').bind(jobId).first<JobRow>();
}

async function updateJob(
  db: D1Database,
  jobId: string,
  patch: Partial<JobRow> & { meta?: string | null },
): Promise<void> {
  const entries = Object.entries(patch).filter(([key]) => UPDATABLE.has(key));
  if (entries.length === 0) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
  const values = entries.map(([, value]) => value ?? null);
  await db.prepare(`UPDATE jobs SET ${assignments} WHERE id = ?`).bind(...values, jobId).run();
}

async function batchExec(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += D1_BATCH_CHUNK) {
    await db.batch(statements.slice(i, i + D1_BATCH_CHUNK));
  }
}

/** Crea un job manual listo para avanzar paso a paso vía POST /api/scrape/:id/step. */
export async function startJob(
  env: Env,
  _request: Request,
  _ctx: ExecutionContext,
  mode: 'full' | 'lite',
  pageLimit = 0,
): Promise<{ jobId: string; runToken: string; job: JobRow }> {
  await ensureSchema(env.CATALOG_DB);
  await env.CATALOG_DB.batch([
    env.CATALOG_DB.prepare('DELETE FROM discovered'),
    env.CATALOG_DB.prepare('DELETE FROM titles'),
    env.CATALOG_DB.prepare('DELETE FROM episodes'),
  ]);
  const jobId = `scrape-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  const runToken = crypto.randomUUID();
  const now = new Date().toISOString();
  const safeLimit = Number.isFinite(pageLimit) && pageLimit > 0 ? Math.floor(pageLimit) : 0;
  await env.CATALOG_DB.prepare(
    `INSERT INTO jobs (id, mode, phase, run_token, started_at, updated_at)
     VALUES (?, ?, 'discover', ?, ?, ?)`,
  ).bind(jobId, mode, runToken, now, now).run();
  if (safeLimit > 0) {
    await updateJob(env.CATALOG_DB, jobId, { page_limit: safeLimit });
  }
  await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'running', activeJobId: jobId }));
  const created = (await readJob(env.CATALOG_DB, jobId)) ?? {
    id: jobId,
    mode,
    phase: 'discover',
    run_token: runToken,
    started_at: now,
    updated_at: now,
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
    page_limit: safeLimit,
    meta: null,
  };
  return { jobId, runToken, job: created };
}

export async function cancelJob(env: Env, jobId: string): Promise<boolean> {
  await ensureSchema(env.CATALOG_DB);
  const job = await readJob(env.CATALOG_DB, jobId);
  if (!job) return false;
  await updateJob(env.CATALOG_DB, jobId, {
    phase: 'cancelled',
    finished: 1,
    updated_at: new Date().toISOString(),
  });
  await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
  return true;
}

function inferResumePhase(job: JobRow): Phase {
  if (job.phase !== 'error' && job.phase !== 'cancelled') return job.phase;
  if (
    (job.max_movie_pages === 0 && job.max_series_pages === 0)
    || job.movie_page <= job.max_movie_pages
    || job.series_page <= job.max_series_pages
  ) {
    return 'discover';
  }
  if (job.processed_titles < (job.discovered_movie + job.discovered_series)) {
    return 'enrichTitles';
  }
  return job.mode === 'full' ? 'enrichEpisodes' : 'assemble';
}

export async function resumeJob(
  env: Env,
  _request: Request,
  _ctx: ExecutionContext,
  jobId: string,
): Promise<JobRow | null> {
  await ensureSchema(env.CATALOG_DB);
  const job = await readJob(env.CATALOG_DB, jobId);
  if (!job || job.phase === 'done') return null;
  const phase = inferResumePhase(job);
  const nextToken = crypto.randomUUID();
  await updateJob(env.CATALOG_DB, jobId, {
    phase,
    finished: 0,
    run_token: nextToken,
    updated_at: new Date().toISOString(),
  });
  await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'running', activeJobId: jobId }));
  return await readJob(env.CATALOG_DB, jobId);
}

export async function getJobStatus(env: Env, jobId: string): Promise<JobRow | null> {
  await ensureSchema(env.CATALOG_DB);
  return await readJob(env.CATALOG_DB, jobId);
}

export async function listJobs(env: Env, limit = 20): Promise<JobRow[]> {
  await ensureSchema(env.CATALOG_DB);
  const res = await env.CATALOG_DB.prepare(
    'SELECT * FROM jobs ORDER BY started_at DESC LIMIT ?',
  ).bind(limit).all<JobRow>();
  return res.results ?? [];
}

/** Ejecuta exactamente una unidad de trabajo del job y devuelve su estado actualizado. */
export async function advanceJob(env: Env, jobId: string): Promise<JobRow | null> {
  await ensureSchema(env.CATALOG_DB);
  const job = await readJob(env.CATALOG_DB, jobId);
  if (!job) return null;
  if (job.finished === 1) return job;

  try {
    switch (job.phase) {
      case 'discover':
        await discoverStep(env, job);
        break;
      case 'enrichTitles':
        await enrichTitlesStep(env, job);
        break;
      case 'enrichEpisodes':
        await enrichEpisodesStep(env, job);
        break;
      case 'assemble':
        await assembleStep(env, job);
        break;
      default:
        break;
    }
    return await readJob(env.CATALOG_DB, jobId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const now = new Date().toISOString();
    await updateJob(env.CATALOG_DB, jobId, {
      phase: 'error',
      finished: 1,
      errors: job.errors + 1,
      meta: JSON.stringify({ error: message }),
      updated_at: now,
    });
    await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'error', activeJobId: jobId }));
    await env.CATALOG_CACHE.put(KV_KEYS.lastRun, JSON.stringify({
      jobId, status: 'error', error: message, finishedAt: now,
    }));
    return await readJob(env.CATALOG_DB, jobId);
  }
}

/** Wrapper retrocompatible para tests o invocadores existentes. */
export async function runStep(
  env: Env,
  _request: Request,
  _ctx: ExecutionContext,
  jobId: string,
  _runToken?: string,
): Promise<JobRow | null> {
  return await advanceJob(env, jobId);
}

function discoveredKey(type: TitleType, slug: string): string {
  return `${type}:${slug}`;
}

function listingFromRow(row: DiscoveredRow): ListingItem {
  return {
    slug: row.slug,
    type: row.type,
    url: row.url,
    title: row.title,
    year: row.year,
    poster: row.poster,
    ratingValue: row.rating,
    ratingRaw: row.rating_raw,
    order: 0,
  };
}

async function insertDiscovered(
  db: D1Database,
  items: ListingItem[],
): Promise<number> {
  if (items.length === 0) return 0;
  const unique = new Map<string, ListingItem>();
  for (const item of items) {
    const key = discoveredKey(item.type, item.slug);
    if (!unique.has(key)) unique.set(key, item);
  }
  const deduped = [...unique.values()];
  const statements = deduped.map((item) => db.prepare(
    `INSERT OR IGNORE INTO discovered
      (key, type, slug, url, title, year, poster, rating, rating_raw)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    discoveredKey(item.type, item.slug), item.type, item.slug, item.url, item.title,
    item.year, item.poster, item.ratingValue, item.ratingRaw,
  ));
  await batchExec(db, statements);
  return deduped.length;
}

async function discoverStep(env: Env, job: JobRow): Promise<void> {
  // La primera invocación descubre página 1 y el total de páginas de cada sección.
  if (job.max_movie_pages === 0 && job.max_series_pages === 0) {
    const [movieRes, seriesRes] = await Promise.allSettled([
      fetchText(LIST_ENDPOINTS.movie),
      fetchText(LIST_ENDPOINTS.series),
    ]);
    if (movieRes.status === 'rejected' && seriesRes.status === 'rejected') {
      const mErr = movieRes.reason instanceof Error ? movieRes.reason.message : String(movieRes.reason);
      const sErr = seriesRes.reason instanceof Error ? seriesRes.reason.message : String(seriesRes.reason);
      throw new Error(`No se pudo leer el origen (${mErr}; ${sErr})`);
    }

    let initErrors = 0;
    const movie = movieRes.status === 'fulfilled'
      ? parseListPage(movieRes.value, LIST_ENDPOINTS.movie)
      : (initErrors++, console.error('listado películas p1:', movieRes.reason), { items: [] as ListingItem[], maxPage: 0 });
    const series = seriesRes.status === 'fulfilled'
      ? parseListPage(seriesRes.value, LIST_ENDPOINTS.series)
      : (initErrors++, console.error('listado series p1:', seriesRes.reason), { items: [] as ListingItem[], maxPage: 0 });

    if (movie.items.length === 0 && series.items.length === 0) {
      throw new Error('El origen respondió sin tarjetas de películas ni series (posible bloqueo o cambio de plantilla).');
    }

    await insertDiscovered(env.CATALOG_DB, [...movie.items, ...series.items]);
    const cap = job.page_limit && job.page_limit > 0 ? job.page_limit : 0;
    const maxMoviePages = cap ? Math.min(movie.maxPage, cap) : movie.maxPage;
    const maxSeriesPages = cap ? Math.min(series.maxPage, cap) : series.maxPage;
    const doneDiscovering = maxMoviePages <= 1 && maxSeriesPages <= 1;

    await updateJob(env.CATALOG_DB, job.id, {
      phase: doneDiscovering ? 'enrichTitles' : 'discover',
      max_movie_pages: maxMoviePages,
      max_series_pages: maxSeriesPages,
      discovered_movie: movie.items.length,
      discovered_series: series.items.length,
      errors: job.errors + initErrors,
      updated_at: new Date().toISOString(),
    });
    return;
  }

  let type: TitleType | null = null;
  let start = 0;
  let end = 0;
  if (job.movie_page <= job.max_movie_pages) {
    type = 'movie';
    start = job.movie_page;
    end = Math.min(job.max_movie_pages, start + LIST_BATCH - 1);
  } else if (job.series_page <= job.max_series_pages) {
    type = 'series';
    start = job.series_page;
    end = Math.min(job.max_series_pages, start + LIST_BATCH - 1);
  }

  if (!type) {
    await updateJob(env.CATALOG_DB, job.id, {
      phase: 'enrichTitles', updated_at: new Date().toISOString(),
    });
    return;
  }

  const pages: number[] = [];
  for (let page = start; page <= end; page++) pages.push(page);

  let pageErrors = 0;
  const results = await mapLimit(pages, LIST_CONCURRENCY, async (page) => {
    const url = `${LIST_ENDPOINTS[type]}?page=${page}`;
    try {
      return parseListPage(await fetchText(url), url).items;
    } catch (error) {
      pageErrors++;
      console.error(`listado ${type} p${page}:`, error);
      return [] as ListingItem[];
    }
  });
  const items = results.flat();
  const insertedCount = await insertDiscovered(env.CATALOG_DB, items);

  const nextMoviePage = type === 'movie' ? end + 1 : job.movie_page;
  const nextSeriesPage = type === 'series' ? end + 1 : job.series_page;
  const doneDiscovering = nextMoviePage > job.max_movie_pages && nextSeriesPage > job.max_series_pages;

  const patch: Partial<JobRow> = {
    updated_at: new Date().toISOString(),
    errors: job.errors + pageErrors,
    ...(doneDiscovering ? { phase: 'enrichTitles' } : {}),
  };
  if (type === 'movie') {
    patch.movie_page = nextMoviePage;
    patch.discovered_movie = job.discovered_movie + insertedCount;
  } else {
    patch.series_page = nextSeriesPage;
    patch.discovered_series = job.discovered_series + insertedCount;
  }
  await updateJob(env.CATALOG_DB, job.id, patch);
}

async function enrichTitlesStep(env: Env, job: JobRow): Promise<void> {
  const rows = await env.CATALOG_DB.prepare(
    `SELECT key, type, slug, url, title, year, poster, rating, rating_raw
     FROM discovered WHERE key > ? ORDER BY key LIMIT ?`,
  ).bind(job.title_cursor, TITLE_BATCH).all<DiscoveredRow>();

  if (rows.results.length === 0) {
    const nextPhase = job.mode === 'full' ? 'enrichEpisodes' : 'assemble';
    await updateJob(env.CATALOG_DB, job.id, {
      phase: nextPhase, updated_at: new Date().toISOString(),
    });
    return;
  }

  const scrapedAt = new Date().toISOString();
  let failures = 0;
  const fetchedTitles = await mapLimit(rows.results, TITLE_CONCURRENCY, async (row) => {
    try {
      const detail = parseDetail(await fetchText(row.url), row.url);
      if (detail.servers.length > 0) {
        const resolved = await resolveServers(detail.servers, { referer: row.url });
        detail.servers = resolved.servers;
        if (resolved.imdbId && !detail.imdbId) detail.imdbId = resolved.imdbId;
      }
      return makeTitle({ listing: listingFromRow(row), detail }, scrapedAt);
    } catch (error) {
      failures++;
      console.error(`ficha ${row.url}:`, error);
      return null;
    }
  });

  const statements: D1PreparedStatement[] = [];
  for (const title of fetchedTitles) {
    if (!title) continue;
    const key = discoveredKey(title.type, title.slug);
    statements.push(env.CATALOG_DB.prepare(
      `INSERT OR REPLACE INTO titles
        (key, type, slug, url, title, title_norm, year, rating, poster, has_synopsis, server_count, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      key, title.type, title.slug, title.url, title.title,
      normalizeSearch(title.title), title.year, title.rating.value, title.images.poster,
      title.synopsis ? 1 : 0, title.servers.length, JSON.stringify(title),
    ));

    for (const season of title.seasons) {
      for (const episode of season.episodes) {
        statements.push(env.CATALOG_DB.prepare(
          `INSERT OR IGNORE INTO episodes
            (title_key, season, number, fetched, server_count, data)
           VALUES (?, ?, ?, 0, 0, ?)`,
        ).bind(key, episode.season, episode.number, JSON.stringify(episode)));
      }
    }
  }

  if (statements.length) await batchExec(env.CATALOG_DB, statements);
  const lastKey = rows.results[rows.results.length - 1]!.key;
  await updateJob(env.CATALOG_DB, job.id, {
    title_cursor: lastKey,
    processed_titles: job.processed_titles + rows.results.length,
    errors: job.errors + failures,
    updated_at: new Date().toISOString(),
  });
}

async function enrichEpisodesStep(env: Env, job: JobRow): Promise<void> {
  const rows = await env.CATALOG_DB.prepare(
    `SELECT e.id, e.title_key, e.season, e.number, e.data, t.url
     FROM episodes e JOIN titles t ON t.key = e.title_key
     WHERE e.fetched = 0 ORDER BY e.id LIMIT ?`,
  ).bind(EPISODE_BATCH).all<PendingEpisodeRow>();

  if (rows.results.length === 0) {
    await updateJob(env.CATALOG_DB, job.id, {
      phase: 'assemble', updated_at: new Date().toISOString(),
    });
    return;
  }

  let errors = 0;
  const statements = await mapLimit(rows.results, EPISODE_CONCURRENCY, async (row) => {
    try {
      if (!row.url) throw new Error('url de serie faltante');
      const endpoint = `${row.url.replace(/\/$/, '')}/episodio/${row.season}/${row.number}`;
      const payload = await fetchJson<unknown>(endpoint, { retries: 2 });
      const extra = parseEpisodePayload(payload, row.url);
      if (!extra) throw new Error('payload de episodio inválido');
      const resolved = extra.servers.length > 0
        ? await resolveServers(extra.servers, { referer: row.url })
        : { servers: [], imdbId: extra.imdbId ?? null };
      const base = JSON.parse(row.data) as Episode;
      const merged: Episode = {
        ...base,
        title: extra.title || base.title,
        description: extra.description ?? base.description,
        image: extra.image ?? base.image,
        duration: extra.duration ?? base.duration,
        premiere: extra.premiere || base.premiere,
        imdbId: resolved.imdbId ?? extra.imdbId ?? base.imdbId ?? null,
        servers: resolved.servers,
        url: extra.url || base.url,
        hash: extra.hash || base.hash,
      };
      return env.CATALOG_DB.prepare(
        'UPDATE episodes SET data = ?, fetched = 1, server_count = ? WHERE id = ?',
      ).bind(JSON.stringify(merged), merged.servers.length, row.id);
    } catch (error) {
      errors++;
      console.error(`episodio ${row.title_key} ${row.season}x${row.number}:`, error);
      return env.CATALOG_DB.prepare(
        'UPDATE episodes SET fetched = 1 WHERE id = ?',
      ).bind(row.id);
    }
  });

  if (statements.length) await batchExec(env.CATALOG_DB, statements);
  await updateJob(env.CATALOG_DB, job.id, {
    processed_episodes: job.processed_episodes + rows.results.length,
    errors: job.errors + errors,
    updated_at: new Date().toISOString(),
  });
}

interface TitleJsonRow { type: TitleType; slug: string; data: string }
interface EnrichedEpisodeRow { title_key: string; season: number; number: number; data: string }

/**
 * Publica catálogo, artefactos, manifiesto y meta en KV.
 * Para respetar el límite de subrequests y cuota diaria de KV en Cloudflare Free,
 * solo escribe claves individuales `title:*` cuando hay <= 20 títulos (o si se fuerza);
 * para catálogos grandes /api/title/:type/:slug consulta D1 / artefacto KV automáticamente.
 */
export async function publishCatalog(
  env: Env,
  catalog: Catalog,
  runInfo?: { jobId: string; mode: 'full' | 'lite' },
  options?: { writeTitleKeys?: boolean },
): Promise<CatalogManifest> {
  const artifacts = serializeArtifacts(catalog);
  const encoder = new TextEncoder();
  const artifactEntries = Object.entries(artifacts);
  const files = await mapLimit(artifactEntries, KV_CONCURRENCY, async ([key, value]) => {
    const encoded = encoder.encode(value);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    await env.CATALOG_CACHE.put(key, value);
    return {
      key,
      bytes: encoded.length,
      sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    } satisfies ManifestFile;
  });

  const all = [...catalog.movies, ...catalog.series];
  const shouldWriteTitleKeys = options?.writeTitleKeys ?? (all.length <= 20);
  if (shouldWriteTitleKeys) {
    await mapLimit(all, KV_CONCURRENCY, async (title) => {
      await env.CATALOG_CACHE.put(`title:${title.type}:${title.slug}`, JSON.stringify(title));
    });
  }

  const manifest: CatalogManifest = {
    schema: catalog.meta.schema,
    generatedAt: catalog.meta.finishedAt ?? catalog.meta.generatedAt,
    source: catalog.meta.source,
    files,
  };
  await Promise.all([
    env.CATALOG_CACHE.put(KV_KEYS.manifest, JSON.stringify(manifest)),
    env.CATALOG_CACHE.put(KV_KEYS.meta, JSON.stringify(catalog.meta)),
    ...(runInfo ? [env.CATALOG_CACHE.put(KV_KEYS.lastRun, JSON.stringify({
      jobId: runInfo.jobId,
      status: 'complete',
      mode: runInfo.mode,
      meta: catalog.meta,
      finishedAt: catalog.meta.finishedAt,
    }))] : []),
  ]);

  return manifest;
}

async function assembleStep(env: Env, job: JobRow): Promise<void> {
  const [rows, episodeRows] = await Promise.all([
    env.CATALOG_DB.prepare('SELECT type, slug, data FROM titles ORDER BY type, slug').all<TitleJsonRow>(),
    env.CATALOG_DB.prepare(
      'SELECT title_key, season, number, data FROM episodes WHERE fetched = 1',
    ).all<EnrichedEpisodeRow>(),
  ]);

  const enrichedByKey = new Map<string, Episode>();
  for (const row of episodeRows.results) {
    try {
      const parsed = JSON.parse(row.data) as Episode;
      enrichedByKey.set(`${row.title_key}:${row.season}x${row.number}`, parsed);
    } catch { /* ignore corrupted row */ }
  }

  const updatedSeriesStatements: D1PreparedStatement[] = [];
  const titles = rows.results
    .map((r) => {
      try {
        const title = JSON.parse(r.data) as Title;
        if (title.type === 'series' && title.seasons.length > 0 && enrichedByKey.size > 0) {
          const tKey = discoveredKey(title.type, title.slug);
          title.seasons = title.seasons.map((season) => ({
            number: season.number,
            episodes: season.episodes.map((ep) =>
              enrichedByKey.get(`${tKey}:${ep.season}x${ep.number}`) ?? ep,
            ),
          }));
          if (!title.imdbId) {
            const epImdb = title.seasons.flatMap((s) => s.episodes).map((e) => e.imdbId).find(Boolean);
            if (epImdb) title.imdbId = epImdb;
          }
          title.seasonsCount = title.seasons.length;
          title.episodesCount = title.seasons.reduce((acc, s) => acc + s.episodes.length, 0);
          updatedSeriesStatements.push(
            env.CATALOG_DB.prepare('UPDATE titles SET data = ? WHERE key = ?')
              .bind(JSON.stringify(title), tKey),
          );
        } else {
          title.seasonsCount = title.seasons.length;
          title.episodesCount = title.seasons.reduce((acc, s) => acc + s.episodes.length, 0);
        }
        return title;
      } catch {
        return null;
      }
    })
    .filter((t): t is Title => t !== null);

  if (updatedSeriesStatements.length) {
    await batchExec(env.CATALOG_DB, updatedSeriesStatements);
  }

  sortTitles(titles);

  const movies = titles.filter((t) => t.type === 'movie');
  const series = titles.filter((t) => t.type === 'series');
  const all = [...movies, ...series];
  const now = new Date().toISOString();
  const rawDuration = new Date(now).getTime() - new Date(job.started_at).getTime();
  const durationMs = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;
  const meta: CatalogMeta = {
    schema: `pivote-catalog/${SCHEMA_VERSION}`,
    source: SOURCE_ORIGIN,
    generatedAt: job.started_at,
    finishedAt: now,
    durationMs,
    mode: job.mode,
    counts: {
      movies: movies.length,
      series: series.length,
      total: all.length,
      seasons: all.reduce((sum, t) => sum + t.seasons.length, 0),
      episodes: all.reduce((sum, t) => sum + t.seasons.reduce((a, s) => a + s.episodes.length, 0), 0),
      servers: all.reduce((sum, t) => sum + t.servers.length + t.seasons.reduce((a, s) => a + s.episodes.reduce((b, e) => b + e.servers.length, 0), 0), 0),
    },
    coverage: {
      withSynopsis: all.filter((t) => Boolean(t.synopsis)).length,
      withRating: all.filter((t) => t.rating && t.rating.value != null).length,
      withPoster: all.filter((t) => Boolean(t.images && t.images.poster)).length,
      withId: all.filter((t) => Number.isFinite(t.id)).length,
      withEpisodes: series.filter((t) => t.episodesCount > 0).length,
    },
    errors: job.errors,
  };

  const catalog: Catalog = { meta, movies, series };
  await publishCatalog(env, catalog, { jobId: job.id, mode: job.mode });
  await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
  await updateJob(env.CATALOG_DB, job.id, {
    phase: 'done', finished: 1, meta: JSON.stringify(meta), updated_at: now,
  });
}