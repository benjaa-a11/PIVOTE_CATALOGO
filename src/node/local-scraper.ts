/**
 * Motor local de extracción de alto rendimiento para Node.js (0 consumo de Cloudflare Workers).
 * - Sin límite de subrequests, sin límite de CPU 10 ms y sin límite de RAM 128 MB.
 * - Concurrencia adaptativa (1..40) que reduce velocidad ante 429/503 del origen y acelera al estabilizarse.
 * - Soporta modos `fast`, `lite` (servidores reales de películas) y `full` (películas + episodios + servidores reales).
 * - Checkpoint NDJSON incremental: si se interrumpe, reanuda exactamente donde quedó sin perder trabajo.
 * - Modo `--incremental`: reutiliza títulos ya extraídos de `out/catalog.json` y solo descarga los nuevos.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { LIST_ENDPOINTS, SOURCE_ORIGIN, VIX_ORIGIN } from '../core/config.ts';
import { fetchJson, fetchText, HttpError } from '../core/http.ts';
import { makeTitle, serializeArtifacts, sortTitles } from '../core/normalize.ts';
import { parseDetail, parseEpisodePayload, parseListPage, type ListingItem } from '../core/parse.ts';
import { isEmbedAggregatorUrl, resolveServers, stripAggregatorServers } from '../core/servers.ts';
import { discoverVixCatalog, fetchVixTitle, isVixUrl, type VixDiscoveredItem } from '../core/vix.ts';
import {
  SCHEMA_VERSION,
  type Catalog,
  type CatalogManifest,
  type CatalogMeta,
  type Episode,
  type ManifestFile,
  type ScrapeMode,
  type StreamServer,
  type Title,
  type TitleType,
} from '../core/types.ts';

export type ScrapeSourceTarget = 'pelisplushd' | 'vix' | 'all';

export interface LocalScrapeOptions {
  mode?: ScrapeMode;
  /** Fuente(s) a extraer: pelisplushd (default), vix o all (ambas combinadas). */
  source?: ScrapeSourceTarget;
  /** Conservar en out/ los títulos previos de otras fuentes (ej. al correr --source=vix --merge). */
  merge?: boolean;
  pages?: number;
  concurrency?: number;
  incremental?: boolean;
  /** Reintentar también títulos/episodios que quedaron sin servidores (404 previo) en modo incremental. */
  retryEmpty?: boolean;
  resume?: boolean;
  outDir: string;
  cacheDir?: string;
  onProgress?: (event: LocalScrapeProgress) => void;
}

export interface LocalScrapeProgress {
  phase: 'discover' | 'enrichTitles' | 'enrichEpisodes' | 'assemble' | 'done';
  done: number;
  total: number;
  errors: number;
  notFoundWrappers?: number;
  skipped: number;
  ratePerSec: number;
  activeConcurrency: number;
  message?: string;
}

export interface LocalScrapeResult {
  catalog: Catalog;
  manifest: CatalogManifest;
  outDir: string;
  files: string[];
  stats: {
    discoveredMovies: number;
    discoveredSeries: number;
    skippedTitles: number;
    fetchedTitles: number;
    fetchedEpisodes: number;
    notFoundWrappers: number;
    errors: number;
    durationMs: number;
  };
}

function titleKey(type: TitleType, slug: string): string {
  return `${type}:${slug}`;
}

function isTransientHttpError(err: unknown): boolean {
  if (err instanceof HttpError) {
    return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  }
  return true;
}

function hasResolvedRealServers(servers: StreamServer[] | undefined): boolean {
  return Array.isArray(servers)
    && servers.length > 0
    && servers.every((s) => Boolean(s?.url) && !isEmbedAggregatorUrl(s.url));
}

function canReuseTitle(
  existing: Title,
  mode: ScrapeMode,
  prevMode: ScrapeMode | null,
  retryEmpty: boolean,
): boolean {
  if (mode === 'fast') return true;
  if (existing.type === 'movie') {
    if (hasResolvedRealServers(existing.servers)) return true;
    // Si el catálogo previo ya se extrajo en lite/full y no se pidió --retry-empty, no reintentar 404s muertos.
    if (!retryEmpty && (prevMode === 'lite' || prevMode === 'full')) return true;
    return false;
  }
  if (mode === 'lite') return true;
  const eps = existing.seasons.flatMap((s) => s.episodes);
  if (eps.length === 0) return true;
  if (!retryEmpty && prevMode === 'full') return true;
  return eps.some((e) => hasResolvedRealServers(e.servers));
}

