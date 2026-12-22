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

test('Node HTTP server serves API, open admin HTML, cancel/resume, and fixture catalog without tokens', async (t) => {
  const { server, env } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const jsonHeaders = { 'Content-Type': 'application/json' };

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
  assert.doesNotMatch(html, /ADMIN_TOKEN/);

  const favicon = await fetch(`${base}/favicon.ico`);
  assert.equal(favicon.status, 204);

  // Open access verify endpoint works without Authorization header
  const verifyOk = await fetch(`${base}/api/admin/verify`);
  assert.equal(verifyOk.status, 200);
  const verifyJson = await verifyOk.json();
  assert.equal(verifyJson.openAccess, true);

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
    headers: jsonHeaders,
    body: JSON.stringify({ mode: 'lite', pageLimit: 2 }),
  });
  assert.equal(startRes.status, 202);
  const started = await startRes.json();
  assert.equal(started.pageLimit, 2);

  const listRes = await realFetch(`${base}/api/scrape`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.jobs.length, 1);
  assert.equal(listJson.jobs[0].jobId, started.jobId);

  const cancelRes = await realFetch(`${base}/api/scrape/${started.jobId}/cancel`, {
    method: 'POST',
  });
  assert.equal(cancelRes.status, 200);

  // Resuming a cancelled job now succeeds instead of 404
  const resumeRes = await realFetch(`${base}/api/scrape/${started.jobId}/resume`, {
    method: 'POST',
  });
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).status, 'running');
});

test('API enforces HEAD, 405 Method Not Allowed, strict search validation, weak ETag, and corrupted KV safety', async (t) => {
  const { server, env, storage } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await seedCatalogFromFixtures(env);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const jsonHeaders = { 'Content-Type': 'application/json' };

  // HEAD request returns headers and empty body
  const headCat = await fetch(`${base}/api/catalog`, { method: 'HEAD' });
  assert.equal(headCat.status, 200);
  const etag = headCat.headers.get('etag');
  assert.ok(etag);
  assert.equal(headCat.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await headCat.text(), '');

  // Weak ETag and comma-separated If-None-Match returns 304
  const weak304 = await fetch(`${base}/api/catalog`, {
    headers: { 'If-None-Match': `"other", W/${etag}` },
  });
  assert.equal(weak304.status, 304);

  // 405 Method Not Allowed with Allow header
  const postHealth = await fetch(`${base}/health`, { method: 'POST' });
  assert.equal(postHealth.status, 405);
  assert.match(postHealth.headers.get('allow') ?? '', /GET/);

  const delCat = await fetch(`${base}/api/catalog`, { method: 'DELETE' });
  assert.equal(delCat.status, 405);
  assert.match(delCat.headers.get('allow') ?? '', /HEAD/);

  // Strict query validation on /api/search
  for (const qs of ['type=anime', 'year=abcd', 'sort=random', 'limit=-2', 'offset=abc']) {
    const bad = await fetch(`${base}/api/search?${qs}`);
    assert.equal(bad.status, 400, `expected 400 for ?${qs}`);
    assert.equal((await bad.json()).ok, false);
  }

  // Malformed JSON and invalid mode on POST /api/scrape
  const badJson = await fetch(`${base}/api/scrape`, {
    method: 'POST', headers: jsonHeaders, body: '{broken',
  });
  assert.equal(badJson.status, 400);

  const badMode = await fetch(`${base}/api/scrape`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ mode: 'turbo' }),
  });
  assert.equal(badMode.status, 400);

  // Corrupted KV values never crash /api/status
  storage.store.set('scrape:state', '{corrupted');
  storage.store.set('scrape:lastRun', 'not-json');
  const statusRes = await fetch(`${base}/api/status`);
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.state.status, 'idle');
  assert.equal(statusJson.lastRun, null);
});

