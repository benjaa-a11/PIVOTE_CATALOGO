/**
 * Node.js HTTP server adapter for the Cloudflare Worker catalog API.
 * Runs the existing handleRequest() on 0.0.0.0:3000 with in-memory D1 + KV storage,
 * request body size limits, automatic gzip compression, and optional fixture seeding on boot.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { handleRequest } from './src/worker/api.ts';
import type { Env } from './src/worker/env.ts';
import { importCatalogBatch, publishCatalog } from './src/worker/engine.ts';
import { parseDetail, parseEpisodePayload, parseListPage } from './src/core/parse.ts';
import { buildCatalog, type CatalogEntry } from './src/core/normalize.ts';
import { createExecutionContext, createMemoryStorage } from './src/node/memory-storage.ts';
import type { Catalog } from './src/core/types.ts';

const gzipAsync = promisify(zlib.gzip);
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const MAX_IMPORT_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB para POST /api/import
const GZIP_MIN_BYTES = 2048;

function acceptsGzip(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  if (!value) return false;
  for (const part of value.split(',')) {
    const [encodingRaw, ...params] = part.split(';');
    const encoding = (encodingRaw ?? '').trim().toLowerCase();
    if (encoding !== 'gzip') continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.toLowerCase().startsWith('q='));
    if (qParam) {
      const q = Number(qParam.slice(2));
      if (Number.isFinite(q) && q === 0) return false;
    }
    return true;
  }
  return false;
}

function isCompressibleType(contentType: string | null): boolean {
  if (!contentType) return false;
  const ct = contentType.toLowerCase();
  return (
    ct.includes('application/json') ||
    ct.includes('text/html') ||
    ct.includes('text/plain') ||
    ct.includes('application/x-ndjson')
  );
}

function appendVary(existing: string | null, token: string): string {
  if (!existing) return token;
  const parts = existing.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
  }
  return parts.join(', ');
}

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Parses the repository's real captured HTML/JSON fixtures using the real core parsers
 * so the catalog explorer, detail inspector, and artifacts work immediately on startup.
 */
export async function seedCatalogFromFixtures(env: Env, fixturesDir = path.join(process.cwd(), 'fixtures')): Promise<number> {
  if (!fs.existsSync(fixturesDir)) return 0;
  const read = (name: string): string | null => {
    const full = path.join(fixturesDir, name);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  };

  const movieListHtml = read('peliculas_list.html');
  const seriesListHtml = read('series_list.html');
  const listingsBySlug = new Map<string, ReturnType<typeof parseListPage>['items'][number]>();
  if (movieListHtml) {
    for (const item of parseListPage(movieListHtml, 'https://pelisplushd.bz/peliculas?page=1').items) {
      listingsBySlug.set(`movie:${item.slug}`, item);
    }
  }
  if (seriesListHtml) {
    for (const item of parseListPage(seriesListHtml, 'https://pelisplushd.bz/series?page=1').items) {
      listingsBySlug.set(`series:${item.slug}`, item);
    }
  }

  const fixtureSpecs = [
    { file: 'movie_xibalba.html', url: 'https://pelisplushd.bz/pelicula/xibalba-mR0Mnn' },
    { file: 'movie_detail.html', url: 'https://pelisplushd.bz/pelicula/the-12-dates-of-christmas-NujT7m' },
    { file: 'series_dexter.html', url: 'https://pelisplushd.bz/serie/dexter-resurreccion' },
    { file: 'series_detail.html', url: 'https://pelisplushd.bz/serie/mas-alla-de-la-sociedad-szWpKH', episodeFile: 'episode.json' },
  ];

  const entries: CatalogEntry[] = [];
  for (const spec of fixtureSpecs) {
    const html = read(spec.file);
    if (!html) continue;
    const detail = parseDetail(html, spec.url);
    const listing = listingsBySlug.get(`${detail.type}:${detail.slug}`) ?? null;
    let episodes: Record<string, NonNullable<ReturnType<typeof parseEpisodePayload>>> | undefined;
    if (spec.episodeFile) {
      const epRaw = read(spec.episodeFile);
      if (epRaw) {
        const parsedEp = parseEpisodePayload(JSON.parse(epRaw), spec.url);
        if (parsedEp) {
          episodes = { [`${parsedEp.season}x${parsedEp.number}`]: parsedEp };
        }
      }
    }
    entries.push({ listing, detail, episodes });
  }

  if (entries.length === 0) return 0;
  const catalog = buildCatalog(entries, {
    mode: 'full',
    startedAt: new Date().toISOString(),
    errors: 0,
  });
  await publishCatalog(env, catalog, { jobId: 'fixtures-seed', mode: 'full' });
  return catalog.meta.counts.total;
}