/**
 * Ejecuta tareas con concurrencia adaptativa y reintento ante errores transitorios:
 * ante 429/503 del origen reduce temporalmente la concurrencia activa, aplica pausa
 * y reintenta la tarea 1 vez antes de fallar; tras una racha limpia vuelve a escalar.
 */
export async function mapAdaptive<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  task: (item: T, index: number) => Promise<R>,
  options?: {
    onItemDone?: (done: number, total: number, activeConcurrency: number) => void;
    onThrottle?: (activeConcurrency: number, err: unknown) => void;
    onError?: (err: unknown, index: number) => R;
  },
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(maxConcurrency, items.length));
  const results = new Array<R>(items.length);
  const queue: Array<{ idx: number; attempts: number }> = items.map((_, idx) => ({ idx, attempts: 0 }));
  let completed = 0;
  let targetConcurrency = cap;
  let inFlight = 0;
  let cleanStreak = 0;
  let cooldownUntil = 0;

  return await new Promise<R[]>((resolve, reject) => {
    let settled = false;

    const schedule = () => {
      if (settled) return;
      if (completed >= items.length) {
        settled = true;
        resolve(results);
        return;
      }

      const now = Date.now();
      if (cooldownUntil > now) {
        setTimeout(schedule, Math.min(300, cooldownUntil - now));
        return;
      }

      while (inFlight < targetConcurrency && queue.length > 0) {
        const job = queue.shift()!;
        inFlight++;
        Promise.resolve()
          .then(() => task(items[job.idx]!, job.idx))
          .then((res) => {
            results[job.idx] = res;
            completed++;
            cleanStreak++;
            if (targetConcurrency < cap && cleanStreak >= Math.max(8, targetConcurrency * 2)) {
              targetConcurrency = Math.min(cap, targetConcurrency + 1);
              cleanStreak = 0;
            }
            options?.onItemDone?.(completed, items.length, targetConcurrency);
          })
          .catch((err) => {
            if (isTransientHttpError(err)) {
              cleanStreak = 0;
              if (targetConcurrency > 2) {
                targetConcurrency = Math.max(2, Math.floor(targetConcurrency / 2));
              }
              cooldownUntil = Date.now() + 700;
              options?.onThrottle?.(targetConcurrency, err);
              if (job.attempts < 1) {
                queue.push({ idx: job.idx, attempts: job.attempts + 1 });
                return;
              }
            }
            if (options?.onError) {
              results[job.idx] = options.onError(err, job.idx);
              completed++;
              options?.onItemDone?.(completed, items.length, targetConcurrency);
              return;
            }
            if (!settled) {
              settled = true;
              reject(err);
            }
          })
          .finally(() => {
            inFlight--;
            schedule();
          });
      }
    };

    schedule();
  });
}

async function loadExistingTitles(catalogPath: string): Promise<{ titles: Map<string, Title>; mode: ScrapeMode | null }> {
  const map = new Map<string, Title>();
  let mode: ScrapeMode | null = null;
  try {
    const raw = await fs.readFile(catalogPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<Catalog>;
    const rawMode = parsed.meta?.mode;
    if (rawMode === 'fast' || rawMode === 'lite' || rawMode === 'full') {
      mode = rawMode;
    }
    for (const list of [parsed.movies ?? [], parsed.series ?? []]) {
      for (const item of list) {
        if (item && item.type && item.slug) {
          map.set(titleKey(item.type, item.slug), item);
        }
      }
    }
  } catch {
    // Sin catálogo previo
  }
  return { titles: map, mode };
}

async function loadCheckpointTitles(checkpointPath: string): Promise<Map<string, Title>> {
  const map = new Map<string, Title>();
  try {
    const raw = await fs.readFile(checkpointPath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Title;
        if (parsed && parsed.type && parsed.slug) {
          map.set(titleKey(parsed.type, parsed.slug), parsed);
        }
      } catch { /* línea incompleta por corte abrupto */ }
    }
  } catch {
    // Sin checkpoint previo
  }
  return map;
}

