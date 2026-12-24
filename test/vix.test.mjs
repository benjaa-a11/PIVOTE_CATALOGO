import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVixSlug,
  buildVixTitle,
  isVixUrl,
  makeVixStreamServer,
  mcpIdToVixPath,
  optimizeVixImageUrl,
  parseVixDetailHtml,
  parseVixSearchPayload,
  parseVixUrl,
  pickVixImages,
} from '../src/core/vix.ts';
import { createMemoryStorage, createExecutionContext } from '../src/node/memory-storage.ts';
import { handleRequest } from '../src/worker/api.ts';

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

function wrapRscPayload(chunks) {
  const scripts = chunks.map((obj, idx) => {
    const payload = `${idx + 10}:["$","$L${idx + 11}",null,${JSON.stringify(obj)}]\n`;
    return `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
  }).join('');
  return `<!doctype html><html><body>${scripts}</body></html>`;
}

test('isVixUrl & parseVixUrl handle series, movies, video player URLs, and reject non-ViX domains', () => {
  assert.equal(isVixUrl('https://vix.com/es-es/detail/series-502'), true);
  assert.equal(isVixUrl('https://www.vix.com/es-mx/video/video-5035256'), true);
  assert.equal(isVixUrl('https://pelisplushd.bz/pelicula/matrix'), false);
  assert.equal(isVixUrl('not-a-url'), false);

  const series = parseVixUrl('https://vix.com/es-es/detail/series-502');
  assert.ok(series);
  assert.equal(series.kind, 'series');
  assert.equal(series.numericId, '502');
  assert.equal(series.mcpId, 'series:mcp:502');
  assert.equal(series.pathId, 'series-502');
  assert.equal(series.locale, 'es-es');
  assert.equal(series.detailUrl, 'https://vix.com/es-es/detail/series-502');

  const movie = parseVixUrl('https://vix.com/es-mx/video/video-5035256?utm=test');
  assert.ok(movie);
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.numericId, '5035256');
  assert.equal(movie.mcpId, 'video:mcp:5035256');
  assert.equal(movie.detailUrl, 'https://vix.com/es-mx/detail/video-5035256');
  assert.equal(movie.watchUrl, 'https://vix.com/es-mx/video/video-5035256');

  assert.deepEqual(mcpIdToVixPath('series:mcp:502'), { type: 'series', pathId: 'series-502', numericId: '502' });
  assert.deepEqual(mcpIdToVixPath('video:mcp:5035256'), { type: 'movie', pathId: 'video-5035256', numericId: '5035256' });
  assert.equal(mcpIdToVixPath('channel:mcp:callsign:abcd'), null);
});

test('buildVixSlug, optimizeVixImageUrl, pickVixImages, and makeVixStreamServer normalize ViX assets cleanly', () => {
  assert.equal(buildVixSlug('La Rosa de Guadalupe', '502'), 'la-rosa-de-guadalupe-vix-502');
  assert.equal(buildVixSlug('Luces, Cámara… ¡Aarón!', '5035256'), 'luces-camara-aaron-vix-5035256');

  const optimized = optimizeVixImageUrl('https://images.vix.com/prod/poster/rosa.jpg', 500);
  assert.equal(optimized, 'https://images.vix.com/prod/poster/rosa.jpg?tr=w-500,q-80');
  assert.ok(!optimized.includes('%2C'), 'ImageKit comma must not be percent-encoded');

  const imgs = pickVixImages([
    { imageRole: 'HORIZONTAL_HERO', link: 'https://images.vix.com/prod/hero.jpg' },
    { imageRole: 'VERTICAL_POSTER', link: 'https://images.vix.com/prod/poster.jpg' },
  ]);
  assert.equal(imgs.poster, 'https://images.vix.com/prod/poster.jpg?tr=w-500,q-80');
  assert.equal(imgs.hero, 'https://images.vix.com/prod/hero.jpg?tr=w-1280,q-80');

  const srvFree = makeVixStreamServer('4732133', { accessTier: 'free' });
  assert.equal(srvFree.name, 'ViX Gratis');
  assert.equal(srvFree.url, 'https://vix.com/es-es/video/video-4732133');
  assert.equal(srvFree.host, 'vix.com');
  assert.equal(srvFree.language, 'LAT');
  assert.equal(srvFree.kind, 'stream');

  const srvPrem = makeVixStreamServer('5035256', { accessTier: 'premium' });
  assert.equal(srvPrem.name, 'ViX Premium');
});

test('parseVixDetailHtml extracts full series & movie metadata, seasons, and inline episodes from Next.js RSC', () => {
  const seriesDetailChunk = {
    data: {
      id: 'series:mcp:502',
      videoType: 'SERIES',
      title: 'La Rosa de Guadalupe',
      description: 'Antología dramática inspirada en historias de fe y milagros.',
      computedContentYear: 2008,
      badges: ['AVOD'],
      ratings: [{ ratingValue: 'TV-14' }],
      genresV2: [{ name: 'Drama' }, { name: 'Novelas' }],
      copyrightOwners: [{ name: 'Televisa' }],
      contributors: [{ name: 'Actriz Ejemplo', roles: ['ACTOR'] }, { name: 'Director Ejemplo', roles: ['DIRECTOR'] }],
      imageAssets: [
        { imageRole: 'VERTICAL_POSTER', link: 'https://images.vix.com/prod/rosa-poster.jpg' },
        { imageRole: 'HORIZONTAL_HERO', link: 'https://images.vix.com/prod/rosa-hero.jpg' },
      ],
    },
  };

  const seasonsChunk = {
    seasons: {
      edges: [
        { node: { id: 'season:mcp:502-2025', title: 'Temporada 2025', yearReleased: 2025 } },
        { node: { id: 'season:mcp:502-2024', title: 'Temporada 2024', yearReleased: 2024 } },
      ],
    },
    episodesConnection: {
      edges: [
        {
          node: {
            id: 'video:mcp:4732133',
            episodeNumber: 1,
            title: 'El primer milagro',
            description: 'Capítulo estreno de temporada.',
            badges: ['AVOD'],
            videoTypeData: { playbackData: { streamMetadata: { duration: 2640 } } },
            imageAssets: [{ imageRole: 'SNAPSHOT', link: 'https://images.vix.com/prod/ep1.jpg' }],
          },
        },
      ],
    },
  };

  const parsedSeries = parseVixDetailHtml(
    wrapRscPayload([seriesDetailChunk, seasonsChunk]),
    'https://vix.com/es-es/detail/series-502',
  );
  assert.equal(parsedSeries.type, 'series');
  assert.equal(parsedSeries.title, 'La Rosa de Guadalupe');
  assert.equal(parsedSeries.year, 2008);
  assert.equal(parsedSeries.accessTier, 'free');
  assert.deepEqual(parsedSeries.genres.map((g) => g.name), ['Drama', 'Novelas']);
  assert.deepEqual(parsedSeries.productionCompanies.map((c) => c.name), ['Televisa']);
  assert.deepEqual(parsedSeries.cast.map((c) => c.name), ['Actriz Ejemplo']);
  assert.deepEqual(parsedSeries.directors.map((d) => d.name), ['Director Ejemplo']);
  assert.equal(parsedSeries.seasons.length, 2);
  assert.equal(parsedSeries.inlineEpisodes.length, 1);
  assert.equal(parsedSeries.inlineEpisodes[0].duration, 44);
  assert.equal(parsedSeries.inlineEpisodes[0].servers[0].url, 'https://vix.com/es-es/video/video-4732133');

  const builtSeries = buildVixTitle(parsedSeries, [
    {
      number: 18,
      title: 'Temporada 2025',
      episodes: parsedSeries.inlineEpisodes,
    },
  ]);
  assert.equal(builtSeries.source, 'vix');
  assert.equal(builtSeries.slug, 'la-rosa-de-guadalupe-vix-502');
  assert.equal(builtSeries.seasonsCount, 1);
  assert.equal(builtSeries.episodesCount, 1);

  const movieChunk = {
    data: {
      id: 'video:mcp:5035256',
      videoType: 'MOVIE',
      title: 'Luces, Cámara… ¡Aarón!',
      description: 'Película documental especial.',
      computedContentYear: 2025,
      videoTypeData: { playbackData: { streamMetadata: { duration: 5400 } } },
      badges: ['PREMIUM'],
      genresV2: [{ name: 'Comedia' }],
      imageAssets: [{ imageRole: 'VERTICAL_POSTER', link: 'https://images.vix.com/prod/aaron.jpg' }],
    },
  };
  const parsedMovie = parseVixDetailHtml(
    wrapRscPayload([movieChunk]),
    'https://vix.com/es-es/detail/video-5035256',
  );
  const builtMovie = buildVixTitle(parsedMovie, []);
  assert.equal(builtMovie.type, 'movie');
  assert.equal(builtMovie.source, 'vix');
  assert.equal(builtMovie.accessTier, 'premium');
  assert.equal(builtMovie.duration, 90);
  assert.equal(builtMovie.servers.length, 1);
  assert.equal(builtMovie.servers[0].name, 'ViX Premium');
  assert.equal(builtMovie.servers[0].url, 'https://vix.com/es-es/video/video-5035256');
});

test('parseVixSearchPayload filters out live channels and sports transmissions while keeping VOD movies & series', () => {
  const payload = {
    searchVideosV2: {
      contentConnection: {
        totalCount: 4,
        pageInfo: { hasNextPage: false, endCursor: null },
        edges: [
          { node: { id: 'channel:mcp:callsign:lasestrellas', title: 'Las Estrellas En Vivo' } },
          { node: { id: 'transmission:matchid:9988', title: 'Partido en vivo' } },
          {
            node: {
              id: 'series:mcp:502',
              videoType: 'SERIES',
              title: 'La Rosa de Guadalupe',
              computedContentYear: 2008,
              badges: ['AVOD'],
              genresV2: [{ name: 'Drama' }],
              imageAssets: [{ imageRole: 'VERTICAL_POSTER', link: 'https://images.vix.com/prod/rosa.jpg' }],
            },
          },
          {
            node: {
              id: 'video:mcp:5035256',
              videoType: 'MOVIE',
              title: 'Cantinflas Clásico',
              computedContentYear: 1964,
              badges: ['PREMIUM'],
              genresV2: [{ name: 'Comedia' }],
              imageAssets: [{ imageRole: 'VERTICAL_POSTER', link: 'https://images.vix.com/prod/cantinflas.jpg' }],
            },
          },
        ],
      },
    },
  };

  const result = parseVixSearchPayload(payload);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].type, 'series');
  assert.equal(result.items[0].url, 'https://vix.com/es-es/detail/series-502');
  assert.equal(result.items[1].type, 'movie');
  assert.equal(result.items[1].accessTier, 'premium');

  const moviesOnly = parseVixSearchPayload(payload, { type: 'movie' });
  assert.equal(moviesOnly.items.length, 1);
  assert.equal(moviesOnly.items[0].title, 'Cantinflas Clásico');
});

test('Worker API supports multi-source filtering (?source=vix), ViX server serving without Pelisplushd calls, and validation', async () => {
  const { env, ctx } = makeEnv();

  // Save a Pelisplushd movie
  const pCreate = await reqJson(env, ctx, '/api/titles', {
    method: 'POST',
    body: JSON.stringify({
      type: 'movie',
      source: 'pelisplushd',
      title: 'Inception',
      year: 2010,
      url: 'https://pelisplushd.bz/pelicula/inception',
      genres: ['Ciencia ficción'],
      servers: [{ name: 'Filemoon', url: 'https://filemoon.sx/e/inc01', language: 'LAT', kind: 'stream' }],
    }),
  });
  assert.equal(pCreate.res.status, 201);

  // Save a ViX series with episode watch server
  const vCreate = await reqJson(env, ctx, '/api/titles', {
    method: 'POST',
    body: JSON.stringify({
      type: 'series',
      source: 'vix',
      externalId: 'series:mcp:502',
      accessTier: 'free',
      slug: 'la-rosa-de-guadalupe-vix-502',
      title: 'La Rosa de Guadalupe',
      year: 2008,
      url: 'https://vix.com/es-es/detail/series-502',
      genres: ['Drama', 'Novelas'],
      seasons: [
        {
          number: 18,
          title: 'Temporada 2025',
          episodes: [
            {
              season: 18,
              number: 1,
              title: 'El primer milagro',
              duration: 44,
              externalId: 'video:mcp:4732133',
              servers: [
                { name: 'ViX Gratis', url: 'https://vix.com/es-es/video/video-4732133', language: 'LAT', kind: 'stream' },
              ],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(vCreate.res.status, 201);
  assert.equal(vCreate.json.title.source, 'vix');
  assert.equal(vCreate.json.title.accessTier, 'free');

  // Filter by source=vix
  const vixSearch = await reqJson(env, ctx, '/api/search?source=vix');
  assert.equal(vixSearch.res.status, 200);
  assert.equal(vixSearch.json.total, 1);
  assert.equal(vixSearch.json.items[0].slug, 'la-rosa-de-guadalupe-vix-502');
  assert.equal(vixSearch.json.items[0].source, 'vix');

  // Filter by source=pelisplushd
  const pelisSearch = await reqJson(env, ctx, '/api/search?source=pelisplushd');
  assert.equal(pelisSearch.res.status, 200);
  assert.equal(pelisSearch.json.total, 1);
  assert.equal(pelisSearch.json.items[0].slug, 'inception');

  // Invalid source filter -> 400
  const badSource = await reqJson(env, ctx, '/api/search?source=netflix');
  assert.equal(badSource.res.status, 400);

  // Serving ViX episode returns ViX watch server directly without touching Pelisplushd
  const epRes = await reqJson(env, ctx, '/api/episode/la-rosa-de-guadalupe-vix-502/18/1');
  assert.equal(epRes.res.status, 200);
  assert.equal(epRes.json.servers.length, 1);
  assert.equal(epRes.json.servers[0].url, 'https://vix.com/es-es/video/video-4732133');

  // Validation on ViX endpoints
  const badVixSearch = await reqJson(env, ctx, '/api/tools/vix/search');
  assert.equal(badVixSearch.res.status, 400);

  const badVixImport = await reqJson(env, ctx, '/api/tools/vix/import', {
    method: 'POST',
    body: JSON.stringify({ url: 'https://example.com/nope' }),
  });
  assert.equal(badVixImport.res.status, 400);
});