export function createAppServer(options?: {
  port?: number;
  adminToken?: string;
  allowedOrigin?: string;
}) {
  const storage = createMemoryStorage();
  const env: Env = {
    CATALOG_DB: storage.db,
    CATALOG_CACHE: storage.kv,
    ADMIN_TOKEN: options?.adminToken ?? process.env.ADMIN_TOKEN ?? '',
    ALLOWED_ORIGIN: options?.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? '',
  };

  let activePort = options?.port ?? (Number(process.env.PORT) || 3000);

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${activePort}`).href;

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined || key.startsWith(':')) continue;
        try {
          if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
          } else {
            headers.set(key, value);
          }
        } catch {
          // ignore invalid header names/values
        }
      }

      let body: Uint8Array | undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        const isImportPath = new URL(requestUrl).pathname.replace(/\/+$/, '') === '/api/import';
        const bodyLimit = isImportPath ? MAX_IMPORT_BODY_BYTES : MAX_BODY_BYTES;
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let tooLarge = false;
        for await (const chunk of req) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          totalBytes += buf.length;
          if (totalBytes > bodyLimit) {
            tooLarge = true;
            break;
          }
          chunks.push(buf);
        }
        if (tooLarge) {
          res.statusCode = 413;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
          res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
          res.end(JSON.stringify({
            ok: false,
            error: isImportPath
              ? 'Lote de importación demasiado grande (máximo 16 MiB por lote).'
              : 'Cuerpo demasiado grande (máximo 1 MiB).',
          }));
          req.resume();
          return;
        }
        if (chunks.length > 0) {
          body = new Uint8Array(Buffer.concat(chunks));
        }
      }

      const webRequest = new Request(requestUrl, {
        method,
        headers,
        body: body ? Buffer.from(body) : undefined,
      });

      const ctx = createExecutionContext();
      const response = await handleRequest(webRequest, env, ctx);

      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (method === 'HEAD' || response.status === 204 || response.status === 304) {
        res.end();
        return;
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      const shouldGzip =
        buffer.length >= GZIP_MIN_BYTES &&
        !response.headers.get('Content-Encoding') &&
        isCompressibleType(response.headers.get('Content-Type')) &&
        acceptsGzip(req.headers['accept-encoding']);

      if (shouldGzip) {
        const compressed = await gzipAsync(buffer, { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', appendVary(response.headers.get('Vary'), 'Accept-Encoding'));
        res.setHeader('Content-Length', String(compressed.length));
        res.end(compressed);
        return;
      }

      res.setHeader('Content-Length', String(buffer.length));
      res.end(buffer);
    } catch (err) {
      console.error('[server] unhandled error:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.end(JSON.stringify({ ok: false, error: 'Error interno del servidor.' }));
      } else {
        res.end();
      }
    }
  });

  server.on('listening', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      activePort = addr.port;
    }
  });

  return { server, env, storage };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const cwd = process.cwd();
  loadEnvFile(path.join(cwd, '.env'));
  loadEnvFile(path.join(cwd, '.dev.vars'));

  const port = Number(process.env.PORT) || 3000;
  const host = '0.0.0.0';
  const { server, env } = createAppServer({ port });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  const localOutCatalog = path.join(cwd, 'out', 'catalog.json');
  if (fs.existsSync(localOutCatalog)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(localOutCatalog, 'utf8')) as Partial<Catalog>;
      const all = [...(parsed.movies ?? []), ...(parsed.series ?? [])];
      if (all.length > 0) {
        importCatalogBatch(env, {
          mode: parsed.meta?.mode ?? 'fast',
          startedAt: parsed.meta?.generatedAt,
          errors: parsed.meta?.errors ?? 0,
          reset: true,
          finalize: true,
          titles: all,
        })
          .then((res) => {
            console.log(`[Pivote Catalog API] Loaded ${res.imported} titles from out/catalog.json`);
          })
          .catch((err) => {
            console.warn('[Pivote Catalog API] Failed to load out/catalog.json:', err);
          });
      }
    } catch (err) {
      console.warn('[Pivote Catalog API] Invalid out/catalog.json:', err);
    }
  } else if (process.env.SEED_FIXTURES !== '0') {
    seedCatalogFromFixtures(env)
      .then((count) => {
        if (count > 0) console.log(`[Pivote Catalog API] Loaded ${count} fixture titles into memory cache`);
      })
      .catch((err) => {
        console.warn('[Pivote Catalog API] Fixture seed skipped:', err);
      });
  }

  server.listen(port, host, () => {
    console.log(`[Pivote Catalog API] listening on http://${host}:${port}`);
    console.log(`[Pivote Catalog API] Admin panel: http://${host}:${port}/admin`);
  });
}
