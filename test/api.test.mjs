import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/worker/api.ts';

function makeMockDb() {
  const jobs = new Map();
  const discovered = new Map();
  const titles = new Map();
  const episodes = new Map();

  return {
    jobs,
    discovered,
    titles,
    episodes,
    async exec(sql) {
      return { success: true };
    },
    prepare(sql) {
      let bound = [];
      return {
        bind(...args) {
          bound = args;
          return this;
        },
        async first() {
          if (/FROM jobs WHERE id = \?/.test(sql)) {
            const row = jobs.get(bound[0]);
            return row ? { ...row } : null;
          }
          if (/COUNT\(\*\) AS count, SUM\(server_count\) AS servers FROM episodes/.test(sql)) {
            let servers = 0;
            for (const ep of episodes.values()) servers += ep.server_count || 0;
            return { count: episodes.size, servers };
          }
          return null;
        },
        async all() {
          if (/FROM discovered WHERE key > \?/.test(sql)) {
            const cursor = bound[0];
            const limit = bound[1];
            const matching = [...discovered.values()]
              .filter((row) => row.key > cursor)
              .sort((a, b) => a.key.localeCompare(b.key))
              .slice(0, limit);
            return { results: matching };
          }
          if (/FROM titles GROUP BY type/.test(sql)) {
            const map = new Map();
            for (const t of titles.values()) {
              const prev = map.get(t.type) || { type: t.type, count: 0, synopsis: 0, servers: 0, posters: 0 };
              prev.count++;
              if (t.has_synopsis) prev.synopsis++;
              prev.servers += t.server_count || 0;
              if (t.poster) prev.posters++;
              map.set(t.type, prev);
            }
            return { results: [...map.values()] };
          }
          return { results: [] };
        },
        async run() {
          if (/INSERT INTO jobs/.test(sql)) {
            const [id, mode, run_token, started_at, updated_at] = bound;
            jobs.set(id, {
              id,
              mode,
              phase: 'discover',
              run_token,
              started_at,
              updated_at,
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
            });
            return { success: true };
          }
          if (/UPDATE jobs SET/.test(sql)) {
            const id = bound[bound.length - 1];
            const row = jobs.get(id);
            if (row) {
              if (/phase = \?/.test(sql) && /finished = \?/.test(sql)) {
                row.phase = bound[0];
                row.finished = bound[1];
              } else if (/phase = \?/.test(sql)) {
                row.phase = bound[0];
              }
            }
            return { success: true };
          }
          return { success: true };
        },
      };
    },
    async batch(statements) {
      for (const stmt of statements) {
        if (stmt && typeof stmt.run === 'function') {
          await stmt.run();
        }
      }
      return [];
    },
  };
}

function makeEnv() {
  const kv = new Map();
  const db = makeMockDb();

  const cache = {
    async get(key) { return kv.get(key) ?? null; },
    async put(key, value) { kv.set(key, value); },
  };

  const waitUntilTasks = [];
  const ctx = {
    waitUntil(promise) {
      waitUntilTasks.push(promise);
    },
  };

  return {
    env: { CATALOG_DB: db, CATALOG_CACHE: cache, ADMIN_TOKEN: 'test-token' },
    kv,
    db,
    ctx,
    waitUntilTasks,
  };
}

const request = (path, init) => new Request(`https://example.workers.dev${path}`, init);

// Stub del fetch interno de "paso encadenado" para que los tests no hagan DNS real.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
  if (url.includes('/api/scrape/step')) {
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
  }
  return realFetch(input, init);
};

test('health y rutas desconocidas', async () => {
  const { env, ctx } = makeEnv();
  const health = await handleRequest(request('/health'), env, ctx);
  assert.equal(health.status, 200);
  assert.match((await health.json()).service, /Pivote/);

  const missing = await handleRequest(request('/no-existe'), env, ctx);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).ok, false);
});

test('búsqueda insensible a acentos, con filtros y paginación desde KV index', async () => {
  const { env, kv, ctx } = makeEnv();
  kv.set('catalog/index.json', JSON.stringify({
    meta: { counts: { total: 3 } },
    items: [
      { id: 1, slug: 'xibalba-mR0Mnn', type: 'movie', title: 'Xibalba', year: 2017, rating: 4, url: 'u1', poster: null },
      { id: 2, slug: 'mas-alla-de-la-sociedad-szWpKH', type: 'series', title: 'Más allá de la sociedad', year: 2026, rating: 9, url: 'u2', poster: null },
      { id: 3, slug: 'otra', type: 'movie', title: 'Otra película', year: 2017, rating: null, url: 'u3', poster: null },
    ],
  }));

  const found = await handleRequest(request('/api/search?q=mas%20alla&type=series&limit=1'), env, ctx);
  const body = await found.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].slug, 'mas-alla-de-la-sociedad-szWpKH');

  const byYear = await handleRequest(request('/api/search?year=2017&limit=1&offset=1'), env, ctx);
  assert.equal((await byYear.json()).total, 2);
});

