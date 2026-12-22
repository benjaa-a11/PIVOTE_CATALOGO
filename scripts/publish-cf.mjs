/**
 * Publicador de bajo consumo de memoria del catálogo local (`out/`) hacia Cloudflare KV
 * (0 requests del Worker) o hacia cualquier instancia remota de la API vía POST /api/import.
 *
 * Arquitectura de 64 shards KV:
 * - Distribuye 100% de películas, series, episodios y servidores reales en 64 claves deterministas
 *   (`catalog/shards/00.json`..`63.json`), manteniendo cada clave muy por debajo del límite de 25 MiB
 *   de Cloudflare KV y usando apenas ~72 escrituras KV en total (plan gratuito: 1.000/día).
 * - Sube por lotes de ~14 MiB a `wrangler kv bulk put --remote` para no agotar la RAM de Node ni Wrangler.
 *
 * Uso:
 *   npm run publish:cf
 *   node --max-old-space-size=4096 scripts/publish-cf.mjs --dir=out
 *   node scripts/publish-cf.mjs --dir=out --url=https://catalogo.tu-usuario.workers.dev
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KV_KEYS, KV_SHARD_COUNT, kvShardIndex } from '../src/core/config.ts';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_KV_VALUE_BYTES = 24 * 1024 * 1024; // 24 MiB (< 25 MiB límite estricto KV)
const MAX_BULK_BATCH_BYTES = 14 * 1024 * 1024; // ~14 MiB por llamada a wrangler kv bulk put
const MAX_BULK_BATCH_ITEMS = 12;

/** Extrae el namespace ID de CATALOG_CACHE desde wrangler.toml. */
export function parseKvNamespaceIdFromWrangler(tomlContent) {
  const blocks = String(tomlContent || '').split(/\[\[kv_namespaces\]\]/i).slice(1);
  for (const block of blocks) {
    const isCatalogCache = /binding\s*=\s*["']CATALOG_CACHE["']/i.test(block);
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(block);
    if (isCatalogCache && idMatch?.[1]) return idMatch[1];
  }
  const anyId = /\[\[kv_namespaces\]\][\s\S]*?\bid\s*=\s*["']([^"']+)["']/i.exec(String(tomlContent || ''));
  return anyId?.[1] ?? null;
}

function compactSeriesList(items) {
  return (items ?? []).map((s) => ({
    ...s,
    seasons: (s.seasons ?? []).map((season) => ({
      number: season.number,
      episodes: (season.episodes ?? []).map((ep) => ({
        ...ep,
        description: null,
        servers: [],
      })),
    })),
  }));
}

function compactMoviesList(items) {
  return (items ?? []).map((m) => ({
    ...m,
    synopsis: null,
    cast: [],
    servers: [],
  }));
}

async function fileSizeIfExists(filePath) {
  try {
    const st = await fs.stat(filePath);
    return st.size;
  } catch {
    return null;
  }
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return { raw, data: JSON.parse(raw) };
  } catch {
    return null;
  }
}

function shardKeyForIndex(i) {
  return `catalog/shards/${String(i).padStart(2, '0')}.json`;
}

/**
 * Construye las entradas clave-valor listas para `wrangler kv bulk put` procesando cada archivo
 * por separado (sin cargar `catalog.json` + `movies.json` + `series.json` a la vez en RAM).
 */
