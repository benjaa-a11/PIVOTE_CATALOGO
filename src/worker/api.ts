/** API pública + endpoints administrativos. Todo en D1/KV (plan gratuito). */

import type { ExecutionContext } from '@cloudflare/workers-types';
import { kvShardKey, SOURCE_ORIGIN } from '../core/config.ts';
import { fetchJson, fetchText } from '../core/http.ts';
import { parseDetail, parseEpisodePayload } from '../core/parse.ts';
import { groupServers, isEmbedAggregatorUrl, resolveServers } from '../core/servers.ts';
import { discoverVixCatalog, isVixUrl, searchVixCatalog } from '../core/vix.ts';
import type { Episode, StreamServer, Title, TitleStub } from '../core/types.ts';
import { KV_KEYS } from './env.ts';
import type { Env } from './env.ts';
import { ADMIN_HTML } from './admin.ts';
import { ensureSchema } from './schema.ts';
import {
  advanceJobDetailed, cancelJob, getJobStatus, importCatalogBatch, listJobs, resumeJob, startJob,
} from './engine.ts';
import {
  bulkDeleteTitles,
  CrudError,
  deleteTitle,
  inferSourceFromUrl,
  previewTitleFromSourceUrl,
  resolveSingleEmbedUrl,
  upsertTitle,
} from './catalog-crud.ts';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

interface IndexedStub {
  item: TitleStub;
  titleNorm: string;
}

interface IndexCacheEntry {
  length: number;
  etag: string;
  entries: IndexedStub[];
}

let indexCache: IndexCacheEntry | null = null;

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const EXPOSED_HEADERS = 'ETag, X-Cache, Content-Length, Content-Type, Cache-Control, Allow';
const DEFAULT_ALLOW_HEADERS =
  'Accept, Authorization, Cache-Control, Content-Type, If-Modified-Since, If-None-Match, Origin, Pragma, Range, X-Requested-With';

function cors(request: Request, _env: Env, isPreflight = false): Record<string, string> {
  const reqHeaders = request.headers.get('Access-Control-Request-Headers')?.trim();
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': reqHeaders || DEFAULT_ALLOW_HEADERS,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Timing-Allow-Origin': '*',
    Vary: isPreflight
      ? 'Origin, Access-Control-Request-Headers, Access-Control-Request-Method'
      : 'Origin',
  };
  if (request.headers.get('Access-Control-Request-Private-Network') === 'true') {
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }
  if (isPreflight) {
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

function json(
  data: unknown,
  request: Request,
  env: Env,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const body = JSON.stringify(data);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    ...SECURITY_HEADERS,
    ...(status >= 400 ? { 'Cache-Control': 'no-store' } : {}),
    ...cors(request, env),
    ...extraHeaders,
  };
  if (request.method === 'HEAD') {
    return new Response(null, { status, headers });
  }
  return new Response(body, { status, headers });
}

function error(
  message: string,
  request: Request,
  env: Env,
  status = 400,
  extraHeaders?: Record<string, string>,
): Response {
  return json({ ok: false, error: message }, request, env, status, extraHeaders);
}

function methodNotAllowed(allow: string, request: Request, env: Env): Response {
  return error('Método no permitido.', request, env, 405, { Allow: allow });
}

function etagFor(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `"${(hash >>> 0).toString(16)}"`;
}

/** RFC 9110 §13.1.2 weak ETag comparison (soporta listas separadas por coma, W/ y *). */
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const normalizedTarget = etag.replace(/^W\//i, '').trim();
  for (const part of header.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === '*') return true;
    if (token.replace(/^W\//i, '').trim() === normalizedTarget) return true;
  }
  return false;
}

async function serveCachedJson(
  env: Env,
  request: Request,
  key: string,
  fallbackName: string,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
  }
  const raw = await env.CATALOG_CACHE.get(key);
  if (!raw) {
    return error(`${fallbackName} no disponible todavía. Ejecuta un scrape primero.`, request, env, 404);
  }
  const etag = etagFor(raw);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    ...SECURITY_HEADERS,
    ETag: etag,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    ...cors(request, env),
  };
  if (matchesIfNoneMatch(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response(raw, { status: 200, headers });
}

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

async function getIndex(env: Env): Promise<IndexedStub[] | null> {
  const cached = await env.CATALOG_CACHE.get(KV_KEYS.index);
  if (!cached) return null;
  const etag = etagFor(cached);
  if (indexCache && indexCache.length === cached.length && indexCache.etag === etag) {
    return indexCache.entries;
  }
  const parsed = safeJsonParse<{ items?: unknown } | null>(cached, null);
  if (!parsed || !Array.isArray(parsed.items)) return null;
  const entries: IndexedStub[] = (parsed.items as TitleStub[])
    .filter((item): item is TitleStub => Boolean(item && typeof item.title === 'string'))
    .map((item) => ({ item, titleNorm: normalize(item.title) }));
  indexCache = { length: cached.length, etag, entries };
  return entries;
}

async function handleSearch(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
  }
  const entries = await getIndex(env);
  if (!entries) return error('Índice no disponible todavía.', request, env, 404);

  const rawType = url.searchParams.get('type')?.trim() ?? '';
  if (rawType && rawType !== 'movie' && rawType !== 'series') {
    return error('Parámetro "type" inválido. Usa "movie" o "series".', request, env, 400);
  }

  const rawSource = url.searchParams.get('source')?.trim().toLowerCase() ?? '';
  if (rawSource && rawSource !== 'pelisplushd' && rawSource !== 'vix' && rawSource !== 'manual') {
    return error('Parámetro "source" inválido. Usa "pelisplushd", "vix" o "manual".', request, env, 400);
  }

  const rawYear = url.searchParams.get('year')?.trim() ?? '';
  if (rawYear && !/^\d{4}$/.test(rawYear)) {
    return error('Parámetro "year" inválido. Debe ser un año de 4 dígitos.', request, env, 400);
  }

  const rawSort = url.searchParams.get('sort')?.trim() ?? '';
  if (rawSort && rawSort !== 'title' && rawSort !== 'rating' && rawSort !== 'year') {
    return error('Parámetro "sort" inválido. Usa "title", "rating" o "year".', request, env, 400);
  }

  const rawLimit = url.searchParams.get('limit')?.trim() ?? '';
  let limit = 20;
  if (rawLimit) {
    const parsed = Number(rawLimit);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
      return error('Parámetro "limit" inválido. Debe ser un entero positivo.', request, env, 400);
    }
    limit = Math.min(parsed, 100);
  }

  const rawOffset = url.searchParams.get('offset')?.trim() ?? '';
  let offset = 0;
  if (rawOffset) {
    const parsed = Number(rawOffset);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      return error('Parámetro "offset" inválido. Debe ser un entero >= 0.', request, env, 400);
    }
    offset = parsed;
  }

  const q = normalize(url.searchParams.get('q')?.trim() ?? '');
  const genreFilter = normalize(url.searchParams.get('genre')?.trim() ?? '');
  const yearNum = rawYear ? Number(rawYear) : null;

  let filtered = entries;
  if (rawType === 'movie' || rawType === 'series') {
    filtered = filtered.filter((e) => e.item.type === rawType);
  }
  if (rawSource) {
    filtered = filtered.filter((e) => inferSourceFromUrl(e.item.url, e.item.source) === rawSource);
  }
  if (yearNum !== null) {
    filtered = filtered.filter((e) => e.item.year === yearNum);
  }
  if (genreFilter) {
    filtered = filtered.filter((e) =>
      Array.isArray(e.item.genres) && e.item.genres.some((g) => normalize(g) === genreFilter));
  }

  let items: TitleStub[];
  if (q) {
    items = filtered
      .map((entry) => {
        const titleScore = entry.titleNorm.indexOf(q);
        if (titleScore >= 0) return { item: entry.item, score: titleScore };
        const slugScore = normalize(entry.item.slug || '').indexOf(q);
        return { item: entry.item, score: slugScore >= 0 ? 1000 + slugScore : -1 };
      })
      .filter(({ score }) => score >= 0)
      .sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title, 'es'))
      .map(({ item }) => item);
  } else {
    items = filtered.map((e) => e.item);
    if (rawSort === 'rating') {
      items = [...items].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title, 'es'));
    } else if (rawSort === 'year') {
      items = [...items].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title, 'es'));
    } else if (rawSort === 'title') {
      items = [...items].sort((a, b) => a.title.localeCompare(b.title, 'es'));
    }
  }

  const pageItems = items.slice(offset, offset + limit);
  return json({
    query: q || null,
    total: items.length,
    offset,
    limit,
    hasMore: offset + pageItems.length < items.length,
    items: pageItems,
  }, request, env, 200, {
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
  });
}

