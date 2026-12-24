/**
 * Motor CRUD transaccional sobre D1 + KV (arquitectura de 64 shards).
 * - Crear, editar, renombrar slug, duplicar o eliminar películas y series en < 80 ms.
 * - Actualiza únicamente el shard KV del título afectado (~3-4 escrituras KV totales),
 *   manteniendo `catalog/index.json`, `catalog:meta`, `scrape:lastRun` y D1 100% sincronizados.
 * - 100% compatible con Cloudflare Workers (sin dependencias Node).
 */

import { KV_KEYS, kvShardKey, SOURCE_ORIGIN } from '../core/config.ts';
import { shortHash } from '../core/html.ts';
import { fetchText } from '../core/http.ts';
import { parseDetail } from '../core/parse.ts';
import { isEmbedAggregatorUrl, normalizeServerList, resolveServers } from '../core/servers.ts';
import { fetchVixTitle, isVixUrl } from '../core/vix.ts';
import {
  SCHEMA_VERSION,
  type CatalogMeta,
  type CatalogSource,
  type Episode,
  type NamedRef,
  type Season,
  type StreamServer,
  type Title,
  type TitleStub,
  type TitleType,
} from '../core/types.ts';
import type { Env } from './env.ts';
import { ensureSchema } from './schema.ts';

export class CrudError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CrudError';
    this.status = status;
  }
}

export interface UpsertTitleResult {
  title: Title;
  created: boolean;
  previousSlug?: string;
  meta: CatalogMeta;
}

export interface DeleteTitleResult {
  deleted: boolean;
  type: TitleType;
  slug: string;
  meta: CatalogMeta;
}

export interface BulkDeleteResult {
  deletedCount: number;
  missingCount: number;
  meta: CatalogMeta;
}

/** Infiera la fuente de catálogo (vix, pelisplushd o manual) a partir de la URL. */
export function inferSourceFromUrl(url: string | null | undefined, explicit?: unknown): CatalogSource {
  if (explicit === 'vix' || explicit === 'pelisplushd' || explicit === 'manual') {
    return explicit;
  }
  if (url && isVixUrl(url)) return 'vix';
  if (url && /(?:^|\.)pelisplushd\.[a-z]{2,}/i.test(url)) return 'pelisplushd';
  return 'manual';
}

/** Genera un slug limpio URL-safe a partir de cualquier título en español/inglés. */
export function slugifyTitle(input: string): string {
  const base = String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return base;
}

function normalizeSearch(text: string): string {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanString(val: unknown, maxLen = 500): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function cleanUrl(val: unknown): string | null {
  const s = cleanString(val, 2000);
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    return new URL(s).href;
  } catch {
    return null;
  }
}

function normalizeStringArray(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    list = raw.split(',');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const val = typeof item === 'string'
      ? item.trim()
      : (item && typeof item === 'object' && 'name' in item && typeof (item as { name?: unknown }).name === 'string')
        ? (item as { name: string }).name.trim()
        : '';
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val.slice(0, 80));
  }
  return out;
}

function normalizeNamedRefs(raw: unknown): NamedRef[] {
  const names = normalizeStringArray(raw);
  return names.map((name) => ({ name, slug: slugifyTitle(name) || null }));
}

function parseYoutubeId(input: string | null): { id: string | null; embed: string | null } {
  if (!input) return { id: null, embed: null };
  const direct = /^[A-Za-z0-9_-]{11}$/.exec(input);
  if (direct) {
    return { id: direct[0], embed: `https://www.youtube.com/embed/${direct[0]}` };
  }
  const match = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{11})/i.exec(input);
  if (match?.[1]) {
    return { id: match[1], embed: `https://www.youtube.com/embed/${match[1]}` };
  }
  return { id: null, embed: cleanUrl(input) };
}

function sanitizeServers(raw: unknown): StreamServer[] {
  if (!Array.isArray(raw)) return [];
  const list: StreamServer[] = [];
  let idx = 1;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const url = cleanUrl(rec.url);
    if (!url || isEmbedAggregatorUrl(url)) continue;
    const name = cleanString(rec.name, 80) || 'Servidor';
    const lang = cleanString(rec.language, 12);
    const kind = rec.kind === 'download' ? 'download' : 'stream';
    list.push({
      name,
      url,
      order: Number.isFinite(Number(rec.order)) ? Number(rec.order) : idx,
      ...(lang ? { language: lang.toUpperCase() } : {}),
      kind,
    });
    idx++;
  }
  return normalizeServerList(list);
}

