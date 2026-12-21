import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/worker/api.ts';

function makeEnv() {
  const kv = new Map();
  const r2 = new Map();
  const created = [];

  const object = (raw) => ({
    size: Buffer.byteLength(raw),
    httpEtag: `"${Buffer.byteLength(raw).toString(16)}"`,
    body: new Blob([raw]).stream(),
    text: async () => raw,
    json: async () => JSON.parse(raw),
  });

  const bucket = {
    async get(key) {
      const raw = r2.get(key);
      return raw === undefined ? null : object(raw);
    },
    async put(key, value) {
      r2.set(key, value);
    },
    async list() {
      return { objects: [...r2.keys()].map((key) => ({ key })), truncated: false };
    },
  };

  const cache = {
    async get(key) { return kv.get(key) ?? null; },
    async put(key, value) { kv.set(key, value); },
  };

  const workflow = {
    async create({ id, params }) {
      created.push({ id, params });
      return {
        id,
        status: async () => ({ status: 'running', params }),
        terminate: async () => {},
      };
    },
    async get(id) {
      const active = created.some((item) => item.id === id);
      return {
        id,
        status: async () => ({ status: active ? 'running' : 'complete' }),
        terminate: async () => {},
      };
    },
  };

  return {
    env: { CATALOG_BUCKET: bucket, CATALOG_CACHE: cache, SCRAPE_WORKFLOW: workflow, ADMIN_TOKEN: 'test-token' },
    kv,
    r2,
    created,
    object,
  };
}

const request = (path, init) => new Request(`https://example.workers.dev${path}`, init);

test('health y rutas desconocidas', async () => {
  const { env } = makeEnv();
  const health = await handleRequest(request('/health'), env);
  assert.equal(health.status, 200);
  assert.match((await health.json()).service, /Pivote/);

  const missing = await handleRequest(request('/no-existe'), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).ok, false);
});

test('búsqueda insensible a acentos, con filtros y paginación', async () => {
  const { env, kv } = makeEnv();
  kv.set('index:latest', JSON.stringify({
    meta: { counts: { total: 3 } },
    items: [
      { id: 1, slug: 'xibalba-mR0Mnn', type: 'movie', title: 'Xibalba', year: 2017, rating: 4, url: 'u1', poster: null },
      { id: 2, slug: 'mas-alla-de-la-sociedad-szWpKH', type: 'series', title: 'Más allá de la sociedad', year: 2026, rating: 9, url: 'u2', poster: null },
      { id: 3, slug: 'otra', type: 'movie', title: 'Otra película', year: 2017, rating: null, url: 'u3', poster: null },
    ],
  }));

  const found = await handleRequest(request('/api/search?q=mas%20alla&type=series&limit=1'), env);
  const body = await found.json();
  assert.equal(body.total, 1);
  assert.equal(body.items[0].slug, 'mas-alla-de-la-sociedad-szWpKH');

  const byYear = await handleRequest(request('/api/search?year=2017&limit=1&offset=1'), env);
  assert.equal((await byYear.json()).total, 2);
});

test('ficha individual con ETag y 304', async () => {
  const { env, r2 } = makeEnv();
  const raw = JSON.stringify({ id: 22901, slug: 'xibalba-mR0Mnn', title: 'Xibalba' });
  r2.set('titles/movie/xibalba-mR0Mnn.json', raw);

  const response = await handleRequest(request('/api/title/movie/xibalba-mR0Mnn'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('ETag'), `"${Buffer.byteLength(raw).toString(16)}"`);
  assert.match(response.headers.get('Cache-Control'), /max-age/);
  assert.equal((await response.json()).id, 22901);

  const cached = await handleRequest(request('/api/title/movie/xibalba-mR0Mnn', {
    headers: { 'If-None-Match': response.headers.get('ETag') },
  }), env);
  assert.equal(cached.status, 304);
});

test('trigger manual requiere token, evita duplicados y permite cancelar', async () => {
  const { env, kv, created } = makeEnv();
  const body = JSON.stringify({ mode: 'lite' });

  const unauthorized = await handleRequest(request('/api/scrape', {
    method: 'POST', body, headers: { Authorization: 'Bearer wrong' },
  }), env);
  assert.equal(unauthorized.status, 401);

  const auth = { Authorization: 'Bearer test-token' };
  const started = await handleRequest(request('/api/scrape', {
    method: 'POST', body, headers: auth,
  }), env);
  assert.equal(started.status, 202);
  const job = await started.json();
  assert.equal(job.mode, 'lite');
  assert.equal(created.length, 1);
  assert.equal(JSON.parse(kv.get('scrape:state')).status, 'running');

  const duplicate = await handleRequest(request('/api/scrape', {
    method: 'POST', body, headers: auth,
  }), env);
  assert.equal(duplicate.status, 409);

  const status = await handleRequest(request(`/api/scrape/${job.jobId}`, { headers: auth }), env);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status.status, 'running');

  const cancelled = await handleRequest(request(`/api/scrape/${job.jobId}/cancel`, {
    method: 'POST', headers: auth,
  }), env);
  assert.equal(cancelled.status, 200);
  assert.equal(JSON.parse(kv.get('scrape:state')).status, 'idle');
});
