/**
 * Parsers del sitio. Extraen todo lo publicado sin depender de un DOM completo.
 * Ninguna función lanza por campos ausentes: la fuente varía entre fichas.
 */

import { ALLOWED_PATHS, SOURCE_ORIGIN } from './config.ts';
import {
  absoluteUrl, allByClass, attr, decodeEntities, firstByClass, htmlToText,
  metaContent, normalizeSearch, shortHash, text1,
} from './html.ts';
import { findMainEntity, firstString, isObject, strings } from './jsonld.ts';
import type {
  Episode, ImageSet, NamedRef, Rating, Season, StreamServer, TitleType,
} from './types.ts';
import { extractImdbIdFromUrl } from './servers.ts';

export interface ListingItem {
  slug: string;
  type: TitleType;
  url: string;
  title: string;
  year: number | null;
  poster: string | null;
  ratingValue: number | null;
  ratingRaw: string | null;
  order: number;
}

export interface ListPageResult {
  page: number;
  maxPage: number;
  items: ListingItem[];
}

export interface DetailData {
  id: number | null;
  slug: string;
  url: string;
  type: TitleType;
  title: string;
  originalTitle: string | null;
  imdbId?: string | null;
  year: number | null;
  releaseDate: string | null;
  /** Minutos. Null cuando el sitio no lo publica (caso habitual en películas). */
  duration: number | null;
  synopsis: string | null;
  images: ImageSet;
  rating: Rating;
  views: number | null;
  genres: NamedRef[];
  countries: NamedRef[];
  directors: NamedRef[];
  writers: NamedRef[];
  cast: NamedRef[];
  productionCompanies: NamedRef[];
  language: string | null;
  trailer: { youtubeId: string | null; embedUrl: string | null };
  servers: StreamServer[];
  seasons: Season[];
  seasonsCount: number;
  episodesCount: number;
}

function validYear(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= 1880 && value <= 2100 ? value : null;
}

function dedupeRefs(refs: NamedRef[]): NamedRef[] {
  const seen = new Set<string>();
  const out: NamedRef[] = [];
  for (const ref of refs) {
    const cleanName = ref.name.trim();
    if (!cleanName) continue;
    const key = normalizeSearch(cleanName);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...ref, name: cleanName });
  }
  return out;
}