test('servir JSON con ETag y 304 desde KV cache', async () => {
  const { env, kv, ctx } = makeEnv();
  const raw = JSON.stringify({ id: 22901, slug: 'xibalba-mR0Mnn', title: 'Xibalba' });
  kv.set('title:movie:xibalba-mR0Mnn', raw);

  const response = await handleRequest(request('/api/title/movie/xibalba-mR0Mnn'), env, ctx);
  assert.equal(response.status, 200);
  assert.ok(response.headers.get('ETag'));
  assert.match(response.headers.get('Cache-Control'), /max-age/);
  assert.equal((await response.json()).id, 22901);

  const cached = await handleRequest(request('/api/title/movie/xibalba-mR0Mnn', {
    headers: { 'If-None-Match': response.headers.get('ETag') },
  }), env, ctx);
  assert.equal(cached.status, 304);
});

test('trigger manual es libre sin token, evita duplicados y permite cancelar', async () => {
  const { env, kv, ctx, db } = makeEnv();
  const body = JSON.stringify({ mode: 'lite' });

  const started = await handleRequest(request('/api/scrape', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json' },
  }), env, ctx);
  assert.equal(started.status, 202);
  const job = await started.json();
  assert.equal(job.mode, 'lite');
  assert.ok(db.jobs.has(job.jobId));
  assert.equal(JSON.parse(kv.get('scrape:state')).status, 'running');

  const duplicate = await handleRequest(request('/api/scrape', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json' },
  }), env, ctx);
  assert.equal(duplicate.status, 409);

  const status = await handleRequest(request(`/api/scrape/${job.jobId}`), env, ctx);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).job.status, 'running');

  const cancelled = await handleRequest(request(`/api/scrape/${job.jobId}/cancel`, {
    method: 'POST',
  }), env, ctx);
  assert.equal(cancelled.status, 200);
  assert.equal(JSON.parse(kv.get('scrape:state')).status, 'idle');
});

test('panel admin en /admin está abierto sin pedir token', async () => {
  const { env, ctx } = makeEnv();
  const admin = await handleRequest(request('/admin'), env, ctx);
  assert.equal(admin.status, 200);
  const html = await admin.text();
  assert.match(html, /<html/);
  assert.match(html, /Iniciar scrape/);
  assert.match(html, /Cancelar/);
  assert.doesNotMatch(html, /ADMIN_TOKEN/);
});

test('CORS universal abierto (*) en preflight, encabezados personalizados, PNA, errores y Origin null', async () => {
  const { env, kv, ctx } = makeEnv();
  env.ALLOWED_ORIGIN = 'https://otra-web.example';

  // Preflight OPTIONS con encabezados personalizados y Private Network Access
  const preflight = await handleRequest(request('/api/scrape', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://cualquier-app.dev',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, X-Custom-Client, Cache-Control',
      'Access-Control-Request-Private-Network': 'true',
    },
  }), env, ctx);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Content-Type, X-Custom-Client, Cache-Control');
  assert.equal(preflight.headers.get('Access-Control-Allow-Private-Network'), 'true');
  assert.equal(preflight.headers.get('Access-Control-Max-Age'), '86400');
  assert.equal(preflight.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.match(preflight.headers.get('Access-Control-Expose-Headers') ?? '', /ETag/);
  assert.match(preflight.headers.get('Access-Control-Expose-Headers') ?? '', /X-Cache/);

  // Respuestas desde Origin: null (iframe sandbox / file://) y errores 404/405 siempre llevan CORS *
  const notFound = await handleRequest(request('/api/no-existe', {
    headers: { Origin: 'null' },
  }), env, ctx);
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(notFound.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');

  // Búsqueda por slug y paginación hasMore
  kv.set('catalog/index.json', JSON.stringify({
    meta: { counts: { total: 2 } },
    items: [
      { id: 1, slug: 'xibalba-mR0Mnn', type: 'movie', title: 'Xibalba', year: 2017, rating: 4, url: 'u1', poster: null },
      { id: 2, slug: 'dexter-resurreccion', type: 'series', title: 'Dexter', year: 2025, rating: 8, url: 'u2', poster: null },
    ],
  }));
  const bySlug = await handleRequest(request('/api/search?q=mR0Mnn&limit=1', {
    headers: { Origin: 'https://mi-frontend.vercel.app' },
  }), env, ctx);
  assert.equal(bySlug.status, 200);
  assert.equal(bySlug.headers.get('Access-Control-Allow-Origin'), '*');
  const slugBody = await bySlug.json();
  assert.equal(slugBody.total, 1);
  assert.equal(slugBody.hasMore, false);
  assert.equal(slugBody.items[0].slug, 'xibalba-mR0Mnn');

  const paged = await handleRequest(request('/api/search?limit=1&offset=0'), env, ctx);
  assert.equal((await paged.json()).hasMore, true);
});