function jobView(job: NonNullable<Awaited<ReturnType<typeof getJobStatus>>>) {
  const parsedMeta = safeJsonParse<Record<string, unknown> | null>(job.meta, null);
  const lastError = parsedMeta && typeof parsedMeta.error === 'string' ? parsedMeta.error : null;
  const maxMovie = Math.max(0, job.max_movie_pages);
  const maxSeries = Math.max(0, job.max_series_pages);
  return {
    jobId: job.id,
    mode: job.mode,
    phase: job.phase,
    status: job.finished === 1 ? (job.phase === 'done' ? 'complete' : job.phase) : 'running',
    pageLimit: job.page_limit ?? 0,
    incremental: job.incremental === 1,
    startedAt: job.started_at,
    updatedAt: job.updated_at,
    pages: {
      movie: maxMovie > 0 ? Math.min(maxMovie, Math.max(0, job.movie_page - 1)) : 0,
      maxMovie,
      series: maxSeries > 0 ? Math.min(maxSeries, Math.max(0, job.series_page - 1)) : 0,
      maxSeries,
      done: job.discover_done_pages ?? 0,
    },
    discovered: {
      movies: job.discovered_movie,
      series: job.discovered_series,
    },
    processed: {
      titles: job.processed_titles,
      episodes: job.processed_episodes,
      totalEpisodes: job.total_episodes ?? 0,
    },
    errors: job.errors,
    lastError,
    finished: job.finished === 1,
    meta: lastError ? null : parsedMeta,
  };
}

