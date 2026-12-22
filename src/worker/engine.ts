/**
 * Pipeline paralelo de alto rendimiento para Cloudflare Workers (plan gratuito) y Node.js.
 * - Soporta múltiples carriles `/step` concurrentes con reclamación atómica en D1 (sin duplicar trabajo).
 * - Presupuesto estricto de subrequests (<= 40) y tiempo de pared (<= 16 s) por invocación para evitar 503.
 * - Soporta modos `fast`, `lite`, `full` y modo `incremental` (omite títulos ya extraídos).
 * - Ensamblado paginado con protección frente al límite de 25 MiB por clave de Cloudflare KV.
 */

import type { D1Database, D1PreparedStatement, ExecutionContext } from '@cloudflare/workers-types';
import { LIST_ENDPOINTS, SOURCE_ORIGIN } from '../core/config.ts';
import { normalizeSearch } from '../core/html.ts';
import {
  BudgetExhaustedError,
  createStepBudget,
  fetchJson,
  fetchText,
  mapLimit,
  type FetchBudget,
} from '../core/http.ts';
import { makeTitle, serializeArtifacts, sortTitles } from '../core/normalize.ts';
import { parseDetail, parseEpisodePayload, parseListPage } from '../core/parse.ts';
import type { ListingItem } from '../core/parse.ts';
import {
  isEmbedAggregatorUrl,
  resolveServers,
  stripAggregatorServers,
} from '../core/servers.ts';
import type {
  Catalog, CatalogManifest, CatalogMeta, Episode, ManifestFile, ScrapeMode, StreamServer, Title, TitleType,
} from '../core/types.ts';
import { SCHEMA_VERSION } from '../core/types.ts';
import { KV_KEYS, type Env } from './env.ts';
import { ensureSchema } from './schema.ts';

/** Límites seguros por invocación para Cloudflare Workers Free (50 subrequests / 30 s). */
const STEP_MAX_SUBREQUESTS = 40;
const STEP_MAX_MS = 16_000;
const CLAIM_STALE_MS = 45_000;
const ASSEMBLE_STALE_MS = 60_000;

const LIST_BATCH = 20;
const LIST_CONCURRENCY = 10;

const TITLE_BATCH_FAST = 24;
const TITLE_CONCURRENCY_FAST = 12;
const TITLE_BATCH_FULL = 14;
const TITLE_CONCURRENCY_FULL = 8;

const EPISODE_BATCH = 14;
const EPISODE_CONCURRENCY = 8;

const KV_CONCURRENCY = 6;
const D1_BATCH_CHUNK = 50;
const D1_PAGE_SIZE = 500;
const MAX_KV_VALUE_BYTES = 24 * 1024 * 1024; // 24 MiB (< 25 MiB límite KV)

type Phase = 'discover' | 'enrichTitles' | 'enrichEpisodes' | 'assemble' | 'done' | 'cancelled' | 'error';

export interface JobRow {
  id: string;
  mode: ScrapeMode;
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
  incremental?: number;
  discover_done_pages?: number;
  total_episodes?: number;
  assemble_claimed_at?: number;
  meta?: string | null;
}

export interface StepMetrics {
  subrequests: number;
  durationMs: number;
  processed: number;
  skipped: number;
}

