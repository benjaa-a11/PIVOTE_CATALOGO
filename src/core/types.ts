/**
 * Esquema público del catálogo. Versión 1.0.0
 * Todos los campos son derivados de https://pelisplushd.bz/ y están normalizados.
 */

export const SCHEMA_VERSION = '1.0.0' as const;

export type TitleType = 'movie' | 'series';

export type CatalogSource = 'pelisplushd' | 'vix' | 'manual';

export interface NamedRef {
  name: string;
  slug?: string | null;
  id?: number | null;
  url?: string | null;
}

export interface ImageSet {
  /** Portada pequeña tal como viene en el listado (w154). */
  poster: string | null;
  /** Imagen grande de la ficha (og:image / w1280 / original). */
  hero: string | null;
  /** Miniatura fallback. Null si no aplica. */
  thumbnail: string | null;
}

export interface Rating {
  /** Valor normalizado 0-10. Null cuando la fuente marca N/A o no lo publica. */
  value: number | null;
  /** Texto literal de la fuente, p. ej. "7/10" o "N/A". */
  raw: string | null;
  scale: 10;
  source: 'imdb' | 'site';
}

export type ServerKind = 'stream' | 'download';

export interface StreamServer {
  name: string;
  url: string;
  /** Orden declarado por la fuente. */
  order: number | null;
  /** Código de idioma normalizado (LAT, ESP, SUB, VOSE, JAP, KOR). */
  language?: string | null;
  /** Etiqueta legible del idioma (Latino, Castellano, Subtitulado...). */
  languageLabel?: string | null;
  /** Tipo de servidor: reproducción embebida o descarga directa. */
  kind?: ServerKind;
  /** Dominio limpio del servidor final (p. ej. voe.sx, hglink.to). */
  host?: string | null;
  /** Identificador normalizado del proveedor (p. ej. vidhide, voe, streamwish, vix). */
  provider?: string | null;
}

export interface Episode {
  season: number;
  number: number;
  title: string | null;
  description: string | null;
  image: string | null;
  /** Minutos. La fuente no siempre lo publica. */
  duration: number | null;
  /** 1 = estreno según la fuente. */
  premiere: boolean;
  url: string;
  hash: string;
  imdbId?: string | null;
  /** ID externo de la fuente (p. ej. video:mcp:4732133 en ViX). */
  externalId?: string | null;
  servers: StreamServer[];
}

export interface Season {
  number: number;
  /** Nombre opcional de la temporada (p. ej. "Temporada 2025"). */
  title?: string | null;
  episodes: Episode[];
}

export interface Title {
  /** ID interno de la fuente (Pelisplushd ID o ID numérico de ViX). */
  id: number;
  slug: string;
  type: TitleType;
  /** Origen del registro (pelisplushd, vix o manual). */
  source?: CatalogSource;
  /** ID externo en la fuente (p. ej. series:mcp:502 o video:mcp:5035256 en ViX). */
  externalId?: string | null;
  /** Nivel de acceso cuando aplica (p. ej. free / premium en ViX). */
  accessTier?: 'free' | 'premium' | null;
  title: string;
  originalTitle: string | null;
  imdbId?: string | null;
  year: number | null;
  /** Fecha ISO completa cuando la fuente la expone (JSON-LD / API). */
  releaseDate: string | null;
  /** Minutos. La fuente no siempre publica duración: queda null. */
  duration: number | null;
  url: string;
  images: ImageSet;
  rating: Rating;
  /** Visualizaciones declaradas por la fuente en el momento del scrape. */
  views: number | null;
  synopsis: string | null;
  genres: NamedRef[];
  countries: NamedRef[];
  directors: NamedRef[];
  writers: NamedRef[];
  cast: NamedRef[];
  productionCompanies: NamedRef[];
  /** Idioma declarado en la ficha. */
  language: string | null;
  trailer: {
    youtubeId: string | null;
    embedUrl: string | null;
  };
  /** Servidores reales resueltos del título (nunca wrappers embed69). */
  servers: StreamServer[];
  /** Temporadas y episodios. Arrays vacíos en películas. */
  seasons: Season[];
  seasonsCount: number;
  episodesCount: number;
  /** Marca de tiempo ISO del scrape de este registro. */
  scrapedAt: string;
  /** Hash corto de la URL canónica, para trazabilidad. */
  checksum: string;
}

/** Registro ligero para índice/búsqueda rápida. */
export interface TitleStub {
  id: number;
  slug: string;
  type: TitleType;
  source?: CatalogSource;
  accessTier?: 'free' | 'premium' | null;
  title: string;
  year: number | null;
  rating: number | null;
  url: string;
  poster: string | null;
  genres?: string[];
  seasonsCount?: number;
  episodesCount?: number;
}

export type ScrapeMode = 'full' | 'lite' | 'fast';

export interface CatalogMeta {
  schema: string;
  source: string;
  generatedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  mode: ScrapeMode;
  counts: {
    movies: number;
    series: number;
    total: number;
    seasons: number;
    episodes: number;
    servers: number;
  };
  coverage: {
    withSynopsis: number;
    withRating: number;
    withPoster: number;
    withId: number;
    withEpisodes: number;
  };
  errors: number;
}

export interface Catalog {
  meta: CatalogMeta;
  movies: Title[];
  series: Title[];
}

export interface CatalogIndex {
  meta: Pick<CatalogMeta, 'schema' | 'source' | 'generatedAt' | 'counts'>;
  items: TitleStub[];
}

export interface ManifestFile {
  key: string;
  bytes: number;
  sha256: string;
}

export interface CatalogManifest {
  schema: string;
  generatedAt: string;
  source: string;
  files: ManifestFile[];
}
