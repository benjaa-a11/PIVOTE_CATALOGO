/**
 * Extractor nativo de ViX (https://vix.com) 100% compatible con Cloudflare Workers y Node.js.
 * - Parsea páginas de detalle SSR Next.js RSC (/es-es/detail/series-502, /es-es/detail/video-5035256, /es-es/video/video-...).
 * - Consulta directamente la API pública `/api/capi` de ViX:
 *     · `SeasonDataQuery` (todos los episodios de cada temporada con paginación por cursor)
 *     · `SearchV2DataQuery` (búsqueda en vivo de series y películas de ViX)
 *     · `pageData` + `videoCarouselData` (descubrimiento completo del catálogo de películas, series, novelas y géneros)
 * - Normaliza los resultados al esquema canónico `Title` de Pivote con enlaces directos de reproducción ViX.
 */

import { VIX_DEFAULT_LOCALE, VIX_ORIGIN } from './config.ts';
import { shortHash } from './html.ts';
import { fetchJson, fetchText } from './http.ts';
import type {
  Episode,
  NamedRef,
  Season,
  StreamServer,
  Title,
  TitleType,
} from './types.ts';

const VIX_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const VIX_DISCOVERY_HUBS = [
  '/ondemand',
  '/ondemand/peliculas',
  '/ondemand/series',
  '/ondemand/novelas',
  '/ondemand/comedia',
  '/ondemand/romance',
  '/ondemand/cine',
] as const;

export interface ParsedVixUrl {
  kind: TitleType;
  numericId: string;
  mcpId: string;
  pathId: string;
  locale: string;
  detailUrl: string;
  watchUrl: string;
}

export interface VixSeasonStub {
  id: string;
  number: number;
  title: string;
  yearReleased: number | null;
}

export interface VixImageAsset {
  filePath?: string;
  imageRole?: string;
  link?: string;
  mediaType?: string;
}

export interface VixSearchHit {
  id: string;
  pathId: string;
  numericId: string;
  type: TitleType;
  title: string;
  year: number | null;
  poster: string | null;
  hero: string | null;
  url: string;
  watchUrl: string;
  accessTier: 'free' | 'premium';
  badges: string[];
  genres: string[];
  description: string | null;
}

export interface VixDiscoveredItem {
  id: string;
  pathId: string;
  numericId: string;
  type: TitleType;
  title: string;
  url: string;
  poster: string | null;
  accessTier: 'free' | 'premium';
}

export interface ParsedVixDetail {
  mcpId: string;
  pathId: string;
  numericId: string;
  type: TitleType;
  title: string;
  description: string | null;
  year: number | null;
  releaseDate: string | null;
  duration: number | null;
  ratingLabel: string | null;
  accessTier: 'free' | 'premium';
  badges: string[];
  genres: NamedRef[];
  cast: NamedRef[];
  directors: NamedRef[];
  writers: NamedRef[];
  productionCompanies: NamedRef[];
  poster: string | null;
  hero: string | null;
  thumbnail: string | null;
  language: string | null;
  url: string;
  watchUrl: string;
  seasons: VixSeasonStub[];
  inlineEpisodes: Episode[];
}

export interface FetchVixTitleOptions {
  /** Máximo de temporadas a descargar vía SeasonDataQuery (0 = todas). */
  maxSeasons?: number;
  /** Concurrencia al descargar temporadas en paralelo. */
  seasonConcurrency?: number;
  /** Si es false (ej. modo fast), no descarga episodios extra fuera de la página inicial. */
  fetchEpisodes?: boolean;
  /** Timeout por petición HTTP (ms). */
  timeoutMs?: number;
}

export interface DiscoverVixOptions {
  /** Hubs iniciales a explorar (por defecto VIX_DISCOVERY_HUBS). */
  hubs?: readonly string[];
  /** Límite máximo de carruseles/páginas por hub (0 = catálogo completo). */
  maxCarousels?: number;
  /** Límite de páginas por carrusel (0 = todas). */
  maxCarouselPages?: number;
  /** Incluir páginas /generos/* descubiertas automáticamente en los hubs. */
  includeGenres?: boolean;
  /** Callback de progreso opcional. */
  onProgress?: (info: { done: number; total: number; discovered: number; label?: string }) => void;
}

function vixHeaders(accept = 'application/json, text/plain, */*'): Record<string, string> {
  return {
    'User-Agent': VIX_BROWSER_UA,
    Accept: accept,
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    Referer: `${VIX_ORIGIN}/${VIX_DEFAULT_LOCALE}/ondemand`,
  };
}

function slugifyVix(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 76);
}