/** Endpoints de control de scrape (acceso libre, sin token requerido). */
async function handleAdmin(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  const parts = url.pathname.split('/').filter(Boolean);
  const method = request.method;
  const isRead = method === 'GET' || method === 'HEAD';

  // GET /api/admin/verify -> compatibilidad (acceso libre)
  if (parts.length === 3 && parts[1] === 'admin' && parts[2] === 'verify') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    return json({ ok: true, authenticated: true, openAccess: true }, request, env, 200, noStore);
  }

  // GET/POST /api/scrape -> historial de jobs o crear job manual
  if (parts.length === 2 && parts[1] === 'scrape') {
    if (isRead) {
      const jobs = await listJobs(env, 20);
      return json({ ok: true, jobs: jobs.map(jobView) }, request, env, 200, noStore);
    }
    if (method !== 'POST') {
      return methodNotAllowed('GET, HEAD, POST, OPTIONS', request, env);
    }

    let body: { mode?: unknown; pageLimit?: unknown; incremental?: unknown } = {};
    const rawBody = (await request.text()).trim();
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return error('El cuerpo JSON debe ser un objeto.', request, env, 400, noStore);
        }
        body = parsed as { mode?: unknown; pageLimit?: unknown; incremental?: unknown };
      } catch {
        return error('Cuerpo JSON inválido.', request, env, 400, noStore);
      }
    }

    if (body.mode !== undefined && body.mode !== 'full' && body.mode !== 'lite' && body.mode !== 'fast') {
      return error('Modo inválido. Usa "fast", "lite" o "full".', request, env, 400, noStore);
    }
    const mode = body.mode === 'fast' ? 'fast' : (body.mode === 'lite' ? 'lite' : 'full');
    const incremental = body.incremental === true || body.incremental === 1 || body.incremental === '1';

    let pageLimit = 0;
    if (body.pageLimit !== undefined && body.pageLimit !== null && body.pageLimit !== '') {
      const rawLimit = Number(body.pageLimit);
      if (!Number.isFinite(rawLimit) || rawLimit < 0) {
        return error('Parámetro "pageLimit" inválido.', request, env, 400, noStore);
      }
      pageLimit = rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 0;
    }

    const state = safeJsonParse<{ status?: string; activeJobId?: string }>(
      await env.CATALOG_CACHE.get(KV_KEYS.state),
      {},
    );
    if (state.status === 'running') {
      return error(`Ya hay un scrape activo (${state.activeJobId ?? 'desconocido'}).`, request, env, 409, noStore);
    }

    try {
      const started = await startJob(env, request, ctx, mode, pageLimit, incremental);
      return json({
        ok: true,
        jobId: started.jobId,
        mode,
        pageLimit,
        incremental,
        status: 'running',
        statusUrl: `/api/scrape/${started.jobId}`,
        stepUrl: `/api/scrape/${started.jobId}/step`,
        job: jobView(started.job),
        note: 'El scrape soporta ejecución paralela en múltiples carriles mediante POST /api/scrape/:id/step.',
      }, request, env, 202, noStore);
    } catch (failure) {
      await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
      return error(`No se pudo iniciar el job: ${String(failure)}`, request, env, 500, noStore);
    }
  }

  // GET /api/scrape/:id -> estado del job en D1
  if (parts.length === 3 && parts[1] === 'scrape') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    const job = await getJobStatus(env, parts[2]!);
    if (!job) return error('Job no encontrado.', request, env, 404, noStore);
    return json({ ok: true, job: jobView(job) }, request, env, 200, noStore);
  }

  // POST /api/scrape/:id/step -> ejecuta una unidad de trabajo (seguro en paralelo)
  if (parts.length === 4 && parts[1] === 'scrape' && parts[3] === 'step') {
    if (method !== 'POST') return methodNotAllowed('POST, OPTIONS', request, env);
    const result = await advanceJobDetailed(env, parts[2]!);
    if (!result) return error('Job no encontrado.', request, env, 404, noStore);
    return json({
      ok: true,
      jobId: result.job.id,
      done: result.job.finished === 1,
      busy: result.busy,
      metrics: result.metrics,
      job: jobView(result.job),
    }, request, env, 200, noStore);
  }

  // POST /api/scrape/:id/cancel -> cancelación manual
  if (parts.length === 4 && parts[1] === 'scrape' && parts[3] === 'cancel') {
    if (method !== 'POST') return methodNotAllowed('POST, OPTIONS', request, env);
    const cancelled = await cancelJob(env, parts[2]!);
    if (!cancelled) return error('Job no encontrado.', request, env, 404, noStore);
    return json({ ok: true, jobId: parts[2], status: 'cancelled' }, request, env, 200, noStore);
  }

  // POST /api/scrape/:id/resume -> reanudar job cancelado/fallido/detenido
  if (parts.length === 4 && parts[1] === 'scrape' && parts[3] === 'resume') {
    if (method !== 'POST') return methodNotAllowed('POST, OPTIONS', request, env);
    const state = safeJsonParse<{ status?: string; activeJobId?: string }>(
      await env.CATALOG_CACHE.get(KV_KEYS.state),
      {},
    );
    if (state.status === 'running' && state.activeJobId && state.activeJobId !== parts[2]) {
      return error(`Ya hay otro scrape activo (${state.activeJobId}).`, request, env, 409, noStore);
    }
    const resumed = await resumeJob(env, request, ctx, parts[2]!);
    if (!resumed) return error('Job no encontrado o ya finalizado.', request, env, 404, noStore);
    return json({
      ok: true,
      jobId: parts[2],
      status: 'running',
      stepUrl: `/api/scrape/${parts[2]}/step`,
      job: jobView(resumed),
    }, request, env, 200, noStore);
  }

  return error('Ruta no reconocida.', request, env, 404, noStore);
}

/** Paso genérico POST /api/scrape/step con { jobId } en el cuerpo. */
async function handleStep(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  let body: { jobId?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* inválido */ }
  if (!body.jobId) return error('jobId requerido.', request, env, 400, noStore);

  const result = await advanceJobDetailed(env, body.jobId);
  if (!result) return error('Job no encontrado.', request, env, 404, noStore);
  return json({
    ok: true,
    advanced: body.jobId,
    done: result.job.finished === 1,
    busy: result.busy,
    metrics: result.metrics,
    job: jobView(result.job),
  }, request, env, 200, noStore);
}

/** Importa catálogo generado localmente (sin gastar cuota de scrape en Cloudflare). */
async function handleImport(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const raw = (await request.text()).trim();
  if (!raw) return error('Cuerpo JSON vacío.', request, env, 400, noStore);

  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return error('El cuerpo debe ser un objeto JSON.', request, env, 400, noStore);
    }
    parsed = obj as Record<string, unknown>;
  } catch {
    return error('Cuerpo JSON inválido.', request, env, 400, noStore);
  }

  let titles: Title[] = [];
  let mode: 'fast' | 'lite' | 'full' = 'fast';
  let startedAt: string | undefined;
  let errorsCount = 0;
  let reset = false;
  let finalize = true;

  if (Array.isArray(parsed.titles)) {
    titles = parsed.titles as Title[];
    const rawMode = parsed.mode;
    mode = rawMode === 'full' || rawMode === 'lite' ? rawMode : 'fast';
    startedAt = typeof parsed.startedAt === 'string' ? parsed.startedAt : undefined;
    errorsCount = Number(parsed.errors ?? 0) || 0;
    reset = Boolean(parsed.reset);
    finalize = parsed.finalize !== undefined ? Boolean(parsed.finalize) : true;
  } else if (Array.isArray(parsed.movies) || Array.isArray(parsed.series)) {
    const movies = Array.isArray(parsed.movies) ? (parsed.movies as Title[]) : [];
    const series = Array.isArray(parsed.series) ? (parsed.series as Title[]) : [];
    titles = [...movies, ...series];
    const metaObj = parsed.meta && typeof parsed.meta === 'object' ? (parsed.meta as Record<string, unknown>) : null;
    const rawMode = metaObj?.mode ?? parsed.mode;
    mode = rawMode === 'full' || rawMode === 'lite' ? rawMode : 'fast';
    startedAt = typeof metaObj?.generatedAt === 'string' ? metaObj.generatedAt : undefined;
    errorsCount = Number(metaObj?.errors ?? 0) || 0;
    reset = parsed.reset !== undefined ? Boolean(parsed.reset) : true;
    finalize = parsed.finalize !== undefined ? Boolean(parsed.finalize) : true;
  } else {
    return error('Formato inválido: envía { titles: [...] } o { movies: [...], series: [...] }.', request, env, 400, noStore);
  }

  const res = await importCatalogBatch(env, {
    mode,
    startedAt,
    errors: errorsCount,
    reset,
    finalize,
    titles,
  });

  return json({
    ok: true,
    imported: res.imported,
    finalized: res.finalized,
    meta: res.meta,
  }, request, env, 200, noStore);
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  const raw = (await request.text()).trim();
  if (!raw) throw new CrudError('Cuerpo JSON vacío.', 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CrudError('Cuerpo JSON inválido.', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CrudError('El cuerpo debe ser un objeto JSON.', 400);
  }
  return parsed as Record<string, unknown>;
}