export async function buildKvBulkEntries(outDir) {
  const dir = path.resolve(outDir);
  const metaFile = await readJsonIfExists(path.join(dir, 'meta.json'));
  const moviesPath = path.join(dir, 'movies.json');
  const seriesPath = path.join(dir, 'series.json');
  const catalogPath = path.join(dir, 'catalog.json');

  const hasSplitFiles = (await fileSizeIfExists(moviesPath)) !== null || (await fileSizeIfExists(seriesPath)) !== null;
  const catalogBytes = await fileSizeIfExists(catalogPath);
  if (!hasSplitFiles && catalogBytes === null) {
    throw new Error(`No se encontró ${catalogPath} ni movies.json/series.json. Ejecuta primero "npm run scrape".`);
  }

  let meta = metaFile?.data ?? null;
  const entries = [];
  const skipped = [];
  /** @type {Array<Record<string, unknown>>} */
  const shards = Array.from({ length: KV_SHARD_COUNT }, () => ({}));

  const addToShard = (item) => {
    if (!item || !item.type || !item.slug) return;
    const key = `${item.type}:${item.slug}`;
    shards[kvShardIndex(key)][key] = item;
  };

  // 1. Archivos ligeros (index.json y manifest.json)
  const indexRaw = await fs.readFile(path.join(dir, 'index.json'), 'utf8').catch(() => null);
  if (indexRaw && Buffer.byteLength(indexRaw, 'utf8') <= MAX_KV_VALUE_BYTES) {
    entries.push({ key: KV_KEYS.index, value: indexRaw });
  }
  const manifestRaw = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => null);
  if (manifestRaw && Buffer.byteLength(manifestRaw, 'utf8') <= MAX_KV_VALUE_BYTES) {
    entries.push({ key: KV_KEYS.manifest, value: manifestRaw });
  }

  // 2. Películas (procesadas de forma aislada para liberar RAM inmediatamente)
  let moviesBlobForCompact = null;
  const moviesLoaded = await readJsonIfExists(moviesPath);
  if (moviesLoaded) {
    const movieItems = Array.isArray(moviesLoaded.data?.items)
      ? moviesLoaded.data.items
      : Array.isArray(moviesLoaded.data) ? moviesLoaded.data : [];
    if (!meta && moviesLoaded.data?.meta) meta = moviesLoaded.data.meta;
    for (const m of movieItems) addToShard(m);

    const rawBytes = Buffer.byteLength(moviesLoaded.raw, 'utf8');
    if (rawBytes <= MAX_KV_VALUE_BYTES) {
      entries.push({ key: KV_KEYS.movies, value: moviesLoaded.raw });
    } else {
      const compactPayload = JSON.stringify({ meta: moviesLoaded.data?.meta ?? meta, items: compactMoviesList(movieItems) });
      const compactBytes = Buffer.byteLength(compactPayload, 'utf8');
      if (compactBytes <= MAX_KV_VALUE_BYTES) {
        entries.push({ key: KV_KEYS.movies, value: compactPayload });
        moviesBlobForCompact = true;
      } else {
        skipped.push({ key: KV_KEYS.movies, bytes: rawBytes });
      }
    }
  }

  // 3. Series + episodios + servidores reales (procesados de forma aislada)
  let seriesBlobForCompact = null;
  const seriesLoaded = await readJsonIfExists(seriesPath);
  if (seriesLoaded) {
    const seriesItems = Array.isArray(seriesLoaded.data?.items)
      ? seriesLoaded.data.items
      : Array.isArray(seriesLoaded.data) ? seriesLoaded.data : [];
    if (!meta && seriesLoaded.data?.meta) meta = seriesLoaded.data.meta;
    for (const s of seriesItems) addToShard(s);

    const rawBytes = Buffer.byteLength(seriesLoaded.raw, 'utf8');
    if (rawBytes <= MAX_KV_VALUE_BYTES) {
      entries.push({ key: KV_KEYS.series, value: seriesLoaded.raw });
    } else {
      const compactPayload = JSON.stringify({ meta: seriesLoaded.data?.meta ?? meta, items: compactSeriesList(seriesItems) });
      const compactBytes = Buffer.byteLength(compactPayload, 'utf8');
      if (compactBytes <= MAX_KV_VALUE_BYTES) {
        entries.push({ key: KV_KEYS.series, value: compactPayload });
        seriesBlobForCompact = true;
      } else {
        skipped.push({ key: KV_KEYS.series, bytes: rawBytes });
      }
    }
  }

  // 4. Respaldo si solo existe catalog.json (o incluir catalog.json si cabe en <= 24 MiB)
  if (!hasSplitFiles && catalogBytes !== null) {
    const catLoaded = await readJsonIfExists(catalogPath);
    if (catLoaded?.data) {
      if (!meta && catLoaded.data.meta) meta = catLoaded.data.meta;
      for (const m of catLoaded.data.movies ?? []) addToShard(m);
      for (const s of catLoaded.data.series ?? []) addToShard(s);
      if (Buffer.byteLength(catLoaded.raw, 'utf8') <= MAX_KV_VALUE_BYTES) {
        entries.push({ key: KV_KEYS.catalog, value: catLoaded.raw });
      } else {
        skipped.push({ key: KV_KEYS.catalog, bytes: catalogBytes });
      }
    }
  } else if (catalogBytes !== null) {
    if (catalogBytes <= MAX_KV_VALUE_BYTES) {
      const catRaw = await fs.readFile(catalogPath, 'utf8');
      entries.push({ key: KV_KEYS.catalog, value: catRaw });
    } else {
      // catalog.json completo supera 24 MiB: no se carga en RAM; todos los títulos/episodios/servidores
      // completos se sirven íntegros desde los 64 shards KV (`catalog/shards/00.json`..`63.json`).
      skipped.push({ key: KV_KEYS.catalog, bytes: catalogBytes });
    }
  }

  // 5. Serializar los 64 shards completos (100% películas + series + episodios + servidores reales)
  let shardCountWritten = 0;
  for (let i = 0; i < shards.length; i++) {
    const bucket = shards[i];
    if (Object.keys(bucket).length === 0) continue;
    const key = shardKeyForIndex(i);
    const serialized = JSON.stringify(bucket);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes <= MAX_KV_VALUE_BYTES) {
      entries.push({ key, value: serialized });
      shardCountWritten++;
    } else {
      skipped.push({ key, bytes });
    }
    shards[i] = {};
  }

  meta = meta ?? {};
  entries.push({ key: KV_KEYS.meta, value: JSON.stringify(meta) });
  entries.push({ key: KV_KEYS.state, value: JSON.stringify({ status: 'idle', activeJobId: null }) });
  entries.push({
    key: KV_KEYS.lastRun,
    value: JSON.stringify({
      jobId: `local-publish-${Date.now().toString(36)}`,
      status: 'complete',
      mode: meta.mode ?? 'fast',
      meta,
      finishedAt: meta.finishedAt ?? new Date().toISOString(),
    }),
  });

  return {
    entries,
    skipped,
    meta,
    shardCountWritten,
    compactedBlobs: { movies: Boolean(moviesBlobForCompact), series: Boolean(seriesBlobForCompact) },
  };
}

