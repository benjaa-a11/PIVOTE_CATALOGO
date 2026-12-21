/** Configuración central del extractor. Values conservadores y auditables. */

export const SOURCE_ORIGIN = 'https://pelisplushd.bz';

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

export const R2_KEYS = {
  /** Shards NDJSON de títulos enriquecidos. */
  titleShard: (jobId: string, index: number) =>
    `jobs/${jobId}/titles/${String(index).padStart(5, '0')}.ndjson`,
  /** Shards NDJSON de episodios enriquecidos. */
  episodeShard: (jobId: string, index: number) =>
    `jobs/${jobId}/episodes/${String(index).padStart(5, '0')}.ndjson`,
  /** Shards NDJSON de descubrimiento. */
  listShard: (jobId: string, type: string, index: number) =>
    `jobs/${jobId}/lists/${type}/${String(index).padStart(5, '0')}.ndjson`,
  /** Estado publicado del job. */
  jobState: (jobId: string) => `jobs/${jobId}/state.json`,
  /** Artefactos finales. */
  catalog: 'catalog/catalog.json',
  movies: 'catalog/movies.json',
  series: 'catalog/series.json',
  index: 'catalog/index.json',
  manifest: 'catalog/manifest.json',
} as const;

export const KV_KEYS = {
  catalog: 'catalog:latest',
  index: 'index:latest',
  manifest: 'manifest:latest',
  state: 'scrape:state',
  lastRun: 'scrape:lastRun',
} as const;

export const CACHE_TTL_SECONDS = 300;