async function handleCreateTitle(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const body = await parseJsonObject(request);
  const allowOverwrite = body.allowOverwrite === true;
  const result = await upsertTitle(env, body, { mode: 'create', allowOverwrite });
  indexCache = null;
  return json({
    ok: true,
    created: result.created,
    title: result.title,
    meta: result.meta,
  }, request, env, result.created ? 201 : 200, noStore);
}

async function handleUpdateTitle(
  request: Request,
  env: Env,
  type: 'movie' | 'series',
  slug: string,
): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  const body = await parseJsonObject(request);
  const result = await upsertTitle(env, body, {
    mode: 'update',
    targetType: type,
    targetSlug: slug,
  });
  indexCache = null;
  return json({
    ok: true,
    updated: true,
    previousSlug: result.previousSlug ?? null,
    title: result.title,
    meta: result.meta,
  }, request, env, 200, noStore);
}

async function handleDeleteTitle(
  request: Request,
  env: Env,
  type: 'movie' | 'series',
  slug: string,
): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  const result = await deleteTitle(env, type, slug);
  indexCache = null;
  if (!result.deleted) {
    return error(`No se encontró ${type}/${slug}.`, request, env, 404, noStore);
  }
  return json({
    ok: true,
    deleted: true,
    type: result.type,
    slug: result.slug,
    meta: result.meta,
  }, request, env, 200, noStore);
}

async function handleBulkDelete(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const body = await parseJsonObject(request);
  if (!Array.isArray(body.items)) {
    throw new CrudError('Envía { items: [{ type, slug }, ...] }.', 400);
  }
  const targets = body.items
    .filter((item): item is { type: 'movie' | 'series'; slug: string } =>
      Boolean(item && typeof item === 'object'
        && ((item as Record<string, unknown>).type === 'movie' || (item as Record<string, unknown>).type === 'series')
        && typeof (item as Record<string, unknown>).slug === 'string'));
  const result = await bulkDeleteTitles(env, targets);
  indexCache = null;
  return json({
    ok: true,
    deletedCount: result.deletedCount,
    missingCount: result.missingCount,
    meta: result.meta,
  }, request, env, 200, noStore);
}

async function handleResolveEmbedTool(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const body = await parseJsonObject(request);
  if (typeof body.url !== 'string' || !body.url.trim()) {
    throw new CrudError('Envía { url: "https://embed69.org/f/..." }.', 400);
  }
  const resolved = await resolveSingleEmbedUrl(body.url);
  return json({
    ok: true,
    count: resolved.servers.length,
    imdbId: resolved.imdbId,
    notFound: resolved.notFound,
    servers: resolved.servers,
  }, request, env, 200, noStore);
}

async function handleImportUrlTool(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const body = await parseJsonObject(request);
  if (typeof body.url !== 'string' || !body.url.trim()) {
    throw new CrudError('Envía { url: "https://pelisplushd.bz/... o https://vix.com/es-es/detail/..." }.', 400);
  }
  const maxSeasons = typeof body.maxSeasons === 'number' && Number.isFinite(body.maxSeasons)
    ? Math.max(0, Math.min(30, Math.floor(body.maxSeasons)))
    : undefined;
  const title = await previewTitleFromSourceUrl(body.url, { maxSeasons });
  return json({
    ok: true,
    title,
  }, request, env, 200, noStore);
}

