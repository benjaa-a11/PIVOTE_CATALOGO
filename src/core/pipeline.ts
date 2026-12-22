/**
 * Orquestación del scrape por fases. Storage-agnóstico: funciona igual sobre
 * disco (CLI local) que sobre almacenamiento remoto, porque todo se guarda en
 * shards NDJSON y los pasos devuelven solo resúmenes pequeños.
 */

import {
  DEFAULT_CONCURRENCY, DEFAULT_EPISODE_BATCH, DEFAULT_LIST_BATCH, DEFAULT_TITLE_BATCH,
  ARTIFACT_KEYS,
  LIST_ENDPOINTS,
} from './config.ts';
import { fetchJson, fetchText, mapLimit } from './http.ts';
import {
  parseDetail, parseEpisodePayload, parseListPage, type ListingItem,
} from './parse.ts';
import type { DetailData, EpisodePayload } from './parse.ts';
import { buildCatalog, serializeArtifacts, type CatalogEntry } from './normalize.ts';
import { resolveServers } from './servers.ts';
import type { CatalogManifest, CatalogMeta, TitleType } from './types.ts';

export interface PipelineStore {
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  list(prefix: string): Promise<string[]>;
}

export interface JobState {
  jobId: string;
  mode: 'full' | 'lite' | 'fast';
  startedAt: string;
  phase: 'init' | 'discover' | 'queue' | 'enrich' | 'assemble' | 'done';
  maxPages: { movie: number; series: number };
  discovered: { movie: number; series: number };
  listBatches: { movie: number; series: number };
  titleBatches: number;
  processed: number;
  errors: number;
  finished: boolean;
  meta?: CatalogMeta;
}

export interface StepSummary {
  processed: number;
  errors: number;
}

function ndjson<T>(items: T[]): string {
  return items.map((item) => JSON.stringify(item)).join('\n') + (items.length ? '\n' : '');
}

function parseNdjson<T>(raw: string | null): T[] {
  if (!raw) return [];
  const out: T[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* descarta línea corrupta */ }
  }
  return out;
}

async function readState(store: PipelineStore, jobId: string): Promise<JobState> {
  const raw = await store.get(ARTIFACT_KEYS.jobState(jobId));
  if (!raw) throw new Error(`Estado de job no encontrado: ${jobId}`);
  return JSON.parse(raw) as JobState;
}

async function writeState(store: PipelineStore, state: JobState): Promise<void> {
  await store.put(ARTIFACT_KEYS.jobState(state.jobId), JSON.stringify(state));
}

export function stateKey(jobId: string): string {
  return ARTIFACT_KEYS.jobState(jobId);
}

/** Fase 1: crea el job y descubre el número de páginas de cada sección. */
export async function initJob(
  store: PipelineStore,
  jobId: string,
  mode: 'full' | 'lite' | 'fast',
): Promise<JobState> {
  const startedAt = new Date().toISOString();
  const [movieHtml, seriesHtml] = await Promise.all([
    fetchText(LIST_ENDPOINTS.movie),
    fetchText(LIST_ENDPOINTS.series),
  ]);
  const movieFirst = parseListPage(movieHtml, LIST_ENDPOINTS.movie);
  const seriesFirst = parseListPage(seriesHtml, LIST_ENDPOINTS.series);

  await store.put(
    ARTIFACT_KEYS.listShard(jobId, 'movie', 0),
    ndjson(movieFirst.items),
  );
  await store.put(
    ARTIFACT_KEYS.listShard(jobId, 'series', 0),
    ndjson(seriesFirst.items),
  );

  const maxPages = { movie: movieFirst.maxPage, series: seriesFirst.maxPage };
  const remainingMovie = Math.max(0, maxPages.movie - 1);
  const remainingSeries = Math.max(0, maxPages.series - 1);
  const state: JobState = {
    jobId,
    mode,
    startedAt,
    phase: 'discover',
    maxPages,
    discovered: { movie: movieFirst.items.length, series: seriesFirst.items.length },
    listBatches: {
      movie: Math.ceil(remainingMovie / DEFAULT_LIST_BATCH),
      series: Math.ceil(remainingSeries / DEFAULT_LIST_BATCH),
    },
    titleBatches: 0,
    processed: 0,
    errors: 0,
    finished: false,
  };
  await writeState(store, state);
  return state;
}

