import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractImdbIdFromUrl,
  groupServers,
  isEmbedAggregatorUrl,
  parseEmbed69Html,
  resolveServers,
} from '../src/core/servers.ts';
import { HttpError } from '../src/core/http.ts';
import { createAppServer } from '../server.ts';

async function encryptEmbedLink(plainUrl, challenge, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(challenge + salt),
  );
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-CBC' }, false, ['decrypt', 'encrypt']);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, new TextEncoder().encode(plainUrl)),
  );
  const merged = new Uint8Array(iv.length + cipher.length);
  merged.set(iv, 0);
  merged.set(cipher, iv.length);
  return Buffer.from(merged).toString('base64');
}

function makeFakeJwt(payload) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(payload)}.sig`;
}

test('identifies embed aggregator URLs and extracts IMDb IDs cleanly', () => {
  assert.equal(isEmbedAggregatorUrl('https://embed69.org/f/tt38884617/'), true);
  assert.equal(isEmbedAggregatorUrl('https://www.embed69.org/f/tt44082819-1x01/'), true);
  assert.equal(isEmbedAggregatorUrl('https://voe.sx/e/nt94dgvdncue'), false);
  assert.equal(isEmbedAggregatorUrl('https://morencius.com/embed/1yrjq4h21v5c'), false);

  assert.equal(extractImdbIdFromUrl('https://embed69.org/f/tt38884617/'), 'tt38884617');
  assert.equal(extractImdbIdFromUrl('https://embed69.org/f/tt44082819-1x01/'), 'tt44082819');
  assert.equal(extractImdbIdFromUrl('https://voe.sx/e/nt94dgvdncue'), null);
});

test('parseEmbed69Html decrypts AES-256-CBC, plaintext, and JWT servers by language and kind', async () => {
  const challenge = '15fe7230117c4fba7c5fb4dd234880c2';
  const salt = '6d07665b9850a0db';

  const dataLink = [
    {
      file_id: 1,
      video_language: 'SUB',
      sortedEmbeds: [
        { servername: 'voe', link: await encryptEmbedLink('https://voe.sx/e/subvoe123', challenge, salt), type: 'video' },
      ],
      downloadEmbeds: [
        { servername: 'streamwish', link: await encryptEmbedLink('https://hglink.to/d/subdl123', challenge, salt), type: 'download' },
      ],
    },
    {
      file_id: 2,
      video_language: 'LAT',
      sortedEmbeds: [
        { servername: 'vidhide', link: await encryptEmbedLink('https://morencius.com/embed/latvh123', challenge, salt), type: 'video' },
        { servername: 'streamingembed', link: makeFakeJwt({ link: 'https://vipstream.example/e/latvip' }), type: 'video' },
        { servername: 'streamwish', link: 'https://hglink.to/e/latplain123', type: 'video' },
        { servername: 'embed69', link: 'https://embed69.org/f/tt9999999/', type: 'video' },
      ],
      downloadEmbeds: [
        { servername: 'vidhide', link: await encryptEmbedLink('https://morencius.com/download/latvh123', challenge, salt), type: 'download' },
      ],
    },
  ];

  const html = `
    <html><body><script>
      let dataLink = ${JSON.stringify(dataLink)};
      const LINK_CHALLENGE = '${challenge}';
      const LINK_SALT = '${salt}';
    </script></body></html>
  `;

  const servers = await parseEmbed69Html(html);
  // Wrapper embed69.org must never appear in resolved servers
  assert.equal(servers.some((s) => s.url.includes('embed69.org')), false);
  assert.equal(servers.length, 6);

  // LAT streams sorted first, then LAT downloads, then SUB streams, then SUB downloads
  assert.equal(servers[0].language, 'LAT');
  assert.equal(servers[0].languageLabel, 'Latino');
  assert.equal(servers[0].name, 'Vidhide');
  assert.equal(servers[0].kind, 'stream');
  assert.equal(servers[0].host, 'morencius.com');
  assert.equal(servers[0].url, 'https://morencius.com/embed/latvh123');

  assert.equal(servers[1].name, 'VIP');
  assert.equal(servers[1].url, 'https://vipstream.example/e/latvip');

  assert.equal(servers[2].name, 'Streamwish');
  assert.equal(servers[2].url, 'https://hglink.to/e/latplain123');

  assert.equal(servers[3].kind, 'download');
  assert.equal(servers[3].url, 'https://morencius.com/download/latvh123');

  assert.equal(servers[4].language, 'SUB');
  assert.equal(servers[4].languageLabel, 'Subtitulado');
  assert.equal(servers[4].name, 'Voe');
  assert.equal(servers[4].url, 'https://voe.sx/e/subvoe123');

  const grouped = groupServers(servers);
  assert.deepEqual(grouped.languages, ['LAT', 'SUB']);
  assert.equal(grouped.streams.length, 4);
  assert.equal(grouped.downloads.length, 2);
});

test('resolveServers expands embed69 wrappers and preserves direct servers without leaving wrapper URLs', async () => {
  const challenge = 'abcd1234';
  const salt = 'ef567890';
  const encrypted = await encryptEmbedLink('https://voe.sx/e/resolved01', challenge, salt);
  const embedHtml = `<script>let dataLink=[{"video_language":"LAT","sortedEmbeds":[{"servername":"voe","link":"${encrypted}","type":"video"}]}];const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';</script>`;

  const result = await resolveServers(
    [
      { name: 'Embed69', url: 'https://embed69.org/f/tt38884617/', order: 1 },
      { name: 'Directo', url: 'https://filemoon.sx/e/direct02', order: 2 },
    ],
    {
      referer: 'https://pelisplushd.bz/pelicula/demo',
      fetchHtml: async (url) => {
        assert.equal(url, 'https://embed69.org/f/tt38884617/');
        return embedHtml;
      },
    },
  );

  assert.equal(result.imdbId, 'tt38884617');
  assert.equal(result.servers.length, 2);
  assert.equal(result.servers.some((s) => isEmbedAggregatorUrl(s.url)), false);
  assert.equal(result.servers[0].url, 'https://voe.sx/e/resolved01');
  assert.equal(result.servers[1].url, 'https://filemoon.sx/e/direct02');
});

