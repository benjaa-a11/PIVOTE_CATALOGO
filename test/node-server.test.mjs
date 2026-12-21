import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../src/node/memory-storage.ts';
import { createAppServer, seedCatalogFromFixtures } from '../server.ts';
import { ADMIN_SCRIPT } from '../src/worker/admin/script.ts';
import { makeTitle } from '../src/core/normalize.ts';

test('admin client script has valid JavaScript syntax and no window.alert calls', () => {
  assert.doesNotThrow(() => new Function(ADMIN_SCRIPT));
  assert.doesNotMatch(ADMIN_SCRIPT, /\balert\(/);
});

test('makeTitle accepts plain Record episodes (serialized NDJSON compatibility)', () => {
  const detail = {
    id: 42,
    slug: 'demo-serie',
    url: 'https://pelisplushd.bz/serie/demo-serie',
    type: 'series',
    title: 'Demo Serie',
    originalTitle: null,
    year: 2026,
    releaseDate: null,
    duration: null,
    synopsis: 'Sinopsis',
    images: { poster: null, hero: null, thumbnail: null },
    rating: { value: 8, raw: '8/10', scale: 10, source: 'imdb' },
    views: 10,
    genres: [],
    countries: [],
    directors: [],
    writers: [],
    cast: [],
    productionCompanies: [],
    language: 'es',
    trailer: { youtubeId: null, embedUrl: null },
    servers: [],
    seasons: [{
      number: 1,
      episodes: [{
        season: 1, number: 1, title: 'Ep 1', description: null, image: null,
        duration: null, premiere: false, url: 'https://pelisplushd.bz/serie/demo-serie#s1-e1',
        hash: '#s1-e1', servers: [],
      }],
    }],
    seasonsCount: 1,
    episodesCount: 1,
  };
  const title = makeTitle({
    listing: null,
    detail,
    episodes: {
      '1x1': {
        season: 1, number: 1, title: 'Episodio 1 Enriquecido', description: 'Desc',
        image: null, duration: 45, premiere: true,
        servers: [{ name: 'Embed69', url: 'https://embed69.org/f/demo/', order: 1 }],
        url: 'https://pelisplushd.bz/serie/demo-serie#s1-e1', hash: '#s1-e1',
      },
    },
  }, '2026-01-01T00:00:00.000Z');
  assert.equal(title.seasons[0].episodes[0].servers.length, 1);
  assert.equal(title.seasons[0].episodes[0].duration, 45);
});

test('memory storage supports D1 jobs, discovered, titles, episodes, and KV operations', async () => {
  const { db, kv } = createMemoryStorage();

  await kv.put('k1', JSON.stringify({ ok: true }));
  assert.equal(await kv.get('k1'), '{"ok":true}');
  assert.deepEqual(await kv.get('k1', 'json'), { ok: true });
  assert.equal((await kv.list({ prefix: 'k' })).keys.length, 1);
  await kv.delete('k1');
  assert.equal(await kv.get('k1'), null);

  await db.prepare(
    `INSERT INTO jobs (id, mode, phase, run_token, started_at, updated_at)
     VALUES (?, ?, 'discover', ?, ?, ?)`,
  ).bind('job-1', 'lite', 'tok-1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z').run();

  await db.prepare('UPDATE jobs SET max_movie_pages = ?, discovered_movie = ?, phase = ? WHERE id = ?')
    .bind(10, 24, 'enrichTitles', 'job-1').run();

  const job = await db.prepare('SELECT * FROM jobs WHERE id = ?').bind('job-1').first();
  assert.equal(job.max_movie_pages, 10);
  assert.equal(job.discovered_movie, 24);
  assert.equal(job.phase, 'enrichTitles');

  const jobsList = await db.prepare('SELECT * FROM jobs ORDER BY started_at DESC LIMIT ?').bind(10).all();
  assert.equal(jobsList.results.length, 1);

  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO discovered
        (key, type, slug, url, title, year, poster, rating, rating_raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind('series:dexter', 'series', 'dexter', 'https://pelisplushd.bz/serie/dexter', 'Dexter', 2025, null, 8.5, '8.5/10'),
  ]);

  const disc = await db.prepare(
    `SELECT key, type, slug, url, title, year, poster, rating, rating_raw
     FROM discovered WHERE key > ? ORDER BY key LIMIT ?`,
  ).bind('', 5).all();
  assert.equal(disc.results.length, 1);
  assert.equal(disc.results[0].slug, 'dexter');

  await db.prepare(
    `INSERT OR REPLACE INTO titles
      (key, type, slug, url, title, title_norm, year, rating, poster, has_synopsis, server_count, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    'series:dexter', 'series', 'dexter', 'https://pelisplushd.bz/serie/dexter', 'Dexter', 'dexter', 2025, 8.5, null, 1, 2,
    JSON.stringify({ url: 'https://pelisplushd.bz/serie/dexter', title: 'Dexter' }),
  ).run();

  await db.prepare(
    `INSERT OR IGNORE INTO episodes
      (title_key, season, number, fetched, server_count, data)
     VALUES (?, ?, ?, 0, 0, ?)`,
  ).bind('series:dexter', 1, 1, JSON.stringify({ season: 1, number: 1, servers: [] })).run();

  const pending = await db.prepare(
    `SELECT e.id, e.title_key, e.season, e.number, e.data, t.url
     FROM episodes e JOIN titles t ON t.key = e.title_key
     WHERE e.fetched = 0 ORDER BY e.id LIMIT ?`,
  ).bind(10).all();
  assert.equal(pending.results.length, 1);
  assert.equal(pending.results[0].url, 'https://pelisplushd.bz/serie/dexter');

  await db.prepare('UPDATE episodes SET data = ?, fetched = 1, server_count = ? WHERE id = ?')
    .bind(JSON.stringify({ season: 1, number: 1, servers: [{ name: 'S1' }] }), 1, pending.results[0].id).run();

  const fetched = await db.prepare(
    'SELECT title_key, season, number, data FROM episodes WHERE fetched = 1',
  ).all();
  assert.equal(fetched.results.length, 1);
});

test('Node HTTP server serves API, admin HTML, verify, cancel/resume, and fixture catalog', async (t) => {
  const { server, env } = createAppServer({ adminToken: 'secret-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: 'Bearer secret-token', 'Content-Type': 'application/json' };

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);
  assert.match(healthJson.service, /Pivote/);

  const rootJson = await fetch(`${base}/`, { headers: { Accept: 'application/json' } });
  assert.equal(rootJson.status, 200);
  assert.match(rootJson.headers.get('content-type') ?? '', /application\/json/);

  const rootHtml = await fetch(`${base}/`, { headers: { Accept: 'text/html,application/xhtml+xml' } });
  assert.equal(rootHtml.status, 200);
  assert.match(rootHtml.headers.get('content-type') ?? '', /text\/html/);
  const html = await rootHtml.text();
  assert.match(html, /Iniciar scrape/);
  assert.match(html, /Cancelar/);
  assert.match(html, /Explorador/);

  const favicon = await fetch(`${base}/favicon.ico`);
  assert.equal(favicon.status, 204);

  // Admin verify check
  const verifyFail = await fetch(`${base}/api/admin/verify`, { headers: { Authorization: 'Bearer nope' } });
  assert.equal(verifyFail.status, 401);
  const verifyOk = await fetch(`${base}/api/admin/verify`, { headers: auth });
  assert.equal(verifyOk.status, 200);
  assert.equal((await verifyOk.json()).authenticated, true);

  // Fixture seeding publishes real parsed titles, manifest, and ETag
  const seededCount = await seedCatalogFromFixtures(env);
  assert.equal(seededCount, 4);

  const searchRes = await fetch(`${base}/api/search?q=mas%20alla`);
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.total, 1);
  assert.equal(searchJson.items[0].slug, 'mas-alla-de-la-sociedad-szWpKH');

  const detailRes = await fetch(`${base}/api/title/movie/xibalba-mR0Mnn`);
  assert.equal(detailRes.status, 200);
  const etag = detailRes.headers.get('etag');
  assert.ok(etag);
  const detailJson = await detailRes.json();
  assert.equal(detailJson.id, 22901);

  const cachedRes = await fetch(`${base}/api/title/movie/xibalba-mR0Mnn`, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(cachedRes.status, 304);

  const manifestRes = await fetch(`${base}/api/file/manifest.json`);
  assert.equal(manifestRes.status, 200);
  const manifestJson = await manifestRes.json();
  assert.equal(manifestJson.files.length, 4);

  // Start, cancel, list, and resume job (stub internal step callback during test)
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const u = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    if (u.includes('/api/scrape/step')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return realFetch(input, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const startRes = await realFetch(`${base}/api/scrape`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ mode: 'lite', pageLimit: 2 }),
  });
  assert.equal(startRes.status, 202);
  const started = await startRes.json();
  assert.equal(started.pageLimit, 2);

  const listRes = await realFetch(`${base}/api/scrape`, { headers: auth });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.jobs.length, 1);
  assert.equal(listJson.jobs[0].jobId, started.jobId);

  const cancelRes = await realFetch(`${base}/api/scrape/${started.jobId}/cancel`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(cancelRes.status, 200);

  // Resuming a cancelled job now succeeds instead of 404
  const resumeRes = await realFetch(`${base}/api/scrape/${started.jobId}/resume`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).status, 'running');
});
