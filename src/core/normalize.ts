/** Normalización, deduplicación y ensamblaje del catálogo final. */

import { SOURCE_ORIGIN } from './config.ts';
import { SCHEMA_VERSION } from './types.ts';
import type {
  Catalog, CatalogIndex, CatalogMeta, Episode, Title, TitleStub,
} from './types.ts';
import { shortHash } from './html.ts';
import type { DetailData, EpisodePayload, ListingItem } from './parse.ts';

export interface CatalogEntry {
  listing: ListingItem | null;
  detail: DetailData;
  episodes?: Map<string, EpisodePayload> | Record<string, EpisodePayload>;
}

function numericId(detail: DetailData): number {
  if (detail.id !== null && Number.isFinite(detail.id)) return detail.id;
  return Number.parseInt(shortHash(detail.slug), 16);
}

function episodeKey(season: number, number: number): string {
  return `${season}x${number}`;
}

function lookupEpisode(
  episodes: CatalogEntry['episodes'],
  season: number,
  number: number,
): EpisodePayload | undefined {
  if (!episodes) return undefined;
  const key = episodeKey(season, number);
  if (episodes instanceof Map) return episodes.get(key);
  return episodes[key];
}

/** Fusiona las tres fuentes (listado, ficha y episodios) en un título canónico. */
export function makeTitle(entry: CatalogEntry, scrapedAt: string): Title {
  const { listing, detail } = entry;
  const rating = detail.rating.value === null && listing?.ratingValue != null
    ? {
      value: listing.ratingValue,
      raw: listing.ratingRaw,
      scale: 10 as const,
      source: 'imdb' as const,
    }
    : detail.rating;

  const seasons = detail.seasons.map((season) => {
    const mapped: Episode[] = season.episodes.map((ep) => {
      const extra = lookupEpisode(entry.episodes, ep.season, ep.number);
      if (!extra) return ep;
      return {
        ...ep,
        title: extra.title || ep.title,
        description: extra.description ?? ep.description,
        image: extra.image ?? ep.image,
        duration: extra.duration ?? ep.duration,
        premiere: extra.premiere || ep.premiere,
        imdbId: extra.imdbId ?? ep.imdbId ?? null,
        servers: extra.servers.length ? extra.servers : ep.servers,
        url: extra.url || ep.url,
        hash: extra.hash || ep.hash,
      };
    });
    return { number: season.number, episodes: mapped };
  });

  const episodeCount = seasons.reduce((sum, s) => sum + s.episodes.length, 0);
  const poster = detail.images.poster ?? listing?.poster ?? null;
  const hero = detail.images.hero ?? poster;
  const inheritedImdbId = detail.imdbId
    ?? seasons.flatMap((s) => s.episodes).map((e) => e.imdbId).find(Boolean)
    ?? null;

  return {
    id: numericId(detail),
    slug: detail.slug || listing?.slug || '',
    type: detail.type,
    source: 'pelisplushd',
    title: detail.title || listing?.title || detail.slug,
    originalTitle: detail.originalTitle,
    ...(inheritedImdbId ? { imdbId: inheritedImdbId } : {}),
    year: detail.year ?? listing?.year ?? null,
    releaseDate: detail.releaseDate,
    duration: detail.duration ?? null,
    url: detail.url || listing?.url || '',
    images: { poster, hero, thumbnail: poster ?? hero },
    rating,
    views: detail.views,
    synopsis: detail.synopsis,
    genres: detail.genres,
    countries: detail.countries,
    directors: detail.directors,
    writers: detail.writers,
    cast: detail.cast,
    productionCompanies: detail.productionCompanies,
    language: detail.language,
    trailer: detail.trailer,
    servers: detail.servers,
    seasons,
    seasonsCount: detail.seasonsCount || seasons.length,
    episodesCount: detail.episodesCount || episodeCount,
    scrapedAt,
    checksum: shortHash(detail.url || listing?.url || detail.slug),
  };
}