test('API /api/title/movie/:slug/servers and /api/episode/:slug/:s/:e decrypt, cache in D1, filter, and return ETag/304', async (t) => {
  const { server } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const challenge = '1122334455';
  const salt = 'aabbccddee';

  const movieEmbedHtml = `<script>
    let dataLink = ${JSON.stringify([
      {
        video_language: 'LAT',
        sortedEmbeds: [
          { servername: 'vidhide', link: await encryptEmbedLink('https://morencius.com/embed/m_lat', challenge, salt), type: 'video' },
        ],
        downloadEmbeds: [
          { servername: 'streamwish', link: await encryptEmbedLink('https://hglink.to/d/m_lat', challenge, salt), type: 'download' },
        ],
      },
      {
        video_language: 'ESP',
        sortedEmbeds: [
          { servername: 'voe', link: await encryptEmbedLink('https://voe.sx/e/m_esp', challenge, salt), type: 'video' },
        ],
      },
    ])};
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
  </script>`;

  const epEmbedHtml = `<script>
    let dataLink = ${JSON.stringify([
      {
        video_language: 'LAT',
        sortedEmbeds: [
          { servername: 'voe', link: await encryptEmbedLink('https://voe.sx/e/ep_1x1_lat', challenge, salt), type: 'video' },
          { servername: 'streamwish', link: await encryptEmbedLink('https://hglink.to/e/ep_1x1_lat', challenge, salt), type: 'video' },
        ],
      },
    ])};
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
  </script>`;

  let epFetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input.url);
    if (url.startsWith(base)) return realFetch(input, init);
    if (url === 'https://pelisplushd.bz/pelicula/test-movie') {
      return Promise.resolve(new Response(
        `<h1 class="fiche-title">Test Movie</h1><script>video[1]='https://embed69.org/f/tt1234567/';</script>`,
        { status: 200 },
      ));
    }
    if (url === 'https://embed69.org/f/tt1234567/') {
      return Promise.resolve(new Response(movieEmbedHtml, { status: 200 }));
    }
    if (url === 'https://pelisplushd.bz/serie/test-series/episodio/1/1') {
      epFetches++;
      return Promise.resolve(new Response(JSON.stringify({
        success: true,
        data: {
          hash: '#s1-e1',
          episode: { season: 1, episode: 1, title: 'Capítulo 1', duration: 48, estreno: 0 },
          servers: [{ name: 'Embed69', url: 'https://embed69.org/f/tt7654321-1x01/', orden: 1 }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url === 'https://embed69.org/f/tt7654321-1x01/') {
      return Promise.resolve(new Response(epEmbedHtml, { status: 200 }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  t.after(() => { globalThis.fetch = realFetch; });

  // Movie servers endpoint with language filter
  const movRes = await realFetch(`${base}/api/title/movie/test-movie/servers?lang=LAT&kind=stream`);
  assert.equal(movRes.status, 200);
  const movJson = await movRes.json();
  assert.equal(movJson.imdbId, 'tt1234567');
  assert.equal(movJson.count, 1);
  assert.equal(movJson.servers[0].url, 'https://morencius.com/embed/m_lat');
  assert.equal(movJson.servers.some((s) => s.url.includes('embed69.org')), false);

  // Episode servers endpoint resolves live and caches in D1
  const epRes1 = await realFetch(`${base}/api/episode/test-series/1/1`);
  assert.equal(epRes1.status, 200);
  const etag = epRes1.headers.get('etag');
  assert.ok(etag);
  const epJson1 = await epRes1.json();
  assert.equal(epJson1.imdbId, 'tt7654321');
  assert.equal(epJson1.count, 2);
  assert.equal(epJson1.servers[0].url, 'https://voe.sx/e/ep_1x1_lat');
  assert.equal(epFetches, 1);

  // Second request hits D1 cache (no extra external fetch)
  const epRes2 = await realFetch(`${base}/api/episode/test-series/1/1`);
  assert.equal(epRes2.headers.get('x-cache'), 'HIT');
  assert.equal(epFetches, 1);

  // Conditional ETag returns 304
  const ep304 = await realFetch(`${base}/api/episode/test-series/1/1`, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(ep304.status, 304);

  // Invalid params return 400
  const badEp = await realFetch(`${base}/api/episode/test-series/0/abc`);
  assert.equal(badEp.status, 400);
  const badKind = await realFetch(`${base}/api/episode/test-series/1/1?kind=torrent`);
  assert.equal(badKind.status, 400);
});

test('parseEmbed69Html extracts real servers from uqlink.php iframe wrappers and ignores cdn-cgi', async () => {
  const uqHtml = `<!doctype html><iframe src="https://uqload.vc/e/ymsseoenmkc4" referrerpolicy="no-referrer"></iframe><iframe src="https://embed69.org/cdn-cgi/challenge"></iframe>`;
  const servers = await parseEmbed69Html(uqHtml);
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, 'https://uqload.vc/e/ymsseoenmkc4');
  assert.equal(servers[0].provider, 'uqload');
  assert.equal(servers[0].name, 'Uqload');
});

test('resolveServers caches 404 silently without console.error spam and propagates transient 503 when throwOnTransient is true', async () => {
  const cache = new Map();
  let calls404 = 0;
  const origError = console.error;
  const errLogs = [];
  console.error = (...args) => errLogs.push(args.join(' '));
  try {
    const r1 = await resolveServers(
      [{ name: 'Embed69', url: 'https://embed69.org/f/tt28441297-1x05/', order: 1 }],
      {
        wrapperCache: cache,
        throwOnTransient: true,
        fetchHtml: async (url) => {
          calls404++;
          throw new HttpError(`HTTP 404 al obtener ${url}`, 404, url);
        },
      },
    );
    assert.equal(r1.servers.length, 0);
    assert.equal(r1.notFoundWrappers, 1);
    assert.equal(calls404, 1);
    assert.equal(errLogs.length, 0, '404 must not spam console.error');

    // Second call hits cache (0 extra HTTP calls)
    const r2 = await resolveServers(
      [{ name: 'Embed69', url: 'https://embed69.org/f/tt28441297-1x05/', order: 1 }],
      {
        wrapperCache: cache,
        throwOnTransient: true,
        fetchHtml: async () => {
          calls404++;
          return '';
        },
      },
    );
    assert.equal(r2.servers.length, 0);
    assert.equal(calls404, 1, '404 wrapper must be cached');

    // Transient 503 throws when throwOnTransient is true so mapAdaptive can throttle & retry
    await assert.rejects(
      () => resolveServers(
        [{ name: 'Embed69', url: 'https://embed69.org/f/tt9999999-1x01/', order: 1 }],
        {
          throwOnTransient: true,
          fetchHtml: async (url) => {
            throw new HttpError(`HTTP 503 al obtener ${url}`, 503, url);
          },
        },
      ),
      (err) => err instanceof HttpError && err.status === 503,
    );
  } finally {
    console.error = origError;
  }
});

