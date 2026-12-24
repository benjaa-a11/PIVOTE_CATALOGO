import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage, createExecutionContext } from '../src/node/memory-storage.ts';
import { handleRequest } from '../src/worker/api.ts';
import { sanitizeTitleInput, slugifyTitle } from '../src/worker/catalog-crud.ts';
import { kvShardKey } from '../src/core/config.ts';

function makeEnv() {
  const storage = createMemoryStorage();
  return {
    storage,
    env: {
      CATALOG_DB: storage.db,
      CATALOG_CACHE: storage.kv,
      ALLOWED_ORIGIN: '*',
    },
    ctx: createExecutionContext(),
  };
}

async function reqJson(env, ctx, path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const req = new Request(`https://catalogo.pivote.workers.dev${path}`, {
    ...init,
    headers,
  });
  const res = await handleRequest(req, env, ctx);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { res, json, text };
}

test('slugifyTitle and sanitizeTitleInput normalize accents, trailer, and strip embed69 wrappers', () => {
  assert.equal(slugifyTitle('El Señor de los Anillos: ¡Edición Especial!'), 'el-senor-de-los-anillos-edicion-especial');

  const clean = sanitizeTitleInput({
    type: 'movie',
    title: 'Dune: Parte Dos',
    year: '2024',
    rating: '8.76',
    genres: 'Ciencia ficción, Aventura, aventura',
    trailer: 'https://www.youtube.com/watch?v=Way9Dexny3w',
    servers: [
      { name: 'Embed69', url: 'https://embed69.org/f/tt15239678/', language: 'LAT' },
      { name: 'Filemoon', url: 'https://filemoon.sx/e/dune2ok', language: 'lat', kind: 'stream' },
    ],
  });

  assert.equal(clean.slug, 'dune-parte-dos');
  assert.equal(clean.year, 2024);
  assert.equal(clean.rating.value, 8.8);
  assert.deepEqual(clean.genres.map((g) => g.name), ['Ciencia ficción', 'Aventura']);
  assert.equal(clean.trailer.youtubeId, 'Way9Dexny3w');
  assert.equal(clean.servers.length, 1);
  assert.equal(clean.servers[0].url, 'https://filemoon.sx/e/dune2ok');
  assert.equal(clean.servers[0].language, 'LAT');
});

