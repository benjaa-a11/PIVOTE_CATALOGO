import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runLocalScrape } from '../src/node/local-scraper.ts';
import { parseKvNamespaceIdFromWrangler, buildKvBulkEntries, chunkKvEntries } from '../scripts/publish-cf.mjs';
import { handleRequest } from '../src/worker/api.ts';
import { createExecutionContext, createMemoryStorage } from '../src/node/memory-storage.ts';

async function encryptEmbed69Link(plainUrl, challenge, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge + salt));
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-CBC' }, false, ['encrypt']);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, new TextEncoder().encode(plainUrl)),
  );
  const merged = new Uint8Array(iv.length + cipher.length);
  merged.set(iv, 0);
  merged.set(cipher, iv.length);
  return Buffer.from(merged).toString('base64');
}

async function makeMockHtmlFixtures() {
  const challenge = '15fe7230117c4fba7c5fb4dd234880c2';
  const salt = '6d07665b9850a0db';
  const encServer1 = await encryptEmbed69Link('https://vidhidevip.com/v/abc123', challenge, salt);
  const encServer2 = await encryptEmbed69Link('https://streamwish.to/e/xyz789', challenge, salt);

  const movieListHtml = `
    <div class="Posters">
      <a class="Posters-link" href="https://pelisplushd.bz/pelicula/matrix-prueba">
        <div class="listing-content"><p>Matrix Prueba</p></div>
        <img src="https://image.tmdb.org/t/p/w500/poster-matrix.jpg" />
      </a>
    </div>
    <ul class="pagination"><li class="page-item"><a class="page-link" href="?page=1">1</a></li></ul>
  `;

  const seriesListHtml = `
    <div class="Posters">
      <a class="Posters-link" href="https://pelisplushd.bz/serie/dark-prueba">
        <div class="listing-content"><p>Dark Prueba</p></div>
        <img src="https://image.tmdb.org/t/p/w500/poster-dark.jpg" />
      </a>
    </div>
    <ul class="pagination"><li class="page-item"><a class="page-link" href="?page=1">1</a></li></ul>
  `;

  const movieDetailHtml = `
    <html><body>
      <h1 class="m-b-5">Matrix Prueba</h1>
      <div class="text-large">Sinopsis de prueba para Matrix.</div>
      <div class="sectionDetail"><span>2024</span></div>
      <div class="p-v-20"><a href="/generos/accion">Acción</a></div>
      <script>
        video[1] = "https://embed69.org/f/tt9990001/";
        video[2] = "https://filemoon.sx/e/directo999";
      </script>
    </body></html>
  `;

  const seriesDetailHtml = `
    <html><body>
      <h1 class="m-b-5">Dark Prueba</h1>
      <div class="text-large">Sinopsis de prueba para Dark.</div>
      <div class="sectionDetail"><span>2023</span></div>
      <div class="p-v-20"><a href="/generos/misterio">Misterio</a></div>
      <a href="/serie/dark-prueba/temporada/1/capitulo/1">T1 - E1: Secretos</a>
    </body></html>
  `;

  const embed69Html = `
    <html><body>
      <script>
        let dataLink = ${JSON.stringify([
          {
            file_id: 1,
            video_language: 'LAT',
            sortedEmbeds: [
              { servername: 'vidhide', link: encServer1, type: 'video' },
              { servername: 'streamwish', link: encServer2, type: 'video' },
            ],
          },
        ])};
        const LINK_CHALLENGE = '${challenge}';
        const LINK_SALT = '${salt}';
      </script>
    </body></html>
  `;

  return {
    'https://pelisplushd.bz/peliculas': { status: 200, body: movieListHtml, contentType: 'text/html' },
    'https://pelisplushd.bz/peliculas?page=1': { status: 200, body: movieListHtml, contentType: 'text/html' },
    'https://pelisplushd.bz/series': { status: 200, body: seriesListHtml, contentType: 'text/html' },
    'https://pelisplushd.bz/series?page=1': { status: 200, body: seriesListHtml, contentType: 'text/html' },
    'https://pelisplushd.bz/pelicula/matrix-prueba': { status: 200, body: movieDetailHtml, contentType: 'text/html' },
    'https://pelisplushd.bz/serie/dark-prueba': { status: 200, body: seriesDetailHtml, contentType: 'text/html' },
    'https://embed69.org/f/tt9990001/': { status: 200, body: embed69Html, contentType: 'text/html' },
  };
}

