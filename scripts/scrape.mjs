/**
 * Runner local: ejecuta el mismo pipeline por fases que la API remota.
 * Útil para validar, generar el catálogo por primera vez o recuperarse de un fallo.
 *
 *   node scripts/scrape.mjs --mode=full
 *   node scripts/scrape.mjs --mode=lite --sample=200
 *   node scripts/scrape.mjs --job=<id>   (reanuda un job interrumpido)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assemble, buildQueue, discoverBatch, enrichBatch, initJob, queueKey,
  stateKey,
} from '../src/core/pipeline.ts';
import { ARTIFACT_KEYS, BATCH_PAUSE_MS } from '../src/core/config.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, '.cache');
const OUT = path.join(ROOT, 'out');

const argv = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.replace(/^--/, '').split('=');
  return [key, rest.join('=') ?? 'true'];
}));
const mode = argv.mode === 'lite' ? 'lite' : 'full';
const jobId = argv.job || `local-${Date.now().toString(36)}`;
const sample = argv.sample ? Number(argv.sample) : null;
const maxPages = argv.pages ? Number(argv.pages) : null;
const base = path.join(CACHE, 'jobs', jobId);

await fs.mkdir(base, { recursive: true });
await fs.mkdir(OUT, { recursive: true });

const store = {
  async put(key, value) {
    const target = path.join(base, key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, value, 'utf8');
  },
  async get(key) {
    try { return await fs.readFile(path.join(base, key), 'utf8'); } catch { return null; }
  },
  async list(prefix) {
    const found = [];
    async function walk(dir) {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(base, full).replace(/\\/g, '/');
        if (entry.isDirectory()) await walk(full);
        else if (rel.startsWith(prefix)) found.push(rel);
      }
    }
    await walk(base);
    return found.sort();
  },
};

const log = (phase, message) => console.log(`[${new Date().toISOString()}] ${phase}: ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pause = async () => { if (BATCH_PAUSE_MS > 0) await sleep(BATCH_PAUSE_MS); };
const exists = async (key) => (await store.get(key)) !== null;
const readState = async () => JSON.parse(await store.get(stateKey(jobId)));

let state;
if (await exists(stateKey(jobId))) {
  state = await readState();
  log('resume', `job ${jobId} en fase ${state.phase} (${state.processed} títulos)`);
} else {
  state = await initJob(store, jobId, mode);
  if (maxPages) {
    state.maxPages = {
      movie: Math.min(state.maxPages.movie, maxPages),
      series: Math.min(state.maxPages.series, maxPages),
    };
    state.listBatches = {
      movie: Math.max(0, Math.ceil((state.maxPages.movie - 1) / 12)),
      series: Math.max(0, Math.ceil((state.maxPages.series - 1) / 12)),
    };
    await store.put(stateKey(jobId), JSON.stringify(state));
  }
  log('init', `páginas movie=${state.maxPages.movie} series=${state.maxPages.series} · modo=${mode}`);
}

for (const type of ['movie', 'series']) {
  for (let i = 0; i < state.listBatches[type]; i++) {
    const key = ARTIFACT_KEYS.listShard(jobId, type, i + 1);
    if (await exists(key)) continue;
    const result = await discoverBatch(store, jobId, type, i);
    log('discover', `${type} lote ${i + 1}/${state.listBatches[type]}: ${result.processed} títulos, ${result.errors} errores`);
    await pause();
  }
}

if (!state.titleBatches || !(await exists(queueKey(jobId, 0)))) {
  state = await buildQueue(store, jobId);
  log('queue', `${state.titleBatches} lotes de enriquecimiento`);
}

let planned = state.titleBatches;
if (sample && planned > Math.ceil(sample / 40)) planned = Math.ceil(sample / 40);
for (let i = 0; i < planned; i++) {
  if (await exists(ARTIFACT_KEYS.titleShard(jobId, i))) continue;
  const result = await enrichBatch(store, jobId, i);
  log('enrich', `lote ${i + 1}/${planned}: ${result.processed} títulos, ${result.errors} errores`);
  await pause();
}

if (!sample) {
  const meta = await assemble(store, jobId);
  for (const [key, name] of [
    [ARTIFACT_KEYS.catalog, 'catalog.json'], [ARTIFACT_KEYS.movies, 'movies.json'],
    [ARTIFACT_KEYS.series, 'series.json'], [ARTIFACT_KEYS.index, 'index.json'],
    [ARTIFACT_KEYS.manifest, 'manifest.json'],
  ]) {
    const value = await store.get(key);
    if (value) await fs.writeFile(path.join(OUT, name), value, 'utf8');
  }
  log('done', JSON.stringify(meta.counts));
  console.log(`\nArtefactos en: ${OUT}`);
} else {
  log('sample', `Muestra de ${planned} lotes completada; se omite ensamblaje (usa sin --sample para publicar).`);
}