/** Construye un slug determinista y libre de colisiones entre Pelisplushd y ViX. */
export function buildVixSlug(title: string, numericId: string): string {
  const base = slugifyVix(title);
  const cleanId = String(numericId || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (!base) return cleanId ? `vix-${cleanId}` : 'vix-titulo';
  return cleanId ? `${base}-vix-${cleanId}` : `${base}-vix`;
}

/** Detecta si una URL pertenece a vix.com. */
export function isVixUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    return /(?:^|\.)vix\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Parsea una URL de ViX (serie, película o reproductor) a sus identificadores canónicos.
 * Soporta:
 *  - https://vix.com/es-es/detail/series-502
 *  - https://vix.com/es-mx/detail/video-5035256
 *  - https://vix.com/es-es/video/video-4732133
 *  - https://vix.com/detail/series-502
 */
export function parseVixUrl(rawUrl: string): ParsedVixUrl | null {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (!/(?:^|\.)vix\.com$/i.test(u.hostname)) return null;

  const segments = u.pathname.split('/').filter(Boolean);
  let locale = VIX_DEFAULT_LOCALE;
  let idx = 0;

  if (segments[0] && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(segments[0])) {
    locale = segments[0].toLowerCase();
    idx = 1;
  }

  const route = segments[idx]?.toLowerCase();
  const idPart = segments[idx + 1];
  if (!route || !idPart || (route !== 'detail' && route !== 'video')) {
    return null;
  }

  const seriesMatch = /^series[-:](\d+)$/i.exec(idPart) || /^series:mcp:(\d+)$/i.exec(idPart);
  if (seriesMatch?.[1]) {
    const numericId = seriesMatch[1];
    const pathId = `series-${numericId}`;
    return {
      kind: 'series',
      numericId,
      mcpId: `series:mcp:${numericId}`,
      pathId,
      locale,
      detailUrl: `${VIX_ORIGIN}/${locale}/detail/${pathId}`,
      watchUrl: `${VIX_ORIGIN}/${locale}/video/${pathId}`,
    };
  }

  const videoMatch = /^video[-:](\d+)$/i.exec(idPart) || /^video:mcp:(\d+)$/i.exec(idPart);
  if (videoMatch?.[1]) {
    const numericId = videoMatch[1];
    const pathId = `video-${numericId}`;
    return {
      kind: 'movie',
      numericId,
      mcpId: `video:mcp:${numericId}`,
      pathId,
      locale,
      detailUrl: `${VIX_ORIGIN}/${locale}/detail/${pathId}`,
      watchUrl: `${VIX_ORIGIN}/${locale}/video/${pathId}`,
    };
  }

  return null;
}

/** Convierte un ID interno de ViX (`series:mcp:502` / `video:mcp:5035256`) a pathId (`series-502` / `video-5035256`). */
export function mcpIdToVixPath(mcpId: string): { type: TitleType; pathId: string; numericId: string } | null {
  const s = /^series:mcp:(\d+)$/i.exec(mcpId) || /^series-(\d+)$/i.exec(mcpId);
  if (s?.[1]) return { type: 'series', pathId: `series-${s[1]}`, numericId: s[1] };
  const v = /^video:mcp:(\d+)$/i.exec(mcpId) || /^video-(\d+)$/i.exec(mcpId);
  if (v?.[1]) return { type: 'movie', pathId: `video-${v[1]}`, numericId: v[1] };
  return null;
}

/** Optimiza una URL de imagen de images.vix.com con parámetros de tamaño limpios. */
export function optimizeVixImageUrl(rawUrl: string | null | undefined, width = 500): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.hostname === 'images.vix.com' && !u.searchParams.has('tr')) {
      const sep = u.search ? '&' : '?';
      return `${u.href}${sep}tr=w-${width},q-80`;
    }
    return u.href;
  } catch {
    return null;
  }
}

/** Elige poster, hero y thumbnail óptimos desde `imageAssets` de ViX. */
export function pickVixImages(assets: readonly VixImageAsset[] | null | undefined): {
  poster: string | null;
  hero: string | null;
  thumbnail: string | null;
} {
  if (!Array.isArray(assets) || assets.length === 0) {
    return { poster: null, hero: null, thumbnail: null };
  }
  const byRole = new Map<string, string>();
  for (const a of assets) {
    if (!a) continue;
    const url = a.link || (a.filePath ? `https://images.vix.com${a.filePath.startsWith('/') ? '' : '/'}${a.filePath}` : null);
    if (!url || !a.imageRole) continue;
    if (!byRole.has(a.imageRole)) byRole.set(a.imageRole, url);
  }

  const rawPoster = byRole.get('VERTICAL_POSTER')
    ?? byRole.get('VERTICAL_HERO')
    ?? byRole.get('SQUARE_POSTER')
    ?? byRole.get('HORIZONTAL_POSTER')
    ?? byRole.get('SNAPSHOT')
    ?? null;
  const rawHero = byRole.get('HORIZONTAL_HERO')
    ?? byRole.get('HORIZONTAL_POSTER')
    ?? byRole.get('SNAPSHOT')
    ?? rawPoster;
  const rawThumb = byRole.get('SNAPSHOT')
    ?? byRole.get('HORIZONTAL_POSTER')
    ?? rawPoster;

  return {
    poster: optimizeVixImageUrl(rawPoster, 500),
    hero: optimizeVixImageUrl(rawHero, 1280),
    thumbnail: optimizeVixImageUrl(rawThumb, 480),
  };
}

/** Crea el servidor de reproducción directo de ViX para una película o episodio. */
export function makeVixStreamServer(
  numericId: string,
  options?: { locale?: string; accessTier?: 'free' | 'premium'; language?: string | null },
): StreamServer {
  const locale = options?.locale || VIX_DEFAULT_LOCALE;
  const isPremium = options?.accessTier === 'premium';
  const langCode = (options?.language || 'LAT').toUpperCase();
  const langLabel = langCode === 'ESP' ? 'Castellano' : langCode === 'ENG' ? 'Inglés' : 'Latino';
  return {
    name: isPremium ? 'ViX Premium' : 'ViX Gratis',
    url: `${VIX_ORIGIN}/${locale}/video/video-${numericId}`,
    order: 1,
    language: langCode,
    languageLabel: langLabel,
    kind: 'stream',
    host: 'vix.com',
    provider: 'vix',
  };
}

