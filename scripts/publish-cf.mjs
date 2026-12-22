/**
 * Publicador del catálogo local (`out/`) hacia Cloudflare KV (0 requests del Worker)
 * o hacia cualquier instancia remota de la API vía POST /api/import por lotes.
 *
 * Uso:
 *   npm run publish:cf
 *   node scripts/publish-cf.mjs --dir=out
 *   node scripts/publish-cf.mjs --dir=out --url=https://catalogo.tu-usuario.workers.dev
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KV_KEYS } from '../src/core/config.ts';
import { serializeArtifacts } from '../src/core/normalize.ts';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_KV_VALUE_BYTES = 24 * 1024 * 1024; // 24 MiB (< 25 MiB límite KV)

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

function compactCatalogForKv(catalog) {
  return {
    meta: catalog.meta,
    movies: catalog.movies ?? [],
    series: (catalog.series ?? []).map((s) => ({
      ...s,
      seasons: (s.seasons ?? []).map((season) => ({
        number: season.number,
        episodes: (season.episodes ?? []).map((ep) => ({
          ...ep,
          description: null,
          servers: [],
        })),
      })),
    })),
  };
}

/** Construye las entradas clave-valor listas para `wrangler kv bulk put`. */
export async function buildKvBulkEntries(outDir) {
  const dir = path.resolve(outDir);
  const readFile = async (name) => {
    try { return await fs.readFile(path.join(dir, name), 'utf8'); } catch { return null; }
  };

  const catalogRaw = await readFile('catalog.json');
  if (!catalogRaw) {
    throw new Error(`No se encontró ${path.join(dir, 'catalog.json')}. Ejecuta primero "npm run scrape".`);
  }
  const catalog = JSON.parse(catalogRaw);
  const meta = catalog.meta ?? JSON.parse((await readFile('meta.json')) || '{}');
  const manifestRaw = await readFile('manifest.json');

  const filesToKeys = [
    ['index.json', KV_KEYS.index],
    ['movies.json', KV_KEYS.movies],
    ['series.json', KV_KEYS.series],
    ['catalog.json', KV_KEYS.catalog],
  ];

  let compactArtifacts = null;
  const entries = [];
  const skipped = [];

  for (const [fileName, kvKey] of filesToKeys) {
    let content = await readFile(fileName);
    if (!content) continue;
    let bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_KV_VALUE_BYTES) {
      compactArtifacts ??= serializeArtifacts(compactCatalogForKv(catalog));
      const fallback = compactArtifacts[kvKey];
      if (fallback && Buffer.byteLength(fallback, 'utf8') <= MAX_KV_VALUE_BYTES) {
        content = fallback;
        bytes = Buffer.byteLength(content, 'utf8');
      } else {
        skipped.push({ key: kvKey, bytes });
        continue;
      }
    }
    entries.push({ key: kvKey, value: content });
  }

  if (manifestRaw) {
    entries.push({ key: KV_KEYS.manifest, value: manifestRaw });
  }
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

  return { entries, skipped, meta };
}

/** Publica directamente en Cloudflare KV usando Wrangler CLI (0 peticiones al Worker). */
export async function publishToCloudflareKv(outDir, options = {}) {
  let namespaceId = options.namespaceId || process.env.CLOUDFLARE_KV_NAMESPACE_ID || '';
  if (!namespaceId) {
    const toml = await fs.readFile(path.join(ROOT, 'wrangler.toml'), 'utf8');
    namespaceId = parseKvNamespaceIdFromWrangler(toml) || '';
  }
  if (!namespaceId) {
    throw new Error('No se encontró el namespace ID de CATALOG_CACHE en wrangler.toml.');
  }

  const { entries, skipped, meta } = await buildKvBulkEntries(outDir);
  const tmpFile = path.join(os.tmpdir(), `pivote-kv-bulk-${Date.now()}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(entries), 'utf8');

  try {
    const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const args = ['wrangler', 'kv', 'bulk', 'put', tmpFile, '--namespace-id', namespaceId, '--remote'];
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: ROOT,
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      namespaceId,
      keysWritten: entries.length,
      skipped,
      meta,
      output: (stdout || stderr || '').trim(),
    };
  } finally {
    await fs.rm(tmpFile, { force: true }).catch(() => {});
  }
}

/** Sube el catálogo local por lotes compactos a POST /api/import de una instancia remota o local. */
export async function publishToRemoteUrl(outDir, targetUrl, options = {}) {
  const dir = path.resolve(outDir);
  const raw = await fs.readFile(path.join(dir, 'catalog.json'), 'utf8');
  const catalog = JSON.parse(raw);
  const allTitles = [...(catalog.movies ?? []), ...(catalog.series ?? [])];
  const chunkSize = Math.max(25, Math.min(500, Number(options.chunkSize ?? 250)));
  const base = targetUrl.replace(/\/+$/, '');
  const endpoint = `${base}/api/import`;

  const totalChunks = Math.max(1, Math.ceil(allTitles.length / chunkSize));
  let finalResponse = null;

  for (let i = 0; i < totalChunks; i++) {
    const slice = allTitles.slice(i * chunkSize, (i + 1) * chunkSize);
    const payload = {
      mode: catalog.meta?.mode ?? 'fast',
      startedAt: catalog.meta?.generatedAt ?? new Date().toISOString(),
      errors: catalog.meta?.errors ?? 0,
      reset: i === 0,
      finalize: i === totalChunks - 1,
      titles: slice,
    };

    let ok = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        const txt = await res.text();
        let json = null;
        try { json = JSON.parse(txt); } catch { /* ignore */ }
        if (!res.ok) {
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        finalResponse = json;
        ok = true;
        break;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    }
    if (!ok) {
      throw new Error(`Fallo al subir lote ${i + 1}/${totalChunks} a ${endpoint}: ${String(lastErr)}`);
    }
    options.onChunk?.(i + 1, totalChunks, Math.min((i + 1) * chunkSize, allTitles.length), allTitles.length);
  }

  return {
    endpoint,
    chunks: totalChunks,
    titles: allTitles.length,
    response: finalResponse,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const argv = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length ? rest.join('=') : 'true'];
  }));

  const dir = argv.dir || path.join(ROOT, 'out');
  if (argv.url) {
    console.log(`[publish] Subiendo ${dir} -> ${argv.url}/api/import ...`);
    const res = await publishToRemoteUrl(dir, argv.url, {
      chunkSize: argv.chunk ? Number(argv.chunk) : 250,
      onChunk: (idx, total, sent, all) => {
        console.log(`[publish] Lote ${idx}/${total} (${sent}/${all} títulos)`);
      },
    });
    console.log(`[publish] OK: ${res.titles} títulos publicados en ${res.chunks} lotes.`);
  } else {
    console.log(`[publish:cf] Subiendo artefactos de ${dir} directo a Cloudflare KV (0 requests del Worker)...`);
    const res = await publishToCloudflareKv(dir, { namespaceId: argv.namespace });
    console.log(`[publish:cf] OK: ${res.keysWritten} claves escritas en KV (${res.namespaceId}).`);
    if (res.skipped.length > 0) {
      console.warn('[publish:cf] Claves omitidas por exceder 24 MiB:', res.skipped);
    }
  }
}