test('runLocalScrape extracts real decrypted servers (zero embed69), writes out/* and skips on incremental', async () => {
  const fixtures = await makeMockHtmlFixtures();
  const calls = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    const hit = fixtures[url];
    if (!hit) return new Response('Not Found', { status: 404 });
    return new Response(hit.body, {
      status: hit.status,
      headers: { 'Content-Type': hit.contentType },
    });
  };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pivote-local-cli-'));
  try {
    // 1. Run in lite mode (decrypts embed69.org servers for movies)
    const res1 = await runLocalScrape({
      mode: 'lite',
      pages: 1,
      concurrency: 4,
      outDir: tmpDir,
      resume: false,
    });

    assert.equal(res1.catalog.movies.length, 1);
    assert.equal(res1.catalog.series.length, 1);
    assert.equal(res1.stats.fetchedTitles, 2);
    assert.equal(res1.stats.skippedTitles, 0);

    const movie = res1.catalog.movies[0];
    assert.equal(movie.slug, 'matrix-prueba');
    assert.ok(movie.servers.length >= 2, 'must resolve real servers');
    assert.ok(
      movie.servers.every((s) => !s.url.includes('embed69.org')),
      'must never leak embed69.org wrapper URLs',
    );
    assert.ok(movie.servers.some((s) => s.url === 'https://vidhidevip.com/v/abc123'));
    assert.ok(movie.servers.some((s) => s.url === 'https://filemoon.sx/e/directo999'));

    // Verify files written on disk
    const outFiles = await fs.readdir(tmpDir);
    for (const required of ['catalog.json', 'movies.json', 'series.json', 'index.json', 'manifest.json', 'meta.json']) {
      assert.ok(outFiles.includes(required), `missing ${required}`);
    }

    // 2. Verify buildKvBulkEntries produces valid entries for wrangler kv bulk put
    const bulk = await buildKvBulkEntries(tmpDir);
    assert.ok(bulk.entries.length >= 7);
    assert.equal(bulk.skipped.length, 0);
    assert.ok(bulk.entries.some((e) => e.key === 'catalog/catalog.json'));
    assert.ok(bulk.entries.some((e) => e.key === 'catalog:meta'));

    // 3. Second run with --incremental should skip both already-extracted titles!
    calls.length = 0;
    const res2 = await runLocalScrape({
      mode: 'lite',
      pages: 1,
      concurrency: 4,
      incremental: true,
      outDir: tmpDir,
      resume: false,
    });

    assert.equal(res2.stats.skippedTitles, 2);
    assert.equal(res2.stats.fetchedTitles, 0);
    assert.ok(!calls.some((u) => u.includes('/pelicula/matrix-prueba')), 'should not refetch existing movie');
  } finally {
    globalThis.fetch = origFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('parseKvNamespaceIdFromWrangler extracts CATALOG_CACHE namespace ID', () => {
  const sample = `
name = "catalogo"
[[kv_namespaces]]
binding = "OTHER"
id = "11111111111111111111111111111111"

[[kv_namespaces]]
binding = "CATALOG_CACHE"
id = "bf8268a71a6547b8a49af261883593ce"
`;
  assert.equal(parseKvNamespaceIdFromWrangler(sample), 'bf8268a71a6547b8a49af261883593ce');
});

test('POST /api/import supports chunked upload, strips embed69 wrappers, publishes to KV, and sets CORS *', async () => {
  const mem = createMemoryStorage();
  const env = { CATALOG_DB: mem.db, CATALOG_CACHE: mem.kv };
  const ctx = createExecutionContext();

  const movieA = {
    type: 'movie',
    slug: 'pelicula-importada',
    title: 'Película Importada',
    url: 'https://pelisplushd.bz/pelicula/pelicula-importada',
    year: 2025,
    poster: 'https://image.tmdb.org/t/p/w500/p1.jpg',
    genres: ['Acción'],
    servers: [
      { host: 'embed69', url: 'https://embed69.org/f/tt123456/', language: 'LAT', quality: 'HD' },
      { host: 'vidhide', url: 'https://vidhidevip.com/v/import1', language: 'LAT', quality: 'HD' },
    ],
    seasons: [],
  };

  const seriesB = {
    type: 'series',
    slug: 'serie-importada',
    title: 'Serie Importada',
    url: 'https://pelisplushd.bz/serie/serie-importada',
    year: 2024,
    poster: 'https://image.tmdb.org/t/p/w500/s1.jpg',
    genres: ['Drama'],
    servers: [],
    seasons: [
      {
        number: 1,
        episodes: [
          {
            season: 1,
            number: 1,
            title: 'Piloto',
            url: 'https://pelisplushd.bz/serie/serie-importada/temporada/1/capitulo/1',
            servers: [
              { host: 'streamwish', url: 'https://streamwish.to/e/ep1', language: 'LAT', quality: 'HD' },
            ],
          },
        ],
      },
    ],
  };

  // Chunk 1: reset + movie
  const r1 = await handleRequest(
    new Request('http://localhost/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://cliente-externo.app' },
      body: JSON.stringify({ mode: 'full', reset: true, finalize: false, titles: [movieA] }),
    }),
    env,
    ctx,
  );
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('Access-Control-Allow-Origin'), '*');
  const j1 = await r1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.imported, 1);
  assert.equal(j1.finalized, false);

  // Chunk 2: series + finalize
  const r2 = await handleRequest(
    new Request('http://localhost/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://cliente-externo.app' },
      body: JSON.stringify({ mode: 'full', reset: false, finalize: true, titles: [seriesB] }),
    }),
    env,
    ctx,
  );
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.ok, true);
  assert.equal(j2.finalized, true);
  assert.equal(j2.meta.counts.movies, 1);
  assert.equal(j2.meta.counts.series, 1);
  assert.equal(j2.meta.counts.episodes, 1);
  assert.equal(j2.meta.counts.servers, 2); // embed69 wrapper stripped!

  // Verify public search and title endpoints immediately reflect imported data
  const searchRes = await handleRequest(new Request('http://localhost/api/search?q=Importada'), env, ctx);
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.headers.get('Access-Control-Allow-Origin'), '*');
  const searchJson = await searchRes.json();
  assert.equal(searchJson.total, 2);

  const movieRes = await handleRequest(new Request('http://localhost/api/title/movie/pelicula-importada'), env, ctx);
  assert.equal(movieRes.status, 200);
  const movieJson = await movieRes.json();
  assert.equal(movieJson.servers.length, 1);
  assert.equal(movieJson.servers[0].url, 'https://vidhidevip.com/v/import1');
});