/** Extrae todo el texto combinado de chunks Next.js App Router (`self.__next_f.push([1,"..."])`). */
export function extractNextRscStream(html: string): string {
  const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
  let combined = '';
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    try {
      combined += JSON.parse(`"${match[1]}"`);
    } catch {
      combined += match[1];
    }
  }
  return combined;
}

/** Extrae un objeto JSON balanceado `{...}` a partir de un índice donde se encuentra `{`. */
export function extractBalancedJsonObject(text: string, openBraceIndex: number): string | null {
  if (openBraceIndex < 0 || text[openBraceIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return text.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

function findEnclosingJsonObject<T>(text: string, anchor: string): T | null {
  let pos = text.indexOf(anchor);
  while (pos >= 0) {
    // Caminar hacia atrás buscando el `{` que abre el objeto contenedor directo
    let depth = 0;
    let inString = false;
    for (let i = pos - 1; i >= Math.max(0, pos - 40_000); i--) {
      const ch = text[i];
      if (ch === '"' && text[i - 1] !== '\\') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '}') depth++;
      else if (ch === '{') {
        if (depth === 0) {
          const raw = extractBalancedJsonObject(text, i);
          if (raw) {
            try {
              return JSON.parse(raw) as T;
            } catch { /* seguir buscando */ }
          }
          break;
        }
        depth--;
      }
    }
    pos = text.indexOf(anchor, pos + anchor.length);
  }
  return null;
}

function parseYearFromVix(computedYear: unknown, copyrightYear: unknown, dateReleased: unknown): number | null {
  if (typeof copyrightYear === 'number' && copyrightYear >= 1880 && copyrightYear <= 2100) {
    return copyrightYear;
  }
  if (typeof computedYear === 'number' && computedYear >= 1880 && computedYear <= 2100) {
    return Math.floor(computedYear);
  }
  if (typeof computedYear === 'string') {
    const m = /(19\d{2}|20\d{2})/.exec(computedYear);
    if (m?.[1]) return Number(m[1]);
  }
  if (typeof dateReleased === 'string') {
    const m = /^(19\d{2}|20\d{2})/.exec(dateReleased);
    if (m?.[1]) return Number(m[1]);
  }
  return null;
}

function parseSeasonNumber(seasonId: string, title: string, fallbackIndex: number): number {
  const idMatch = /_(\d+)$/.exec(seasonId);
  if (idMatch?.[1]) {
    const n = Number(idMatch[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  const titleMatch = /(\d{1,4})/.exec(title);
  if (titleMatch?.[1]) {
    const n = Number(titleMatch[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return fallbackIndex;
}

/** Convierte un nodo de episodio de ViX (de `SeasonDataQuery` o RSC) en un objeto `Episode` canónico. */
export function normalizeVixEpisodeNode(
  node: Record<string, unknown>,
  seasonNumber: number,
  fallbackNumber: number,
  locale = VIX_DEFAULT_LOCALE,
): Episode | null {
  const rawId = typeof node.id === 'string' ? node.id : '';
  const parsedId = mcpIdToVixPath(rawId);
  if (!parsedId) return null;

  const vtd = (node.videoTypeData && typeof node.videoTypeData === 'object'
    ? node.videoTypeData
    : {}) as Record<string, unknown>;
  const rawEpNum = Number(vtd.episodeNumber);
  const number = Number.isFinite(rawEpNum) && rawEpNum >= 1 ? Math.floor(rawEpNum) : fallbackNumber;

  const playbackData = (vtd.playbackData && typeof vtd.playbackData === 'object'
    ? vtd.playbackData
    : {}) as Record<string, unknown>;
  const streamMeta = (playbackData.streamMetadata && typeof playbackData.streamMetadata === 'object'
    ? playbackData.streamMetadata
    : {}) as Record<string, unknown>;
  const durationSec = Number(streamMeta.duration);
  const durationMin = Number.isFinite(durationSec) && durationSec > 0 ? Math.max(1, Math.round(durationSec / 60)) : null;

  const badges = Array.isArray(node.badges)
    ? node.badges.filter((b): b is string => typeof b === 'string').map((b) => b.toUpperCase())
    : [];
  const tracking = (playbackData.trackingMetadata && typeof playbackData.trackingMetadata === 'object'
    ? playbackData.trackingMetadata
    : {}) as Record<string, unknown>;
  const sharedMeta = (tracking.sharedMetadataJson && typeof tracking.sharedMetadataJson === 'object'
    ? tracking.sharedMetadataJson
    : {}) as Record<string, unknown>;
  const vodType = typeof sharedMeta.video_vod_type === 'string' ? sharedMeta.video_vod_type.toLowerCase() : '';
  const isPremium = badges.includes('PREMIUM') || vodType === 'svod';
  const rawLang = typeof sharedMeta.video_language === 'string' ? sharedMeta.video_language.toLowerCase() : 'es';
  const langCode = rawLang.startsWith('en') ? 'ENG' : 'LAT';

  const imgs = pickVixImages(node.imageAssets as VixImageAsset[] | undefined);
  const title = typeof node.title === 'string' && node.title.trim() ? node.title.trim() : `Episodio ${number}`;
  const description = typeof node.description === 'string' && node.description.trim()
    ? node.description.trim()
    : null;
  const watchUrl = `${VIX_ORIGIN}/${locale}/video/${parsedId.pathId}`;
  const hash = `#s${seasonNumber}-e${number}`;

  return {
    season: seasonNumber,
    number,
    title,
    description,
    image: imgs.thumbnail ?? imgs.hero ?? imgs.poster,
    duration: durationMin,
    premiere: badges.includes('NEW') || badges.includes('PREMIERE'),
    url: watchUrl,
    hash,
    externalId: rawId,
    servers: [makeVixStreamServer(parsedId.numericId, { locale, accessTier: isPremium ? 'premium' : 'free', language: langCode })],
  };
}

/**
 * Parsea el HTML SSR de una página de detalle de ViX (`https://vix.com/es-es/detail/series-502` o `/detail/video-...`).
 * Función pura (sin red), ideal para pruebas unitarias deterministas.
 */
export function parseVixDetailHtml(html: string, sourceUrl: string): ParsedVixDetail {
  const parsedUrl = parseVixUrl(sourceUrl);
  const locale = parsedUrl?.locale ?? VIX_DEFAULT_LOCALE;
  const rsc = extractNextRscStream(html);

  const data = findEnclosingJsonObject<Record<string, unknown>>(rsc, '"computedContentYear"') ?? {};
  const detailMeta = (data.detailPageMetadata && typeof data.detailPageMetadata === 'object'
    ? data.detailPageMetadata
    : {}) as Record<string, unknown>;
  const analyticsMeta = (data.detailPageAnalyticsMetadata && typeof data.detailPageAnalyticsMetadata === 'object'
    ? data.detailPageAnalyticsMetadata
    : {}) as Record<string, unknown>;
  const kvList = Array.isArray(analyticsMeta.keyValues) ? analyticsMeta.keyValues as Array<{ key?: string; value?: string }> : [];
  const kvMap = new Map<string, string>();
  for (const kv of kvList) {
    if (kv?.key && typeof kv.value === 'string') kvMap.set(kv.key, kv.value);
  }

  const rawMcpId = typeof data.id === 'string' ? data.id : (parsedUrl?.mcpId ?? '');
  const idInfo = mcpIdToVixPath(rawMcpId);
  const videoType = typeof data.videoType === 'string' ? data.videoType.toUpperCase() : '';
  const type: TitleType = videoType === 'SERIES' || idInfo?.type === 'series' || parsedUrl?.kind === 'series'
    ? 'series'
    : 'movie';
  const numericId = idInfo?.numericId ?? parsedUrl?.numericId ?? shortHash(sourceUrl);
  const pathId = idInfo?.pathId ?? parsedUrl?.pathId ?? `${type === 'series' ? 'series' : 'video'}-${numericId}`;
  const mcpId = rawMcpId || `${type === 'series' ? 'series' : 'video'}:mcp:${numericId}`;

  const rawTitle = (typeof data.title === 'string' && data.title.trim())
    || kvMap.get('screen_title')
    || (() => {
      const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      return m?.[1]?.replace(/^Ver\s+/i, '').replace(/\s+por\s+ViX$/i, '').trim() || '';
    })();
  const title = rawTitle || pathId;

  const description = (typeof data.description === 'string' && data.description.trim())
    || (typeof detailMeta.description === 'string' && detailMeta.description.trim())
    || null;

  const year = parseYearFromVix(data.computedContentYear, data.copyrightYear, data.dateReleased);
  const releaseDate = typeof data.dateReleased === 'string' ? data.dateReleased.slice(0, 10) : null;

  const badges = Array.isArray(data.badges)
    ? data.badges.filter((b): b is string => typeof b === 'string').map((b) => b.toUpperCase())
    : [];
  const accessTier: 'free' | 'premium' = badges.includes('PREMIUM') ? 'premium' : 'free';

  const genres: NamedRef[] = Array.isArray(data.genresV2)
    ? (data.genresV2 as Array<{ name?: string; slug?: string }>)
      .filter((g) => g && typeof g.name === 'string' && g.name.trim())
      .map((g) => ({ name: g.name!.trim(), slug: g.slug || slugifyVix(g.name!) }))
    : [];

  const cast: NamedRef[] = [];
  const directors: NamedRef[] = [];
  const writers: NamedRef[] = [];
  const producers: NamedRef[] = [];

  if (Array.isArray(data.contributors)) {
    for (const c of data.contributors as Array<{ name?: string; roles?: string[]; slug?: string }>) {
      if (!c?.name?.trim()) continue;
      const ref: NamedRef = { name: c.name.trim(), slug: c.slug || slugifyVix(c.name) };
      const roles = Array.isArray(c.roles) ? c.roles.map((r) => String(r).toUpperCase()) : [];
      if (roles.includes('DIRECTOR')) directors.push(ref);
      else if (roles.includes('WRITER')) writers.push(ref);
      else if (roles.includes('PRODUCER') || roles.includes('EXECUTIVE_PRODUCER')) producers.push(ref);
      else cast.push(ref);
    }
  }

  const productionCompanies: NamedRef[] = Array.isArray(data.copyrightOwners)
    ? (data.copyrightOwners as Array<{ name?: string }>)
      .filter((o) => o && typeof o.name === 'string' && o.name.trim())
      .map((o) => ({ name: o.name!.trim(), slug: slugifyVix(o.name!) }))
    : [];
  if (productionCompanies.length === 0 && producers.length > 0) {
    productionCompanies.push(...producers.slice(0, 3));
  }

  const imgs = pickVixImages(data.imageAssets as VixImageAsset[] | undefined);
  const ogImages = (detailMeta.og as { image?: Array<{ url?: string }> } | undefined)?.image;
  const ogImg = Array.isArray(ogImages) && ogImages[0]?.url ? ogImages[0].url : null;
  const poster = imgs.poster ?? ogImg;
  const hero = imgs.hero ?? ogImg ?? poster;
  const thumbnail = imgs.thumbnail ?? poster ?? hero;

  const vtd = (data.videoTypeData && typeof data.videoTypeData === 'object'
    ? data.videoTypeData
    : {}) as Record<string, unknown>;
  const playback = (vtd.playbackData && typeof vtd.playbackData === 'object'
    ? vtd.playbackData
    : {}) as Record<string, unknown>;
  const streamMeta = (playback.streamMetadata && typeof playback.streamMetadata === 'object'
    ? playback.streamMetadata
    : {}) as Record<string, unknown>;
  const durSec = Number(streamMeta.duration);
  const duration = Number.isFinite(durSec) && durSec > 0 ? Math.max(1, Math.round(durSec / 60)) : null;

  const ratings = Array.isArray(data.ratings) ? data.ratings as Array<{ ratingValue?: string }> : [];
  const ratingLabel = ratings[0]?.ratingValue || null;

  // Extraer lista de temporadas embebida en RSC (`"seasons":{"edges":[...]}`)
  const seasonsObj = findEnclosingJsonObject<{
    seasons?: { edges?: Array<{ node?: { id?: string; title?: string; yearReleased?: number } }> };
  }>(rsc, '"seasons":{"edges":');

  const rawSeasonEdges = seasonsObj?.seasons?.edges ?? [];
  const seasons: VixSeasonStub[] = [];
  const seenSeasonIds = new Set<string>();
  rawSeasonEdges.forEach((edge, idx) => {
    const node = edge?.node;
    if (!node?.id || seenSeasonIds.has(node.id)) return;
    seenSeasonIds.add(node.id);
    const sTitle = node.title?.trim() || `Temporada ${idx + 1}`;
    seasons.push({
      id: node.id,
      number: parseSeasonNumber(node.id, sTitle, idx + 1),
      title: sTitle,
      yearReleased: typeof node.yearReleased === 'number' ? node.yearReleased : null,
    });
  });

  // Ordenar temporadas de forma ascendente (p. ej. 2008 -> 2025 o 1 -> N)
  seasons.sort((a, b) => a.number - b.number);

  // Extraer episodios embebidos de la primera temporada activa (fallback si SeasonDataQuery no se consulta)
  const inlineEpisodes: Episode[] = [];
  const epConnHolder = findEnclosingJsonObject<{
    episodesConnection?: { edges?: Array<{ node?: Record<string, unknown> }> };
  }>(rsc, '"episodesConnection":');
  const firstSeasonNum = seasons[0]?.number ?? 1;
  if (epConnHolder?.episodesConnection?.edges) {
    epConnHolder.episodesConnection.edges.forEach((edge, idx) => {
      if (!edge?.node) return;
      const ep = normalizeVixEpisodeNode(edge.node, firstSeasonNum, idx + 1, locale);
      if (ep) inlineEpisodes.push(ep);
    });
  }

  const canonicalUrl = (typeof detailMeta.canonicalUrl === 'string' && detailMeta.canonicalUrl)
    || parsedUrl?.detailUrl
    || `${VIX_ORIGIN}/${locale}/detail/${pathId}`;
  const watchUrl = `${VIX_ORIGIN}/${locale}/video/${pathId}`;

  return {
    mcpId,
    pathId,
    numericId,
    type,
    title,
    description,
    year,
    releaseDate,
    duration,
    ratingLabel,
    accessTier,
    badges,
    genres,
    cast,
    directors,
    writers,
    productionCompanies,
    poster,
    hero,
    thumbnail,
    language: 'Español (LAT)',
    url: canonicalUrl,
    watchUrl,
    seasons,
    inlineEpisodes,
  };
}

/** Ejecuta una consulta persistida contra `https://vix.com/api/capi`. */
export async function queryVixCapi<T>(
  queryName: string,
  variables: Record<string, unknown>,
  options?: { timeoutMs?: number; retries?: number },
): Promise<T> {
  const qs = new URLSearchParams({
    queryName,
    variables: JSON.stringify(variables),
    referralPath: '',
    shouldSkipAvailabilityCheck: 'false',
  });
  const url = `${VIX_ORIGIN}/api/capi?${qs.toString()}`;
  return await fetchJson<T>(url, {
    headers: vixHeaders('application/json'),
    timeoutMs: options?.timeoutMs ?? 12_000,
    retries: options?.retries ?? 2,
    retryBaseMs: 300,
    maxRetryWaitMs: 3_000,
  });
}

interface SeasonDataQueryResponse {
  seasonById?: {
    episodesConnection?: {
      edges?: Array<{ node?: Record<string, unknown> }>;
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      totalCount?: number;
    };
  };
}

/** Obtiene todos los episodios paginados de una temporada de ViX vía `SeasonDataQuery`. */
export async function fetchVixSeasonEpisodes(
  seriesMcpId: string,
  season: VixSeasonStub,
  seriesPathId: string,
  options?: { locale?: string; maxPages?: number; timeoutMs?: number },
): Promise<Episode[]> {
  const locale = options?.locale ?? VIX_DEFAULT_LOCALE;
  const maxPages = options?.maxPages ?? 12;
  const episodes: Episode[] = [];
  const seenNumbers = new Set<number>();
  let after: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    const res: SeasonDataQueryResponse | null = await queryVixCapi<SeasonDataQueryResponse>(
      'SeasonDataQuery',
      {
        seasonId: season.id,
        seriesId: seriesMcpId,
        episodePagination: { first: 100, after },
        navigationSection: { pageItemId: '', urlPath: `/detail/${seriesPathId}` },
      },
      { timeoutMs: options?.timeoutMs ?? 12_000 },
    );

    const conn: NonNullable<SeasonDataQueryResponse['seasonById']>['episodesConnection'] = res?.seasonById?.episodesConnection;
    const edges = conn?.edges ?? [];
    for (const edge of edges) {
      if (!edge?.node) continue;
      const ep = normalizeVixEpisodeNode(edge.node, season.number, episodes.length + 1, locale);
      if (!ep) continue;
      // Garantizar número de episodio único dentro de la temporada
      if (seenNumbers.has(ep.number)) {
        let nextNum = episodes.length + 1;
        while (seenNumbers.has(nextNum)) nextNum++;
        ep.number = nextNum;
        ep.hash = `#s${season.number}-e${nextNum}`;
      }
      seenNumbers.add(ep.number);
      episodes.push(ep);
    }

    if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) break;
    after = conn.pageInfo.endCursor;
  }

  episodes.sort((a, b) => a.number - b.number);
  return episodes;
}

async function runPool<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Convierte un `ParsedVixDetail` + temporadas resueltas al esquema canónico `Title` de Pivote. */
export function buildVixTitle(
  detail: ParsedVixDetail,
  seasons: Season[],
  scrapedAt = new Date().toISOString(),
  locale = VIX_DEFAULT_LOCALE,
): Title {
  const numericIdVal = Number(detail.numericId);
  const id = Number.isFinite(numericIdVal) && numericIdVal > 0
    ? Math.floor(numericIdVal)
    : Number.parseInt(shortHash(detail.mcpId), 16);
  const slug = buildVixSlug(detail.title, detail.numericId);

  const movieServers: StreamServer[] = detail.type === 'movie'
    ? [makeVixStreamServer(detail.numericId, { locale, accessTier: detail.accessTier, language: 'LAT' })]
    : [];

  const finalSeasons = detail.type === 'series' ? seasons : [];
  const episodesCount = finalSeasons.reduce((acc, s) => acc + s.episodes.length, 0);

  return {
    id,
    slug,
    type: detail.type,
    source: 'vix',
    externalId: detail.mcpId,
    accessTier: detail.accessTier,
    title: detail.title,
    originalTitle: null,
    imdbId: null,
    year: detail.year,
    releaseDate: detail.releaseDate,
    duration: detail.duration,
    url: detail.url,
    images: {
      poster: detail.poster,
      hero: detail.hero,
      thumbnail: detail.thumbnail,
    },
    rating: {
      value: null,
      raw: detail.ratingLabel,
      scale: 10,
      source: 'site',
    },
    views: null,
    synopsis: detail.description,
    genres: detail.genres,
    countries: [],
    directors: detail.directors,
    writers: detail.writers,
    cast: detail.cast,
    productionCompanies: detail.productionCompanies,
    language: detail.language,
    trailer: { youtubeId: null, embedUrl: null },
    servers: movieServers,
    seasons: finalSeasons,
    seasonsCount: finalSeasons.length,
    episodesCount,
    scrapedAt,
    checksum: shortHash(detail.url || detail.mcpId),
  };
}

/**
 * Extrae una ficha completa de ViX (película o serie con todas sus temporadas y episodios).
 * Acepta URLs como `https://vix.com/es-es/detail/series-502` o `https://vix.com/es-es/detail/video-5035256`.
 */
export async function fetchVixTitle(
  rawUrl: string,
  options?: FetchVixTitleOptions,
): Promise<Title> {
  const parsed = parseVixUrl(rawUrl);
  if (!parsed) {
    throw new Error('URL de ViX inválida. Usa https://vix.com/es-es/detail/series-... o /detail/video-...');
  }

  const html = await fetchText(parsed.detailUrl, {
    headers: vixHeaders('text/html,application/xhtml+xml,*/*'),
    timeoutMs: options?.timeoutMs ?? 12_000,
    retries: 2,
    retryBaseMs: 300,
  });

  const detail = parseVixDetailHtml(html, parsed.detailUrl);
  const fetchEps = options?.fetchEpisodes !== false;
  const maxSeasons = options?.maxSeasons ?? 0;
  const concurrency = Math.max(1, Math.min(10, options?.seasonConcurrency ?? 6));

  let seasons: Season[] = [];
  if (detail.type === 'series' && detail.seasons.length > 0) {
    if (!fetchEps) {
      seasons = detail.seasons.map((s, idx) => ({
        number: s.number,
        title: s.title,
        episodes: idx === 0 ? detail.inlineEpisodes : [],
      }));
    } else {
      const targetSeasons = maxSeasons > 0
        ? detail.seasons.slice(-maxSeasons)
        : detail.seasons;
      const fetched = await runPool(targetSeasons, concurrency, async (seasonStub) => {
        try {
          const eps = await fetchVixSeasonEpisodes(detail.mcpId, seasonStub, detail.pathId, {
            locale: parsed.locale,
            timeoutMs: options?.timeoutMs ?? 12_000,
          });
          return { number: seasonStub.number, title: seasonStub.title, episodes: eps };
        } catch {
          return { number: seasonStub.number, title: seasonStub.title, episodes: [] as Episode[] };
        }
      });
      seasons = fetched.filter((s) => s.episodes.length > 0);
      if (seasons.length === 0 && detail.inlineEpisodes.length > 0) {
        seasons = [{ number: detail.seasons[0]!.number, title: detail.seasons[0]!.title, episodes: detail.inlineEpisodes }];
      }
    }
  }

  return buildVixTitle(detail, seasons, new Date().toISOString(), parsed.locale);
}

interface SearchV2Response {
  searchVideosV2?: {
    contentConnection?: {
      edges?: Array<{ node?: Record<string, unknown> }>;
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      totalCount?: number;
    };
  };
}

/** Normaliza resultados de `SearchV2DataQuery` (puro, testeable sin red). */
export function parseVixSearchPayload(
  payload: SearchV2Response,
  options?: { type?: TitleType | ''; locale?: string },
): { total: number; hasMore: boolean; endCursor: string | null; items: VixSearchHit[] } {
  const locale = options?.locale ?? VIX_DEFAULT_LOCALE;
  const conn = payload?.searchVideosV2?.contentConnection;
  const edges = conn?.edges ?? [];
  const items: VixSearchHit[] = [];
  const seen = new Set<string>();

  for (const edge of edges) {
    const node = edge?.node;
    if (!node || typeof node.id !== 'string') continue;
    const idInfo = mcpIdToVixPath(node.id);
    if (!idInfo) continue; // descarta canales EPG y partidos en vivo

    const videoType = typeof node.videoType === 'string' ? node.videoType.toUpperCase() : '';
    const type: TitleType = videoType === 'SERIES' || idInfo.type === 'series' ? 'series' : 'movie';
    if (options?.type && options.type !== type) continue;
    if (seen.has(idInfo.pathId)) continue;
    seen.add(idInfo.pathId);

    const badges = Array.isArray(node.badges)
      ? node.badges.filter((b): b is string => typeof b === 'string').map((b) => b.toUpperCase())
      : [];
    const imgs = pickVixImages(node.imageAssets as VixImageAsset[] | undefined);
    const genres = Array.isArray(node.genresV2)
      ? (node.genresV2 as Array<{ name?: string }>).map((g) => g?.name?.trim() || '').filter(Boolean)
      : [];

    items.push({
      id: node.id,
      pathId: idInfo.pathId,
      numericId: idInfo.numericId,
      type,
      title: typeof node.title === 'string' && node.title.trim() ? node.title.trim() : idInfo.pathId,
      year: parseYearFromVix(node.computedContentYear, node.copyrightYear, node.dateReleased),
      poster: imgs.poster,
      hero: imgs.hero,
      url: `${VIX_ORIGIN}/${locale}/detail/${idInfo.pathId}`,
      watchUrl: `${VIX_ORIGIN}/${locale}/video/${idInfo.pathId}`,
      accessTier: badges.includes('PREMIUM') ? 'premium' : 'free',
      badges,
      genres,
      description: typeof node.description === 'string' && node.description.trim() ? node.description.trim() : null,
    });
  }

  return {
    total: typeof conn?.totalCount === 'number' ? conn.totalCount : items.length,
    hasMore: Boolean(conn?.pageInfo?.hasNextPage),
    endCursor: conn?.pageInfo?.endCursor ?? null,
    items,
  };
}

/** Busca series y películas en vivo directamente en ViX (`SearchV2DataQuery`). */
export async function searchVixCatalog(
  query: string,
  options?: { limit?: number; after?: string | null; type?: TitleType | ''; locale?: string },
): Promise<{ total: number; hasMore: boolean; endCursor: string | null; items: VixSearchHit[] }> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { total: 0, hasMore: false, endCursor: null, items: [] };
  }
  const limit = Math.max(1, Math.min(50, Math.floor(options?.limit ?? 24)));
  const fetchCount = Math.min(50, Math.max(limit * 2, 36));
  const res = await queryVixCapi<SearchV2Response>('SearchV2DataQuery', {
    searchQuery: trimmed,
    pagination: { first: fetchCount, after: options?.after ?? null },
  });
  const parsed = parseVixSearchPayload(res, { type: options?.type, locale: options?.locale });
  return {
    ...parsed,
    items: parsed.items.slice(0, limit),
  };
}

interface PageDataModuleNode {
  id?: string;
  title?: string;
  moduleType?: string;
  contents?: {
    edges?: Array<{ node?: Record<string, unknown> }>;
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  };
}

interface PageDataResponse {
  uiPage?: {
    pageName?: string;
    uiModules?: {
      edges?: Array<{ node?: PageDataModuleNode }>;
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
    };
  };
}

interface VideoCarouselResponse {
  videoCarouselContents?: {
    edges?: Array<{ node?: Record<string, unknown> }>;
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  };
}

function extractDiscoveredFromCarouselNode(
  node: Record<string, unknown>,
  locale = VIX_DEFAULT_LOCALE,
): VixDiscoveredItem | null {
  const target = (node.video ?? node.heroTarget ?? node.target ?? node) as Record<string, unknown>;
  const click = (node.clickTrackingJson && typeof node.clickTrackingJson === 'object'
    ? node.clickTrackingJson
    : {}) as Record<string, unknown>;

  const rawId = (typeof target.id === 'string' && target.id)
    || (typeof click.ui_content_id === 'string' && click.ui_content_id)
    || '';
  const idInfo = mcpIdToVixPath(rawId);
  if (!idInfo) return null;

  const contentType = String(target.videoType ?? click.ui_content_type ?? '').toUpperCase();
  const type: TitleType = contentType === 'SERIES' || idInfo.type === 'series' ? 'series' : 'movie';
  const title = (typeof target.title === 'string' && target.title.trim())
    || (typeof click.ui_content_title === 'string' && click.ui_content_title.trim())
    || idInfo.pathId;

  const badges = Array.isArray(target.badges)
    ? target.badges.filter((b): b is string => typeof b === 'string').map((b) => b.toUpperCase())
    : [];
  const group = String(click.ui_content_group ?? '').toLowerCase();
  const isPremium = badges.includes('PREMIUM') || group.includes('premium');

  const nodeImg = node.image as VixImageAsset | undefined;
  const targetAssets = target.imageAssets as VixImageAsset[] | undefined;
  const poster = pickVixImages(targetAssets).poster
    ?? optimizeVixImageUrl(
      nodeImg?.link || (nodeImg?.filePath ? `https://images.vix.com${nodeImg.filePath.startsWith('/') ? '' : '/'}${nodeImg.filePath}` : null),
      500,
    );

  return {
    id: `${type === 'series' ? 'series' : 'video'}:mcp:${idInfo.numericId}`,
    pathId: idInfo.pathId,
    numericId: idInfo.numericId,
    type,
    title,
    url: `${VIX_ORIGIN}/${locale}/detail/${idInfo.pathId}`,
    poster,
    accessTier: isPremium ? 'premium' : 'free',
  };
}

/**
 * Descubre el catálogo completo de películas y series de ViX recorriendo sus hubs
 * (`/ondemand`, `/ondemand/peliculas`, `/ondemand/series`, `/ondemand/novelas`, `/generos/*`, etc.)
 * y paginando cada carrusel vía `pageData` + `videoCarouselData`.
 */
export async function discoverVixCatalog(options?: DiscoverVixOptions): Promise<VixDiscoveredItem[]> {
  const locale = VIX_DEFAULT_LOCALE;
  const queue: string[] = [...(options?.hubs ?? VIX_DISCOVERY_HUBS)];
  const visitedHubs = new Set<string>();
  const visitedCarousels = new Set<string>();
  const discovered = new Map<string, VixDiscoveredItem>();
  const includeGenres = options?.includeGenres !== false;
  const maxCarousels = options?.maxCarousels ?? 0;
  const maxCarouselPages = options?.maxCarouselPages ?? 10;

  let hubsDone = 0;

  while (queue.length > 0) {
    const urlPath = queue.shift()!;
    if (visitedHubs.has(urlPath)) continue;
    visitedHubs.add(urlPath);

    let afterMod: string | null = null;
    for (let modPage = 0; modPage < 15; modPage++) {
      let pageRes: PageDataResponse;
      try {
        pageRes = await queryVixCapi<PageDataResponse>('pageData', {
          urlPath,
          ...(afterMod ? { uiModulesPagination: { first: 20, after: afterMod } } : { uiModulesPagination: { first: 20, after: null } }),
        });
      } catch {
        break;
      }

      const modConn = pageRes?.uiPage?.uiModules;
      const modEdges = modConn?.edges ?? [];
      for (const mEdge of modEdges) {
        const mod = mEdge?.node;
        if (!mod) continue;

        // Descubrir subpáginas de géneros (/generos/accion, /generos/drama, ...)
        if (includeGenres && mod.moduleType === 'PAGE_CAROUSEL' && Array.isArray(mod.contents?.edges)) {
          for (const itemEdge of mod.contents.edges) {
            const p = itemEdge?.node?.urlPath;
            if (typeof p === 'string' && p.startsWith('/generos/') && !visitedHubs.has(p) && !queue.includes(p)) {
              queue.push(p);
            }
          }
          continue;
        }

        const contentEdges = mod.contents?.edges ?? [];
        for (const cEdge of contentEdges) {
          if (!cEdge?.node) continue;
          const item = extractDiscoveredFromCarouselNode(cEdge.node, locale);
          if (item && !discovered.has(item.pathId)) {
            discovered.set(item.pathId, item);
          }
        }

        // Paginar carruseles de video completos con `videoCarouselData`
        const canPaginate = mod.id
          && mod.contents?.pageInfo?.hasNextPage
          && mod.contents.pageInfo.endCursor
          && (mod.moduleType === 'VIDEO_CAROUSEL' || mod.moduleType === 'MIXED_CONTENT_CAROUSEL');

        if (canPaginate && !visitedCarousels.has(mod.id!)) {
          if (maxCarousels > 0 && visitedCarousels.size >= maxCarousels) continue;
          visitedCarousels.add(mod.id!);
          let cAfter: string | null = mod.contents!.pageInfo!.endCursor ?? null;
          for (let cp = 0; cp < maxCarouselPages && cAfter; cp++) {
            try {
              const vc = await queryVixCapi<VideoCarouselResponse>('videoCarouselData', {
                carouselId: mod.id,
                pagination: { first: 50, after: cAfter },
              });
              const vConn = vc?.videoCarouselContents;
              for (const vEdge of vConn?.edges ?? []) {
                if (!vEdge?.node) continue;
                const item = extractDiscoveredFromCarouselNode(vEdge.node, locale);
                if (item && !discovered.has(item.pathId)) {
                  discovered.set(item.pathId, item);
                }
              }
              if (!vConn?.pageInfo?.hasNextPage || !vConn.pageInfo.endCursor) break;
              cAfter = vConn.pageInfo.endCursor;
            } catch {
              break;
            }
          }
        }
      }

      if (!modConn?.pageInfo?.hasNextPage || !modConn.pageInfo.endCursor) break;
      afterMod = modConn.pageInfo.endCursor;
      if (maxCarousels > 0 && visitedCarousels.size >= maxCarousels) break;
    }

    hubsDone++;
    options?.onProgress?.({
      done: hubsDone,
      total: hubsDone + queue.length,
      discovered: discovered.size,
      label: urlPath,
    });
    if (maxCarousels > 0 && visitedCarousels.size >= maxCarousels) break;
  }

  return [...discovered.values()];
}