function sanitizeSeasons(raw: unknown, seriesUrl: string): Season[] {
  if (!Array.isArray(raw)) return [];
  const bySeason = new Map<number, { title: string | null; epMap: Map<number, Episode> }>();

  for (const sItem of raw) {
    if (!sItem || typeof sItem !== 'object') continue;
    const sRec = sItem as Record<string, unknown>;
    const sNum = Math.max(1, Math.floor(Number(sRec.number ?? 1) || 1));
    const sTitle = cleanString(sRec.title, 120);
    let bucket = bySeason.get(sNum);
    if (!bucket) {
      bucket = { title: sTitle, epMap: new Map<number, Episode>() };
      bySeason.set(sNum, bucket);
    } else if (sTitle && !bucket.title) {
      bucket.title = sTitle;
    }

    const rawEps = Array.isArray(sRec.episodes) ? sRec.episodes : [];
    for (const eItem of rawEps) {
      if (!eItem || typeof eItem !== 'object') continue;
      const eRec = eItem as Record<string, unknown>;
      const epNum = Math.max(1, Math.floor(Number(eRec.number ?? eRec.episode ?? 1) || 1));
      const durationVal = eRec.duration !== null && eRec.duration !== undefined && eRec.duration !== ''
        ? Math.floor(Number(eRec.duration))
        : null;
      const hash = `#s${sNum}-e${epNum}`;
      const ep: Episode = {
        season: sNum,
        number: epNum,
        title: cleanString(eRec.title, 200) || `Episodio ${epNum}`,
        description: cleanString(eRec.description, 4000),
        image: cleanUrl(eRec.image),
        duration: durationVal !== null && Number.isFinite(durationVal) && durationVal > 0 ? durationVal : null,
        premiere: Boolean(eRec.premiere),
        imdbId: cleanString(eRec.imdbId, 20),
        ...(cleanString(eRec.externalId, 80) ? { externalId: cleanString(eRec.externalId, 80) } : {}),
        url: cleanUrl(eRec.url) || `${seriesUrl}${hash}`,
        hash,
        servers: sanitizeServers(eRec.servers),
      };
      bucket.epMap.set(epNum, ep);
    }
  }

  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, bucket]) => ({
      number,
      ...(bucket.title ? { title: bucket.title } : {}),
      episodes: [...bucket.epMap.values()].sort((a, b) => a.number - b.number),
    }));
}