/** Fase 2: descarga un lote de páginas de listado. batchIndex empieza en 0. */
export async function discoverBatch(
  store: PipelineStore,
  jobId: string,
  type: TitleType,
  batchIndex: number,
): Promise<StepSummary> {
  const state = await readState(store, jobId);
  const startPage = 2 + batchIndex * DEFAULT_LIST_BATCH;
  const endPage = Math.min(state.maxPages[type], startPage + DEFAULT_LIST_BATCH - 1);
  const pages: number[] = [];
  for (let p = startPage; p <= endPage; p++) pages.push(p);

  let errors = 0;
  let discovered = 0;
  const items = await mapLimit(pages, DEFAULT_CONCURRENCY, async (page) => {
    try {
      const url = `${LIST_ENDPOINTS[type]}?page=${page}`;
      const html = await fetchText(url);
      const parsed = parseListPage(html, url);
      discovered += parsed.items.length;
      return parsed.items;
    } catch (error) {
      errors++;
      console.error(`discover ${type} page ${page}:`, error);
      return [] as ListingItem[];
    }
  });

  const flat = items.flat();
  await store.put(ARTIFACT_KEYS.listShard(jobId, type, batchIndex + 1), ndjson(flat));
  state.discovered[type] += flat.length;
  state.errors += errors;
  await writeState(store, state);
  return { processed: flat.length, errors };
}

/** Fase 3: deduplica y divide el descubrimiento en colas de enriquecimiento. */
export async function buildQueue(store: PipelineStore, jobId: string): Promise<JobState> {
  const state = await readState(store, jobId);
  const keys = [
    ...await store.list(`jobs/${jobId}/lists/movie/`),
    ...await store.list(`jobs/${jobId}/lists/series/`),
  ].sort();

  const seen = new Set<string>();
  const all: ListingItem[] = [];
  for (const key of keys) {
    for (const item of parseNdjson<ListingItem>(await store.get(key))) {
      const k = `${item.type}:${item.slug}`;
      if (seen.has(k)) continue;
      seen.add(k);
      all.push(item);
    }
  }
  all.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'movie' ? -1 : 1;
    return a.title.localeCompare(b.title, 'es', { sensitivity: 'base' });
  });

  for (let i = 0; i * DEFAULT_TITLE_BATCH < all.length; i++) {
    const slice = all.slice(i * DEFAULT_TITLE_BATCH, (i + 1) * DEFAULT_TITLE_BATCH);
    await store.put(queueKey(jobId, i), ndjson(slice));
  }

  state.phase = 'enrich';
  state.titleBatches = Math.ceil(all.length / DEFAULT_TITLE_BATCH);
  state.discovered = { movie: all.filter((i) => i.type === 'movie').length, series: all.filter((i) => i.type === 'series').length };
  await writeState(store, state);
  return state;
}

export function queueKey(jobId: string, index: number): string {
  return `jobs/${jobId}/queue/${String(index).padStart(5, '0')}.ndjson`;
}