async function handleVixSearchTool(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
  }
  const q = url.searchParams.get('q')?.trim() ?? '';
  if (!q) {
    return error('Parámetro "q" requerido para buscar en ViX.', request, env, 400);
  }
  const rawType = url.searchParams.get('type')?.trim() ?? '';
  if (rawType && rawType !== 'movie' && rawType !== 'series') {
    return error('Parámetro "type" inválido. Usa "movie" o "series".', request, env, 400);
  }
  const rawLimit = Number(url.searchParams.get('limit') || 24);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(40, Math.floor(rawLimit))) : 24;
  const after = url.searchParams.get('after')?.trim() || null;

  try {
    const res = await searchVixCatalog(q, {
      limit,
      after,
      type: rawType as '' | 'movie' | 'series',
    });
    return json({ ok: true, query: q, ...res }, request, env, 200, {
      'Cache-Control': 'public, max-age=120',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return error(`No se pudo consultar ViX (${msg}).`, request, env, 502);
  }
}

const ALLOWED_VIX_HUBS = new Set([
  '/ondemand',
  '/ondemand/peliculas',
  '/ondemand/series',
  '/ondemand/novelas',
  '/ondemand/comedia',
  '/ondemand/romance',
  '/ondemand/cine',
]);

async function handleVixBrowseTool(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
  }
  const rawHub = url.searchParams.get('hub')?.trim() || '/ondemand';
  const hub = ALLOWED_VIX_HUBS.has(rawHub) ? rawHub : '/ondemand';
  const rawType = url.searchParams.get('type')?.trim() ?? '';
  if (rawType && rawType !== 'movie' && rawType !== 'series') {
    return error('Parámetro "type" inválido. Usa "movie" o "series".', request, env, 400);
  }
  const rawLimit = Number(url.searchParams.get('limit') || 36);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(80, Math.floor(rawLimit))) : 36;

  try {
    const items = await discoverVixCatalog({
      hubs: [hub],
      maxCarousels: 3,
      maxCarouselPages: 1,
      includeGenres: false,
    });
    const filtered = rawType ? items.filter((i) => i.type === rawType) : items;
    return json({
      ok: true,
      hub,
      total: filtered.length,
      items: filtered.slice(0, limit),
    }, request, env, 200, {
      'Cache-Control': 'public, max-age=300',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return error(`No se pudo explorar ViX (${msg}).`, request, env, 502);
  }
}

async function handleVixImportTool(request: Request, env: Env): Promise<Response> {
  const noStore = { 'Cache-Control': 'no-store' };
  if (request.method !== 'POST') {
    return methodNotAllowed('POST, OPTIONS', request, env);
  }
  const body = await parseJsonObject(request);
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  if (!rawUrl || !isVixUrl(rawUrl)) {
    throw new CrudError('Envía una URL válida de ViX (ej. https://vix.com/es-es/detail/series-502).', 400);
  }
  const save = body.save === true;
  const maxSeasons = typeof body.maxSeasons === 'number' && Number.isFinite(body.maxSeasons)
    ? Math.max(0, Math.min(30, Math.floor(body.maxSeasons)))
    : 20;

  const preview = await previewTitleFromSourceUrl(rawUrl, { maxSeasons });
  if (!save) {
    return json({ ok: true, saved: false, title: preview }, request, env, 200, noStore);
  }

  const result = await upsertTitle(env, preview as unknown as Record<string, unknown>, {
    mode: 'create',
    allowOverwrite: true,
  });
  indexCache = null;
  return json({
    ok: true,
    saved: true,
    created: result.created,
    title: result.title,
    meta: result.meta,
  }, request, env, result.created ? 201 : 200, noStore);
}

async function handleGenres(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
  }
  const entries = await getIndex(env);
  const counts = new Map<string, number>();
  for (const entry of entries ?? []) {
    for (const g of entry.item.genres ?? []) {
      const clean = g.trim();
      if (!clean) continue;
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  const genres = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))
    .map(([name, count]) => ({ name, count }));
  return json({ ok: true, total: genres.length, genres }, request, env, 200, {
    'Cache-Control': 'public, max-age=120, stale-while-revalidate=600',
  });
}

async function loadTitleRecord(
  env: Env,
  type: 'movie' | 'series',
  slug: string,
): Promise<{ raw: string; title: Title | null; fromKvKey: boolean } | null> {
  const kvKey = `title:${type}:${slug}`;
  const kvRaw = await env.CATALOG_CACHE.get(kvKey);
  if (kvRaw) {
    return { raw: kvRaw, title: safeJsonParse<Title | null>(kvRaw, null), fromKvKey: true };
  }

  // Lectura directa desde los 64 shards completos de KV (incluye todos los episodios y servidores reales).
  const shardRaw = await env.CATALOG_CACHE.get(kvShardKey(type, slug));
  if (shardRaw) {
    const shardMap = safeJsonParse<Record<string, Title> | null>(shardRaw, null);
    const fromShard = shardMap?.[`${type}:${slug}`] ?? null;
    if (fromShard) {
      return { raw: JSON.stringify(fromShard), title: fromShard, fromKvKey: true };
    }
  }

  try {
    const row = await env.CATALOG_DB
      .prepare('SELECT data FROM titles WHERE key = ?')
      .bind(`${type}:${slug}`)
      .first<{ data: string }>();
    if (row?.data) {
      return { raw: row.data, title: safeJsonParse<Title | null>(row.data, null), fromKvKey: false };
    }
  } catch { /* tabla aún no inicializada */ }

  const sectionRaw = await env.CATALOG_CACHE.get(type === 'movie' ? KV_KEYS.movies : KV_KEYS.series);
  const parsed = safeJsonParse<{ items?: Title[] } | null>(sectionRaw, null);
  const found = parsed?.items?.find((item) => item.slug === slug);
  if (found) {
    return { raw: JSON.stringify(found), title: found, fromKvKey: false };
  }
  return null;
}

function hasResolvedServers(servers: StreamServer[] | undefined): boolean {
  return Array.isArray(servers)
    && servers.length > 0
    && servers.every((s) => Boolean(s?.url) && !isEmbedAggregatorUrl(s.url));
}

function filterServersByQuery(
  servers: StreamServer[],
  url: URL,
): { ok: true; servers: StreamServer[] } | { ok: false; message: string } {
  const rawKind = url.searchParams.get('kind')?.trim().toLowerCase() ?? '';
  if (rawKind && rawKind !== 'stream' && rawKind !== 'download') {
    return { ok: false, message: 'Parámetro "kind" inválido. Usa "stream" o "download".' };
  }
  const rawLang = url.searchParams.get('lang')?.trim().toUpperCase() ?? '';
  let out = servers;
  if (rawKind) {
    out = out.filter((s) => (s.kind ?? 'stream') === rawKind);
  }
  if (rawLang) {
    out = out.filter((s) => (s.language ?? '').toUpperCase() === rawLang);
  }
  return { ok: true, servers: out };
}

