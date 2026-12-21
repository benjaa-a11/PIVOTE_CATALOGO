/** API pública de solo lectura + endpoints administrativos de disparo manual. */

import { KV_KEYS, R2_KEYS } from '../core/config.ts';
import { readIndexFromR2, type Env } from './env.ts';
import type { TitleStub } from '../core/types.ts';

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

async function serveR2(
  env: Env,
  request: Request,
  key: string,
  fallbackName: string,
): Promise<Response> {
  const object = await env.CATALOG_BUCKET.get(key);
  if (!object) {
    return new Response(JSON.stringify({
      ok: false,
      error: `${fallbackName} no disponible todavía. Ejecuta un scrape primero.`,
    }), { status: 404, headers: { ...JSON_HEADERS, ...cors(request, env) } });
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(object.size),
    ETag: object.httpEtag,
    'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
    'X-Content-Type-Options': 'nosniff',
    ...cors(request, env),
  };
  if (request.headers.get('If-None-Match') === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body as ReadableStream, { status: 200, headers });
}

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

async function getIndex(env: Env): Promise<{ items: TitleStub[] } | null> {
  const cached = await env.CATALOG_CACHE.get(KV_KEYS.index);
  if (cached) {
    try { return JSON.parse(cached) as { items: TitleStub[] }; } catch { /* fallback */ }
  }
  const fromR2 = await readIndexFromR2(env);
  return fromR2 && typeof fromR2 === 'object' && 'items' in fromR2
    ? (fromR2 as { items: TitleStub[] })
    : null;
}

async function handleSearch(request: Request, env: Env, url: URL): Promise<Response> {
  const index = await getIndex(env);
  if (!index) return error('Índice no disponible todavía.', request, env, 404);

  const q = normalize(url.searchParams.get('q')?.trim() ?? '');
  const type = url.searchParams.get('type');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 20) || 20, 1), 100);
  const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
  const year = url.searchParams.get('year');

  let items = index.items;
  if (type === 'movie' || type === 'series') items = items.filter((i) => i.type === type);
  if (year && /^\d{4}$/.test(year)) items = items.filter((i) => i.year === Number(year));
  if (q) {
    items = items
      .map((item) => ({ item, score: normalize(item.title).indexOf(q) }))
      .filter(({ score }) => score >= 0)
      .sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title, 'es'))
      .map(({ item }) => item);
  }

  return json({
    query: q || null,
    total: items.length,
    offset,
    limit,
    items: items.slice(offset, offset + limit),
  }, request, env);
}