function dedupeServers(servers: StreamServer[]): StreamServer[] {
  const seen = new Set<string>();
  const out: StreamServer[] = [];
  for (const srv of servers) {
    const cleanUrl = srv.url.trim();
    if (!/^https?:\/\//i.test(cleanUrl)) continue;
    if (seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    out.push({
      name: srv.name.trim() || `Servidor ${out.length + 1}`,
      url: cleanUrl,
      order: srv.order,
    });
  }
  return out.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Tipo según la ruta canónica. Devuelve null para anime u otras secciones. */
export function typeFromUrl(url: string): TitleType | null {
  if (url.includes('/anime/') || url.includes('/animes')) return null;
  if (ALLOWED_PATHS.some((p) => url.includes(p))) return url.includes('/pelicula/') ? 'movie' : 'series';
  return null;
}

/** Slug final del path: último segmento de /pelicula|serie/slug. */
export function slugFromUrl(url: string): string | null {
  const m = /(?:pelicula|serie)\/([^/?#]+)/i.exec(url);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

/** Convierte una duración ISO 8601 (PT1H52M) a minutos. */
function parseIsoDuration(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value.trim());
  if (!match || !match.slice(1).some(Boolean)) return null;
  const days = Number(match[1] ?? 0) * 1440;
  const hours = Number(match[2] ?? 0) * 60;
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0) / 60;
  const total = days + hours + minutes + seconds;
  return Number.isFinite(total) && total > 0 ? Math.round(total) : null;
}

function parseRating(raw: string | null, source: Rating['source']): Rating {
  if (!raw) return { value: null, raw: null, scale: 10, source };
  const cleaned = text1(raw);
  const m = /(-?\d+(?:[.,]\d+)?)\s*\/\s*10/.exec(cleaned);
  const value = m ? Number(m[1]!.replace(',', '.')) : null;
  return {
    value: value !== null && Number.isFinite(value) && value >= 0 && value <= 10 ? value : null,
    raw: cleaned || null,
    scale: 10,
    source,
  };
}

function parseJsonLdRating(entity: Record<string, unknown> | null): Rating | null {
  if (!entity || !isObject(entity.aggregateRating)) return null;
  const agg = entity.aggregateRating;
  const rawVal = agg.ratingValue;
  const num = typeof rawVal === 'number'
    ? rawVal
    : (typeof rawVal === 'string' ? Number(rawVal.replace(',', '.')) : NaN);
  if (!Number.isFinite(num) || num < 0 || num > 10) return null;
  return { value: num, raw: `${num}/10`, scale: 10, source: 'imdb' };
}

function refFromAnchor(tag: string, content: string): NamedRef {
  const url = absoluteUrl(attr(tag, 'href'), SOURCE_ORIGIN);
  const name = text1(content);
  const slugMatch = url ? /[^/]+\/([^/?#]+)$/.exec(url) : null;
  const yearMatch = url ? /\/year\/(\d{4})/.exec(url) : null;
  return {
    name,
    slug: yearMatch ? null : (slugMatch?.[1] ?? null),
    id: null,
    url,
  };
}

/** Parsea una página de listado (/peliculas?page=N, /series?page=N). */
export function parseListPage(html: string, pageUrl: string): ListPageResult {
  const pageMatch = /[?&]page=(\d+)/.exec(pageUrl);
  const page = pageMatch ? Number(pageMatch[1]) : 1;
  const pages = [...html.matchAll(/[?&]page=(\d+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
  const maxPage = pages.length ? Math.max(...pages) : page;

  const items: ListingItem[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\s+([^>]*\bclass\s*=\s*(?:"[^"]*\bPosters-link\b[^"]*"|'[^']*\bPosters-link\b[^']*')[^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html))) {
    const tag = match[1]!;
    const body = match[2]!;
    const rawUrl = attr(tag, 'href');
    const url = absoluteUrl(rawUrl, SOURCE_ORIGIN);
    if (!url) continue;
    const type = typeFromUrl(url);
    if (!type) continue; // anime y otras secciones quedan fuera

    const slug = slugFromUrl(url);
    if (!slug) continue;
    const key = `${type}:${slug}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const titleBlock = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(body)?.[1] ?? attr(tag, 'data-title') ?? '';
    const label = text1(titleBlock)
      .replace(/^VER\s+/i, '')
      .replace(/\s+Online Gratis.*$/i, '')
      .trim();
    const yearMatch = /\((\d{4})\)/.exec(label);
    const year = validYear(yearMatch ? Number(yearMatch[1]) : null);
    const title = label.replace(/\s*\(\d{4}\)\s*$/, '').trim() || text1(attr(tag, 'data-title') ?? '') || slug;

    const imgTag = /<img\s+([^>]*?)\/?>/i.exec(body)?.[1] ?? '';
    let poster = absoluteUrl(
      attr(imgTag, 'data-src') ?? attr(imgTag, 'data-lazy-src') ?? attr(imgTag, 'src'),
      SOURCE_ORIGIN,
    );
    if (!poster || poster.startsWith('data:')) {
      const candidate = /https?:\/\/image\.tmdb\.org\/t\/p\/[^"'\s]+/i.exec(body)?.[0];
      poster = candidate ?? null;
    }

    const ratingRaw = text1(
      /<div\s+class=["']rating[^"']*["'][^>]*>\s*<span>([\s\S]*?)<\/span>/i.exec(body)?.[1] ?? '',
    );
    items.push({
      slug,
      type,
      url,
      title,
      year,
      poster,
      ratingValue: parseRating(ratingRaw || null, 'imdb').value,
      ratingRaw: ratingRaw || null,
      order: items.length + 1,
    });
  }

  return { page, maxPage, items };
}

function parseMetadataRows(html: string): {
  genres: NamedRef[]; countries: NamedRef[]; directors: NamedRef[];
  writers: NamedRef[]; cast: NamedRef[]; productionCompanies: NamedRef[]; year: number | null;
} {
  const result = {
    genres: [] as NamedRef[], countries: [] as NamedRef[], directors: [] as NamedRef[],
    writers: [] as NamedRef[], cast: [] as NamedRef[], productionCompanies: [] as NamedRef[],
    year: null as number | null,
  };
  for (const [, content] of allByClass(html, 'item-meta-row')) {
    const label = text1(/<span\s+class=["']item-meta-label["'][^>]*>([\s\S]*?)<\/span>/i.exec(content)?.[1] ?? '')
      .replace(/:$/, '')
      .toLowerCase();
    if (!label) continue;

    const chips = [...content.matchAll(/<span\s+class=["']item-meta-chip["'][^>]*>([\s\S]*?)<\/span>/gi)]
      .map((m) => text1(m[1]!))
      .filter(Boolean);
    const links = [...content.matchAll(/<a\s+([^>]*)>([\s\S]*?)<\/a>/gi)]
      .map((m) => refFromAnchor(m[1]!, m[2]!))
      .filter((r) => r.name);

    switch (label) {
      case 'reparto':
      case 'actores':
        result.cast = dedupeRefs(chips.length ? chips.map((name) => ({ name })) : links);
        break;
      case 'director':
      case 'directores':
        result.directors = dedupeRefs(chips.length ? chips.map((name) => ({ name })) : links);
        break;
      case 'guionistas':
      case 'guion':
        result.writers = dedupeRefs(chips.length ? chips.map((name) => ({ name })) : links);
        break;
      case 'país':
      case 'pais':
      case 'países':
      case 'paises':
        result.countries = dedupeRefs(links.length ? links : chips.map((name) => ({ name })));
        break;
      case 'año':
      case 'ano': {
        const value = (links[0]?.name ?? text1(content)).match(/\d{4}/)?.[0];
        if (value) result.year = validYear(Number(value));
        break;
      }
      case 'géneros':
      case 'generos':
      case 'género':
      case 'genero':
        result.genres = dedupeRefs(links.length ? links : chips.map((name) => ({ name })));
        break;
      case 'productora':
      case 'productoras':
        result.productionCompanies = dedupeRefs(chips.length ? chips.map((name) => ({ name })) : links);
        break;
    }
  }
  return result;
}

function parseServers(html: string): StreamServer[] {
  const names = new Map<number, string>();
  for (const m of html.matchAll(/<a\s+[^>]*href=["']#option(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    names.set(Number(m[1]), text1(m[2]!));
  }
  const servers: StreamServer[] = [];
  for (const m of html.matchAll(/video\[(\d+)\]\s*=\s*['"]([^'"]+)['"]/g)) {
    const order = Number(m[1]);
    const url = decodeEntities(m[2]!);
    if (!/^https?:\/\//i.test(url)) continue;
    servers.push({ name: names.get(order) ?? `Servidor ${order}`, url, order });
  }
  if (servers.length === 0) {
    const iframe = /<div[^>]*id=["']video-content["'][\s\S]{0,600}?<iframe[^>]*src=["']([^"']+)["']/i.exec(html)?.[1];
    if (iframe) servers.push({ name: 'Embed', url: decodeEntities(iframe), order: 1 });
  }
  return dedupeServers(servers);
}

function parseSeasonEpisodes(html: string, baseUrl: string): Season[] {
  const bySeason = new Map<number, Map<number, Episode>>();
  const linkRe = /<a\s+([^>]*\bclass\s*=\s*(?:"[^"]*\bepisode-link\b[^"]*"|'[^']*\bepisode-link\b[^']*')[^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html))) {
    const tag = match[1]!;
    const season = Number(attr(tag, 'data-season'));
    const number = Number(attr(tag, 'data-episode'));
    if (!Number.isFinite(season) || !Number.isFinite(number) || season < 1 || number < 1) continue;
    if (!bySeason.has(season)) bySeason.set(season, new Map<number, Episode>());
    const epMap = bySeason.get(season)!;
    if (epMap.has(number)) continue; // dedupe si la plantilla repite listado móvil/escritorio

    const href = attr(tag, 'href') ?? `#s${season}-e${number}`;
    const hash = href.startsWith('#') ? href : `#s${season}-e${number}`;
    const label = text1(match[2]!)
      .replace(/^T\d+\s*-\s*E\d+\s*:\s*/i, '')
      .replace(/^Episodio\s*/i, 'Episodio ');
    epMap.set(number, {
      season,
      number,
      title: label || `Episodio ${number}`,
      description: null,
      image: null,
      duration: null,
      premiere: false,
      url: `${baseUrl}${hash}`,
      hash,
      servers: [],
    });
  }
  const seasons: Season[] = [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNum, epMap]) => ({
      number: seasonNum,
      episodes: [...epMap.values()].sort((a, b) => a.number - b.number),
    }));
  return seasons;
}

/** Parsea una ficha completa (/pelicula/slug o /serie/slug). */
export function parseDetail(html: string, canonicalUrl: string): DetailData {
  const url = absoluteUrl(canonicalUrl, SOURCE_ORIGIN) ?? canonicalUrl;
  const type = typeFromUrl(url) ?? 'movie';
  const slug = slugFromUrl(url) ?? '';
  const entity = findMainEntity(html);
  const meta = parseMetadataRows(html);

  const h1 = /<h1[^>]*class=["'][^"']*fiche-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? '';
  const h1Text = text1(h1).replace(/\(\d{4}\)\s*$/, '').trim();
  const yearFromTitle = /\((\d{4})\)/.exec(text1(h1))?.[1];
  const releaseDate = firstString(entity?.datePublished) ?? null;
  const year = validYear(meta.year)
    ?? validYear(yearFromTitle ? Number(yearFromTitle) : null)
    ?? validYear(releaseDate ? Number(releaseDate.slice(0, 4)) : null);

  const poster = absoluteUrl(
    /<div[^>]*class=["'][^"']*fiche-poster[^"']*["'][^>]*>[\s\S]{0,600}?<img[^>]*src=["']([^"']+)["']/i.exec(html)?.[1]
      ?? (/<img[^>]*class=["'][^"']*Posters-img[^"']*["'][^>]*src=["']([^"']+)["']/i.exec(html)?.[1] ?? null),
    SOURCE_ORIGIN,
  );
  const hero = absoluteUrl(
    metaContent(html, 'og:image') ?? firstString(entity?.image),
    SOURCE_ORIGIN,
  );
  const images: ImageSet = { poster, hero, thumbnail: poster ?? hero };

  const synopsisRaw = firstByClass(html, 'fiche-synopsis');
  const synopsis = (synopsisRaw ? htmlToText(synopsisRaw) : null)
    || firstString(entity?.description)
    || metaContent(html, 'description')
    || null;

  const ratingRaw = text1(
    /fiche-stat-rating[\s\S]{0,300}?class=["']fiche-stat-value["'][^>]*>([\s\S]*?)<\/span>/i.exec(html)?.[1] ?? '',
  );
  const parsedRating = parseRating(ratingRaw || null, 'imdb');
  const rating = parsedRating.value !== null
    ? parsedRating
    : (parseJsonLdRating(entity) ?? parsedRating);

  const viewsMatch = /data-views-item=["'](\d+)["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);
  const id = viewsMatch ? Number(viewsMatch[1]) : null;
  const viewsRaw = viewsMatch ? text1(viewsMatch[2]!).replace(/[^\d]/g, '') : '';
  const views = viewsRaw ? Number(viewsRaw) : null;

  const genresJson = strings(entity?.genre).filter(Boolean).map((name) => ({ name }));
  const countriesJson = Array.isArray(entity?.countryOfOrigin)
    ? entity.countryOfOrigin.filter(isObject).map((c) => ({ name: String(c.name ?? '') })).filter((c) => c.name)
    : [];
  const directorsJson = Array.isArray(entity?.director)
    ? entity.director.filter(isObject).map((d) => ({ name: String(d.name ?? '') })).filter((d) => d.name)
    : [];
  const castJson = Array.isArray(entity?.actor)
    ? entity.actor.filter(isObject).map((a) => ({ name: String(a.name ?? '') })).filter((a) => a.name)
    : [];

  const alternate = strings(entity?.alternateName).filter(Boolean);
  const tagAlt = [...(firstByClass(html, 'fiche-tags') ?? '').matchAll(/<span\s+class=["']fiche-tag["'][^>]*>([\s\S]*?)<\/span>/gi)]
    .map((m) => text1(m[1]!)).filter(Boolean);
  const originalTitle = alternate[0] ?? tagAlt[0] ?? null;

  const ldTrailer = isObject(entity?.trailer)
    ? (firstString(entity.trailer.embedUrl) ?? firstString(entity.trailer.url))
    : null;
  const trailerEmbed = decodeEntities(
    /data-trailer-src=["']([^"']+)["']/i.exec(html)?.[1] ?? '',
  ) || ldTrailer || null;
  const youtubeId = trailerEmbed
    ? (/embed\/([A-Za-z0-9_-]{11})/.exec(trailerEmbed)?.[1]
      ?? /[?&]v=([A-Za-z0-9_-]{11})/.exec(trailerEmbed)?.[1]
      ?? /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(trailerEmbed)?.[1] ?? null)
    : null;

  const seasons = parseSeasonEpisodes(html, url);
  const ldSeasons = typeof entity?.numberOfSeasons === 'number' ? entity.numberOfSeasons : null;
  const ldEpisodes = typeof entity?.numberOfEpisodes === 'number' ? entity.numberOfEpisodes : null;
  const episodeCount = seasons.reduce((sum, s) => sum + s.episodes.length, 0);

  const servers = parseServers(html);
  const imdbId = servers.map((s) => extractImdbIdFromUrl(s.url)).find(Boolean) ?? null;

  return {
    id,
    slug,
    url,
    type,
    title: h1Text || firstString(entity?.name) || slug,
    originalTitle,
    imdbId,
    year,
    releaseDate,
    duration: parseIsoDuration(entity?.duration) ?? null,
    synopsis: synopsis || null,
    images,
    rating,
    views,
    genres: dedupeRefs(meta.genres.length ? meta.genres : genresJson),
    countries: dedupeRefs(meta.countries.length ? meta.countries : countriesJson),
    directors: dedupeRefs(meta.directors.length ? meta.directors : directorsJson),
    writers: dedupeRefs(meta.writers),
    cast: dedupeRefs(meta.cast.length ? meta.cast : castJson),
    productionCompanies: dedupeRefs(meta.productionCompanies),
    language: firstString(entity?.inLanguage) ?? 'es',
    trailer: { youtubeId, embedUrl: trailerEmbed },
    servers,
    seasons,
    seasonsCount: ldSeasons ?? seasons.length,
    episodesCount: ldEpisodes ?? episodeCount,
  };
}

export interface EpisodePayload {
  season: number;
  number: number;
  title: string | null;
  description: string | null;
  image: string | null;
  duration: number | null;
  premiere: boolean;
  imdbId?: string | null;
  servers: StreamServer[];
  url: string;
  hash: string;
}

/** Normaliza la respuesta JSON de /serie/:slug/episodio/:t/:e. */
export function parseEpisodePayload(payload: unknown, baseUrl: string): EpisodePayload | null {
  if (!isObject(payload) || payload.success !== true || !isObject(payload.data)) return null;
  const data = payload.data;
  const info = isObject(data.episode) ? data.episode : {};
  const season = Number(info.season);
  const number = Number(info.episode);
  if (!Number.isFinite(season) || !Number.isFinite(number) || season < 1 || number < 1) return null;

  const rawServers = Array.isArray(data.servers) ? data.servers : [];
  const servers = dedupeServers(
    rawServers.filter(isObject).map((s, index) => ({
      name: String(s.name ?? `Servidor ${index + 1}`),
      url: decodeEntities(String(s.url ?? '')),
      order: s.orden !== undefined && s.orden !== null ? Number(s.orden) : index + 1,
    })),
  );

  const rawDuration = info.duration;
  let duration: number | null = null;
  if (typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0) {
    duration = Math.round(rawDuration);
  } else if (typeof rawDuration === 'string') {
    const trimmed = rawDuration.trim();
    const iso = parseIsoDuration(trimmed);
    if (iso !== null) {
      duration = iso;
    } else {
      const n = Number(trimmed.replace(',', '.'));
      if (Number.isFinite(n) && n > 0) duration = Math.round(n);
    }
  }

  const hash = typeof data.hash === 'string' && data.hash.startsWith('#')
    ? data.hash
    : `#s${season}-e${number}`;
  const cleanTitle = typeof info.title === 'string' ? text1(info.title) : '';
  const cleanDesc = typeof info.description === 'string' ? htmlToText(info.description) : '';
  const cleanImg = typeof info.image === 'string' ? absoluteUrl(info.image, SOURCE_ORIGIN) : null;

  const imdbId = servers.map((s) => extractImdbIdFromUrl(s.url)).find(Boolean) ?? null;

  return {
    season,
    number,
    title: cleanTitle || null,
    description: cleanDesc || null,
    image: cleanImg,
    duration,
    premiere: Number(info.estreno ?? 0) > 0,
    imdbId,
    servers,
    url: `${baseUrl}${hash}`,
    hash,
  };
}

export function checksum(url: string): string {
  return shortHash(url);
}