function cachedJsonResponse(
  payload: unknown,
  request: Request,
  env: Env,
  cacheControl: string,
  extraHeaders?: Record<string, string>,
): Response {
  const raw = JSON.stringify(payload);
  const etag = etagFor(raw);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    ...SECURITY_HEADERS,
    ETag: etag,
    'Cache-Control': cacheControl,
    ...cors(request, env),
    ...extraHeaders,
  };
  if (cacheControl !== 'no-store' && matchesIfNoneMatch(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response(raw, { status: 200, headers });
}

/** Sirve ficha individual desde KV, o con respaldo en D1 y artefactos de sección. */
async function serveTitle(
  env: Env,
  request: Request,
  type: 'movie' | 'series',
  slug: string,
): Promise<Response> {
  const loaded = await loadTitleRecord(env, type, slug);
  if (!loaded) {
    return error('Título no disponible todavía. Ejecuta un scrape primero.', request, env, 404);
  }

  const raw = loaded.raw;
  const etag = etagFor(raw);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    ...SECURITY_HEADERS,
    ETag: etag,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    ...cors(request, env),
  };
  if (matchesIfNoneMatch(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response(raw, { status: 200, headers });
}

/**
 * Sirve los servidores reales resueltos de un episodio (/api/episode/:slug/:season/:episode).
 * Usa caché en D1 si ya fueron extraídos o los resuelve en vivo bajo demanda (incl. modo lite).
 */
async function serveEpisode(
  env: Env,
  request: Request,
  url: URL,
  slug: string,
  season: number,
  episodeNumber: number,
): Promise<Response> {
  const refresh = url.searchParams.get('refresh') === '1';
  const titleKey = `series:${slug}`;
  const seriesUrl = `${SOURCE_ORIGIN}/serie/${encodeURIComponent(slug)}`;

  let episodeData: Episode | null = null;
  let resolvedFromCache = false;

  if (!refresh) {
    try {
      const row = await env.CATALOG_DB
        .prepare('SELECT id, data, fetched FROM episodes WHERE title_key = ? AND season = ? AND number = ?')
        .bind(titleKey, season, episodeNumber)
        .first<{ id: number; data: string; fetched: number }>();
      if (row?.data) {
        const parsed = safeJsonParse<Episode | null>(row.data, null);
        if (parsed) {
          episodeData = parsed;
          if (row.fetched === 1 && hasResolvedServers(parsed.servers)) {
            resolvedFromCache = true;
          }
        }
      }
    } catch { /* tabla aún no inicializada */ }

    if (!resolvedFromCache) {
      const titleLoaded = await loadTitleRecord(env, 'series', slug);
      const isVixTitle = Boolean(
        titleLoaded?.title && (titleLoaded.title.source === 'vix' || isVixUrl(titleLoaded.title.url)),
      );
      const fromTitle = titleLoaded?.title?.seasons
        ?.find((s) => s.number === season)
        ?.episodes.find((ep) => ep.number === episodeNumber);
      if (fromTitle) {
        episodeData = episodeData ?? fromTitle;
        if (hasResolvedServers(fromTitle.servers) || isVixTitle) {
          episodeData = fromTitle;
          resolvedFromCache = true;
        }
      } else if (isVixTitle) {
        return error('Episodio no encontrado en la serie de ViX.', request, env, 404);
      }
    }
  }

  if (!resolvedFromCache) {
    try {
      const endpoint = `${seriesUrl}/episodio/${season}/${episodeNumber}`;
      const payload = await fetchJson<unknown>(endpoint, { retries: 2, timeoutMs: 12_000 });
      const extra = parseEpisodePayload(payload, seriesUrl);
      if (!extra) {
        return error('Episodio no encontrado en el origen.', request, env, 404);
      }
      const resolved = extra.servers.length > 0
        ? await resolveServers(extra.servers, { referer: seriesUrl })
        : { servers: [], imdbId: extra.imdbId ?? null };

      const base: Episode = episodeData ?? {
        season,
        number: episodeNumber,
        title: `Episodio ${episodeNumber}`,
        description: null,
        image: null,
        duration: null,
        premiere: false,
        url: `${seriesUrl}#s${season}-e${episodeNumber}`,
        hash: `#s${season}-e${episodeNumber}`,
        servers: [],
      };
      episodeData = {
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

      try {
        await ensureSchema(env.CATALOG_DB);
        await env.CATALOG_DB.prepare(
          `INSERT INTO episodes (title_key, season, number, fetched, server_count, data)
           VALUES (?, ?, ?, 1, ?, ?)
           ON CONFLICT(title_key, season, number) DO UPDATE SET
             fetched = 1, server_count = excluded.server_count, data = excluded.data`,
        ).bind(titleKey, season, episodeNumber, episodeData.servers.length, JSON.stringify(episodeData)).run();
      } catch { /* no bloquear respuesta si D1 no está listo */ }
    } catch (err) {
      if (!episodeData) {
        const msg = err instanceof Error ? err.message : String(err);
        return error(`No se pudieron resolver los servidores del episodio (${msg}).`, request, env, 502);
      }
    }
  }

  const filtered = filterServersByQuery(episodeData?.servers ?? [], url);
  if (!filtered.ok) return error(filtered.message, request, env, 400);
  const grouped = groupServers(filtered.servers);

  return cachedJsonResponse({
    ok: true,
    slug,
    season,
    episode: episodeNumber,
    title: episodeData?.title ?? `Episodio ${episodeNumber}`,
    description: episodeData?.description ?? null,
    image: episodeData?.image ?? null,
    duration: episodeData?.duration ?? null,
    premiere: Boolean(episodeData?.premiere),
    imdbId: episodeData?.imdbId ?? null,
    url: episodeData?.url ?? `${seriesUrl}#s${season}-e${episodeNumber}`,
    count: grouped.servers.length,
    streamsCount: grouped.streams.length,
    downloadsCount: grouped.downloads.length,
    languages: grouped.languages,
    servers: grouped.servers,
    streams: grouped.streams,
    downloads: grouped.downloads,
    byLanguage: grouped.byLanguage,
  }, request, env, refresh ? 'no-store' : 'public, max-age=300, stale-while-revalidate=3600', {
    'X-Cache': resolvedFromCache ? 'HIT' : 'MISS',
  });
}

/**
 * Sirve los servidores reales de una película o el mapa de servidores de una serie.
 * Soporta ?lang=LAT, ?kind=stream|download, ?refresh=1 y (en series) ?season=1&episode=1.
 */
async function serveTitleServers(
  env: Env,
  request: Request,
  url: URL,
  type: 'movie' | 'series',
  slug: string,
): Promise<Response> {
  if (type === 'series') {
    const rawSeason = url.searchParams.get('season');
    const rawEpisode = url.searchParams.get('episode');
    if (rawSeason !== null || rawEpisode !== null) {
      const s = Number(rawSeason);
      const e = Number(rawEpisode);
      if (!Number.isInteger(s) || s < 1 || !Number.isInteger(e) || e < 1) {
        return error('Parámetros "season" y "episode" deben ser enteros positivos.', request, env, 400);
      }
      return serveEpisode(env, request, url, slug, s, e);
    }

    const loaded = await loadTitleRecord(env, 'series', slug);
    if (!loaded?.title) {
      return error('Serie no encontrada. Ejecuta un scrape primero o usa /api/episode/:slug/:season/:episode.', request, env, 404);
    }
    const title = loaded.title;
    const epOverlay = new Map<string, Episode>();
    try {
      const rows = await env.CATALOG_DB
        .prepare('SELECT season, number, data FROM episodes WHERE title_key = ? AND fetched = 1')
        .bind(`series:${slug}`)
        .all<{ season: number; number: number; data: string }>();
      for (const r of rows.results ?? []) {
        const parsed = safeJsonParse<Episode | null>(r.data, null);
        if (parsed) epOverlay.set(`${r.season}x${r.number}`, parsed);
      }
    } catch { /* sin overlay D1 */ }

    let totalServers = 0;
    let resolvedEpisodes = 0;
    const seasonsOut = [];
    for (const season of title.seasons ?? []) {
      const epsOut = [];
      for (const ep of season.episodes ?? []) {
        const current = epOverlay.get(`${ep.season}x${ep.number}`) ?? ep;
        const filtered = filterServersByQuery(current.servers ?? [], url);
        if (!filtered.ok) return error(filtered.message, request, env, 400);
        const grouped = groupServers(filtered.servers);
        if (grouped.servers.length > 0) resolvedEpisodes++;
        totalServers += grouped.servers.length;
        epsOut.push({
          season: current.season,
          episode: current.number,
          title: current.title,
          duration: current.duration,
          imdbId: current.imdbId ?? null,
          endpoint: `/api/episode/${encodeURIComponent(slug)}/${current.season}/${current.number}`,
          count: grouped.servers.length,
          streamsCount: grouped.streams.length,
          downloadsCount: grouped.downloads.length,
          languages: grouped.languages,
          servers: grouped.servers,
          streams: grouped.streams,
          downloads: grouped.downloads,
        });
      }
      seasonsOut.push({ number: season.number, episodes: epsOut });
    }

    return cachedJsonResponse({
      ok: true,
      type: 'series',
      slug: title.slug,
      title: title.title,
      imdbId: title.imdbId ?? null,
      seasonsCount: seasonsOut.length,
      episodesCount: title.episodesCount,
      resolvedEpisodes,
      totalServers,
      seasons: seasonsOut,
    }, request, env, 'public, max-age=300, stale-while-revalidate=3600');
  }

  // Película
  const refresh = url.searchParams.get('refresh') === '1';
  const loaded = await loadTitleRecord(env, 'movie', slug);
  let title = loaded?.title ?? null;
  let servers: StreamServer[] = title?.servers ?? [];
  let imdbId: string | null = title?.imdbId ?? null;
  let cached = false;

  const isVixMovie = Boolean(title && (title.source === 'vix' || isVixUrl(title.url)));
  if ((!refresh && hasResolvedServers(servers)) || isVixMovie) {
    cached = true;
  } else {
    try {
      const movieUrl = title?.url || `${SOURCE_ORIGIN}/pelicula/${encodeURIComponent(slug)}`;
      const rawToResolve = !refresh && servers.length > 0
        ? servers
        : parseDetail(await fetchText(movieUrl, { retries: 2, timeoutMs: 12_000 }), movieUrl).servers;
      const resolved = await resolveServers(rawToResolve, { referer: movieUrl });
      servers = resolved.servers;
      imdbId = resolved.imdbId ?? imdbId;

      if (title && servers.length > 0) {
        const updated: Title = { ...title, servers, ...(imdbId ? { imdbId } : {}) };
        title = updated;
        try {
          await env.CATALOG_DB
            .prepare('UPDATE titles SET data = ?, server_count = ? WHERE key = ?')
            .bind(JSON.stringify(updated), servers.length, `movie:${slug}`)
            .run();
        } catch { /* ignore */ }
        if (loaded?.fromKvKey) {
          try {
            await env.CATALOG_CACHE.put(`title:movie:${slug}`, JSON.stringify(updated));
          } catch { /* ignore */ }
        }
      }
    } catch (err) {
      if (!title) {
        const msg = err instanceof Error ? err.message : String(err);
        return error(`No se pudieron resolver los servidores de la película (${msg}).`, request, env, 502);
      }
    }
  }

  const filtered = filterServersByQuery(servers, url);
  if (!filtered.ok) return error(filtered.message, request, env, 400);
  const grouped = groupServers(filtered.servers);

  return cachedJsonResponse({
    ok: true,
    type: 'movie',
    slug,
    title: title?.title ?? slug,
    imdbId,
    count: grouped.servers.length,
    streamsCount: grouped.streams.length,
    downloadsCount: grouped.downloads.length,
    languages: grouped.languages,
    servers: grouped.servers,
    streams: grouped.streams,
    downloads: grouped.downloads,
    byLanguage: grouped.byLanguage,
  }, request, env, refresh ? 'no-store' : 'public, max-age=300, stale-while-revalidate=3600', {
    'X-Cache': cached ? 'HIT' : 'MISS',
  });
}

async function routeRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const isRead = method === 'GET' || method === 'HEAD';

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...cors(request, env, true) } });
  }

  if (path === '/favicon.ico') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...cors(request, env) } });
  }

  if (path === '/admin' || (path === '/' && isRead && (request.headers.get('Accept') ?? '').includes('text/html'))) {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    const headers: Record<string, string> = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
      ...cors(request, env),
    };
    return new Response(method === 'HEAD' ? null : ADMIN_HTML, { status: 200, headers });
  }

  if (path === '/' || path === '/health') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    return json({
      ok: true,
      service: 'Pivote · Multi-Source Catalog API (Pelisplushd + ViX)',
      version: '2.1.0',
      mode: 'cms-studio-and-scraper',
      sources: ['pelisplushd', 'vix', 'manual'],
      cors: '*',
      openAccess: true,
      storage: 'D1 + KV 64-shard (free plan)',
      endpoints: [
        'GET /api/meta', 'GET /api/status', 'GET /api/search?q=&genre=&type=&source=&year=&sort=', 'GET /api/genres',
        'GET /api/index', 'GET /api/catalog', 'GET /api/catalog/movies', 'GET /api/catalog/series',
        'GET /api/title/:type/:slug', 'PUT /api/title/:type/:slug', 'DELETE /api/title/:type/:slug',
        'POST /api/titles', 'POST /api/titles/bulk-delete',
        'POST /api/tools/resolve-embed', 'POST /api/tools/import-url',
        'GET /api/tools/vix/search?q=', 'GET /api/tools/vix/browse?hub=', 'POST /api/tools/vix/import',
        'GET /api/title/:type/:slug/servers', 'GET /api/episode/:slug/:season/:episode',
        'GET /api/file/:name', 'GET /admin', 'POST /api/import',
        'POST /api/scrape', 'POST /api/scrape/:id/step', 'GET /api/scrape/:id',
        'POST /api/scrape/:id/cancel', 'POST /api/scrape/:id/resume',
      ],
    }, request, env);
  }

  if (path === '/api/status') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    const [lastRun, state, manifest, meta] = await Promise.all([
      env.CATALOG_CACHE.get(KV_KEYS.lastRun),
      env.CATALOG_CACHE.get(KV_KEYS.state),
      env.CATALOG_CACHE.get(KV_KEYS.manifest),
      env.CATALOG_CACHE.get(KV_KEYS.meta),
    ]);
    return json({
      ok: true,
      openAccess: true,
      authRequired: false,
      state: safeJsonParse(state, { status: 'idle' }),
      lastRun: safeJsonParse(lastRun, null),
      manifest: safeJsonParse(manifest, null),
      meta: safeJsonParse(meta, null),
    }, request, env, 200, { 'Cache-Control': 'no-store' });
  }

  if (path === '/api/meta') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    const raw = await env.CATALOG_CACHE.get(KV_KEYS.meta);
    if (!raw) return error('Catálogo no generado todavía.', request, env, 404);
    const parsed = safeJsonParse<unknown>(raw, null);
    if (!parsed) return error('Metadatos de catálogo corruptos.', request, env, 500);
    return json(parsed, request, env, 200, {
      'Cache-Control': 'public, max-age=120, stale-while-revalidate=600',
    });
  }

  if (path === '/api/search') return handleSearch(request, env, url);
  if (path === '/api/genres') return handleGenres(request, env);

  if (path === '/api/index') {
    return serveCachedJson(env, request, KV_KEYS.index, 'Índice');
  }
  if (path === '/api/catalog') {
    return serveCachedJson(env, request, KV_KEYS.catalog, 'Catálogo');
  }
  if (path === '/api/catalog/movies') {
    return serveCachedJson(env, request, KV_KEYS.movies, 'Películas');
  }
  if (path === '/api/catalog/series') {
    return serveCachedJson(env, request, KV_KEYS.series, 'Series');
  }

  if (path.startsWith('/api/file/')) {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    const name = path.slice('/api/file/'.length);
    const allowed: Record<string, string> = {
      'catalog.json': KV_KEYS.catalog,
      'movies.json': KV_KEYS.movies,
      'series.json': KV_KEYS.series,
      'index.json': KV_KEYS.index,
      'manifest.json': KV_KEYS.manifest,
    };
    const key = allowed[name];
    if (!key) return error('Archivo no permitido.', request, env, 404);
    return serveCachedJson(env, request, key, name);
  }

  const titleServersMatch = /^\/api\/title\/(movie|series)\/([^/]+)\/servers$/.exec(path);
  if (titleServersMatch) {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    let slug = titleServersMatch[2]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    return serveTitleServers(env, request, url, titleServersMatch[1] as 'movie' | 'series', slug);
  }

  const episodeMatch = /^\/api\/episode\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (episodeMatch) {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    let slug = episodeMatch[1]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    const season = Number(episodeMatch[2]);
    const episodeNumber = Number(episodeMatch[3]);
    if (!Number.isInteger(season) || season < 1 || !Number.isInteger(episodeNumber) || episodeNumber < 1) {
      return error('Temporada y episodio deben ser enteros positivos.', request, env, 400);
    }
    return serveEpisode(env, request, url, slug, season, episodeNumber);
  }

  if (path === '/api/titles') {
    return handleCreateTitle(request, env);
  }
  if (path === '/api/titles/bulk-delete') {
    return handleBulkDelete(request, env);
  }
  if (path === '/api/tools/resolve-embed') {
    return handleResolveEmbedTool(request, env);
  }
  if (path === '/api/tools/import-url') {
    return handleImportUrlTool(request, env);
  }
  if (path === '/api/tools/vix/search') {
    return handleVixSearchTool(request, env, url);
  }
  if (path === '/api/tools/vix/browse') {
    return handleVixBrowseTool(request, env, url);
  }
  if (path === '/api/tools/vix/import') {
    return handleVixImportTool(request, env);
  }

  const titleMatch = /^\/api\/title\/(movie|series)\/([^/]+)$/.exec(path);
  if (titleMatch) {
    let slug = titleMatch[2]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    const titleType = titleMatch[1] as 'movie' | 'series';
    if (isRead) return serveTitle(env, request, titleType, slug);
    if (method === 'PUT') return handleUpdateTitle(request, env, titleType, slug);
    if (method === 'DELETE') return handleDeleteTitle(request, env, titleType, slug);
    return methodNotAllowed('GET, HEAD, PUT, DELETE, OPTIONS', request, env);
  }

  if (path === '/api/import') {
    return handleImport(request, env);
  }

  if (path === '/api/scrape/step') {
    return handleStep(request, env);
  }

  if (path === '/api/admin/verify' || path === '/api/scrape' || path.startsWith('/api/scrape/')) {
    return handleAdmin(request, env, ctx, url);
  }

  return error('Endpoint no encontrado.', request, env, 404);
}

/** Router principal con protección global frente a errores no controlados. */
export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  try {
    return await routeRequest(request, env, ctx);
  } catch (err) {
    if (err instanceof CrudError) {
      return error(err.message, request, env, err.status, { 'Cache-Control': 'no-store' });
    }
    console.error('[api] unhandled error:', err);
    return error('Error interno del servidor.', request, env, 500);
  }
}