export interface AdvanceJobResult {
  job: JobRow;
  busy: boolean;
  metrics: StepMetrics;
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

interface ExistingTitleRow {
  key: string;
  server_count: number;
  data: string;
}

const UPDATABLE = new Set([
  'phase', 'updated_at', 'max_movie_pages', 'max_series_pages', 'movie_page',
  'series_page', 'discovered_movie', 'discovered_series', 'title_cursor',
  'processed_titles', 'processed_episodes', 'errors', 'finished', 'page_limit',
  'incremental', 'discover_done_pages', 'total_episodes', 'assemble_claimed_at',
  'meta', 'run_token',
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

function getChanges(result: unknown): number {
  if (!result || typeof result !== 'object') return 1;
  const meta = (result as { meta?: { changes?: unknown } }).meta;
  if (meta && typeof meta.changes === 'number') return meta.changes;
  return 1;
}

/** Crea un job manual listo para avanzar en paralelo vía POST /api/scrape/:id/step. */
export async function startJob(
  env: Env,
  _request: Request,
  _ctx: ExecutionContext,
  mode: ScrapeMode,
  pageLimit = 0,
  incremental = false,
): Promise<{ jobId: string; runToken: string; job: JobRow }> {
  await ensureSchema(env.CATALOG_DB);
  if (incremental) {
    await env.CATALOG_DB.batch([
      env.CATALOG_DB.prepare('DELETE FROM discovered'),
      env.CATALOG_DB.prepare('UPDATE episodes SET fetched = 0, claimed_at = 0 WHERE fetched = 2'),
    ]);
  } else {
    await env.CATALOG_DB.batch([
      env.CATALOG_DB.prepare('DELETE FROM discovered'),
      env.CATALOG_DB.prepare('DELETE FROM titles'),
      env.CATALOG_DB.prepare('DELETE FROM episodes'),
    ]);
  }
  const jobId = `scrape-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  const runToken = crypto.randomUUID();
  const now = new Date().toISOString();
  const safeLimit = Number.isFinite(pageLimit) && pageLimit > 0 ? Math.floor(pageLimit) : 0;
  const incFlag = incremental ? 1 : 0;
  await env.CATALOG_DB.prepare(
    `INSERT INTO jobs (id, mode, phase, run_token, started_at, updated_at)
     VALUES (?, ?, 'discover', ?, ?, ?)`,
  ).bind(jobId, mode, runToken, now, now).run();
  if (safeLimit > 0 || incFlag === 1) {
    await updateJob(env.CATALOG_DB, jobId, {
      ...(safeLimit > 0 ? { page_limit: safeLimit } : {}),
      ...(incFlag === 1 ? { incremental: 1 } : {}),
    });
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
    incremental: incFlag,
    discover_done_pages: 0,
    total_episodes: 0,
    assemble_claimed_at: 0,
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
  const maxM = Math.max(0, job.max_movie_pages);
  const maxS = Math.max(0, job.max_series_pages);
  if (
    (maxM === 0 && maxS === 0)
    || job.movie_page <= maxM
    || job.series_page <= maxS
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
  await env.CATALOG_DB.batch([
    env.CATALOG_DB.prepare('UPDATE discovered SET status = 0, claimed_at = 0 WHERE status = 1'),
    env.CATALOG_DB.prepare('UPDATE episodes SET fetched = 0, claimed_at = 0 WHERE fetched = 2'),
  ]);
  await updateJob(env.CATALOG_DB, jobId, {
    phase,
    finished: 0,
    run_token: nextToken,
    assemble_claimed_at: 0,
    ...(job.max_movie_pages < 0 ? { max_movie_pages: 0 } : {}),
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

interface InternalStepResult {
  busy: boolean;
  processed: number;
  skipped: number;
}

/**
 * Ejecuta una unidad de trabajo del job dentro de un presupuesto estricto de subrequests/tiempo.
 * Segura para invocación concurrente desde múltiples carriles `/step`.
 */
export async function advanceJobDetailed(
  env: Env,
  jobId: string,
  budgetOverride?: FetchBudget,
): Promise<AdvanceJobResult | null> {
  const startedAt = Date.now();
  await ensureSchema(env.CATALOG_DB);
  const job = await readJob(env.CATALOG_DB, jobId);
  if (!job) return null;
  if (job.finished === 1) {
    return {
      job,
      busy: false,
      metrics: { subrequests: 0, durationMs: Date.now() - startedAt, processed: 0, skipped: 0 },
    };
  }

  const budget = budgetOverride ?? createStepBudget(STEP_MAX_SUBREQUESTS, STEP_MAX_MS);
  let outcome: InternalStepResult = { busy: false, processed: 0, skipped: 0 };

  try {
    switch (job.phase) {
      case 'discover':
        outcome = await discoverStep(env, job, budget);
        break;
      case 'enrichTitles':
        outcome = await enrichTitlesStep(env, job, budget);
        break;
      case 'enrichEpisodes':
        outcome = await enrichEpisodesStep(env, job, budget);
        break;
      case 'assemble':
        outcome = await assembleStep(env, job);
        break;
      default:
        break;
    }
    const updated = (await readJob(env.CATALOG_DB, jobId)) ?? job;
    return {
      job: updated,
      busy: outcome.busy,
      metrics: {
        subrequests: budget.usedSubrequests,
        durationMs: Date.now() - startedAt,
        processed: outcome.processed,
        skipped: outcome.skipped,
      },
    };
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
    const updated = (await readJob(env.CATALOG_DB, jobId)) ?? job;
    return {
      job: updated,
      busy: false,
      metrics: {
        subrequests: budget.usedSubrequests,
        durationMs: Date.now() - startedAt,
        processed: outcome.processed,
        skipped: outcome.skipped,
      },
    };
  }
}

/** Ejecuta exactamente una unidad de trabajo del job y devuelve su estado actualizado. */
export async function advanceJob(env: Env, jobId: string): Promise<JobRow | null> {
  const res = await advanceJobDetailed(env, jobId);
  return res ? res.job : null;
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

async function discoverStep(env: Env, initialJob: JobRow, budget: FetchBudget): Promise<InternalStepResult> {
  let job = initialJob;

  // Paso inicial: solo un carril lee página 1 de películas y series para obtener maxPage.
  if (job.max_movie_pages === 0 && job.max_series_pages === 0) {
    const claimInit = await env.CATALOG_DB.prepare(
      `UPDATE jobs SET max_movie_pages = -1, updated_at = ?
       WHERE id = ? AND phase = 'discover' AND max_movie_pages = 0 AND max_series_pages = 0`,
    ).bind(new Date().toISOString(), job.id).run();

    if (getChanges(claimInit) === 0) {
      return { busy: true, processed: 0, skipped: 0 };
    }

    const fetchOpts = { retries: 2, timeoutMs: 10_000, retryBaseMs: 300, maxRetryWaitMs: 1_800, budget };
    const [movieRes, seriesRes] = await Promise.allSettled([
      fetchText(LIST_ENDPOINTS.movie, fetchOpts),
      fetchText(LIST_ENDPOINTS.series, fetchOpts),
    ]);
    if (movieRes.status === 'rejected' && seriesRes.status === 'rejected') {
      await updateJob(env.CATALOG_DB, job.id, { max_movie_pages: 0, updated_at: new Date().toISOString() });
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
      await updateJob(env.CATALOG_DB, job.id, { max_movie_pages: 0, updated_at: new Date().toISOString() });
      throw new Error('El origen respondió sin tarjetas de películas ni series (posible bloqueo o cambio de plantilla).');
    }

    await insertDiscovered(env.CATALOG_DB, [...movie.items, ...series.items]);
    const cap = job.page_limit && job.page_limit > 0 ? job.page_limit : 0;
    const maxMoviePages = cap ? Math.min(movie.maxPage, cap) : movie.maxPage;
    const maxSeriesPages = cap ? Math.min(series.maxPage, cap) : series.maxPage;
    const donePages = (maxMoviePages >= 1 ? 1 : 0) + (maxSeriesPages >= 1 ? 1 : 0);
    const doneDiscovering = maxMoviePages <= 1 && maxSeriesPages <= 1;

    await updateJob(env.CATALOG_DB, job.id, {
      phase: doneDiscovering ? 'enrichTitles' : 'discover',
      max_movie_pages: maxMoviePages,
      max_series_pages: maxSeriesPages,
      discover_done_pages: donePages,
      discovered_movie: movie.items.length,
      discovered_series: series.items.length,
      errors: job.errors + initErrors,
      updated_at: new Date().toISOString(),
    });
    return { busy: false, processed: donePages, skipped: 0 };
  }

  // Otro carril está ejecutando página 1 (recupera si lleva > 25 s bloqueado).
  if (job.max_movie_pages < 0) {
    const updatedMs = Date.parse(job.updated_at);
    if (Number.isFinite(updatedMs) && (Date.now() - updatedMs) > 25_000) {
      await updateJob(env.CATALOG_DB, job.id, { max_movie_pages: 0, updated_at: new Date().toISOString() });
    }
    return { busy: true, processed: 0, skipped: 0 };
  }

  // Reclamación atómica (CAS) de un bloque de páginas de películas o series.
  let claimedType: TitleType | null = null;
  let start = 0;
  let end = 0;

  for (let attempt = 0; attempt < 5; attempt++) {
    if (job.phase !== 'discover') return { busy: false, processed: 0, skipped: 0 };

    if (job.movie_page <= job.max_movie_pages) {
      const s = job.movie_page;
      const e = Math.min(job.max_movie_pages, s + LIST_BATCH - 1);
      const res = await env.CATALOG_DB.prepare(
        `UPDATE jobs SET movie_page = ?, updated_at = ?
         WHERE id = ? AND phase = 'discover' AND movie_page = ?`,
      ).bind(e + 1, new Date().toISOString(), job.id, s).run();
      if (getChanges(res) === 1) {
        claimedType = 'movie';
        start = s;
        end = e;
        break;
      }
    } else if (job.series_page <= job.max_series_pages) {
      const s = job.series_page;
      const e = Math.min(job.max_series_pages, s + LIST_BATCH - 1);
      const res = await env.CATALOG_DB.prepare(
        `UPDATE jobs SET series_page = ?, updated_at = ?
         WHERE id = ? AND phase = 'discover' AND series_page = ?`,
      ).bind(e + 1, new Date().toISOString(), job.id, s).run();
      if (getChanges(res) === 1) {
        claimedType = 'series';
        start = s;
        end = e;
        break;
      }
    } else {
      break;
    }

    const refreshed = await readJob(env.CATALOG_DB, job.id);
    if (!refreshed) return { busy: false, processed: 0, skipped: 0 };
    job = refreshed;
  }

  if (!claimedType) {
    const totalExpectedPages = Math.max(0, job.max_movie_pages) + Math.max(0, job.max_series_pages);
    const donePages = job.discover_done_pages ?? 0;
    const updatedMs = Date.parse(job.updated_at);
    const stale = Number.isFinite(updatedMs) && (Date.now() - updatedMs) > 25_000;
    if (donePages >= totalExpectedPages || stale) {
      await env.CATALOG_DB.prepare(
        `UPDATE jobs SET phase = ?, updated_at = ? WHERE id = ? AND phase = ?`,
      ).bind('enrichTitles', new Date().toISOString(), job.id, 'discover').run();
      return { busy: false, processed: 0, skipped: 0 };
    }
    return { busy: true, processed: 0, skipped: 0 };
  }

  const pages: number[] = [];
  for (let page = start; page <= end; page++) pages.push(page);

  let pageErrors = 0;
  const results = await mapLimit(pages, LIST_CONCURRENCY, async (page) => {
    const url = `${LIST_ENDPOINTS[claimedType]}?page=${page}`;
    try {
      const html = await fetchText(url, {
        retries: 1,
        timeoutMs: 8_000,
        retryBaseMs: 250,
        maxRetryWaitMs: 1_500,
        budget,
      });
      return parseListPage(html, url).items;
    } catch (error) {
      pageErrors++;
      console.error(`listado ${claimedType} p${page}:`, error);
      return [] as ListingItem[];
    }
  });
  const items = results.flat();
  const insertedCount = await insertDiscovered(env.CATALOG_DB, items);

  const addMovies = claimedType === 'movie' ? insertedCount : 0;
  const addSeries = claimedType === 'series' ? insertedCount : 0;
  await env.CATALOG_DB.prepare(
    `UPDATE jobs SET
      discovered_movie = discovered_movie + ?,
      discovered_series = discovered_series + ?,
      discover_done_pages = discover_done_pages + ?,
      errors = errors + ?,
      updated_at = ?
     WHERE id = ?`,
  ).bind(addMovies, addSeries, pages.length, pageErrors, new Date().toISOString(), job.id).run();

  const latest = await readJob(env.CATALOG_DB, job.id);
  if (latest && latest.phase === 'discover') {
    const totalExpectedPages = Math.max(0, latest.max_movie_pages) + Math.max(0, latest.max_series_pages);
    if (
      latest.movie_page > latest.max_movie_pages
      && latest.series_page > latest.max_series_pages
      && (latest.discover_done_pages ?? 0) >= totalExpectedPages
    ) {
      await env.CATALOG_DB.prepare(
        `UPDATE jobs SET phase = ?, updated_at = ? WHERE id = ? AND phase = ?`,
      ).bind('enrichTitles', new Date().toISOString(), job.id, 'discover').run();
    }
  }

  return { busy: false, processed: pages.length, skipped: 0 };
}

function existingTitleCanSkip(existing: ExistingTitleRow, row: DiscoveredRow, mode: ScrapeMode): boolean {
  if (mode === 'fast') return true;
  if (row.type === 'series') return true;
  if (existing.server_count <= 0) return false;
  try {
    const parsed = JSON.parse(existing.data) as { servers?: StreamServer[] };
    return Array.isArray(parsed.servers)
      && parsed.servers.length > 0
      && parsed.servers.every((s) => Boolean(s?.url) && !isEmbedAggregatorUrl(s.url));
  } catch {
    return false;
  }
}

async function tryAdvanceFromEnrichTitles(env: Env, job: JobRow): Promise<boolean> {
  const pendingRow = await env.CATALOG_DB.prepare(
    'SELECT COUNT(*) AS pending FROM discovered WHERE status != 2',
  ).first<{ pending: number }>();
  if ((pendingRow?.pending ?? 0) > 0) return false;

  const epRow = await env.CATALOG_DB.prepare(
    'SELECT COUNT(*) AS total FROM episodes',
  ).first<{ total: number }>();
  const totalEpisodes = Number(epRow?.total ?? 0);
  const nextPhase: Phase = job.mode === 'full' ? 'enrichEpisodes' : 'assemble';
  await env.CATALOG_DB.prepare(
    'UPDATE jobs SET phase = ?, total_episodes = ?, updated_at = ? WHERE id = ? AND phase = ?',
  ).bind(nextPhase, totalEpisodes, new Date().toISOString(), job.id, 'enrichTitles').run();
  return true;
}

async function enrichTitlesStep(env: Env, job: JobRow, budget: FetchBudget): Promise<InternalStepResult> {
  const isFast = job.mode === 'fast';
  const batchSize = isFast ? TITLE_BATCH_FAST : TITLE_BATCH_FULL;
  const concurrency = isFast ? TITLE_CONCURRENCY_FAST : TITLE_CONCURRENCY_FULL;
  const incremental = job.incremental === 1;

  let totalProcessed = 0;
  let totalSkipped = 0;
  let totalFailures = 0;
  const wrapperCache = new Map<string, StreamServer[]>();

  // En modo incremental, si un lote entero se omite (ya existía en D1), avanza hasta 4 rondas en el mismo paso.
  const maxInnerRounds = incremental ? 4 : 1;

  for (let round = 0; round < maxInnerRounds; round++) {
    const nowMs = Date.now();
    const staleBefore = nowMs - CLAIM_STALE_MS;
    const candidates = await env.CATALOG_DB.prepare(
      `SELECT key, type, slug, url, title, year, poster, rating, rating_raw
       FROM discovered
       WHERE status = 0 OR (status = 1 AND claimed_at < ?)
       ORDER BY key LIMIT ?`,
    ).bind(staleBefore, batchSize).all<DiscoveredRow>();

    if (candidates.results.length === 0) {
      const transitioned = await tryAdvanceFromEnrichTitles(env, job);
      return {
        busy: !transitioned && totalProcessed === 0,
        processed: totalProcessed,
        skipped: totalSkipped,
      };
    }

    // Reclamación atómica por fila en un solo batch D1.
    const claimStmts = candidates.results.map((row) => env.CATALOG_DB.prepare(
      `UPDATE discovered SET status = 1, claimed_at = ?
       WHERE key = ? AND (status = 0 OR (status = 1 AND claimed_at < ?))`,
    ).bind(nowMs, row.key, staleBefore));
    const claimResults = await env.CATALOG_DB.batch(claimStmts);
    const claimed = candidates.results.filter((_, idx) => getChanges(claimResults[idx]) === 1);

    if (claimed.length === 0) {
      return { busy: totalProcessed === 0, processed: totalProcessed, skipped: totalSkipped };
    }

    let toFetch = claimed;
    const skippedKeys: string[] = [];

    if (incremental) {
      const placeholders = claimed.map(() => '?').join(', ');
      const existingRes = await env.CATALOG_DB.prepare(
        `SELECT key, server_count, data FROM titles WHERE key IN (${placeholders})`,
      ).bind(...claimed.map((r) => r.key)).all<ExistingTitleRow>();
      const existingMap = new Map<string, ExistingTitleRow>();
      for (const ex of existingRes.results ?? []) existingMap.set(ex.key, ex);

      toFetch = [];
      for (const row of claimed) {
        const existing = existingMap.get(row.key);
        if (existing && existingTitleCanSkip(existing, row, job.mode)) {
          skippedKeys.push(row.key);
        } else {
          toFetch.push(row);
        }
      }
    }

    const statements: D1PreparedStatement[] = [];
    for (const key of skippedKeys) {
      statements.push(env.CATALOG_DB.prepare(
        'UPDATE discovered SET status = 2, claimed_at = 0 WHERE key = ?',
      ).bind(key));
    }

    let roundProcessed = skippedKeys.length;
    totalSkipped += skippedKeys.length;

    if (toFetch.length > 0) {
      const scrapedAt = new Date().toISOString();
      type FetchOutcome =
        | { kind: 'ok'; row: DiscoveredRow; title: Title }
        | { kind: 'fail'; row: DiscoveredRow }
        | { kind: 'release'; row: DiscoveredRow };

      const outcomes = await mapLimit(toFetch, concurrency, async (row): Promise<FetchOutcome> => {
        const neededSubreqs = (isFast || row.type === 'series') ? 1 : 2;
        if (!budget.hasCapacity(neededSubreqs, 2_000)) {
          return { kind: 'release', row };
        }
        try {
          const html = await fetchText(row.url, {
            retries: 1,
            timeoutMs: 8_000,
            retryBaseMs: 250,
            maxRetryWaitMs: 1_500,
            budget,
          });
          const detail = parseDetail(html, row.url);
          if (detail.servers.length > 0) {
            if (isFast) {
              const stripped = stripAggregatorServers(detail.servers);
              detail.servers = stripped.servers;
              if (stripped.imdbId && !detail.imdbId) detail.imdbId = stripped.imdbId;
            } else {
              const resolved = await resolveServers(detail.servers, {
                referer: row.url,
                budget,
                retries: 1,
                timeoutMs: 7_500,
                wrapperCache,
              });
              detail.servers = resolved.servers;
              if (resolved.imdbId && !detail.imdbId) detail.imdbId = resolved.imdbId;
            }
          }
          return { kind: 'ok', row, title: makeTitle({ listing: listingFromRow(row), detail }, scrapedAt) };
        } catch (error) {
          if (error instanceof BudgetExhaustedError) {
            return { kind: 'release', row };
          }
          console.error(`ficha ${row.url}:`, error);
          return { kind: 'fail', row };
        }
      });

      for (const out of outcomes) {
        if (out.kind === 'release') {
          statements.push(env.CATALOG_DB.prepare(
            'UPDATE discovered SET status = 0, claimed_at = 0 WHERE key = ?',
          ).bind(out.row.key));
          continue;
        }
        if (out.kind === 'fail') {
          totalFailures++;
          roundProcessed++;
          statements.push(env.CATALOG_DB.prepare(
            'UPDATE discovered SET status = 2, claimed_at = 0 WHERE key = ?',
          ).bind(out.row.key));
          continue;
        }

        const title = out.title;
        const key = discoveredKey(title.type, title.slug);
        roundProcessed++;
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

        statements.push(env.CATALOG_DB.prepare(
          'UPDATE discovered SET status = 2, claimed_at = 0 WHERE key = ?',
        ).bind(out.row.key));
      }
    }

    if (statements.length) await batchExec(env.CATALOG_DB, statements);
    totalProcessed += roundProcessed;

    if (roundProcessed > 0 || totalFailures > 0) {
      await env.CATALOG_DB.prepare(
        `UPDATE jobs SET
          processed_titles = processed_titles + ?,
          errors = errors + ?,
          updated_at = ?
         WHERE id = ?`,
      ).bind(roundProcessed, totalFailures, new Date().toISOString(), job.id).run();
      totalFailures = 0;
    }

    // Si hicimos red en esta ronda o el presupuesto está bajo, salimos del paso.
    if (toFetch.length > 0 || !budget.hasCapacity(2, 3_000)) {
      break;
    }
  }

  await tryAdvanceFromEnrichTitles(env, job);
  return { busy: false, processed: totalProcessed, skipped: totalSkipped };
}

async function tryAdvanceFromEnrichEpisodes(env: Env, job: JobRow): Promise<boolean> {
  const pendingRow = await env.CATALOG_DB.prepare(
    'SELECT COUNT(*) AS pending FROM episodes WHERE fetched != 1',
  ).first<{ pending: number }>();
  if ((pendingRow?.pending ?? 0) > 0) return false;

  await env.CATALOG_DB.prepare(
    'UPDATE jobs SET phase = ?, updated_at = ? WHERE id = ? AND phase = ?',
  ).bind('assemble', new Date().toISOString(), job.id, 'enrichEpisodes').run();
  return true;
}

async function enrichEpisodesStep(env: Env, job: JobRow, budget: FetchBudget): Promise<InternalStepResult> {
  const nowMs = Date.now();
  const staleBefore = nowMs - CLAIM_STALE_MS;
  const candidates = await env.CATALOG_DB.prepare(
    `SELECT e.id, e.title_key, e.season, e.number, e.data, t.url
     FROM episodes e JOIN titles t ON t.key = e.title_key
     WHERE e.fetched = 0 OR (e.fetched = 2 AND e.claimed_at < ?)
     ORDER BY e.id LIMIT ?`,
  ).bind(staleBefore, EPISODE_BATCH).all<PendingEpisodeRow>();

  if (candidates.results.length === 0) {
    const transitioned = await tryAdvanceFromEnrichEpisodes(env, job);
    return { busy: !transitioned, processed: 0, skipped: 0 };
  }

  const claimStmts = candidates.results.map((row) => env.CATALOG_DB.prepare(
    `UPDATE episodes SET fetched = 2, claimed_at = ?
     WHERE id = ? AND (fetched = 0 OR (fetched = 2 AND claimed_at < ?))`,
  ).bind(nowMs, row.id, staleBefore));
  const claimResults = await env.CATALOG_DB.batch(claimStmts);
  const claimed = candidates.results.filter((_, idx) => getChanges(claimResults[idx]) === 1);

  if (claimed.length === 0) {
    return { busy: true, processed: 0, skipped: 0 };
  }

  const wrapperCache = new Map<string, StreamServer[]>();
  let errors = 0;
  let processed = 0;

  const statements = await mapLimit(claimed, EPISODE_CONCURRENCY, async (row) => {
    if (!budget.hasCapacity(2, 2_000)) {
      return env.CATALOG_DB.prepare(
        'UPDATE episodes SET fetched = 0, claimed_at = 0 WHERE id = ?',
      ).bind(row.id);
    }
    try {
      if (!row.url) throw new Error('url de serie faltante');
      const endpoint = `${row.url.replace(/\/$/, '')}/episodio/${row.season}/${row.number}`;
      const payload = await fetchJson<unknown>(endpoint, {
        retries: 1,
        timeoutMs: 7_500,
        retryBaseMs: 250,
        maxRetryWaitMs: 1_500,
        budget,
      });
      const extra = parseEpisodePayload(payload, row.url);
      if (!extra) throw new Error('payload de episodio inválido');
      const resolved = extra.servers.length > 0
        ? await resolveServers(extra.servers, {
          referer: row.url,
          budget,
          retries: 1,
          timeoutMs: 7_500,
          wrapperCache,
        })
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
      processed++;
      return env.CATALOG_DB.prepare(
        'UPDATE episodes SET data = ?, fetched = 1, server_count = ?, claimed_at = 0 WHERE id = ?',
      ).bind(JSON.stringify(merged), merged.servers.length, row.id);
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        return env.CATALOG_DB.prepare(
          'UPDATE episodes SET fetched = 0, claimed_at = 0 WHERE id = ?',
        ).bind(row.id);
      }
      errors++;
      processed++;
      console.error(`episodio ${row.title_key} ${row.season}x${row.number}:`, error);
      return env.CATALOG_DB.prepare(
        'UPDATE episodes SET fetched = 1, claimed_at = 0 WHERE id = ?',
      ).bind(row.id);
    }
  });

  if (statements.length) await batchExec(env.CATALOG_DB, statements);
  if (processed > 0 || errors > 0) {
    await env.CATALOG_DB.prepare(
      `UPDATE jobs SET
        processed_episodes = processed_episodes + ?,
        errors = errors + ?,
        updated_at = ?
       WHERE id = ?`,
    ).bind(processed, errors, new Date().toISOString(), job.id).run();
  }

  await tryAdvanceFromEnrichEpisodes(env, job);
  return { busy: false, processed, skipped: 0 };
}

interface TitleJsonRow { type: TitleType; slug: string; data: string }
interface EnrichedEpisodeRow { title_key: string; season: number; number: number; data: string }

/** Compacta un catálogo demasiado grande (> 24 MiB) para respetar el límite de Cloudflare KV sin perder acceso en D1. */
function compactCatalogForKv(catalog: Catalog): Catalog {
  return {
    meta: catalog.meta,
    movies: catalog.movies,
    series: catalog.series.map((s) => ({
      ...s,
      seasons: s.seasons.map((season) => ({
        number: season.number,
        episodes: season.episodes.map((ep) => ({
          ...ep,
          description: null,
          servers: [],
        })),
      })),
    })),
  };
}

/**
 * Publica catálogo, artefactos, manifiesto y meta en KV con protección de tamaño (<= 24 MiB por clave).
 * Para respetar cuota gratuita de KV, solo escribe claves individuales `title:*` cuando hay <= 20 títulos;
 * para catálogos grandes /api/title/:type/:slug consulta D1 automáticamente.
 */
export async function publishCatalog(
  env: Env,
  catalog: Catalog,
  runInfo?: { jobId: string; mode: ScrapeMode },
  options?: { writeTitleKeys?: boolean },
): Promise<CatalogManifest> {
  const artifacts = serializeArtifacts(catalog);
  const encoder = new TextEncoder();
  let compactArtifacts: Record<string, string> | null = null;
  const artifactEntries = Object.entries(artifacts);

  const files = (await mapLimit(artifactEntries, KV_CONCURRENCY, async ([key, rawValue]) => {
    let value = rawValue;
    let encoded = encoder.encode(value);
    if (encoded.length > MAX_KV_VALUE_BYTES) {
      compactArtifacts ??= serializeArtifacts(compactCatalogForKv(catalog));
      const fallback = compactArtifacts[key];
      if (fallback) {
        const fallbackEncoded = encoder.encode(fallback);
        if (fallbackEncoded.length <= MAX_KV_VALUE_BYTES) {
          value = fallback;
          encoded = fallbackEncoded;
        } else {
          // Si incluso compactado supera 24 MiB, se omite este blob (índice y endpoints D1 siguen activos).
          console.warn(`[publishCatalog] Artefacto ${key} excede 24 MiB (${encoded.length} bytes), omitido en KV.`);
          return null;
        }
      }
    }
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    await env.CATALOG_CACHE.put(key, value);
    return {
      key,
      bytes: encoded.length,
      sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    } satisfies ManifestFile;
  })).filter((f): f is ManifestFile => f !== null);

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

async function readAllTitlesPaginated(db: D1Database): Promise<TitleJsonRow[]> {
  const all: TitleJsonRow[] = [];
  for (let offset = 0; ; offset += D1_PAGE_SIZE) {
    const page = await db.prepare(
      'SELECT type, slug, data FROM titles ORDER BY type, slug LIMIT ? OFFSET ?',
    ).bind(D1_PAGE_SIZE, offset).all<TitleJsonRow>();
    const rows = page.results ?? [];
    all.push(...rows);
    if (rows.length < D1_PAGE_SIZE) break;
  }
  return all;
}

async function readAllFetchedEpisodesPaginated(db: D1Database): Promise<EnrichedEpisodeRow[]> {
  const all: EnrichedEpisodeRow[] = [];
  for (let offset = 0; ; offset += D1_PAGE_SIZE) {
    const page = await db.prepare(
      'SELECT title_key, season, number, data FROM episodes WHERE fetched = 1 ORDER BY id LIMIT ? OFFSET ?',
    ).bind(D1_PAGE_SIZE, offset).all<EnrichedEpisodeRow>();
    const rows = page.results ?? [];
    all.push(...rows);
    if (rows.length < D1_PAGE_SIZE) break;
  }
  return all;
}

async function assembleStep(env: Env, job: JobRow): Promise<InternalStepResult> {
  const nowMs = Date.now();
  const staleBefore = nowMs - ASSEMBLE_STALE_MS;
  const claimRes = await env.CATALOG_DB.prepare(
    `UPDATE jobs SET assemble_claimed_at = ?, updated_at = ?
     WHERE id = ? AND phase = 'assemble' AND assemble_claimed_at < ?`,
  ).bind(nowMs, new Date().toISOString(), job.id, staleBefore).run();

  if (getChanges(claimRes) === 0) {
    return { busy: true, processed: 0, skipped: 0 };
  }

  const [titleRows, episodeRows] = await Promise.all([
    readAllTitlesPaginated(env.CATALOG_DB),
    readAllFetchedEpisodesPaginated(env.CATALOG_DB),
  ]);

  const enrichedByKey = new Map<string, Episode>();
  const seriesWithEnriched = new Set<string>();
  for (const row of episodeRows) {
    try {
      const parsed = JSON.parse(row.data) as Episode;
      enrichedByKey.set(`${row.title_key}:${row.season}x${row.number}`, parsed);
      seriesWithEnriched.add(row.title_key);
    } catch { /* ignore corrupted row */ }
  }

  const updatedSeriesStatements: D1PreparedStatement[] = [];
  const titles = titleRows
    .map((r) => {
      try {
        const title = JSON.parse(r.data) as Title;
        const tKey = discoveredKey(title.type, title.slug);
        if (title.type === 'series' && title.seasons.length > 0 && seriesWithEnriched.has(tKey)) {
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
  return { busy: false, processed: all.length, skipped: 0 };
}

export interface ImportCatalogOptions {
  mode?: ScrapeMode;
  startedAt?: string;
  errors?: number;
  reset?: boolean;
  finalize?: boolean;
  titles: Title[];
}

export interface ImportCatalogResult {
  imported: number;
  finalized: boolean;
  meta: CatalogMeta | null;
}

/**
 * Importa títulos pre-extraídos localmente (o desde GitHub Actions) hacia D1 + KV
 * sin ejecutar ningún scrape ni gastar cuota de subrequests en Cloudflare Workers.
 */
export async function importCatalogBatch(
  env: Env,
  options: ImportCatalogOptions,
): Promise<ImportCatalogResult> {
  await ensureSchema(env.CATALOG_DB);
  const mode: ScrapeMode = options.mode === 'lite' || options.mode === 'full' ? options.mode : 'fast';

  if (options.reset) {
    await env.CATALOG_DB.batch([
      env.CATALOG_DB.prepare('DELETE FROM discovered'),
      env.CATALOG_DB.prepare('DELETE FROM titles'),
      env.CATALOG_DB.prepare('DELETE FROM episodes'),
    ]);
  }

  const statements: D1PreparedStatement[] = [];
  let imported = 0;

  for (const rawTitle of options.titles) {
    if (!rawTitle || (rawTitle.type !== 'movie' && rawTitle.type !== 'series') || !rawTitle.slug || !rawTitle.title) {
      continue;
    }
    const cleanServers = Array.isArray(rawTitle.servers)
      ? rawTitle.servers.filter((s) => Boolean(s?.url) && !isEmbedAggregatorUrl(s.url))
      : [];
    const seasons = (Array.isArray(rawTitle.seasons) ? rawTitle.seasons : []).map((season) => ({
      number: Number(season?.number ?? 1) || 1,
      episodes: (Array.isArray(season?.episodes) ? season.episodes : []).map((ep) => ({
        ...ep,
        season: Number(ep?.season ?? season?.number ?? 1) || 1,
        number: Number(ep?.number ?? 1) || 1,
        servers: Array.isArray(ep?.servers)
          ? ep.servers.filter((s) => Boolean(s?.url) && !isEmbedAggregatorUrl(s.url))
          : [],
      })),
    }));
    const rawImages = rawTitle.images && typeof rawTitle.images === 'object' ? rawTitle.images : null;
    const rawRating = rawTitle.rating && typeof rawTitle.rating === 'object' ? rawTitle.rating : null;
    const normalized: Title = {
      ...rawTitle,
      url: rawTitle.url ?? '',
      year: rawTitle.year ?? null,
      synopsis: rawTitle.synopsis ?? null,
      genres: Array.isArray(rawTitle.genres) ? rawTitle.genres : [],
      rating: {
        value: rawRating?.value ?? null,
        raw: rawRating?.raw ?? null,
        scale: 10,
        source: rawRating?.source === 'imdb' ? 'imdb' : 'site',
      },
      images: {
        poster: rawImages?.poster ?? null,
        hero: rawImages?.hero ?? null,
        thumbnail: rawImages?.thumbnail ?? null,
      },
      servers: cleanServers,
      seasons,
      seasonsCount: seasons.length,
      episodesCount: seasons.reduce((acc, s) => acc + s.episodes.length, 0),
    };
    const key = discoveredKey(normalized.type, normalized.slug);
    imported++;
    statements.push(env.CATALOG_DB.prepare(
      `INSERT OR REPLACE INTO titles
        (key, type, slug, url, title, title_norm, year, rating, poster, has_synopsis, server_count, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      key, normalized.type, normalized.slug, normalized.url ?? '', normalized.title,
      normalizeSearch(normalized.title), normalized.year ?? null, normalized.rating.value ?? null,
      normalized.images.poster ?? null, normalized.synopsis ? 1 : 0, normalized.servers.length,
      JSON.stringify(normalized),
    ));

    for (const season of normalized.seasons) {
      for (const ep of season.episodes) {
        if (ep.servers.length > 0) {
          statements.push(env.CATALOG_DB.prepare(
            `INSERT INTO episodes (title_key, season, number, fetched, server_count, data)
             VALUES (?, ?, ?, 1, ?, ?)
             ON CONFLICT(title_key, season, number) DO UPDATE SET
               fetched = 1, server_count = excluded.server_count, data = excluded.data`,
          ).bind(key, ep.season, ep.number, ep.servers.length, JSON.stringify(ep)));
        }
      }
    }
  }

  if (statements.length > 0) {
    await batchExec(env.CATALOG_DB, statements);
  }

  if (!options.finalize) {
    return { imported, finalized: false, meta: null };
  }

  const titleRows = await readAllTitlesPaginated(env.CATALOG_DB);
  const titles = titleRows
    .map((r) => {
      try { return JSON.parse(r.data) as Title; } catch { return null; }
    })
    .filter((t): t is Title => t !== null);
  sortTitles(titles);

  const movies = titles.filter((t) => t.type === 'movie');
  const series = titles.filter((t) => t.type === 'series');
  const all = [...movies, ...series];
  const now = new Date().toISOString();
  const startedAt = options.startedAt || now;
  const rawDuration = new Date(now).getTime() - new Date(startedAt).getTime();
  const durationMs = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;

  const meta: CatalogMeta = {
    schema: `pivote-catalog/${SCHEMA_VERSION}`,
    source: SOURCE_ORIGIN,
    generatedAt: startedAt,
    finishedAt: now,
    durationMs,
    mode,
    counts: {
      movies: movies.length,
      series: series.length,
      total: all.length,
      seasons: all.reduce((sum, t) => sum + t.seasons.length, 0),
      episodes: all.reduce((sum, t) => sum + t.seasons.reduce((a, s) => a + s.episodes.length, 0), 0),
      servers: all.reduce(
        (sum, t) => sum + t.servers.length + t.seasons.reduce((a, s) => a + s.episodes.reduce((b, e) => b + e.servers.length, 0), 0),
        0,
      ),
    },
    coverage: {
      withSynopsis: all.filter((t) => Boolean(t.synopsis)).length,
      withRating: all.filter((t) => t.rating && t.rating.value != null).length,
      withPoster: all.filter((t) => Boolean(t.images && t.images.poster)).length,
      withId: all.filter((t) => Number.isFinite(t.id)).length,
      withEpisodes: series.filter((t) => t.episodesCount > 0).length,
    },
    errors: Number.isFinite(options.errors) ? Number(options.errors) : 0,
  };

  const catalog: Catalog = { meta, movies, series };
  await publishCatalog(env, catalog, { jobId: `local-import-${Date.now().toString(36)}`, mode });
  await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
  return { imported, finalized: true, meta };
}