test('64-shard KV upload serves full movies, episodes, and real servers with zero D1 or monolithic blobs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pivote-shards-'));
  try {
    const meta = { schema: 'pivote-catalog/1.0.0', mode: 'full', counts: { movies: 1, series: 1, total: 2, seasons: 1, episodes: 1, servers: 2 } };
    const movies = [
      {
        type: 'movie',
        slug: 'shard-movie',
        title: 'Shard Movie',
        url: 'https://pelisplushd.bz/pelicula/shard-movie',
        year: 2025,
        synopsis: 'Full synopsis',
        genres: ['Acción'],
        rating: { value: 8.5, raw: '8.5/10', scale: 10, source: 'imdb' },
        images: { poster: null, hero: null, thumbnail: null },
        servers: [{ name: 'Vidhide', url: 'https://morencius.com/embed/shardm1', order: 1, language: 'LAT', kind: 'stream' }],
        seasons: [],
        seasonsCount: 0,
        episodesCount: 0,
      },
    ];
    const series = [
      {
        type: 'series',
        slug: 'shard-series',
        title: 'Shard Series',
        url: 'https://pelisplushd.bz/serie/shard-series',
        year: 2024,
        synopsis: 'Series synopsis',
        genres: ['Drama'],
        rating: { value: 9, raw: '9/10', scale: 10, source: 'imdb' },
        images: { poster: null, hero: null, thumbnail: null },
        servers: [],
        seasonsCount: 1,
        episodesCount: 1,
        seasons: [
          {
            number: 1,
            episodes: [
              {
                season: 1,
                number: 1,
                title: 'Episodio Uno',
                description: 'Desc',
                image: null,
                duration: 45,
                premiere: false,
                url: 'https://pelisplushd.bz/serie/shard-series#s1-e1',
                hash: '#s1-e1',
                servers: [{ name: 'Voe', url: 'https://voe.sx/e/sharde1', order: 1, language: 'LAT', kind: 'stream' }],
              },
            ],
          },
        ],
      },
    ];

    await fs.writeFile(path.join(tmpDir, 'meta.json'), JSON.stringify(meta), 'utf8');
    await fs.writeFile(path.join(tmpDir, 'movies.json'), JSON.stringify({ meta, items: movies }), 'utf8');
    await fs.writeFile(path.join(tmpDir, 'series.json'), JSON.stringify({ meta, items: series }), 'utf8');

    const bulk = await buildKvBulkEntries(tmpDir);
    assert.ok(bulk.shardCountWritten >= 1);
    const shardEntries = bulk.entries.filter((e) => e.key.startsWith('catalog/shards/'));
    assert.ok(shardEntries.length >= 1);

    const batches = chunkKvEntries(bulk.entries, 2048, 2);
    assert.ok(batches.length >= 2, 'must split entries into bounded batches');

    // Load ONLY the KV shard keys (no D1, no movies.json, no series.json!)
    const mem = createMemoryStorage();
    const env = { CATALOG_DB: mem.db, CATALOG_CACHE: mem.kv };
    const ctx = createExecutionContext();
    for (const entry of shardEntries) {
      await mem.kv.put(entry.key, entry.value);
    }

    // Movie servers served straight from KV shard
    const mRes = await handleRequest(new Request('http://localhost/api/title/movie/shard-movie/servers'), env, ctx);
    assert.equal(mRes.status, 200);
    const mJson = await mRes.json();
    assert.equal(mJson.servers.length, 1);
    assert.equal(mJson.servers[0].url, 'https://morencius.com/embed/shardm1');

    // Episode servers served straight from KV shard with X-Cache: HIT
    const eRes = await handleRequest(new Request('http://localhost/api/episode/shard-series/1/1'), env, ctx);
    assert.equal(eRes.status, 200);
    assert.equal(eRes.headers.get('X-Cache'), 'HIT');
    const eJson = await eRes.json();
    assert.equal(eJson.servers.length, 1);
    assert.equal(eJson.servers[0].url, 'https://voe.sx/e/sharde1');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

