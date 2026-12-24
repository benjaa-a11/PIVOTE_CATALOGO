/**
 * Extractor CLI ultrarrápido local (0 consumo de Cloudflare Workers).
 * Corre en tu PC o en GitHub Actions sin límites de subrequests ni CPU 10 ms.
 *
 * Ejemplos:
 *   npm run scrape                                              (catálogo completo modo fast, 24 conexiones)
 *   npm run scrape -- --mode=lite --concurrency=20              (fichas + servidores reales películas)
 *   npm run scrape -- --mode=full --pages=2                     (prueba rápida con episodios + servidores reales)
 *   npm run scrape -- --mode=fast --incremental                 (solo títulos nuevos, segundos)
 *   npm run scrape -- --mode=fast --resume                      (reanuda tras corte de red o Ctrl+C)
 *   npm run scrape -- --mode=fast --publish=cf                  (extrae y publica directo a Cloudflare KV)
 *   npm run scrape -- --mode=fast --publish=https://tu-api.dev  (extrae y sube por lotes a /api/import)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLocalScrape } from '../src/node/local-scraper.ts';
import { publishToRemoteUrl } from './publish-cf.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(args) {
  const out = {};
  for (const arg of args) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq < 0) {
      out[arg.slice(2)] = 'true';
    } else {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    }
  }
  return out;
}

function fmtSec(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0s';
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const argv = parseArgs(process.argv.slice(2));
if (argv.help === 'true' || argv.h === 'true') {
  console.log(`
Pivote · Extractor Local Multi-Fuente (0 consumo Cloudflare)

Opciones:
  --source=pelisplushd|vix|all  Fuente a extraer (default: pelisplushd)
                                pelisplushd: catálogo de pelisplushd.bz
                                vix: catálogo de películas, series y novelas de vix.com
                                all: ambas fuentes combinadas sin colisiones
  --merge                       Conserva en out/ los títulos previos de otras fuentes (ideal con --source=vix)
  --mode=fast|lite|full         Modo de extracción (default: fast)
                                fast: fichas rápidas (episodios bajo demanda)
                                lite: fichas + servidores reales películas (+ episodios ViX)
                                full: fichas + todos los episodios + servidores reales de todo
  --pages=N                     Límite de páginas/carruseles por sección (default: 0 = catálogo completo)
  --concurrency=N               Conexiones simultáneas adaptativas (default: 20, máx: 40)
  --incremental                 Omite títulos ya guardados en out/catalog.json
  --retry-empty                 En modo incremental, reintenta títulos/episodios que quedaron sin servidores (404 previo)
  --resume                      Reanuda desde el último checkpoint si se interrumpió
  --out=DIR                     Carpeta de salida (default: out)
  --publish=cf|URL              Publica al terminar directo a Cloudflare KV ("cf") o vía /api/import ("https://...")
`);
  process.exit(0);
}

const source = argv.source === 'vix' || argv.source === 'all' ? argv.source : 'pelisplushd';
const merge = argv.merge === 'true' || argv.merge === '1';
const mode = argv.mode === 'lite' || argv.mode === 'full' ? argv.mode : 'fast';
const pages = argv.pages ? Number(argv.pages) : 0;
const concurrency = argv.concurrency ? Number(argv.concurrency) : (mode === 'fast' ? 24 : 18);
const incremental = argv.incremental === 'true' || argv.incremental === '1';
const retryEmpty = argv['retry-empty'] === 'true' || argv['retry-empty'] === '1';
const resume = argv.resume === 'true' || argv.resume === '1';
const outDir = argv.out ? path.resolve(argv.out) : path.join(ROOT, 'out');
const publishTarget = argv.publish || '';

console.log(
  `[pivote] Iniciando extracción local (0 cuota Cloudflare) · fuente=${source} · modo=${mode} · concurrencia=${concurrency}` +
  `${pages > 0 ? ` · límite=${pages}` : ' · catálogo completo'}` +
  `${merge ? ' · merge' : ''}${incremental ? ' · incremental' : ''}${retryEmpty ? ' · retry-empty' : ''}${resume ? ' · resume' : ''}`,
);

let lastPhase = '';
const result = await runLocalScrape({
  source,
  merge,
  mode,
  pages,
  concurrency,
  incremental,
  retryEmpty,
  resume,
  outDir,
  onProgress(ev) {
    if (ev.phase === 'done') return;
    if (ev.phase !== lastPhase) {
      lastPhase = ev.phase;
      if (ev.message) console.log(`[${ev.phase}] ${ev.message}`);
    }
    if (ev.total > 0) {
      const pct = Math.min(100, Math.round((ev.done / ev.total) * 100));
      const eta = ev.ratePerSec > 0 && ev.total > ev.done
        ? ` · ETA ~${fmtSec((ev.total - ev.done) / ev.ratePerSec)}`
        : '';
      const unit = ev.phase === 'discover' ? 'págs/s' : ev.phase === 'enrichEpisodes' ? 'eps/s' : 'títulos/s';
      const rateStr = ev.ratePerSec > 0 ? ` · ${ev.ratePerSec.toFixed(1)} ${unit}` : '';
      const skipStr = ev.skipped > 0 ? ` · ${ev.skipped} reutilizados` : '';
      const nfStr = ev.notFoundWrappers ? ` · ${ev.notFoundWrappers} sin disp.` : '';
      console.log(
        `[${ev.phase}] ${ev.done}/${ev.total} (${pct}%)${rateStr}${eta}${skipStr}${nfStr} · ${ev.activeConcurrency} conn · ${ev.errors} err`,
      );
    }
  },
});

const sec = (result.stats.durationMs / 1000).toFixed(1);
const nfSummary = result.stats.notFoundWrappers > 0
  ? `, ${result.stats.notFoundWrappers} sin servidores en origen (404)`
  : '';
console.log(
  `\n[pivote] COMPLETADO en ${sec}s -> ` +
  `${result.catalog.meta.counts.movies} películas, ` +
  `${result.catalog.meta.counts.series} series, ` +
  `${result.catalog.meta.counts.episodes} episodios, ` +
  `${result.catalog.meta.counts.servers} servidores reales` +
  `${nfSummary}, ${result.stats.errors} errores.`,
);
console.log(`[pivote] Artefactos guardados en: ${result.outDir}`);

if (publishTarget === 'cf') {
  console.log('\n[pivote] Publicando directo a Cloudflare KV en proceso limpio (0 requests del Worker)...');
  const { spawn } = await import('node:child_process');
  const pubScript = path.join(ROOT, 'scripts', 'publish-cf.mjs');
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--max-old-space-size=4096', pubScript, `--dir=${result.outDir}`],
      { cwd: ROOT, stdio: 'inherit' },
    );
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`publish-cf.mjs finalizó con código ${code}`));
    });
  });
} else if (/^https?:\/\//i.test(publishTarget)) {
  console.log(`\n[pivote] Publicando por lotes en ${publishTarget}/api/import ...`);
  const pub = await publishToRemoteUrl(result.outDir, publishTarget, {
    onChunk: (idx, total, sent, all) => {
      console.log(`[publish] Lote ${idx}/${total} (${sent}/${all} títulos)`);
    },
  });
  console.log(`[pivote] Publicado remotamente: ${pub.titles} títulos en ${pub.chunks} lotes.`);
}