test('Full CRUD lifecycle: create movie & series, search by genre, edit & rename slug, delete & bulk-delete', async () => {
  const { env, ctx, storage } = makeEnv();

  // 1. Create Movie (201)
  const createMovie = await reqJson(env, ctx, '/api/titles', {
    method: 'POST',
    body: JSON.stringify({
      type: 'movie',
      title: 'Interstellar',
      year: 2014,
      rating: 8.7,
      duration: 169,
      imdbId: 'tt0816692',
      genres: ['Ciencia ficción', 'Drama'],
      synopsis: 'Viaje interestelar para salvar a la humanidad.',
      images: { poster: 'https://image.tmdb.org/t/p/w500/interstellar.jpg' },
      servers: [
        { name: 'Filemoon', url: 'https://filemoon.sx/e/inter01', language: 'LAT', kind: 'stream' },
        { name: 'Vidhide', url: 'https://vidhidevip.com/v/inter02', language: 'SUB', kind: 'stream' },
      ],
    }),
  });
  assert.equal(createMovie.res.status, 201);
  assert.equal(createMovie.res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(createMovie.json.ok, true);
  assert.equal(createMovie.json.title.slug, 'interstellar');
  assert.equal(createMovie.json.meta.counts.movies, 1);
  assert.equal(createMovie.json.meta.counts.servers, 2);

  // Verify 64-shard KV contains the movie
  const shardKey = kvShardKey('movie', 'interstellar');
  const shard = JSON.parse(storage.store.get(shardKey));
  assert.equal(shard['movie:interstellar'].title, 'Interstellar');

  // Duplicate slug returns 409
  const dup = await reqJson(env, ctx, '/api/titles', {
    method: 'POST',
    body: JSON.stringify({ type: 'movie', title: 'Interstellar' }),
  });
  assert.equal(dup.res.status, 409);

  // 2. Create Series with seasons, episodes & servers
  const createSeries = await reqJson(env, ctx, '/api/titles', {
    method: 'POST',
    body: JSON.stringify({
      type: 'series',
      title: 'Severance',
      year: 2022,
      rating: 8.8,
      genres: ['Ciencia ficción', 'Suspenso'],
      seasons: [
        {
          number: 1,
          episodes: [
            {
              number: 1,
              title: 'Buenas noticias sobre el infierno',
              duration: 57,
              servers: [
                { name: 'Streamwish', url: 'https://streamwish.to/e/sev101', language: 'LAT', kind: 'stream' },
              ],
            },
            {
              number: 2,
              title: 'Medio bucle',
              duration: 55,
              servers: [
                { name: 'Filemoon', url: 'https://filemoon.sx/e/sev102', language: 'SUB', kind: 'stream' },
              ],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(createSeries.res.status, 201);
  assert.equal(createSeries.json.meta.counts.movies, 1);
  assert.equal(createSeries.json.meta.counts.series, 1);
  assert.equal(createSeries.json.meta.counts.episodes, 2);
  assert.equal(createSeries.json.meta.counts.servers, 4);

  // Check episode endpoint returns newly created episode servers from cache (HIT)
  const epRes = await reqJson(env, ctx, '/api/episode/severance/1/1');
  assert.equal(epRes.res.status, 200);
  assert.equal(epRes.res.headers.get('X-Cache'), 'HIT');
  assert.equal(epRes.json.servers.length, 1);
  assert.equal(epRes.json.servers[0].url, 'https://streamwish.to/e/sev101');

  // Check /api/genres and /api/search?genre=
  const genresRes = await reqJson(env, ctx, '/api/genres');
  assert.equal(genresRes.res.status, 200);
  assert.equal(genresRes.json.genres[0].name, 'Ciencia ficción');
  assert.equal(genresRes.json.genres[0].count, 2);

  const searchGenre = await reqJson(env, ctx, '/api/search?genre=suspenso');
  assert.equal(searchGenre.res.status, 200);
  assert.equal(searchGenre.json.total, 1);
  assert.equal(searchGenre.json.items[0].slug, 'severance');

  // 3. Edit & rename slug on existing movie (PUT)
  const updateMovie = await reqJson(env, ctx, '/api/title/movie/interstellar', {
    method: 'PUT',
    body: JSON.stringify({
      type: 'movie',
      title: 'Interstellar (IMAX Edition)',
      slug: 'interstellar-imax',
      rating: 9.1,
      servers: [
        { name: 'Filemoon', url: 'https://filemoon.sx/e/inter01', language: 'LAT', kind: 'stream' },
        { name: 'Vidhide', url: 'https://vidhidevip.com/v/inter02', language: 'SUB', kind: 'stream' },
        { name: 'Voe', url: 'https://voe.sx/e/inter03', language: 'ESP', kind: 'stream' },
      ],
    }),
  });
  assert.equal(updateMovie.res.status, 200);
  assert.equal(updateMovie.json.previousSlug, 'interstellar');
  assert.equal(updateMovie.json.title.slug, 'interstellar-imax');
  assert.equal(updateMovie.json.meta.counts.movies, 1);
  assert.equal(updateMovie.json.meta.counts.servers, 5);

  // Old slug must 404, new slug must 200
  const oldFetch = await reqJson(env, ctx, '/api/title/movie/interstellar');
  assert.equal(oldFetch.res.status, 404);
  const newFetch = await reqJson(env, ctx, '/api/title/movie/interstellar-imax');
  assert.equal(newFetch.res.status, 200);
  assert.equal(newFetch.json.rating.value, 9.1);
  assert.equal(newFetch.json.servers.length, 3);

  // 4. Delete single title (DELETE)
  const delRes = await reqJson(env, ctx, '/api/title/movie/interstellar-imax', { method: 'DELETE' });
  assert.equal(delRes.res.status, 200);
  assert.equal(delRes.json.deleted, true);
  assert.equal(delRes.json.meta.counts.movies, 0);
  assert.equal(delRes.json.meta.counts.series, 1);
  assert.equal(delRes.json.meta.counts.servers, 2);

  // Deleting again returns 404
  const delAgain = await reqJson(env, ctx, '/api/title/movie/interstellar-imax', { method: 'DELETE' });
  assert.equal(delAgain.res.status, 404);

  // 5. Bulk delete remaining series
  const bulkRes = await reqJson(env, ctx, '/api/titles/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({
      items: [
        { type: 'series', slug: 'severance' },
        { type: 'movie', slug: 'no-existe' },
      ],
    }),
  });
  assert.equal(bulkRes.res.status, 200);
  assert.equal(bulkRes.json.deletedCount, 1);
  assert.equal(bulkRes.json.missingCount, 1);
  assert.equal(bulkRes.json.meta.counts.total, 0);
  assert.equal(bulkRes.json.meta.counts.episodes, 0);
  assert.equal(bulkRes.json.meta.counts.servers, 0);
});

test('POST /api/tools/resolve-embed decrypts embed69 links cleanly', async (t) => {
  const { env, ctx } = makeEnv();
  const plainUrl = 'https://vidhidevip.com/v/liveTool99';
  const jwtLink = `eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ link: plainUrl })).toString('base64url')}.sig`;
  const dataLink = [{
    video_language: 'LAT',
    sortedEmbeds: [{ servername: 'vidhide', link: jwtLink }],
  }];
  const html = `<html><script>const dataLink = ${JSON.stringify(dataLink)};</script></html>`;

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('embed69.org/f/tt9990001/')) {
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return new Response('not found', { status: 404 });
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const res = await reqJson(env, ctx, '/api/tools/resolve-embed', {
    method: 'POST',
    body: JSON.stringify({ url: 'https://embed69.org/f/tt9990001/' }),
  });
  assert.equal(res.res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.imdbId, 'tt9990001');
  assert.equal(res.json.servers.length, 1);
  assert.equal(res.json.servers[0].url, plainUrl);
});