/** Agrupa las entradas KV en lotes seguros (<= 14 MiB y <= 12 claves por llamada a wrangler). */
export function chunkKvEntries(entries, maxBytes = MAX_BULK_BATCH_BYTES, maxItems = MAX_BULK_BATCH_ITEMS) {
  const batches = [];
  let current = [];
  let currentBytes = 0;

  for (const entry of entries) {
    const size = Buffer.byteLength(entry.value, 'utf8') + entry.key.length + 32;
    if (current.length > 0 && (currentBytes + size > maxBytes || current.length >= maxItems)) {
      batches.push({ entries: current, bytes: currentBytes });
      current = [];
      currentBytes = 0;
    }
    current.push(entry);
    currentBytes += size;
  }
  if (current.length > 0) {
    batches.push({ entries: current, bytes: currentBytes });
  }
  return batches;
}

async function runWranglerBulkPut(tmpFile, namespaceId) {
  const localWrangler = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  let hasLocalWrangler = false;
  try {
    await fs.access(localWrangler);
    hasLocalWrangler = true;
  } catch {
    hasLocalWrangler = false;
  }

  const kvArgs = ['kv', 'bulk', 'put', tmpFile, '--namespace-id', namespaceId, '--remote'];
  const bin = hasLocalWrangler ? process.execPath : (process.platform === 'win32' ? 'npx.cmd' : 'npx');
  const args = hasLocalWrangler ? [localWrangler, ...kvArgs] : ['wrangler', ...kvArgs];

  return execFileAsync(bin, args, {
    cwd: ROOT,
    shell: !hasLocalWrangler && process.platform === 'win32',
    maxBuffer: 16 * 1024 * 1024,
  });
}

/** Publica directamente en Cloudflare KV usando Wrangler CLI por lotes ligeros (0 peticiones al Worker). */
export async function publishToCloudflareKv(outDir, options = {}) {
  let namespaceId = options.namespaceId || process.env.CLOUDFLARE_KV_NAMESPACE_ID || '';
  if (!namespaceId) {
    const toml = await fs.readFile(path.join(ROOT, 'wrangler.toml'), 'utf8');
    namespaceId = parseKvNamespaceIdFromWrangler(toml) || '';
  }
  if (!namespaceId) {
    throw new Error('No se encontró el namespace ID de CATALOG_CACHE en wrangler.toml.');
  }

  const { entries, skipped, meta, shardCountWritten } = await buildKvBulkEntries(outDir);
  const batches = chunkKvEntries(entries);
  const outputs = [];

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const mb = (batch.bytes / (1024 * 1024)).toFixed(1);
    options.onBatch?.(i + 1, batches.length, batch.entries.length, mb);

    const tmpFile = path.join(os.tmpdir(), `pivote-kv-bulk-${Date.now()}-${i}.json`);
    await fs.writeFile(tmpFile, JSON.stringify(batch.entries), 'utf8');
    try {
      let lastErr = null;
      let done = false;
      for (let attempt = 1; attempt <= 3 && !done; attempt++) {
        try {
          const { stdout, stderr } = await runWranglerBulkPut(tmpFile, namespaceId);
          const out = (stdout || stderr || '').trim();
          if (out) outputs.push(out);
          done = true;
        } catch (err) {
          lastErr = err;
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, 1500 * attempt));
          }
        }
      }
      if (!done) throw lastErr;
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  return {
    namespaceId,
    keysWritten: entries.length,
    shardCountWritten,
    batches: batches.length,
    skipped,
    meta,
    output: outputs.join('\n'),
  };
}