export function sortTitles(titles: Title[]): Title[] {
  return titles.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'movie' ? -1 : 1;
    const byName = a.title.localeCompare(b.title, 'es', { sensitivity: 'base' });
    if (byName !== 0) return byName;
    const byYear = (b.year ?? 0) - (a.year ?? 0);
    if (byYear !== 0) return byYear;
    return a.id - b.id;
  });
}

/** Construye el catálogo definitivo a partir de todas las fichas ya enriquecidas. */
export function buildCatalog(
  entries: CatalogEntry[],
  options: {
    mode: 'full' | 'lite' | 'fast';
    startedAt: string;
    errors?: number;
  },
): Catalog {
  const scrapedAt = new Date().toISOString();
  const seen = new Set<string>();
  const titles: Title[] = [];

  for (const entry of entries) {
    const key = `${entry.detail.type}:${entry.detail.slug}`;
    if (seen.has(key)) continue; // dedupe por tipo + slug
    seen.add(key);
    titles.push(makeTitle(entry, scrapedAt));
  }
  sortTitles(titles);

  const movies = titles.filter((t) => t.type === 'movie');
  const series = titles.filter((t) => t.type === 'series');
  const all = [...movies, ...series];
  const episodes = all.flatMap((t) => t.seasons.flatMap((s) => s.episodes));

  const meta: CatalogMeta = {
    schema: `pivote-catalog/${SCHEMA_VERSION}`,
    source: SOURCE_ORIGIN,
    generatedAt: options.startedAt,
    finishedAt: scrapedAt,
    durationMs: new Date(scrapedAt).getTime() - new Date(options.startedAt).getTime(),
    mode: options.mode,
    counts: {
      movies: movies.length,
      series: series.length,
      total: all.length,
      seasons: all.reduce((sum, t) => sum + t.seasons.length, 0),
      episodes: episodes.length,
      servers: episodes.reduce((sum, e) => sum + e.servers.length, 0)
        + all.reduce((sum, t) => sum + t.servers.length, 0),
    },
    coverage: {
      withSynopsis: all.filter((t) => Boolean(t.synopsis)).length,
      withRating: all.filter((t) => t.rating.value !== null).length,
      withPoster: all.filter((t) => Boolean(t.images.poster)).length,
      withId: all.filter((t) => Number.isFinite(t.id)).length,
      withEpisodes: series.filter((t) => t.episodesCount > 0).length,
    },
    errors: options.errors ?? 0,
  };

  return { meta, movies, series };
}

export function buildIndex(catalog: Catalog): CatalogIndex {
  const items: TitleStub[] = [...catalog.movies, ...catalog.series].map((t) => ({
    id: t.id,
    slug: t.slug,
    type: t.type,
    source: t.source ?? (/(?:^|\.)vix\.com/i.test(t.url) ? 'vix' : (/(?:^|\.)pelisplushd\./i.test(t.url) ? 'pelisplushd' : 'manual')),
    ...(t.accessTier ? { accessTier: t.accessTier } : {}),
    title: t.title,
    year: t.year,
    rating: t.rating.value,
    url: t.url,
    poster: t.images.poster,
    genres: t.genres.map((g) => g.name),
    ...(t.type === 'series' ? { seasonsCount: t.seasonsCount, episodesCount: t.episodesCount } : {}),
  }));
  return {
    meta: {
      schema: catalog.meta.schema,
      source: catalog.meta.source,
      generatedAt: catalog.meta.generatedAt,
      counts: catalog.meta.counts,
    },
    items,
  };
}

/** Serializa todos los artefactos en JSON minificado. */
export function serializeArtifacts(catalog: Catalog): Record<string, string> {
  const index = buildIndex(catalog);
  return {
    'catalog/catalog.json': JSON.stringify(catalog),
    'catalog/movies.json': JSON.stringify({ meta: catalog.meta, items: catalog.movies }),
    'catalog/series.json': JSON.stringify({ meta: catalog.meta, items: catalog.series }),
    'catalog/index.json': JSON.stringify(index),
  };
}