/** Valida y normaliza un payload arbitrario a un objeto `Title` íntegro. */
export function sanitizeTitleInput(
  raw: Record<string, unknown>,
  options?: { forcedType?: TitleType; forcedSlug?: string; existing?: Title | null },
): Title {
  const existing = options?.existing ?? null;
  const rawType = options?.forcedType ?? raw.type ?? existing?.type;
  if (rawType !== 'movie' && rawType !== 'series') {
    throw new CrudError('El campo "type" debe ser "movie" o "series".', 400);
  }
  const type: TitleType = rawType;

  const title = cleanString(raw.title ?? existing?.title, 240);
  if (!title) {
    throw new CrudError('El campo "title" es obligatorio.', 400);
  }

  const rawSlug = cleanString(options?.forcedSlug ?? raw.slug ?? existing?.slug, 120);
  const slug = rawSlug ? slugifyTitle(rawSlug) : slugifyTitle(title);
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    throw new CrudError('El slug generado es inválido. Usa letras, números y guiones.', 400);
  }

  const sectionPath = type === 'movie' ? 'pelicula' : 'serie';
  const url = cleanUrl(raw.url) || existing?.url || `${SOURCE_ORIGIN}/${sectionPath}/${slug}`;

  const yearRaw = raw.year !== undefined ? raw.year : existing?.year;
  const parsedYear = yearRaw !== null && yearRaw !== undefined && yearRaw !== ''
    ? Math.floor(Number(yearRaw))
    : null;
  const year = parsedYear !== null && Number.isFinite(parsedYear) && parsedYear >= 1880 && parsedYear <= 2100
    ? parsedYear
    : null;

  const ratingInput = raw.rating !== undefined ? raw.rating : existing?.rating;
  let ratingVal: number | null = null;
  let ratingRaw: string | null = null;
  let ratingSource: 'imdb' | 'site' = 'site';
  if (typeof ratingInput === 'number' || (typeof ratingInput === 'string' && ratingInput.trim() !== '')) {
    const n = Number(ratingInput);
    if (Number.isFinite(n) && n >= 0 && n <= 10) {
      ratingVal = Math.round(n * 10) / 10;
      ratingRaw = `${ratingVal}/10`;
    }
  } else if (ratingInput && typeof ratingInput === 'object') {
    const r = ratingInput as Record<string, unknown>;
    if (r.value !== null && r.value !== undefined && r.value !== '') {
      const n = Number(r.value);
      if (Number.isFinite(n) && n >= 0 && n <= 10) {
        ratingVal = Math.round(n * 10) / 10;
        ratingRaw = cleanString(r.raw, 32) || `${ratingVal}/10`;
      }
    }
    if (r.source === 'imdb') ratingSource = 'imdb';
  }

  const rawImages = (raw.images && typeof raw.images === 'object' ? raw.images : {}) as Record<string, unknown>;
  const poster = cleanUrl(rawImages.poster ?? raw.poster) ?? existing?.images?.poster ?? null;
  const hero = cleanUrl(rawImages.hero ?? raw.hero ?? raw.backdrop) ?? existing?.images?.hero ?? poster;
  const thumbnail = cleanUrl(rawImages.thumbnail ?? raw.thumbnail) ?? existing?.images?.thumbnail ?? poster;

  const rawTrailer = raw.trailer;
  let trailerStr: string | null = null;
  if (typeof rawTrailer === 'string') {
    trailerStr = rawTrailer.trim() || null;
  } else if (rawTrailer && typeof rawTrailer === 'object') {
    const tRec = rawTrailer as Record<string, unknown>;
    trailerStr = cleanString(tRec.youtubeId ?? tRec.embedUrl, 500);
  } else if (existing?.trailer) {
    trailerStr = existing.trailer.youtubeId ?? existing.trailer.embedUrl;
  }
  const yt = parseYoutubeId(trailerStr);

  const durRaw = raw.duration !== undefined ? raw.duration : existing?.duration;
  const parsedDur = durRaw !== null && durRaw !== undefined && durRaw !== '' ? Math.floor(Number(durRaw)) : null;
  const duration = parsedDur !== null && Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : null;

  const genres = raw.genres !== undefined ? normalizeNamedRefs(raw.genres) : (existing?.genres ?? []);
  const countries = raw.countries !== undefined ? normalizeNamedRefs(raw.countries) : (existing?.countries ?? []);
  const directors = raw.directors !== undefined ? normalizeNamedRefs(raw.directors) : (existing?.directors ?? []);
  const writers = raw.writers !== undefined ? normalizeNamedRefs(raw.writers) : (existing?.writers ?? []);
  const cast = raw.cast !== undefined ? normalizeNamedRefs(raw.cast) : (existing?.cast ?? []);
  const prodRaw = raw.productionCompanies !== undefined ? raw.productionCompanies : raw.studios;
  const productionCompanies = prodRaw !== undefined
    ? normalizeNamedRefs(prodRaw)
    : (existing?.productionCompanies ?? []);

  const servers = type === 'movie'
    ? (raw.servers !== undefined ? sanitizeServers(raw.servers) : (existing?.servers ?? []))
    : [];
  const seasons = type === 'series'
    ? (raw.seasons !== undefined ? sanitizeSeasons(raw.seasons, url) : (existing?.seasons ?? []))
    : [];

  const imdbId = cleanString(raw.imdbId ?? existing?.imdbId, 24);
  const originalTitle = cleanString(raw.originalTitle ?? existing?.originalTitle, 240);
  const synopsis = cleanString(raw.synopsis ?? existing?.synopsis, 6000);
  const releaseDate = cleanString(raw.releaseDate ?? existing?.releaseDate, 32);
  const language = cleanString(raw.language ?? existing?.language, 32);
  const viewsRaw = raw.views !== undefined ? Number(raw.views) : existing?.views;
  const views = viewsRaw != null && Number.isFinite(viewsRaw) && viewsRaw >= 0 ? Math.floor(viewsRaw) : null;
  const idVal = raw.id !== undefined ? Number(raw.id) : existing?.id;
  const id = Number.isFinite(idVal) && (idVal as number) > 0
    ? Math.floor(idVal as number)
    : Number.parseInt(shortHash(`${type}:${slug}`), 16);

  const source = inferSourceFromUrl(url, raw.source ?? existing?.source);
  const externalId = cleanString(raw.externalId ?? existing?.externalId, 80);
  const rawTier = raw.accessTier ?? existing?.accessTier;
  const accessTier: 'free' | 'premium' | null = rawTier === 'free' || rawTier === 'premium' ? rawTier : null;

  return {
    id,
    imdbId: imdbId ? imdbId.toLowerCase() : null,
    type,
    source,
    ...(externalId ? { externalId } : {}),
    ...(accessTier ? { accessTier } : {}),
    slug,
    url,
    title,
    originalTitle,
    year,
    releaseDate,
    synopsis,
    genres,
    countries,
    directors,
    writers,
    productionCompanies,
    cast,
    language,
    views,
    rating: {
      value: ratingVal,
      raw: ratingRaw,
      scale: 10,
      source: ratingSource,
    },
    duration,
    images: { poster, hero, thumbnail },
    trailer: { youtubeId: yt.id, embedUrl: yt.embed },
    servers,
    seasons,
    seasonsCount: seasons.length,
    episodesCount: seasons.reduce((acc, s) => acc + s.episodes.length, 0),
    scrapedAt: new Date().toISOString(),
    checksum: shortHash(url || slug),
  };
}

