/** API pública + endpoints administrativos. Todo en D1/KV (plan gratuito). */

import type { ExecutionContext } from '@cloudflare/workers-types';
import { KV_KEYS } from './env.ts';
import type { Env } from './env.ts';
import { ADMIN_HTML } from './admin.ts';
import type { TitleStub } from '../core/types.ts';
import {
  cancelJob, getJobStatus, listJobs, resumeJob, startJob,
} from './engine.ts';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function cors(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = env.ALLOWED_ORIGIN
    ? (origin === env.ALLOWED_ORIGIN ? origin : '')
    : '*';
  return {
    'Access-Control-Allow-Origin': allowed || 'null',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    Vary: 'Origin',
  };
}

function json(data: unknown, request: Request, env: Env, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...cors(request, env) },
  });
}

function error(message: string, request: Request, env: Env, status = 400): Response {
  return json({ ok: false, error: message }, request, env, status);
}

function isAuthorized(request: Request, env: Env): boolean {
  const header = request.headers.get('Authorization') ?? '';
  const expected = `Bearer ${env.ADMIN_TOKEN ?? ''}`;
  return Boolean(env.ADMIN_TOKEN) && header === expected;
}

function etagFor(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `"${(hash >>> 0).toString(16)}"`;
}

async function serveCachedJson(
  env: Env,
  request: Request,
  key: string,
  fallbackName: string,
): Promise<Response> {
  const raw = await env.CATALOG_CACHE.get(key);
  if (!raw) {
    return error(`${fallbackName} no disponible todavía. Ejecuta un scrape primero.`, request, env, 404);
  }
  const etag = etagFor(raw);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    ETag: etag,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'X-Content-Type-Options': 'nosniff',
    ...cors(request, env),
  };
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(raw, { status: 200, headers });
}

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

async function getIndex(env: Env): Promise<{ items: TitleStub[] } | null> {
  const cached = await env.CATALOG_CACHE.get(KV_KEYS.index);
  if (!cached) return null;
  try { return JSON.parse(cached) as { items: TitleStub[] }; } catch { return null; }
}

async function handleSearch(request: Request, env: Env, url: URL): Promise<Response> {
  const index = await getIndex(env);
  if (!index) return error('Índice no disponible todavía.', request, env, 404);

  const q = normalize(url.searchParams.get('q')?.trim() ?? '');
  const type = url.searchParams.get('type');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 20) || 20, 1), 100);
  const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
  const year = url.searchParams.get('year');
  const sort = url.searchParams.get('sort') ?? '';

  let items = index.items;
  if (type === 'movie' || type === 'series') items = items.filter((i) => i.type === type);
  if (year && /^\d{4}$/.test(year)) items = items.filter((i) => i.year === Number(year));
  if (q) {
    items = items
      .map((item) => ({ item, score: normalize(item.title).indexOf(q) }))
      .filter(({ score }) => score >= 0)
      .sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title, 'es'))
      .map(({ item }) => item);
  } else if (sort === 'rating') {
    items = [...items].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title, 'es'));
  } else if (sort === 'year') {
    items = [...items].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title, 'es'));
  }

  return json({
    query: q || null,
    total: items.length,
    offset,
    limit,
    items: items.slice(offset, offset + limit),
  }, request, env);
}

function jobView(job: NonNullable<Awaited<ReturnType<typeof getJobStatus>>>) {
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
    finished: job.finished === 1,
    meta: job.meta ? JSON.parse(job.meta) : null,
  };
}