export async function runLocalScrape(options: LocalScrapeOptions): Promise<LocalScrapeResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const mode: ScrapeMode = options.mode === 'lite' || options.mode === 'full' ? options.mode : 'fast';
  const source: ScrapeSourceTarget = options.source === 'vix' || options.source === 'all' ? options.source : 'pelisplushd';
  const includePelis = source === 'pelisplushd' || source === 'all';
  const includeVix = source === 'vix' || source === 'all';
  const mergeExisting = Boolean(options.merge);
  const maxConcurrency = Math.max(1, Math.min(40, Math.floor(options.concurrency ?? 20)));
  const pageLimit = options.pages && options.pages > 0 ? Math.floor(options.pages) : 0;
  const incremental = Boolean(options.incremental);
  const retryEmpty = Boolean(options.retryEmpty);
  const resume = Boolean(options.resume);
  const outDir = path.resolve(options.outDir);
  const cacheDir = path.resolve(options.cacheDir ?? path.join(outDir, '.checkpoint'));
  const checkpointPath = path.join(cacheDir, `titles-${source}-${mode}.ndjson`);

  await fs.mkdir(outDir, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });

  // Precargar títulos existentes (incremental, merge multi-fuente y/o checkpoint de reanudación)
  const reusedMap = new Map<string, Title>();
  const reusedByUrl = new Map<string, Title>();
  const preservedOtherSource = new Map<string, Title>();
  const alreadyFullSeriesKeys = new Set<string>();
  let prevCatalogMode: ScrapeMode | null = null;
  if (incremental || mergeExisting) {
    const prev = await loadExistingTitles(path.join(outDir, 'catalog.json'));
    prevCatalogMode = prev.mode;
    for (const [k, v] of prev.titles) {
      const itemSource = v.source ?? (isVixUrl(v.url) ? 'vix' : 'pelisplushd');
      const isTargeted = (itemSource === 'vix' && includeVix) || (itemSource !== 'vix' && includePelis);
      if (mergeExisting && !isTargeted) {
        preservedOtherSource.set(k, v);
      }
      if (incremental && canReuseTitle(v, mode, prevCatalogMode, retryEmpty)) {
        reusedMap.set(k, v);
        if (v.url) reusedByUrl.set(v.url, v);
        if (v.type === 'series' && prevCatalogMode === 'full' && !retryEmpty) {
          alreadyFullSeriesKeys.add(k);
        }
      }
    }
  }
  if (resume) {
    const ckpt = await loadCheckpointTitles(checkpointPath);
    for (const [k, v] of ckpt) {
      if (canReuseTitle(v, mode, mode, retryEmpty)) {
        reusedMap.set(k, v);
        if (v.url) reusedByUrl.set(v.url, v);
        if (v.type === 'series' && mode === 'full' && !retryEmpty) {
          alreadyFullSeriesKeys.add(k);
        }
      }
    }
  } else {
    await fs.rm(checkpointPath, { force: true }).catch(() => {});
  }

  let errors = 0;
  let notFoundWrappers = 0;

  // FASE 1: Descubrir listados de Pelisplushd y/o ViX
  const discoverStart = Date.now();
  const discovered = new Map<string, ListingItem>();
  let vixDiscoveredItems: VixDiscoveredItem[] = [];

  if (includePelis) {
    const [movieP1Res, seriesP1Res] = await Promise.allSettled([
      fetchText(LIST_ENDPOINTS.movie, { retries: 3, timeoutMs: 12_000, retryBaseMs: 300 }),
      fetchText(LIST_ENDPOINTS.series, { retries: 3, timeoutMs: 12_000, retryBaseMs: 300 }),
    ]);

    if (movieP1Res.status === 'rejected' && seriesP1Res.status === 'rejected') {
      if (!includeVix) {
        throw new Error(`No se pudo conectar con ${SOURCE_ORIGIN}: ${String(movieP1Res.reason)}`);
      }
      errors += 2;
    } else {
      const movieP1 = movieP1Res.status === 'fulfilled'
        ? parseListPage(movieP1Res.value, LIST_ENDPOINTS.movie)
        : (errors++, { items: [] as ListingItem[], maxPage: 0 });
      const seriesP1 = seriesP1Res.status === 'fulfilled'
        ? parseListPage(seriesP1Res.value, LIST_ENDPOINTS.series)
        : (errors++, { items: [] as ListingItem[], maxPage: 0 });

      const maxMoviePages = pageLimit ? Math.min(movieP1.maxPage, pageLimit) : movieP1.maxPage;
      const maxSeriesPages = pageLimit ? Math.min(seriesP1.maxPage, pageLimit) : seriesP1.maxPage;

      for (const item of [...movieP1.items, ...seriesP1.items]) {
        const k = titleKey(item.type, item.slug);
        if (!discovered.has(k)) discovered.set(k, item);
      }

      const pageTasks: Array<{ type: TitleType; page: number }> = [];
      for (let p = 2; p <= maxMoviePages; p++) pageTasks.push({ type: 'movie', page: p });
      for (let p = 2; p <= maxSeriesPages; p++) pageTasks.push({ type: 'series', page: p });

      const totalPages = (maxMoviePages >= 1 ? 1 : 0) + (maxSeriesPages >= 1 ? 1 : 0) + pageTasks.length;
      const pagesDone = (maxMoviePages >= 1 ? 1 : 0) + (maxSeriesPages >= 1 ? 1 : 0);

      options.onProgress?.({
        phase: 'discover',
        done: pagesDone,
        total: totalPages,
        errors,
        skipped: 0,
        ratePerSec: pagesDone / Math.max(0.2, (Date.now() - discoverStart) / 1000),
        activeConcurrency: maxConcurrency,
        message: `Pelisplushd -> Películas: ${maxMoviePages} págs · Series: ${maxSeriesPages} págs`,
      });

      if (pageTasks.length > 0) {
        const pageResults = await mapAdaptive(
          pageTasks,
          maxConcurrency,
          async (task) => {
            const url = `${LIST_ENDPOINTS[task.type]}?page=${task.page}`;
            try {
              const html = await fetchText(url, {
                retries: 2,
                timeoutMs: 10_000,
                retryBaseMs: 250,
                maxRetryWaitMs: 2_500,
              });
              return parseListPage(html, url).items;
            } catch {
              errors++;
              return [] as ListingItem[];
            }
          },
          {
            onItemDone: (done, _total, active) => {
              const curDone = pagesDone + done;
              if (curDone === totalPages || curDone % 10 === 0) {
                options.onProgress?.({
                  phase: 'discover',
                  done: curDone,
                  total: totalPages,
                  errors,
                  skipped: 0,
                  ratePerSec: curDone / Math.max(0.2, (Date.now() - discoverStart) / 1000),
                  activeConcurrency: active,
                });
              }
            },
          },
        );
        for (const items of pageResults) {
          for (const item of items) {
            const k = titleKey(item.type, item.slug);
            if (!discovered.has(k)) discovered.set(k, item);
          }
        }
      }
    }
  }

  if (includeVix) {
    const vixDiscoverStart = Date.now();
    options.onProgress?.({
      phase: 'discover',
      done: 0,
      total: 1,
      errors,
      skipped: 0,
      ratePerSec: 0,
      activeConcurrency: 1,
      message: 'Descubriendo catálogo de ViX (On Demand, Películas, Series, Novelas y Géneros)…',
    });
    vixDiscoveredItems = await discoverVixCatalog({
      maxCarousels: pageLimit > 0 ? Math.max(2, pageLimit * 3) : 0,
      maxCarouselPages: pageLimit > 0 ? Math.min(pageLimit, 3) : 12,
      includeGenres: pageLimit === 0,
      onProgress: (info) => {
        options.onProgress?.({
          phase: 'discover',
          done: info.done,
          total: Math.max(info.done, info.total),
          errors,
          skipped: 0,
          ratePerSec: info.done / Math.max(0.2, (Date.now() - vixDiscoverStart) / 1000),
          activeConcurrency: 1,
          message: `ViX ${info.label ?? ''} -> ${info.discovered} títulos descubiertos`,
        });
      },
    });
  }

  const allListings = [...discovered.values()];
  const discoveredMovies = allListings.filter((i) => i.type === 'movie').length
    + vixDiscoveredItems.filter((i) => i.type === 'movie').length;
  const discoveredSeries = allListings.filter((i) => i.type === 'series').length
    + vixDiscoveredItems.filter((i) => i.type === 'series').length;

  // Separar títulos reutilizables (incremental/resume) vs pendientes de descargar
  const finalTitles = new Map<string, Title>(preservedOtherSource);
  const pendingListings: ListingItem[] = [];
  for (const item of allListings) {
    const k = titleKey(item.type, item.slug);
    const existing = reusedMap.get(k);
    if (existing) {
      finalTitles.set(k, existing);
    } else {
      pendingListings.push(item);
    }
  }

  const pendingVixItems: VixDiscoveredItem[] = [];
  for (const item of vixDiscoveredItems) {
    const existing = reusedByUrl.get(item.url);
    if (existing) {
      finalTitles.set(titleKey(existing.type, existing.slug), existing);
    } else {
      pendingVixItems.push(item);
    }
  }

  const totalDiscoveredCount = allListings.length + vixDiscoveredItems.length;
  const skippedTitles = totalDiscoveredCount - (pendingListings.length + pendingVixItems.length);

  // FASE 2: Extraer fichas (+ servidores reales de películas en lite/full)
  const enrichStart = Date.now();
  const wrapperCache = new Map<string, StreamServer[]>();
  const pendingWriteBuffer: string[] = [];
  let fetchedTitles = 0;

  async function flushCheckpoint(): Promise<void> {
    if (pendingWriteBuffer.length === 0) return;
    const chunk = pendingWriteBuffer.splice(0, pendingWriteBuffer.length).join('');
    await fs.appendFile(checkpointPath, chunk, 'utf8');
  }

  options.onProgress?.({
    phase: 'enrichTitles',
    done: skippedTitles,
    total: totalDiscoveredCount,
    errors,
    skipped: skippedTitles,
    ratePerSec: 0,
    activeConcurrency: maxConcurrency,
    message: skippedTitles > 0 ? `${skippedTitles} títulos reutilizados` : undefined,
  });

  if (pendingListings.length > 0) {
    await mapAdaptive(
      pendingListings,
      maxConcurrency,
      async (listing) => {
        const html = await fetchText(listing.url, {
          retries: 2,
          timeoutMs: 10_000,
          retryBaseMs: 250,
          maxRetryWaitMs: 2_500,
        });
        const detail = parseDetail(html, listing.url);
        if (detail.servers.length > 0) {
          if (mode === 'fast') {
            const stripped = stripAggregatorServers(detail.servers);
            detail.servers = stripped.servers;
            if (stripped.imdbId && !detail.imdbId) detail.imdbId = stripped.imdbId;
          } else {
            const resolved = await resolveServers(detail.servers, {
              referer: listing.url,
              retries: 2,
              timeoutMs: 9_000,
              wrapperCache,
              throwOnTransient: true,
            });
            detail.servers = resolved.servers;
            if (resolved.notFoundWrappers) notFoundWrappers += resolved.notFoundWrappers;
            if (resolved.imdbId && !detail.imdbId) detail.imdbId = resolved.imdbId;
          }
        }
        const title = makeTitle({ listing, detail }, new Date().toISOString());
        const k = titleKey(title.type, title.slug);
        finalTitles.set(k, title);
        fetchedTitles++;
        if (mode !== 'full' || title.type === 'movie') {
          pendingWriteBuffer.push(`${JSON.stringify(title)}\n`);
          if (pendingWriteBuffer.length >= 50) {
            await flushCheckpoint();
          }
        }
        return true;
      },
      {
        onError: () => {
          errors++;
          return false;
        },
        onItemDone: (done, _total, active) => {
          const overallDone = skippedTitles + done;
          if (done === pendingListings.length || done % 20 === 0) {
            options.onProgress?.({
              phase: 'enrichTitles',
              done: overallDone,
              total: totalDiscoveredCount,
              errors,
              notFoundWrappers,
              skipped: skippedTitles,
              ratePerSec: done / Math.max(0.2, (Date.now() - enrichStart) / 1000),
              activeConcurrency: active,
            });
          }
        },
      },
    );
    await flushCheckpoint();
  }

  // FASE 2B: Extraer fichas completas de ViX (incluye temporadas y episodios vía SeasonDataQuery)
  if (pendingVixItems.length > 0) {
    const vixConcurrency = Math.min(maxConcurrency, 10);
    const vixBaseDone = skippedTitles + pendingListings.length;
    const vixStart = Date.now();
    await mapAdaptive(
      pendingVixItems,
      vixConcurrency,
      async (vixItem) => {
        const title = await fetchVixTitle(vixItem.url, {
          fetchEpisodes: mode !== 'fast',
          seasonConcurrency: 4,
          timeoutMs: 12_000,
        });
        const k = titleKey(title.type, title.slug);
        finalTitles.set(k, title);
        fetchedTitles++;
        pendingWriteBuffer.push(`${JSON.stringify(title)}\n`);
        if (pendingWriteBuffer.length >= 30) {
          await flushCheckpoint();
        }
        return true;
      },
      {
        onError: () => {
          errors++;
          return false;
        },
        onItemDone: (done, _total, active) => {
          const overallDone = vixBaseDone + done;
          if (done === pendingVixItems.length || done % 10 === 0) {
            options.onProgress?.({
              phase: 'enrichTitles',
              done: overallDone,
              total: totalDiscoveredCount,
              errors,
              notFoundWrappers,
              skipped: skippedTitles,
              ratePerSec: done / Math.max(0.2, (Date.now() - vixStart) / 1000),
              activeConcurrency: active,
            });
          }
        },
      },
    );
    await flushCheckpoint();
  }

  // FASE 3 (solo modo full): Extraer y descifrar servidores reales de todos los episodios de Pelisplushd
  let fetchedEpisodes = 0;
  if (mode === 'full') {
    const epTasks: Array<{ seriesTitle: Title; seasonIndex: number; episodeIndex: number; ep: Episode }> = [];
    for (const [k, title] of finalTitles.entries()) {
      if (title.type !== 'series') continue;
      if (title.source === 'vix' || isVixUrl(title.url)) continue; // ViX ya trajo todos sus episodios y servidores en Fase 2B
      // En modo incremental desde un catálogo `full` previo, no re-consultar episodios ya revisados (404s muertos).
      if (alreadyFullSeriesKeys.has(k)) continue;
      title.seasons.forEach((season, sIdx) => {
        season.episodes.forEach((ep, eIdx) => {
          if (!hasResolvedRealServers(ep.servers)) {
            epTasks.push({ seriesTitle: title, seasonIndex: sIdx, episodeIndex: eIdx, ep });
          }
        });
      });
    }

    if (epTasks.length > 0) {
      const epStart = Date.now();
      const touchedSeries = new Set<Title>();
      options.onProgress?.({
        phase: 'enrichEpisodes',
        done: 0,
        total: epTasks.length,
        errors,
        notFoundWrappers,
        skipped: 0,
        ratePerSec: 0,
        activeConcurrency: maxConcurrency,
      });

      await mapAdaptive(
        epTasks,
        maxConcurrency,
        async ({ seriesTitle, seasonIndex, episodeIndex, ep }) => {
          const baseUrl = seriesTitle.url.replace(/\/$/, '');
          const endpoint = `${baseUrl}/episodio/${ep.season}/${ep.number}`;
          const payload = await fetchJson<unknown>(endpoint, {
            retries: 2,
            timeoutMs: 9_000,
            retryBaseMs: 250,
            maxRetryWaitMs: 2_500,
          });
          const extra = parseEpisodePayload(payload, seriesTitle.url);
          if (!extra) return false;
          const resolved = extra.servers.length > 0
            ? await resolveServers(extra.servers, {
              referer: seriesTitle.url,
              retries: 2,
              timeoutMs: 9_000,
              wrapperCache,
              throwOnTransient: true,
            })
            : { servers: [], imdbId: extra.imdbId ?? null };
          if (resolved.notFoundWrappers) notFoundWrappers += resolved.notFoundWrappers;
          const merged: Episode = {
            ...ep,
            title: extra.title || ep.title,
            description: extra.description ?? ep.description,
            image: extra.image ?? ep.image,
            duration: extra.duration ?? ep.duration,
            premiere: extra.premiere || ep.premiere,
            imdbId: resolved.imdbId ?? extra.imdbId ?? ep.imdbId ?? null,
            servers: resolved.servers,
            url: extra.url || ep.url,
            hash: extra.hash || ep.hash,
          };
          seriesTitle.seasons[seasonIndex]!.episodes[episodeIndex] = merged;
          if (!seriesTitle.imdbId && merged.imdbId) {
            seriesTitle.imdbId = merged.imdbId;
          }
          touchedSeries.add(seriesTitle);
          fetchedEpisodes++;
          return true;
        },
        {
          onError: () => {
            errors++;
            return false;
          },
          onItemDone: (done, total, active) => {
            if (done === total || done % 25 === 0) {
              options.onProgress?.({
                phase: 'enrichEpisodes',
                done,
                total,
                errors,
                notFoundWrappers,
                skipped: 0,
                ratePerSec: done / Math.max(0.2, (Date.now() - epStart) / 1000),
                activeConcurrency: active,
              });
            }
          },
        },
      );

      for (const s of touchedSeries) {
        pendingWriteBuffer.push(`${JSON.stringify(s)}\n`);
      }
      await flushCheckpoint();
    }
  }

  // FASE 4: Ensamblar catálogo final y escribir artefactos en out/
  options.onProgress?.({
    phase: 'assemble',
    done: 0,
    total: 1,
    errors,
    skipped: skippedTitles,
    ratePerSec: 0,
    activeConcurrency: 1,
  });

  const titles = [...finalTitles.values()];
  sortTitles(titles);

  const movies = titles.filter((t) => t.type === 'movie');
  const series = titles.filter((t) => t.type === 'series');
  const all = [...movies, ...series];
  const finishedAt = new Date().toISOString();
  const durationMs = Math.max(0, Date.now() - startedMs);

  const hasVix = all.some((t) => t.source === 'vix' || isVixUrl(t.url));
  const hasPelis = all.some((t) => t.source !== 'vix' && !isVixUrl(t.url));
  const metaSource = hasVix && hasPelis
    ? `${SOURCE_ORIGIN} + ${VIX_ORIGIN}`
    : (hasVix ? VIX_ORIGIN : SOURCE_ORIGIN);

  const meta: CatalogMeta = {
    schema: `pivote-catalog/${SCHEMA_VERSION}`,
    source: metaSource,
    generatedAt: startedAt,
    finishedAt,
    durationMs,
    mode,
    counts: {
      movies: movies.length,
      series: series.length,
      total: all.length,
      seasons: all.reduce((sum, t) => sum + t.seasons.length, 0),
      episodes: all.reduce((sum, t) => sum + t.seasons.reduce((a, s) => a + s.episodes.length, 0), 0),
      servers: all.reduce(
        (sum, t) => sum + t.servers.length + t.seasons.reduce((a, s) => a + s.episodes.reduce((b, e) => b + e.servers.length, 0), 0),
        0,
      ),
    },
    coverage: {
      withSynopsis: all.filter((t) => Boolean(t.synopsis)).length,
      withRating: all.filter((t) => t.rating && t.rating.value != null).length,
      withPoster: all.filter((t) => Boolean(t.images && t.images.poster)).length,
      withId: all.filter((t) => Number.isFinite(t.id)).length,
      withEpisodes: series.filter((t) => t.episodesCount > 0).length,
    },
    errors,
  };

  const catalog: Catalog = { meta, movies, series };
  const artifacts = serializeArtifacts(catalog);
  const manifestFiles: ManifestFile[] = [];
  const writtenFiles: string[] = [];

  for (const [key, content] of Object.entries(artifacts)) {
    const fileName = key.split('/').pop()!;
    const outPath = path.join(outDir, fileName);
    const bytes = Buffer.byteLength(content, 'utf8');
    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
    await fs.writeFile(outPath, content, 'utf8');
    manifestFiles.push({ key, bytes, sha256 });
    writtenFiles.push(outPath);
  }

  const manifest: CatalogManifest = {
    schema: meta.schema,
    generatedAt: finishedAt,
    source: meta.source,
    files: manifestFiles,
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  const metaPath = path.join(outDir, 'meta.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  writtenFiles.push(manifestPath, metaPath);

  // Limpiar checkpoint tras completar exitosamente
  await fs.rm(checkpointPath, { force: true }).catch(() => {});

  options.onProgress?.({
    phase: 'done',
    done: all.length,
    total: all.length,
    errors,
    notFoundWrappers,
    skipped: skippedTitles,
    ratePerSec: all.length / Math.max(0.2, durationMs / 1000),
    activeConcurrency: maxConcurrency,
  });

  return {
    catalog,
    manifest,
    outDir,
    files: writtenFiles,
    stats: {
      discoveredMovies,
      discoveredSeries,
      skippedTitles,
      fetchedTitles,
      fetchedEpisodes,
      notFoundWrappers,
      errors,
      durationMs,
    },
  };
}