test('Node HTTP server compresses large responses with gzip and rejects >1 MiB bodies with 413', async (t) => {
  const http = await import('node:http');
  const zlib = await import('node:zlib');
  const { server, env } = createAppServer({ adminToken: 'secret-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await seedCatalogFromFixtures(env);
  const { port } = server.address();

  // Raw http request to verify Content-Encoding: gzip and gunzip integrity
  const gzipRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/catalog',
      method: 'GET',
      headers: { 'Accept-Encoding': 'gzip, deflate' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(gzipRes.status, 200);
  assert.equal(gzipRes.headers['content-encoding'], 'gzip');
  assert.match(String(gzipRes.headers.vary ?? ''), /Accept-Encoding/i);
  const decoded = JSON.parse(zlib.gunzipSync(gzipRes.body).toString('utf8'));
  assert.equal(decoded.meta.counts.total, 4);

  // Oversized POST body (> 1 MiB) -> 413 Payload Too Large
  const bigBody = Buffer.alloc(1024 * 1024 + 64, 'a');
  const tooBigRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/scrape',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(bigBody.length),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(bigBody);
  });
  assert.equal(tooBigRes.status, 413);
  assert.equal(JSON.parse(tooBigRes.body).ok, false);
});

test('batch engine clears stale staging tables on startJob and runs discover -> enrich -> assemble with episode merge', async (t) => {
  const { startJob, runStep } = await import('../src/worker/engine.ts');
  const { createExecutionContext } = await import('../src/node/memory-storage.ts');
  const storage = createMemoryStorage();
  const env = { CATALOG_DB: storage.db, CATALOG_CACHE: storage.kv, ADMIN_TOKEN: 'tok' };

  // Seed stale staging data that must be cleared on startJob
  await storage.db.prepare(
    `INSERT OR IGNORE INTO discovered (key, type, slug, url, title, year, poster, rating, rating_raw)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind('movie:stale', 'movie', 'stale', 'https://pelisplushd.bz/pelicula/stale', 'Stale', 2000, null, null, null).run();
  assert.equal(storage.tables.discovered.size, 1);

  const realFetch = globalThis.fetch;
  const movieListHtml = `<a class="Posters-link" href="/pelicula/demo-film"><p>Demo Film (2025)</p></a>`;
  const seriesListHtml = `<a class="Posters-link" href="/serie/demo-show"><p>Demo Show (2025)</p></a>`;
  const movieDetailHtml = `
    <h1 class="fiche-title">Demo Film</h1>
    <div class="fiche-synopsis">Sinopsis película</div>
    <span data-views-item="101">50</span>
    <a href="#option1">Embed69</a>
    <script>video[1] = 'https://embed.example/m1';</script>
  `;
  const seriesDetailHtml = `
    <h1 class="fiche-title">Demo Show</h1>
    <div class="fiche-synopsis">Sinopsis serie</div>
    <span data-views-item="202">90</span>
    <a class="episode-link" href="#s1-e1" data-season="1" data-episode="1">T1 - E1: Piloto</a>
  `;
  const episodePayload = {
    success: true,
    data: {
      hash: '#s1-e1',
      episode: {
        season: 1,
        episode: 1,
        title: 'Piloto Enriquecido',
        description: 'Desc episodio',
        duration: 'PT42M',
        estreno: 1,
      },
      servers: [{ name: 'Embed69', url: 'https://embed.example/s1e1', orden: 1 }],
    },
  };

  globalThis.fetch = (input) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    if (url.includes('/api/scrape/step')) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/peliculas') {
      return Promise.resolve(new Response(movieListHtml, { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/series') {
      return Promise.resolve(new Response(seriesListHtml, { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/pelicula/demo-film') {
      return Promise.resolve(new Response(movieDetailHtml, { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/serie/demo-show') {
      return Promise.resolve(new Response(seriesDetailHtml, { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/serie/demo-show/episodio/1/1') {
      return Promise.resolve(new Response(JSON.stringify(episodePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const req = new Request('http://127.0.0.1:3000/api/scrape', { method: 'POST' });
  const ctx = createExecutionContext();
  const { jobId, runToken } = await startJob(env, req, ctx, 'full', 1);

  // Stale discovered row was cleared
  assert.equal(storage.tables.discovered.size, 0);

  // Step through all phases until finished
  for (let step = 0; step < 10; step++) {
    const job = storage.tables.jobs.get(jobId);
    if (job?.finished === 1) break;
    await runStep(env, req, ctx, jobId, runToken);
  }

  const finalJob = storage.tables.jobs.get(jobId);
  assert.equal(finalJob.phase, 'done');
  assert.equal(finalJob.finished, 1);
  assert.equal(finalJob.errors, 0);

  const publishedSeries = JSON.parse(storage.store.get('title:series:demo-show'));
  assert.equal(publishedSeries.episodesCount, 1);
  assert.equal(publishedSeries.seasons[0].episodes[0].title, 'Piloto Enriquecido');
  assert.equal(publishedSeries.seasons[0].episodes[0].duration, 42);
  assert.equal(publishedSeries.seasons[0].episodes[0].servers[0].url, 'https://embed.example/s1e1');
});

test('ensureSchema uses D1-safe single-line batch statements and ignores duplicate column errors', async () => {
  const { ensureSchema, SCHEMA_SQL, SCHEMA_STATEMENTS } = await import('../src/worker/schema.ts');
  // Every line in SCHEMA_SQL must be a complete statement (Cloudflare D1 exec() splits by newline)
  for (const line of SCHEMA_SQL.split('\n')) {
    assert.ok(line.trim().endsWith(';'), `incomplete SQL line: ${line}`);
  }
  assert.equal(SCHEMA_STATEMENTS.length, 8);

  const executed = [];
  const fakeD1 = {
    exec() {
      throw new Error('ensureSchema must use db.batch(prepare(...)) instead of db.exec()');
    },
    prepare(sql) {
      return {
        sql,
        async run() {
          executed.push(sql);
          if (/^ALTER TABLE/i.test(sql)) {
            throw new Error('D1_ERROR: duplicate column name: page_limit: SQLITE_ERROR');
          }
          return { success: true };
        },
      };
    },
    async batch(stmts) {
      for (const s of stmts) await s.run();
      return [];
    },
  };

  await assert.doesNotReject(() => ensureSchema(fakeD1));
  const firstRunCount = executed.length;
  assert.ok(firstRunCount >= SCHEMA_STATEMENTS.length + 2);
  // Second call on same DB handle should be memoized (zero redundant DDL)
  await assert.doesNotReject(() => ensureSchema(fakeD1));
  assert.equal(executed.length, firstRunCount);
});

test('POST /api/scrape/:id/step drives full scrape without self-fetch and /api/title falls back to D1', async (t) => {
  const { server, storage } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const realFetch = globalThis.fetch;

  const movieListHtml = `<a class="Posters-link" href="/pelicula/step-film"><p>Step Film (2026)</p></a>`;
  const seriesListHtml = `<a class="Posters-link" href="/serie/step-show"><p>Step Show (2026)</p></a>`;
  const movieDetailHtml = `<h1 class="fiche-title">Step Film</h1><div class="fiche-synopsis">Sinopsis step</div><span data-views-item="55">12</span><a href="#option1">Srv</a><script>video[1]='https://embed.example/sf';</script>`;
  const seriesDetailHtml = `<h1 class="fiche-title">Step Show</h1><div class="fiche-synopsis">Sinopsis serie</div><span data-views-item="66">34</span>`;

  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    if (url.startsWith(base)) return realFetch(input, init);
    if (url === 'https://pelisplushd.bz/peliculas') return Promise.resolve(new Response(movieListHtml, { status: 200 }));
    if (url === 'https://pelisplushd.bz/series') return Promise.resolve(new Response(seriesListHtml, { status: 200 }));
    if (url === 'https://pelisplushd.bz/pelicula/step-film') return Promise.resolve(new Response(movieDetailHtml, { status: 200 }));
    if (url === 'https://pelisplushd.bz/serie/step-show') return Promise.resolve(new Response(seriesDetailHtml, { status: 200 }));
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const startRes = await realFetch(`${base}/api/scrape`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'lite', pageLimit: 1 }),
  });
  assert.equal(startRes.status, 202);
  const started = await startRes.json();
  assert.equal(started.stepUrl, `/api/scrape/${started.jobId}/step`);

  let lastStep = null;
  for (let i = 0; i < 8; i++) {
    const res = await realFetch(`${base}${started.stepUrl}`, { method: 'POST' });
    assert.equal(res.status, 200);
    lastStep = await res.json();
    if (lastStep.done) break;
  }
  assert.equal(lastStep.done, true);
  assert.equal(lastStep.job.phase, 'done');
  assert.equal(lastStep.job.discovered.movies, 1);
  assert.equal(lastStep.job.discovered.series, 1);
  assert.equal(lastStep.job.processed.titles, 2);

  // Remove individual KV title key to verify D1 fallback works cleanly
  storage.store.delete('title:movie:step-film');
  const titleRes = await realFetch(`${base}/api/title/movie/step-film`);
  assert.equal(titleRes.status, 200);
  const titleJson = await titleRes.json();
  assert.equal(titleJson.title, 'Step Film');
  assert.equal(titleJson.servers[0].url, 'https://embed.example/sf');
});