/** Fase 4: enriquece un lote de títulos. En modo full también sus episodios. */
export async function enrichBatch(
  store: PipelineStore,
  jobId: string,
  batchIndex: number,
): Promise<StepSummary> {
  const state = await readState(store, jobId);
  const queue = parseNdjson<ListingItem>(await store.get(queueKey(jobId, batchIndex)));
  let errors = 0;

  const entries = await mapLimit(queue, DEFAULT_CONCURRENCY, async (listing): Promise<CatalogEntry | null> => {
    try {
      const html = await fetchText(listing.url);
      const detail: DetailData = parseDetail(html, listing.url);
      if (!detail.title || !detail.slug) throw new Error('ficha sin título/slug');
      if (detail.servers.length > 0) {
        const resolved = await resolveServers(detail.servers, { referer: listing.url });
        detail.servers = resolved.servers;
        if (resolved.imdbId && !detail.imdbId) detail.imdbId = resolved.imdbId;
      }

      let episodes: Map<string, EpisodePayload> | undefined;
      if (state.mode === 'full' && detail.type === 'series' && detail.seasons.length > 0) {
        episodes = new Map<string, EpisodePayload>();
        const episodeTasks = detail.seasons.flatMap((season) =>
          season.episodes.map((ep) => ({ season: ep.season, number: ep.number })),
        );
        // Limitamos también los episodios de un mismo título para no saturar el origen.
        await mapLimit(episodeTasks, DEFAULT_EPISODE_BATCH, async ({ season, number }) => {
          const endpoint = `${listing.url.replace(/\/$/, '')}/episodio/${season}/${number}`;
          try {
            const payload = await fetchJson<unknown>(endpoint, { retries: 2 });
            const parsed = parseEpisodePayload(payload, listing.url);
            if (parsed) {
              if (parsed.servers.length > 0) {
                const resolvedEp = await resolveServers(parsed.servers, { referer: listing.url });
                parsed.servers = resolvedEp.servers;
                if (resolvedEp.imdbId && !parsed.imdbId) parsed.imdbId = resolvedEp.imdbId;
              }
              episodes!.set(`${season}x${number}`, parsed);
            }
          } catch (error) {
            errors++;
            console.error(`episodio ${endpoint}:`, error);
          }
        });
      }
      return {
        listing,
        detail,
        episodes: episodes ? Object.fromEntries(episodes) : undefined,
      };
    } catch (error) {
      errors++;
      console.error(`ficha ${listing.url}:`, error);
      return null;
    }
  });

  const valid = entries.filter((e): e is CatalogEntry => e !== null);
  await store.put(ARTIFACT_KEYS.titleShard(jobId, batchIndex), ndjson(valid));
  state.processed += valid.length;
  state.errors += errors;
  await writeState(store, state);
  return { processed: valid.length, errors };
}

/** Fase 5: ensambla, valida y publica los artefactos finales. */
export async function assemble(
  store: PipelineStore,
  jobId: string,
): Promise<CatalogMeta> {
  const state = await readState(store, jobId);
  const keys = (await store.list(`jobs/${jobId}/titles/`)).sort();
  const entries: CatalogEntry[] = [];
  for (const key of keys) {
    entries.push(...parseNdjson<CatalogEntry>(await store.get(key)));
  }

  const catalog = buildCatalog(entries, {
    mode: state.mode,
    startedAt: state.startedAt,
    errors: state.errors,
  });
  const artifacts = serializeArtifacts(catalog);

  const encoder = new TextEncoder();
  const files: CatalogManifest['files'] = [];
  for (const [key, value] of Object.entries(artifacts)) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
    files.push({
      key,
      bytes: encoder.encode(value).length,
      sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    });
    await store.put(key, value);
  }

  const manifest = {
    schema: catalog.meta.schema,
    generatedAt: catalog.meta.generatedAt,
    source: catalog.meta.source,
    files,
  };
  const manifestRaw = JSON.stringify(manifest);
  await store.put(ARTIFACT_KEYS.manifest, manifestRaw);

  // Ficha individual por título (misma convención que la API remota).
  await mapLimit([...catalog.movies, ...catalog.series], 12, async (title) => {
    await store.put(`title:${title.type}:${title.slug}`, JSON.stringify(title));
  });

  state.phase = 'done';
  state.finished = true;
  state.meta = catalog.meta;
  await writeState(store, state);
  return catalog.meta;
}