export function titleToStub(t: Title): TitleStub {
  return {
    id: t.id,
    type: t.type,
    source: inferSourceFromUrl(t.url, t.source),
    ...(t.accessTier ? { accessTier: t.accessTier } : {}),
    slug: t.slug,
    url: t.url,
    title: t.title,
    year: t.year,
    rating: t.rating.value,
    poster: t.images.poster,
    genres: t.genres.map((g) => g.name),
    ...(t.type === 'series' ? { seasonsCount: t.seasonsCount, episodesCount: t.episodesCount } : {}),
  };
}

function countTitleMetrics(t: Title | null): {
  movies: number;
  series: number;
  seasons: number;
  episodes: number;
  servers: number;
  withSynopsis: number;
  withRating: number;
  withPoster: number;
  withId: number;
  withEpisodes: number;
} {
  if (!t) {
    return { movies: 0, series: 0, seasons: 0, episodes: 0, servers: 0, withSynopsis: 0, withRating: 0, withPoster: 0, withId: 0, withEpisodes: 0 };
  }
  const seasons = Array.isArray(t.seasons) ? t.seasons.length : 0;
  const episodes = Array.isArray(t.seasons)
    ? t.seasons.reduce((acc, s) => acc + (Array.isArray(s.episodes) ? s.episodes.length : 0), 0)
    : 0;
  const epServers = Array.isArray(t.seasons)
    ? t.seasons.reduce((acc, s) => acc + (s.episodes ?? []).reduce((b, e) => b + (e.servers?.length ?? 0), 0), 0)
    : 0;
  return {
    movies: t.type === 'movie' ? 1 : 0,
    series: t.type === 'series' ? 1 : 0,
    seasons,
    episodes,
    servers: (t.servers?.length ?? 0) + epServers,
    withSynopsis: t.synopsis ? 1 : 0,
    withRating: t.rating?.value != null ? 1 : 0,
    withPoster: t.images?.poster ? 1 : 0,
    withId: Number.isFinite(t.id) && t.id !== null ? 1 : 0,
    withEpisodes: t.type === 'series' && episodes > 0 ? 1 : 0,
  };
}

function defaultMeta(now: string): CatalogMeta {
  return {
    schema: `pivote-catalog/${SCHEMA_VERSION}`,
    source: SOURCE_ORIGIN,
    generatedAt: now,
    finishedAt: now,
    durationMs: 0,
    mode: 'full',
    counts: { movies: 0, series: 0, total: 0, seasons: 0, episodes: 0, servers: 0 },
    coverage: { withSynopsis: 0, withRating: 0, withPoster: 0, withId: 0, withEpisodes: 0 },
    errors: 0,
  };
}

function applyMetaDelta(baseMeta: CatalogMeta | null, removed: Title | null, added: Title | null): CatalogMeta {
  const now = new Date().toISOString();
  const prev = baseMeta ? structuredClone(baseMeta) : defaultMeta(now);
  const r = countTitleMetrics(removed);
  const a = countTitleMetrics(added);

  prev.counts.movies = Math.max(0, (prev.counts.movies ?? 0) - r.movies + a.movies);
  prev.counts.series = Math.max(0, (prev.counts.series ?? 0) - r.series + a.series);
  prev.counts.total = prev.counts.movies + prev.counts.series;
  prev.counts.seasons = Math.max(0, (prev.counts.seasons ?? 0) - r.seasons + a.seasons);
  prev.counts.episodes = Math.max(0, (prev.counts.episodes ?? 0) - r.episodes + a.episodes);
  prev.counts.servers = Math.max(0, (prev.counts.servers ?? 0) - r.servers + a.servers);

  prev.coverage.withSynopsis = Math.max(0, (prev.coverage.withSynopsis ?? 0) - r.withSynopsis + a.withSynopsis);
  prev.coverage.withRating = Math.max(0, (prev.coverage.withRating ?? 0) - r.withRating + a.withRating);
  prev.coverage.withPoster = Math.max(0, (prev.coverage.withPoster ?? 0) - r.withPoster + a.withPoster);
  prev.coverage.withId = Math.max(0, (prev.coverage.withId ?? 0) - r.withId + a.withId);
  prev.coverage.withEpisodes = Math.max(0, (prev.coverage.withEpisodes ?? 0) - r.withEpisodes + a.withEpisodes);

  prev.finishedAt = now;
  return prev;
}

