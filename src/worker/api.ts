/** API pública + endpoints administrativos. Todo en D1/KV (plan gratuito). */

import type { ExecutionContext } from '@cloudflare/workers-types';
import { KV_KEYS } from './env.ts';
import type { Env } from './env.ts';
import { ADMIN_HTML } from './admin.ts';
import type { Title, TitleStub } from '../core/types.ts';
import {
  advanceJob, cancelJob, getJobStatus, listJobs, resumeJob, startJob,
} from './engine.ts';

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

function cors(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = env.ALLOWED_ORIGIN
    ? (origin === env.ALLOWED_ORIGIN ? origin : '')
    : '*';
  return {
    'Access-Control-Allow-Origin': allowed || 'null',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    Vary: 'Origin',
  };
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
  const yearNum = rawYear ? Number(rawYear) : null;

  let filtered = entries;
  if (rawType === 'movie' || rawType === 'series') {
    filtered = filtered.filter((e) => e.item.type === rawType);
  }
  if (yearNum !== null) {
    filtered = filtered.filter((e) => e.item.year === yearNum);
  }

  let items: TitleStub[];
  if (q) {
    items = filtered
      .map((entry) => ({ item: entry.item, score: entry.titleNorm.indexOf(q) }))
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

  return json({
    query: q || null,
    total: items.length,
    offset,
    limit,
    items: items.slice(offset, offset + limit),
  }, request, env, 200, {
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
  });
}

function jobView(job: NonNullable<Awaited<ReturnType<typeof getJobStatus>>>) {
  const parsedMeta = safeJsonParse<Record<string, unknown> | null>(job.meta, null);
  const lastError = parsedMeta && typeof parsedMeta.error === 'string' ? parsedMeta.error : null;
  return {
    jobId: job.id,
    mode: job.mode,
    phase: job.phase,
    status: job.finished === 1 ? (job.phase === 'done' ? 'complete' : job.phase) : 'running',
    pageLimit: job.page_limit ?? 0,
    startedAt: job.started_at,
    updatedAt: job.updated_at,
    pages: {
      movie: Math.max(0, job.movie_page - 1),
      maxMovie: job.max_movie_pages,
      series: Math.max(0, job.series_page - 1),
      maxSeries: job.max_series_pages,
    },
    discovered: {
      movies: job.discovered_movie,
      series: job.discovered_series,
    },
    processed: {
      titles: job.processed_titles,
      episodes: job.processed_episodes,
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

    let body: { mode?: unknown; pageLimit?: unknown } = {};
    const rawBody = (await request.text()).trim();
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return error('El cuerpo JSON debe ser un objeto.', request, env, 400, noStore);
        }
        body = parsed as { mode?: unknown; pageLimit?: unknown };
      } catch {
        return error('Cuerpo JSON inválido.', request, env, 400, noStore);
      }
    }

    if (body.mode !== undefined && body.mode !== 'full' && body.mode !== 'lite') {
      return error('Modo inválido. Usa "full" o "lite".', request, env, 400, noStore);
    }
    const mode = body.mode === 'lite' ? 'lite' : 'full';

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
      const started = await startJob(env, request, ctx, mode, pageLimit);
      return json({
        ok: true,
        jobId: started.jobId,
        mode,
        pageLimit,
        status: 'running',
        statusUrl: `/api/scrape/${started.jobId}`,
        stepUrl: `/api/scrape/${started.jobId}/step`,
        job: jobView(started.job),
        note: 'El scrape avanza bajo demanda paso a paso mediante POST /api/scrape/:id/step.',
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

  // POST /api/scrape/:id/step -> ejecuta exactamente una unidad de trabajo del job
  if (parts.length === 4 && parts[1] === 'scrape' && parts[3] === 'step') {
    if (method !== 'POST') return methodNotAllowed('POST, OPTIONS', request, env);
    const updated = await advanceJob(env, parts[2]!);
    if (!updated) return error('Job no encontrado.', request, env, 404, noStore);
    return json({
      ok: true,
      jobId: updated.id,
      done: updated.finished === 1,
      job: jobView(updated),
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

  const updated = await advanceJob(env, body.jobId);
  if (!updated) return error('Job no encontrado.', request, env, 404, noStore);
  return json({ ok: true, advanced: body.jobId, done: updated.finished === 1, job: jobView(updated) }, request, env, 200, noStore);
}

/** Sirve ficha individual desde KV, o con respaldo en D1 y artefactos de sección. */
async function serveTitle(
  env: Env,
  request: Request,
  type: 'movie' | 'series',
  slug: string,
): Promise<Response> {
  const kvKey = `title:${type}:${slug}`;
  let raw = await env.CATALOG_CACHE.get(kvKey);

  if (!raw) {
    try {
      const row = await env.CATALOG_DB
        .prepare('SELECT data FROM titles WHERE key = ?')
        .bind(`${type}:${slug}`)
        .first<{ data: string }>();
      if (row?.data) raw = row.data;
    } catch { /* tabla aún no inicializada */ }
  }

  if (!raw) {
    const sectionRaw = await env.CATALOG_CACHE.get(type === 'movie' ? KV_KEYS.movies : KV_KEYS.series);
    const parsed = safeJsonParse<{ items?: Title[] } | null>(sectionRaw, null);
    const found = parsed?.items?.find((item) => item.slug === slug);
    if (found) raw = JSON.stringify(found);
  }

  if (!raw) {
    return error('Título no disponible todavía. Ejecuta un scrape primero.', request, env, 404);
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
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...cors(request, env) } });
  }

  if (path === '/favicon.ico') {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    return new Response(null, { status: 204, headers: SECURITY_HEADERS });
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
      service: 'Pivote · Pelisplushd Catalog API',
      version: '1.2.0',
      mode: 'on-demand',
      storage: 'D1 + KV (free plan)',
      endpoints: [
        'GET /api/meta', 'GET /api/status', 'GET /api/search?q=', 'GET /api/index',
        'GET /api/catalog', 'GET /api/catalog/movies', 'GET /api/catalog/series',
        'GET /api/title/:type/:slug', 'GET /api/file/:name',
        'GET /admin',
        'POST /api/scrape', 'GET /api/scrape/:id', 'POST /api/scrape/:id/cancel',
        'POST /api/scrape/:id/resume',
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

  const titleMatch = /^\/api\/title\/(movie|series)\/([^/]+)$/.exec(path);
  if (titleMatch) {
    if (!isRead) return methodNotAllowed('GET, HEAD, OPTIONS', request, env);
    let slug = titleMatch[2]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    return serveTitle(env, request, titleMatch[1] as 'movie' | 'series', slug);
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
    console.error('[api] unhandled error:', err);
    return error('Error interno del servidor.', request, env, 500);
  }
}
