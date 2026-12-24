/** Configuración central del extractor. Values conservadores y auditables. */

export const SOURCE_ORIGIN = 'https://pelisplushd.bz';
export const VIX_ORIGIN = 'https://vix.com';
export const VIX_DEFAULT_LOCALE = 'es-es';

export const LIST_ENDPOINTS = {
  movie: `${SOURCE_ORIGIN}/peliculas`,
  series: `${SOURCE_ORIGIN}/series`,
} as const;

/** Tipos permitidos. `/anime/` se descarta explícitamente en normalize/parse. */
export const ALLOWED_PATHS = ['/pelicula/', '/serie/'] as const;

export const USER_AGENT =
  'PivoteCatalogBot/1.0 (+https://pelisplushd.bz; catalog metadata archiver)';

/** Concurrencia máxima de peticiones al origen dentro de un lote. */
export const DEFAULT_CONCURRENCY = 6;

/** Tamaño de lote para fichas de títulos. */
export const DEFAULT_TITLE_BATCH = 40;

/** Tamaño de lote para páginas de listado. */
export const DEFAULT_LIST_BATCH = 12;

/** Concurrencia máxima de episodios dentro de una misma ficha. */
export const DEFAULT_EPISODE_BATCH = 4;

/** Reintentos por petición y espera base (ms) con backoff exponencial. */
export const FETCH_RETRIES = 3;
export const RETRY_BASE_MS = 500;

/** Pausa entre lotes, en ms. Scrape bajo demanda: nunca en bucle continuo. */
export const BATCH_PAUSE_MS = 120;

/** Claves lógicas de los artefactos publicados. */
export const ARTIFACT_KEYS = {
  catalog: 'catalog/catalog.json',
  movies: 'catalog/movies.json',
  series: 'catalog/series.json',
  index: 'catalog/index.json',
  manifest: 'catalog/manifest.json',
  listShard: (jobId: string, type: string, index: number) =>
    `jobs/${jobId}/lists/${type}/${String(index).padStart(5, '0')}.ndjson`,
  jobState: (jobId: string) => `jobs/${jobId}/state.json`,
  titleShard: (jobId: string, index: number) =>
    `jobs/${jobId}/titles/${String(index).padStart(5, '0')}.ndjson`,
} as const;

export const KV_KEYS = {
  catalog: 'catalog/catalog.json',
  movies: 'catalog/movies.json',
  series: 'catalog/series.json',
  index: 'catalog/index.json',
  manifest: 'catalog/manifest.json',
  state: 'scrape:state',
  lastRun: 'scrape:lastRun',
  meta: 'catalog:meta',
} as const;

export const KV_SHARD_COUNT = 64;

/** Hash FNV-1a de 32 bits determinista para distribuir títulos en 64 shards de KV (< 25 MiB c/u). */
export function kvShardIndex(titleKey: string, shardCount = KV_SHARD_COUNT): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < titleKey.length; i++) {
    hash ^= titleKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % shardCount;
}

export function kvShardKey(type: 'movie' | 'series', slug: string): string {
  const idx = kvShardIndex(`${type}:${slug}`);
  return `catalog/shards/${String(idx).padStart(2, '0')}.json`;
}

export const CACHE_TTL_SECONDS = 300;