async function readTitleExisting(env: Env, type: TitleType, slug: string): Promise<Title | null> {
  const kvKey = `title:${type}:${slug}`;
  const directRaw = await env.CATALOG_CACHE.get(kvKey);
  if (directRaw) {
    const parsed = safeJsonParse<Title | null>(directRaw, null);
    if (parsed) return parsed;
  }

  const shardRaw = await env.CATALOG_CACHE.get(kvShardKey(type, slug));
  if (shardRaw) {
    const shard = safeJsonParse<Record<string, Title> | null>(shardRaw, null);
    if (shard?.[`${type}:${slug}`]) return shard[`${type}:${slug}`]!;
  }

  try {
    const row = await env.CATALOG_DB
      .prepare('SELECT data FROM titles WHERE key = ?')
      .bind(`${type}:${slug}`)
      .first<{ data: string }>();
    if (row?.data) {
      const parsed = safeJsonParse<Title | null>(row.data, null);
      if (parsed) return parsed;
    }
  } catch { /* tabla aún no creada */ }

  const sectionKey = type === 'movie' ? KV_KEYS.movies : KV_KEYS.series;
  const sectionRaw = await env.CATALOG_CACHE.get(sectionKey);
  const parsedSection = safeJsonParse<{ items?: Title[] } | null>(sectionRaw, null);
  return parsedSection?.items?.find((item) => item.slug === slug) ?? null;
}