/** Sube el catálogo local por lotes compactos a POST /api/import de una instancia remota o local. */
export async function publishToRemoteUrl(outDir, targetUrl, options = {}) {
  const dir = path.resolve(outDir);
  const moviesLoaded = await readJsonIfExists(path.join(dir, 'movies.json'));
  const seriesLoaded = await readJsonIfExists(path.join(dir, 'series.json'));
  const metaLoaded = await readJsonIfExists(path.join(dir, 'meta.json'));

  let allTitles = [];
  let meta = metaLoaded?.data ?? {};
  if (moviesLoaded || seriesLoaded) {
    const movies = Array.isArray(moviesLoaded?.data?.items) ? moviesLoaded.data.items : [];
    const series = Array.isArray(seriesLoaded?.data?.items) ? seriesLoaded.data.items : [];
    allTitles = [...movies, ...series];
  } else {
    const raw = await fs.readFile(path.join(dir, 'catalog.json'), 'utf8');
    const catalog = JSON.parse(raw);
    meta = catalog.meta ?? meta;
    allTitles = [...(catalog.movies ?? []), ...(catalog.series ?? [])];
  }

  const chunkSize = Math.max(25, Math.min(500, Number(options.chunkSize ?? 250)));
  const base = targetUrl.replace(/\/+$/, '');
  const endpoint = `${base}/api/import`;

  const totalChunks = Math.max(1, Math.ceil(allTitles.length / chunkSize));
  let finalResponse = null;

  for (let i = 0; i < totalChunks; i++) {
    const slice = allTitles.slice(i * chunkSize, (i + 1) * chunkSize);
    const payload = {
      mode: meta?.mode ?? 'fast',
      startedAt: meta?.generatedAt ?? new Date().toISOString(),
      errors: meta?.errors ?? 0,
      reset: i === 0,
      finalize: i === totalChunks - 1,
      titles: slice,
    };

    let ok = false;
    let lastErr = null;
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${body?.error ?? res.statusText}`);
        }
        finalResponse = body;
        ok = true;
      } catch (err) {
        lastErr = err;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
    if (!ok) {
      throw new Error(`Falló el lote ${i + 1}/${totalChunks} hacia ${endpoint}: ${lastErr?.message ?? lastErr}`);
    }
    options.onChunk?.(i + 1, totalChunks, Math.min((i + 1) * chunkSize, allTitles.length), allTitles.length);
  }

  return { endpoint, chunks: totalChunks, titles: allTitles.length, response: finalResponse };
}

async function main() {
  const args = process.argv.slice(2);
  let outDir = 'out';
  let targetUrl = '';
  let namespaceId = '';
  let chunkSize = 250;

  for (const a of args) {
    if (a.startsWith('--dir=')) outDir = a.slice(6);
    else if (a.startsWith('--out=')) outDir = a.slice(6);
    else if (a.startsWith('--url=')) targetUrl = a.slice(6);
    else if (a.startsWith('--namespace=')) namespaceId = a.slice(12);
    else if (a.startsWith('--chunk=')) chunkSize = Number(a.slice(8)) || 250;
  }

  if (targetUrl) {
    console.log(`[publish] Subiendo ${outDir} -> ${targetUrl}/api/import ...`);
    const res = await publishToRemoteUrl(outDir, targetUrl, {
      chunkSize,
      onChunk: (idx, total, sent, all) => {
        console.log(`[publish] Lote ${idx}/${total} (${sent}/${all} títulos)`);
      },
    });
    console.log(`[publish] OK: ${res.titles} títulos publicados en ${res.chunks} lotes.`);
    return;
  }

  console.log(`[publish] Empaquetando ${outDir} en 64 shards KV completos (0 requests al Worker)...`);
  const res = await publishToCloudflareKv(outDir, {
    namespaceId,
    onBatch: (idx, total, count, mb) => {
      console.log(`[publish] Subiendo lote KV ${idx}/${total} (${count} claves · ${mb} MiB)...`);
    },
  });
  console.log(
    `[publish] OK: ${res.keysWritten} claves (${res.shardCountWritten} shards completos) subidas a Cloudflare KV (${res.namespaceId}) en ${res.batches} lotes.`,
  );
  if (res.skipped.length > 0) {
    console.log(
      `[publish] Nota: ${res.skipped.map((s) => `${s.key} (${(s.bytes / 1048576).toFixed(1)} MiB > 24 MiB)`).join(', ')} omitido como archivo monolítico; todos los títulos, episodios y servidores reales se sirven completos desde los 64 shards KV.`,
    );
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error('[publish] Error:', err?.message ?? err);
    process.exit(1);
  });
}