/** Requiere ADMIN_TOKEN para todo lo que dispare o cancele trabajo. */
async function handleAdmin(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (!isAuthorized(request, env)) {
    return error('No autorizado. Envía Authorization: Bearer <ADMIN_TOKEN>.', request, env, 401);
  }

  const parts = url.pathname.split('/').filter(Boolean);
  const method = request.method;

  // GET /api/admin/verify -> valida token
  if (parts.length === 3 && parts[1] === 'admin' && parts[2] === 'verify' && method === 'GET') {
    return json({ ok: true, authenticated: true }, request, env);
  }

  // GET /api/scrape -> historial de jobs recientes
  if (parts.length === 2 && parts[1] === 'scrape' && method === 'GET') {
    const jobs = await listJobs(env, 20);
    return json({ ok: true, jobs: jobs.map(jobView) }, request, env);
  }

  // POST /api/scrape -> crea job manual
  if (parts.length === 2 && parts[1] === 'scrape' && method === 'POST') {
    let body: { mode?: string; pageLimit?: number } = {};
    try { body = (await request.json()) as typeof body; } catch { /* body opcional */ }
    const mode = body.mode === 'lite' ? 'lite' : 'full';
    const rawLimit = Number(body.pageLimit ?? 0);
    const pageLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 0;

    const stateRaw = await env.CATALOG_CACHE.get(KV_KEYS.state);
    const state = stateRaw ? JSON.parse(stateRaw) as { status?: string; activeJobId?: string } : {};
    if (state.status === 'running') {
      return error(`Ya hay un scrape activo (${state.activeJobId ?? 'desconocido'}).`, request, env, 409);
    }

    try {
      const job = await startJob(env, request, ctx, mode, pageLimit);
      return json({
        ok: true,
        jobId: job.jobId,
        mode,
        pageLimit,
        status: 'running',
        statusUrl: `/api/scrape/${job.jobId}`,
        note: 'El scrape NO corre por cron: avanza por pasos manuales encadenados.',
      }, request, env, 202);
    } catch (failure) {
      await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
      return error(`No se pudo iniciar el job: ${String(failure)}`, request, env, 500);
    }
  }

  // GET /api/scrape/:id -> estado del job en D1
  if (parts.length === 3 && parts[1] === 'scrape' && method === 'GET') {
    const job = await getJobStatus(env, parts[2]!);
    if (!job) return error('Job no encontrado.', request, env, 404);
    return json({ ok: true, job: jobView(job) }, request, env);
  }

  // POST /api/scrape/:id/cancel -> cancelación manual
  if (parts.length === 4 && parts[3] === 'cancel' && method === 'POST') {
    const cancelled = await cancelJob(env, parts[2]!);
    if (!cancelled) return error('Job no encontrado.', request, env, 404);
    return json({ ok: true, jobId: parts[2], status: 'cancelled' }, request, env);
  }

  // POST /api/scrape/:id/resume -> reanudar job cancelado/fallido/detenido
  if (parts.length === 4 && parts[3] === 'resume' && method === 'POST') {
    const resumed = await resumeJob(env, request, ctx, parts[2]!);
    if (!resumed) return error('Job no encontrado o ya finalizado.', request, env, 404);
    return json({ ok: true, jobId: parts[2], status: 'running' }, request, env);
  }

  return error('Ruta no reconocida.', request, env, 404);
}

/** Paso interno: lo llama el propio Worker mediante ctx.waitUntil(). */
async function handleStep(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const token = request.headers.get('X-Internal-Token') ?? '';
  if (!token) return error('Token interno requerido.', request, env, 401);

  let body: { jobId?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* inválido */ }
  if (!body.jobId) return error('jobId requerido.', request, env, 400);

  const { runStep } = await import('./engine.ts');
  await runStep(env, request, ctx, body.jobId, token);
  return json({ ok: true, advanced: body.jobId }, request, env);
}

/** Router principal. */
export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors(request, env) });
  }

  if (path === '/favicon.ico') {
    return new Response(null, { status: 204 });
  }

  if (path === '/admin' || (path === '/' && (request.headers.get('Accept') ?? '').includes('text/html'))) {
    return new Response(ADMIN_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', ...cors(request, env) },
    });
  }

  if (path === '/' || path === '/health') {
    return json({
      ok: true,
      service: 'Pivote · Pelisplushd Catalog API',
      version: '1.1.0',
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
    const [lastRun, state, manifest, meta] = await Promise.all([
      env.CATALOG_CACHE.get(KV_KEYS.lastRun),
      env.CATALOG_CACHE.get(KV_KEYS.state),
      env.CATALOG_CACHE.get(KV_KEYS.manifest),
      env.CATALOG_CACHE.get(KV_KEYS.meta),
    ]);
    return json({
      ok: true,
      adminConfigured: Boolean(env.ADMIN_TOKEN),
      state: state ? JSON.parse(state) : { status: 'idle' },
      lastRun: lastRun ? JSON.parse(lastRun) : null,
      manifest: manifest ? JSON.parse(manifest) : null,
      meta: meta ? JSON.parse(meta) : null,
    }, request, env);
  }

  if (path === '/api/meta') {
    const meta = await env.CATALOG_CACHE.get(KV_KEYS.meta);
    if (!meta) return error('Catálogo no generado todavía.', request, env, 404);
    return json(JSON.parse(meta), request, env);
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
    let slug = titleMatch[2]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    return serveCachedJson(env, request, `title:${titleMatch[1]}:${slug}`, 'Título');
  }

  if (path === '/api/scrape/step' && request.method === 'POST') {
    return handleStep(request, env, ctx);
  }

  if (path === '/api/admin/verify' || path === '/api/scrape' || path.startsWith('/api/scrape/')) {
    return handleAdmin(request, env, ctx, url);
  }

  return error('Endpoint no encontrado.', request, env, 404);
}