async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response> {
  if (!isAuthorized(request, env)) {
    return error('No autorizado. Envía Authorization: Bearer <ADMIN_TOKEN>.', request, env, 401);
  }

  const parts = url.pathname.split('/').filter(Boolean);
  const method = request.method;

  // POST /api/scrape -> dispara un job nuevo
  if (parts.length === 2 && method === 'POST') {
    let body: { mode?: string; label?: string } = {};
    try { body = (await request.json()) as typeof body; } catch { /* body opcional */ }
    const mode = body.mode === 'lite' ? 'lite' : 'full';

    const stateRaw = await env.CATALOG_CACHE.get(KV_KEYS.state);
    const state = stateRaw ? JSON.parse(stateRaw) as { status?: string; activeJobId?: string } : {};
    if (state.status === 'running') {
      return error(`Ya hay un scrape activo (${state.activeJobId ?? 'desconocido'}).`, request, env, 409);
    }

    const jobId = `scrape-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'running', activeJobId: jobId }));
    try {
      const instance = await env.SCRAPE_WORKFLOW.create({
        id: jobId,
        params: { mode, label: body.label ?? null },
      });
      return json({
        ok: true,
        jobId: instance.id,
        mode,
        status: 'running',
        statusUrl: `/api/scrape/${instance.id}`,
        note: 'El scrape NO se ejecuta automáticamente. Solo corre tras esta llamada.',
      }, request, env, 202);
    } catch (failure) {
      await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
      return error(`No se pudo iniciar el workflow: ${String(failure)}`, request, env, 500);
    }
  }

  // GET /api/scrape/:id -> estado durable del workflow
  if (parts.length === 3 && method === 'GET') {
    try {
      const instance = await env.SCRAPE_WORKFLOW.get(parts[2]!);
      return json({ ok: true, jobId: instance.id, status: await instance.status() }, request, env);
    } catch {
      return error('Job no encontrado.', request, env, 404);
    }
  }

  // POST /api/scrape/:id/cancel -> cancelación manual
  if (parts.length === 4 && parts[3] === 'cancel' && method === 'POST') {
    try {
      const instance = await env.SCRAPE_WORKFLOW.get(parts[2]!);
      await instance.terminate();
      await env.CATALOG_CACHE.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
      return json({ ok: true, jobId: instance.id, status: 'terminated' }, request, env);
    } catch {
      return error('No se pudo cancelar el job.', request, env, 404);
    }
  }

  return error('Ruta no reconocida.', request, env, 404);
}

/** Router principal. */
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors(request, env) });
  }

  if (path === '/' || path === '/health') {
    return json({
      ok: true,
      service: 'Pivote · Pelisplushd Catalog API',
      version: '1.0.0',
      mode: 'on-demand',
      endpoints: [
        'GET /api/meta', 'GET /api/status', 'GET /api/search?q=', 'GET /api/index',
        'GET /api/catalog', 'GET /api/catalog/movies', 'GET /api/catalog/series',
        'GET /api/title/:type/:slug', 'GET /api/file/:name',
        'POST /api/scrape', 'GET /api/scrape/:id', 'POST /api/scrape/:id/cancel',
      ],
    }, request, env);
  }

  if (path === '/api/status') {
    const [lastRun, state, manifest] = await Promise.all([
      env.CATALOG_CACHE.get(KV_KEYS.lastRun),
      env.CATALOG_CACHE.get(KV_KEYS.state),
      env.CATALOG_CACHE.get(KV_KEYS.manifest),
    ]);
    return json({
      ok: true,
      state: state ? JSON.parse(state) : { status: 'idle' },
      lastRun: lastRun ? JSON.parse(lastRun) : null,
      manifest: manifest ? JSON.parse(manifest) : null,
    }, request, env);
  }

  if (path === '/api/meta') {
    const object = await env.CATALOG_BUCKET.get(R2_KEYS.catalog);
    if (!object) return error('Catálogo no generado todavía.', request, env, 404);
    const { meta } = await object.json<{ meta: unknown }>();
    return json(meta, request, env);
  }

  if (path === '/api/search') return handleSearch(request, env, url);

  if (path === '/api/index') return serveR2(env, request, R2_KEYS.index, 'Índice');
  if (path === '/api/catalog') return serveR2(env, request, R2_KEYS.catalog, 'Catálogo');
  if (path === '/api/catalog/movies') return serveR2(env, request, R2_KEYS.movies, 'Películas');
  if (path === '/api/catalog/series') return serveR2(env, request, R2_KEYS.series, 'Series');

  if (path.startsWith('/api/file/')) {
    const name = path.slice('/api/file/'.length);
    const allowed: Record<string, string> = {
      'catalog.json': R2_KEYS.catalog,
      'movies.json': R2_KEYS.movies,
      'series.json': R2_KEYS.series,
      'index.json': R2_KEYS.index,
      'manifest.json': R2_KEYS.manifest,
    };
    const key = allowed[name];
    if (!key) return error('Archivo no permitido.', request, env, 404);
    return serveR2(env, request, key, name);
  }

  const titleMatch = /^\/api\/title\/(movie|series)\/([^/]+)$/.exec(path);
  if (titleMatch) {
    let slug = titleMatch[2]!;
    try { slug = decodeURIComponent(slug); } catch { /* se usa tal cual */ }
    return serveR2(env, request, `titles/${titleMatch[1]}/${slug}.json`, 'Título');
  }

  if (path === '/api/scrape' || path.startsWith('/api/scrape/')) {
    return handleAdmin(request, env, url);
  }

  return error('Endpoint no encontrado.', request, env, 404);
}