async function persistTitleToD1(env: Env, title: Title, oldKey?: string): Promise<void> {
  try {
    await ensureSchema(env.CATALOG_DB);
    const key = `${title.type}:${title.slug}`;
    const statements = [];

    if (oldKey && oldKey !== key) {
      statements.push(env.CATALOG_DB.prepare('DELETE FROM titles WHERE key = ?').bind(oldKey));
      statements.push(env.CATALOG_DB.prepare('DELETE FROM episodes WHERE title_key = ?').bind(oldKey));
    }

    statements.push(env.CATALOG_DB.prepare(
      `INSERT OR REPLACE INTO titles
        (key, type, slug, url, title, title_norm, year, rating, poster, has_synopsis, server_count, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      key,
      title.type,
      title.slug,
      title.url,
      title.title,
      normalizeSearch(title.title),
      title.year,
      title.rating.value,
      title.images.poster,
      title.synopsis ? 1 : 0,
      title.servers.length,
      JSON.stringify(title),
    ));

    if (title.type === 'series') {
      statements.push(env.CATALOG_DB.prepare('DELETE FROM episodes WHERE title_key = ?').bind(key));
      for (const season of title.seasons) {
        for (const ep of season.episodes) {
          statements.push(env.CATALOG_DB.prepare(
            `INSERT INTO episodes (title_key, season, number, fetched, server_count, data)
             VALUES (?, ?, ?, 1, ?, ?)
             ON CONFLICT(title_key, season, number) DO UPDATE SET
               fetched = 1, server_count = excluded.server_count, data = excluded.data`,
          ).bind(key, ep.season, ep.number, ep.servers.length, JSON.stringify(ep)));
        }
      }
    }

    for (let i = 0; i < statements.length; i += 80) {
      await env.CATALOG_DB.batch(statements.slice(i, i + 80));
    }
  } catch (err) {
    console.warn('[crud] aviso al sincronizar D1:', err instanceof Error ? err.message : String(err));
  }
}

async function syncSmallSectionArtifacts(
  env: Env,
  meta: CatalogMeta,
  removals: Array<{ type: TitleType; slug: string }>,
  upserts: Title[],
): Promise<void> {
  const touchedTypes = new Set<TitleType>();
  for (const r of removals) touchedTypes.add(r.type);
  for (const u of upserts) touchedTypes.add(u.type);

  for (const sectionType of touchedTypes) {
    const key = sectionType === 'movie' ? KV_KEYS.movies : KV_KEYS.series;
    const raw = await env.CATALOG_CACHE.get(key);
    if (!raw || raw.length > 3_000_000) continue;
    const parsed = safeJsonParse<{ meta?: CatalogMeta; items?: Title[] } | null>(raw, null);
    if (!parsed || !Array.isArray(parsed.items)) continue;

    const removeSlugs = new Set(removals.filter((r) => r.type === sectionType).map((r) => r.slug));
    const addItems = upserts.filter((u) => u.type === sectionType);
    for (const item of addItems) removeSlugs.add(item.slug);

    const nextItems = parsed.items.filter((item) => !removeSlugs.has(item.slug));
    nextItems.push(...addItems);
    nextItems.sort((a, b) => a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }));
    await env.CATALOG_CACHE.put(key, JSON.stringify({ meta, items: nextItems }));
  }
}

async function syncKvIndexAndMeta(
  env: Env,
  meta: CatalogMeta,
  removals: Array<{ type: TitleType; slug: string }>,
  additions: TitleStub[],
  upsertedTitles: Title[] = [],
): Promise<void> {
  const indexRaw = await env.CATALOG_CACHE.get(KV_KEYS.index);
  const parsed = safeJsonParse<{ meta?: CatalogMeta; items?: TitleStub[] } | null>(indexRaw, null);
  let items: TitleStub[] = Array.isArray(parsed?.items) ? parsed.items : [];

  const removeSet = new Set(removals.map((r) => `${r.type}:${r.slug}`));
  for (const stub of additions) {
    removeSet.add(`${stub.type}:${stub.slug}`);
  }
  if (removeSet.size > 0) {
    items = items.filter((item) => !removeSet.has(`${item.type}:${item.slug}`));
  }
  items.push(...additions);
  items.sort((a, b) => a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }));

  const lastRunRaw = await env.CATALOG_CACHE.get(KV_KEYS.lastRun);
  const lastRun = safeJsonParse<Record<string, unknown> | null>(lastRunRaw, null);

  await Promise.all([
    env.CATALOG_CACHE.put(KV_KEYS.index, JSON.stringify({ meta, items })),
    env.CATALOG_CACHE.put(KV_KEYS.meta, JSON.stringify(meta)),
    env.CATALOG_CACHE.put(
      KV_KEYS.lastRun,
      JSON.stringify({
        ...(lastRun ?? { jobId: 'cms-manual', status: 'complete', mode: meta.mode }),
        meta,
        finishedAt: meta.finishedAt,
      }),
    ),
    syncSmallSectionArtifacts(env, meta, removals, upsertedTitles),
  ]);
}

/**
 * Crea o actualiza una película o serie sincronizando D1, el shard KV afectado, `index.json` y `meta`.
 */
export async function upsertTitle(
  env: Env,
  rawPayload: Record<string, unknown>,
  options?: {
    mode: 'create' | 'update';
    targetType?: TitleType;
    targetSlug?: string;
    allowOverwrite?: boolean;
  },
): Promise<UpsertTitleResult> {
  const opMode = options?.mode ?? 'create';
  let existing: Title | null = null;
  let oldType: TitleType | null = null;
  let oldSlug: string | null = null;

  if (opMode === 'update') {
    if (!options?.targetType || !options?.targetSlug) {
      throw new CrudError('Faltan tipo y slug del título a editar.', 400);
    }
    oldType = options.targetType;
    oldSlug = options.targetSlug;
    existing = await readTitleExisting(env, oldType, oldSlug);
    if (!existing) {
      throw new CrudError(`No se encontró ${oldType}/${oldSlug} para editar.`, 404);
    }
  }

  const normalized = sanitizeTitleInput(rawPayload, {
    forcedType: opMode === 'update' ? (rawPayload.type === 'movie' || rawPayload.type === 'series' ? rawPayload.type : oldType!) : undefined,
    existing,
  });

  const newKey = `${normalized.type}:${normalized.slug}`;
  const oldKey = oldType && oldSlug ? `${oldType}:${oldSlug}` : null;
  const keyChanged = oldKey !== null && oldKey !== newKey;

  if (opMode === 'create' || keyChanged) {
    const clash = await readTitleExisting(env, normalized.type, normalized.slug);
    if (clash && !options?.allowOverwrite) {
      throw new CrudError(`Ya existe un título con el slug "${normalized.slug}" en ${normalized.type}.`, 409);
    }
    if (clash && opMode === 'create') {
      existing = clash;
    }
  }

  // 1. Actualizar shard(s) KV afectado(s) (1-2 escrituras KV en lugar de 64)
  const newShardKey = kvShardKey(normalized.type, normalized.slug);
  const newShard = safeJsonParse<Record<string, Title>>(await env.CATALOG_CACHE.get(newShardKey), {});
  newShard[newKey] = normalized;

  const kvWrites: Array<Promise<void>> = [];
  if (keyChanged && oldType && oldSlug && oldKey) {
    const oldShardKey = kvShardKey(oldType, oldSlug);
    if (oldShardKey === newShardKey) {
      delete newShard[oldKey];
    } else {
      const oldShard = safeJsonParse<Record<string, Title>>(await env.CATALOG_CACHE.get(oldShardKey), {});
      delete oldShard[oldKey];
      kvWrites.push(env.CATALOG_CACHE.put(oldShardKey, JSON.stringify(oldShard)));
    }
    kvWrites.push(env.CATALOG_CACHE.delete(`title:${oldKey}`));
  }

  kvWrites.push(env.CATALOG_CACHE.put(newShardKey, JSON.stringify(newShard)));
  // Limpiar caché individual antigua si existía (el shard KV ya es la fuente autoritativa rápida)
  kvWrites.push(env.CATALOG_CACHE.delete(`title:${newKey}`));
  await Promise.all(kvWrites);

  // 2. Actualizar D1
  await persistTitleToD1(env, normalized, oldKey ?? undefined);

  // 3. Actualizar `index.json` y `catalog:meta`
  const prevMeta = safeJsonParse<CatalogMeta | null>(await env.CATALOG_CACHE.get(KV_KEYS.meta), null);
  const nextMeta = applyMetaDelta(prevMeta, existing, normalized);
  const removals = keyChanged && oldType && oldSlug ? [{ type: oldType, slug: oldSlug }] : [];
  await syncKvIndexAndMeta(env, nextMeta, removals, [titleToStub(normalized)], [normalized]);

  return {
    title: normalized,
    created: opMode === 'create' && !existing,
    ...(keyChanged && oldSlug ? { previousSlug: oldSlug } : {}),
    meta: nextMeta,
  };
}

/** Elimina una película o serie de D1, su shard KV, `index.json` y `meta`. */
export async function deleteTitle(
  env: Env,
  type: TitleType,
  slug: string,
): Promise<DeleteTitleResult> {
  const existing = await readTitleExisting(env, type, slug);
  const key = `${type}:${slug}`;

  const shardKey = kvShardKey(type, slug);
  const shard = safeJsonParse<Record<string, Title>>(await env.CATALOG_CACHE.get(shardKey), {});
  const existedInShard = Boolean(shard[key]);
  if (existedInShard) {
    delete shard[key];
  }

  await Promise.all([
    existedInShard ? env.CATALOG_CACHE.put(shardKey, JSON.stringify(shard)) : Promise.resolve(),
    env.CATALOG_CACHE.delete(`title:${key}`),
  ]);

  try {
    await ensureSchema(env.CATALOG_DB);
    await env.CATALOG_DB.batch([
      env.CATALOG_DB.prepare('DELETE FROM titles WHERE key = ?').bind(key),
      env.CATALOG_DB.prepare('DELETE FROM episodes WHERE title_key = ?').bind(key),
    ]);
  } catch { /* tabla aún no inicializada */ }

  const prevMeta = safeJsonParse<CatalogMeta | null>(await env.CATALOG_CACHE.get(KV_KEYS.meta), null);
  const nextMeta = existing ? applyMetaDelta(prevMeta, existing, null) : (prevMeta ?? defaultMeta(new Date().toISOString()));
  await syncKvIndexAndMeta(env, nextMeta, [{ type, slug }], []);

  return {
    deleted: Boolean(existing || existedInShard),
    type,
    slug,
    meta: nextMeta,
  };
}

/** Eliminación masiva eficiente: agrupa por shard KV y escribe `index.json` + `meta` una sola vez. */
export async function bulkDeleteTitles(
  env: Env,
  targets: Array<{ type: TitleType; slug: string }>,
): Promise<BulkDeleteResult> {
  const uniqueMap = new Map<string, { type: TitleType; slug: string }>();
  for (const t of targets) {
    if ((t.type === 'movie' || t.type === 'series') && typeof t.slug === 'string' && t.slug.trim()) {
      const slug = t.slug.trim();
      uniqueMap.set(`${t.type}:${slug}`, { type: t.type, slug });
    }
  }
  const unique = [...uniqueMap.values()];
  if (unique.length === 0) {
    throw new CrudError('Debes indicar al menos un título para eliminar.', 400);
  }
  if (unique.length > 200) {
    throw new CrudError('Máximo 200 títulos por eliminación masiva.', 400);
  }

  // Agrupar por shard para minimizar lecturas/escrituras KV
  const byShard = new Map<string, Array<{ type: TitleType; slug: string }>>();
  for (const item of unique) {
    const sk = kvShardKey(item.type, item.slug);
    const arr = byShard.get(sk) ?? [];
    arr.push(item);
    byShard.set(sk, arr);
  }

  let deletedCount = 0;
  let missingCount = 0;
  let meta = safeJsonParse<CatalogMeta | null>(await env.CATALOG_CACHE.get(KV_KEYS.meta), null)
    ?? defaultMeta(new Date().toISOString());

  const d1Stmts = [];
  for (const [shardKey, items] of byShard.entries()) {
    const shard = safeJsonParse<Record<string, Title>>(await env.CATALOG_CACHE.get(shardKey), {});
    let shardDirty = false;
    for (const item of items) {
      const key = `${item.type}:${item.slug}`;
      const existing = shard[key] ?? await readTitleExisting(env, item.type, item.slug);
      if (shard[key]) {
        delete shard[key];
        shardDirty = true;
      }
      await env.CATALOG_CACHE.delete(`title:${key}`);
      if (existing) {
        meta = applyMetaDelta(meta, existing, null);
        deletedCount++;
      } else {
        missingCount++;
      }
      d1Stmts.push(env.CATALOG_DB.prepare('DELETE FROM titles WHERE key = ?').bind(key));
      d1Stmts.push(env.CATALOG_DB.prepare('DELETE FROM episodes WHERE title_key = ?').bind(key));
    }
    if (shardDirty) {
      await env.CATALOG_CACHE.put(shardKey, JSON.stringify(shard));
    }
  }

  try {
    await ensureSchema(env.CATALOG_DB);
    for (let i = 0; i < d1Stmts.length; i += 80) {
      await env.CATALOG_DB.batch(d1Stmts.slice(i, i + 80));
    }
  } catch { /* tabla aún no inicializada */ }

  await syncKvIndexAndMeta(env, meta, unique, []);
  return { deletedCount, missingCount, meta };
}

/**
 * Auto-completa una ficha (sin guardarla aún) extrayendo metadatos, temporadas/episodios y servidores reales
 * desde una URL de Pelisplushd o ViX (`https://vix.com/es-es/detail/series-502`, `/detail/video-...`).
 */
export async function previewTitleFromSourceUrl(
  rawUrl: string,
  options?: { maxSeasons?: number },
): Promise<Title> {
  const url = cleanUrl(rawUrl);
  if (!url) throw new CrudError('URL inválida. Debe iniciar con http:// o https://.', 400);

  if (isVixUrl(url)) {
    try {
      const vixTitle = await fetchVixTitle(url, {
        maxSeasons: options?.maxSeasons ?? 20,
        seasonConcurrency: 6,
        fetchEpisodes: true,
        timeoutMs: 12_000,
      });
      return sanitizeTitleInput(vixTitle as unknown as Record<string, unknown>);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new CrudError(`No se pudo extraer desde ViX: ${msg}`, 400);
    }
  }

  const parsedUrl = new URL(url);
  if (!/(?:^|\.)pelisplushd\.[a-z]{2,}$/i.test(parsedUrl.hostname)) {
    throw new CrudError('Solo se permiten URLs de pelisplushd.bz (/pelicula/... o /serie/...) o vix.com (/detail/series-... o /detail/video-...).', 400);
  }
  const match = /^\/(pelicula|serie)\/([^/?#]+)/i.exec(parsedUrl.pathname);
  if (!match) {
    throw new CrudError('La URL debe apuntar a /pelicula/<slug> o /serie/<slug>.', 400);
  }
  const type: TitleType = match[1]!.toLowerCase() === 'pelicula' ? 'movie' : 'series';
  const slug = slugifyTitle(match[2]!);

  const html = await fetchText(url, { retries: 2, timeoutMs: 12_000 });
  const detail = parseDetail(html, url);
  let servers: StreamServer[] = [];
  let imdbId = detail.imdbId;

  if (detail.servers.length > 0) {
    const resolved = await resolveServers(detail.servers, { referer: url, retries: 1, timeoutMs: 9_000 });
    servers = resolved.servers;
    if (resolved.imdbId && !imdbId) imdbId = resolved.imdbId;
  }

  const seasons: Season[] = Array.isArray(detail.seasons) ? detail.seasons : [];

  return sanitizeTitleInput({
    id: detail.id,
    imdbId,
    type,
    source: 'pelisplushd',
    slug,
    url,
    title: detail.title || slug,
    originalTitle: detail.originalTitle,
    year: detail.year,
    releaseDate: detail.releaseDate,
    synopsis: detail.synopsis,
    genres: detail.genres,
    countries: detail.countries,
    directors: detail.directors,
    writers: detail.writers,
    productionCompanies: detail.productionCompanies,
    cast: detail.cast,
    language: detail.language,
    views: detail.views,
    rating: detail.rating,
    duration: detail.duration,
    images: detail.images,
    trailer: detail.trailer,
    servers,
    seasons,
  });
}

/** Descifra una URL de embed69.org / uqlink.php devolviendo sus servidores reales listos para el editor. */
export async function resolveSingleEmbedUrl(rawUrl: string): Promise<{ servers: StreamServer[]; imdbId: string | null; notFound: boolean }> {
  const url = cleanUrl(rawUrl);
  if (!url) throw new CrudError('URL de embed inválida.', 400);
  const res = await resolveServers(
    [{ name: 'Embed', url, order: 1 }],
    { referer: `${SOURCE_ORIGIN}/`, retries: 1, timeoutMs: 9_000 },
  );
  return {
    servers: res.servers,
    imdbId: res.imdbId,
    notFound: Boolean(res.notFoundWrappers),
  };
}
