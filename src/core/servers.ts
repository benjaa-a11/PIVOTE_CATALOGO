/**
 * Resolución real de servidores de reproducción y descarga.
 * Desempaqueta agregadores como embed69.org (descifrado AES-256-CBC vía Web Crypto,
 * soporte de enlaces en claro y JWT) devolviendo únicamente las URLs reales de cada
 * servidor (Vidhide, Voe, Streamwish, Filemoon, Doodstream, etc.) con idioma y tipo.
 * Sin dependencias externas: 100% compatible con Cloudflare Workers y Node.js.
 */

import { SOURCE_ORIGIN } from './config.ts';
import { fetchText, HttpError } from './http.ts';
import type { ServerKind, StreamServer } from './types.ts';

const AGGREGATOR_HOST_RE = /(?:^|\.)(?:embed69|xupalace)\.[a-z]{2,}$/i;

const LANGUAGE_ORDER: Record<string, number> = {
  LAT: 1,
  ESP: 2,
  SUB: 3,
  VOSE: 4,
  ENG: 5,
  JAP: 6,
  KOR: 7,
};

const LANGUAGE_LABELS: Record<string, string> = {
  LAT: 'Latino',
  ESP: 'Castellano',
  SUB: 'Subtitulado',
  VOSE: 'Subtitulado',
  ENG: 'Inglés',
  JAP: 'Japonés Sub',
  KOR: 'Coreano Sub',
};

const PROVIDER_NAMES: Record<string, string> = {
  vidhide: 'Vidhide',
  voe: 'Voe',
  streamwish: 'Streamwish',
  filemoon: 'Filemoon',
  doodstream: 'Doodstream',
  rapidvideo: 'Rapidvideo',
  streamingembed: 'VIP',
  vip: 'VIP',
  uqload: 'Uqload',
  mixdrop: 'Mixdrop',
  netu: 'Netu',
  waaw: 'Netu',
  streamtape: 'Streamtape',
  supervideo: 'Supervideo',
  lulustream: 'Lulustream',
  goodstream: 'Goodstream',
  earnvids: 'Earnvids',
  mp4upload: 'Mp4upload',
  okru: 'OK.ru',
  mega: 'Mega',
  mediafire: 'MediaFire',
  '1fichier': '1fichier',
};

interface RawEmbedEntry {
  servername?: unknown;
  link?: unknown;
  type?: unknown;
}

interface RawLangGroup {
  file_id?: unknown;
  video_language?: unknown;
  sortedEmbeds?: unknown;
  downloadEmbeds?: unknown;
}

export interface GroupedServers {
  servers: StreamServer[];
  streams: StreamServer[];
  downloads: StreamServer[];
  languages: string[];
  byLanguage: Record<string, {
    code: string;
    label: string;
    streams: StreamServer[];
    downloads: StreamServer[];
  }>;
}

export interface ResolveServersOptions {
  referer?: string;
  fetchHtml?: (url: string, referer?: string) => Promise<string>;
  budget?: import('./http.ts').FetchBudget;
  retries?: number;
  timeoutMs?: number;
  wrapperCache?: Map<string, StreamServer[]>;
  /** Si es true, relanza errores transitorios (429/5xx/red) para que el llamador aplique backoff adaptativo. */
  throwOnTransient?: boolean;
}

export interface ResolveServersResult {
  servers: StreamServer[];
  imdbId: string | null;
  /** Cantidad de wrappers que devolvieron 404/410 (no disponibles en el agregador). */
  notFoundWrappers?: number;
}

/** Detecta si una URL corresponde a un reproductor agregador/wrapper (p. ej. embed69.org). */
export function isEmbedAggregatorUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return AGGREGATOR_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** Extrae el identificador IMDb (tt1234567) desde la URL de embed si está presente. */
export function extractImdbIdFromUrl(url: string): string | null {
  const match = /\b(tt\d{6,10})\b/i.exec(url);
  return match ? match[1]!.toLowerCase() : null;
}

/** Extrae el host limpio de una URL HTTP(S). */
export function hostFromUrl(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase() || null;
  } catch {
    return null;
  }
}

function normalizeLanguage(raw: unknown): { code: string | null; label: string | null } {
  if (typeof raw !== 'string') return { code: null, label: null };
  const code = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) return { code: null, label: null };
  return {
    code,
    label: LANGUAGE_LABELS[code] ?? code,
  };
}

function normalizeProvider(rawName: unknown, url: string): { provider: string; name: string } {
  const raw = typeof rawName === 'string' ? rawName.trim() : '';
  const key = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key && PROVIDER_NAMES[key]) {
    const provider = key === 'streamingembed' ? 'vip' : key;
    return { provider, name: PROVIDER_NAMES[key]! };
  }
  if (raw) {
    const pretty = raw.charAt(0).toUpperCase() + raw.slice(1);
    return { provider: key || raw.toLowerCase(), name: pretty };
  }
  const host = hostFromUrl(url);
  if (host) {
    const base = host.split('.')[0] ?? host;
    const baseKey = base.toLowerCase();
    return {
      provider: baseKey,
      name: PROVIDER_NAMES[baseKey] ?? (base.charAt(0).toUpperCase() + base.slice(1)),
    };
  }
  return { provider: 'server', name: 'Servidor' };
}

function cleanDecodedUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[`\u0000-\u001f\u007f]/g, '').trim();
  if (!/^https?:\/\//i.test(cleaned)) return null;
  if (isEmbedAggregatorUrl(cleaned)) return null;
  try {
    return new URL(cleaned).href;
  } catch {
    return null;
  }
}

function decodeBase64Bytes(input: string): Uint8Array | null {
  try {
    const normalized = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function decodeJwtLink(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const payloadBytes = decodeBase64Bytes(parts[1]!);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as { link?: unknown; url?: unknown };
    return cleanDecodedUrl(parsed.link ?? parsed.url);
  } catch {
    return null;
  }
}

/** Extrae el array JSON balanceado asignado a `dataLink = [...]` sin romperse con corchetes en cadenas. */
function extractJsonArrayAfter(html: string, markerRe: RegExp): unknown[] | null {
  const match = markerRe.exec(html);
  if (!match) return null;
  const start = html.indexOf('[', match.index + match[0].length - 1);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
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
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        const raw = html.slice(start, i + 1);
        try {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function importEmbedAesKey(challenge: string, salt: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(challenge + salt);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return await crypto.subtle.importKey('raw', digest, { name: 'AES-CBC' }, false, ['decrypt']);
}

async function decryptEmbedLink(rawLink: unknown, aesKey: CryptoKey | null): Promise<string | null> {
  let candidate: unknown = rawLink;
  if (candidate && typeof candidate === 'object' && 'link' in candidate) {
    candidate = (candidate as { link?: unknown }).link;
  }
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.replace(/`/g, '').trim();
  if (!trimmed) return null;

  // 1. Enlace directo en claro
  const direct = cleanDecodedUrl(trimmed);
  if (direct) return direct;

  // 2. Fallback JWT (versiones anteriores de embed69)
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)) {
    const jwtUrl = decodeJwtLink(trimmed);
    if (jwtUrl) return jwtUrl;
  }

  // 3. Cifrado AES-256-CBC (IV 16 bytes + ciphertext) en Base64
  if (!aesKey) return null;
  const rawBytes = decodeBase64Bytes(trimmed);
  if (!rawBytes || rawBytes.length <= 16) return null;
  try {
    const iv = rawBytes.slice(0, 16);
    const ciphertext = rawBytes.slice(16);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, aesKey, ciphertext);
    const plain = new TextDecoder().decode(decrypted);
    return cleanDecodedUrl(plain);
  } catch {
    return null;
  }
}

/** Ordena y deduplica servidores resueltos priorizando streams por idioma (LAT -> ESP -> SUB) y luego descargas. */
export function normalizeServerList(servers: StreamServer[]): StreamServer[] {
  const byUrl = new Map<string, StreamServer>();
  for (const srv of servers) {
    const cleanUrl = cleanDecodedUrl(srv.url);
    if (!cleanUrl) continue;
    const host = srv.host || hostFromUrl(cleanUrl);
    const kind: ServerKind = srv.kind === 'download' ? 'download' : 'stream';
    const { provider, name } = normalizeProvider(srv.provider || srv.name, cleanUrl);
    const lang = normalizeLanguage(srv.language);
    const entry: StreamServer = {
      name: srv.name?.trim() ? (PROVIDER_NAMES[srv.name.trim().toLowerCase()] ?? srv.name.trim()) : name,
      url: cleanUrl,
      order: srv.order ?? null,
      ...(lang.code ? { language: lang.code, languageLabel: srv.languageLabel || lang.label } : {}),
      kind,
      host,
      provider,
    };

    const existing = byUrl.get(cleanUrl);
    if (!existing || (existing.kind === 'download' && entry.kind === 'stream')) {
      byUrl.set(cleanUrl, entry);
    }
  }

  const list = [...byUrl.values()].sort((a, b) => {
    const langA = a.language ? (LANGUAGE_ORDER[a.language] ?? 50) : 99;
    const langB = b.language ? (LANGUAGE_ORDER[b.language] ?? 50) : 99;
    if (langA !== langB) return langA - langB;
    const kindA = a.kind === 'download' ? 1 : 0;
    const kindB = b.kind === 'download' ? 1 : 0;
    if (kindA !== kindB) return kindA - kindB;
    return (a.order ?? 999) - (b.order ?? 999);
  });

  return list.map((srv, idx) => ({ ...srv, order: idx + 1 }));
}

/** Extrae URLs reales incrustadas en <iframe> o go_to_player(...) de wrappers simples (p. ej. uqlink.php). */
function extractDirectIframeServers(html: string): StreamServer[] {
  const found: StreamServer[] = [];
  let seq = 1;

  // 1. <iframe ... src="https://..."> (excluyendo plantillas JS concatenadas como '+s+' y challenges CF)
  const iframeRe = /<iframe\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"'\s+<>]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = iframeRe.exec(html)) !== null) {
    const url = cleanDecodedUrl(m[1]);
    if (!url || /\/cdn-cgi\//i.test(url)) continue;
    const { provider, name } = normalizeProvider(null, url);
    found.push({
      name,
      url,
      order: seq++,
      kind: 'stream',
      host: hostFromUrl(url),
      provider,
    });
  }

  // 2. Llamadas explícitas go_to_player('https://...')
  const goToRe = /go_to_player\(\s*['"](https?:\/\/[^'"]+)['"]\s*\)/gi;
  while ((m = goToRe.exec(html)) !== null) {
    const url = cleanDecodedUrl(m[1]);
    if (!url || /\/cdn-cgi\//i.test(url)) continue;
    const { provider, name } = normalizeProvider(null, url);
    found.push({
      name,
      url,
      order: seq++,
      kind: 'stream',
      host: hostFromUrl(url),
      provider,
    });
  }

  return normalizeServerList(found);
}

/**
 * Parsea y descifra el HTML de una página embed69.org (/f/... o /uqlink.php?id=...)
 * devolviendo todos los servidores reales de reproducción y descarga con idioma normalizado.
 */
export async function parseEmbed69Html(html: string): Promise<StreamServer[]> {
  const groups = extractJsonArrayAfter(html, /(?:let|const|var|window\.)\s*dataLink\s*=\s*\[/i) as RawLangGroup[] | null;
  if (!groups || groups.length === 0) {
    return extractDirectIframeServers(html);
  }

  const challenge = /LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1] ?? null;
  const salt = /LINK_SALT\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1] ?? null;
  const aesKey = challenge && salt ? await importEmbedAesKey(challenge, salt) : null;

  const resolved: StreamServer[] = [];
  let seq = 1;

  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;
    const lang = normalizeLanguage(group.video_language);

    const streamList = Array.isArray(group.sortedEmbeds) ? (group.sortedEmbeds as RawEmbedEntry[]) : [];
    for (const item of streamList) {
      if (!item || typeof item !== 'object') continue;
      const url = await decryptEmbedLink(item.link, aesKey);
      if (!url) continue;
      const { provider, name } = normalizeProvider(item.servername, url);
      const kind: ServerKind = item.type === 'download' ? 'download' : 'stream';
      resolved.push({
        name,
        url,
        order: seq++,
        language: lang.code,
        languageLabel: lang.label,
        kind,
        host: hostFromUrl(url),
        provider,
      });
    }

    const dlList = Array.isArray(group.downloadEmbeds) ? (group.downloadEmbeds as RawEmbedEntry[]) : [];
    for (const item of dlList) {
      if (!item || typeof item !== 'object') continue;
      const url = await decryptEmbedLink(item.link, aesKey);
      if (!url) continue;
      const { provider, name } = normalizeProvider(item.servername, url);
      resolved.push({
        name,
        url,
        order: seq++,
        language: lang.code,
        languageLabel: lang.label,
        kind: 'download',
        host: hostFromUrl(url),
        provider,
      });
    }
  }

  return normalizeServerList(resolved);
}

/**
 * Elimina wrappers agregadores (p. ej. embed69.org) sin realizar peticiones externas,
 * extrayendo el IMDb ID si existe y conservando únicamente servidores directos reales.
 * Usado en modo `fast` (los servidores reales se descifran bajo demanda con caché en D1).
 */
export function stripAggregatorServers(rawServers: StreamServer[]): ResolveServersResult {
  let imdbId: string | null = null;
  const direct: StreamServer[] = [];
  for (const srv of rawServers) {
    if (!srv || typeof srv.url !== 'string') continue;
    const rawUrl = srv.url.trim();
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    if (!imdbId) {
      const candidateImdb = extractImdbIdFromUrl(rawUrl);
      if (candidateImdb) imdbId = candidateImdb;
    }
    if (!isEmbedAggregatorUrl(rawUrl)) {
      direct.push({
        ...srv,
        url: rawUrl,
        kind: srv.kind ?? 'stream',
        host: srv.host ?? hostFromUrl(rawUrl),
      });
    }
  }
  return { servers: normalizeServerList(direct), imdbId };
}

/**
 * Resuelve cualquier lista de servidores extraída de Pelisplushd:
 * - Expande wrappers (embed69.org) en paralelo en sus servidores reales descifrados.
 * - Conserva servidores directos ya reales, enriqueciendo host/provider/kind.
 * - Nunca deja URLs wrapper (embed69.org) en el resultado final.
 */
export async function resolveServers(
  rawServers: StreamServer[],
  options: ResolveServersOptions = {},
): Promise<ResolveServersResult> {
  let imdbId: string | null = null;
  const collected: StreamServer[] = [];
  const wrapperUrls: string[] = [];
  const seenWrappers = new Set<string>();
  const referer = options.referer || `${SOURCE_ORIGIN}/`;
  const loadHtml = options.fetchHtml ?? (async (url: string, ref?: string) => (
    await fetchText(url, {
      retries: options.retries ?? 1,
      timeoutMs: options.timeoutMs ?? 8_000,
      retryBaseMs: 250,
      maxRetryWaitMs: 1_500,
      budget: options.budget,
      headers: {
        Referer: ref || `${SOURCE_ORIGIN}/`,
      },
    })
  ));

  for (const srv of rawServers) {
    if (!srv || typeof srv.url !== 'string') continue;
    const rawUrl = srv.url.trim();
    if (!/^https?:\/\//i.test(rawUrl)) continue;

    if (!imdbId) {
      const candidateImdb = extractImdbIdFromUrl(rawUrl);
      if (candidateImdb) imdbId = candidateImdb;
    }

    if (isEmbedAggregatorUrl(rawUrl)) {
      if (!seenWrappers.has(rawUrl)) {
        seenWrappers.add(rawUrl);
        wrapperUrls.push(rawUrl);
      }
    } else {
      collected.push({
        ...srv,
        url: rawUrl,
        kind: srv.kind ?? 'stream',
        host: srv.host ?? hostFromUrl(rawUrl),
      });
    }
  }

  let notFoundWrappers = 0;

  if (wrapperUrls.length > 0) {
    const expandedGroups = await Promise.all(wrapperUrls.map(async (rawUrl) => {
      const cached = options.wrapperCache?.get(rawUrl);
      if (cached) return cached;
      try {
        const html = await loadHtml(rawUrl, referer);
        const expanded = await parseEmbed69Html(html);
        options.wrapperCache?.set(rawUrl, expanded);
        return expanded;
      } catch (err) {
        if (err instanceof Error && err.name === 'BudgetExhaustedError') {
          throw err;
        }
        // 404 / 410 = el título/episodio no está publicado en el agregador (esperado, sin spam de stacktrace).
        if (err instanceof HttpError && (err.status === 404 || err.status === 410)) {
          notFoundWrappers++;
          options.wrapperCache?.set(rawUrl, []);
          return [] as StreamServer[];
        }
        const isTransient = !(err instanceof HttpError)
          || err.status === 408
          || err.status === 425
          || err.status === 429
          || err.status >= 500;
        if (isTransient && options.throwOnTransient) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[servers] aviso al resolver ${rawUrl}: ${msg}`);
        return [] as StreamServer[];
      }
    }));
    for (const group of expandedGroups) {
      collected.push(...group);
    }
  }

  return {
    servers: normalizeServerList(collected),
    imdbId,
    ...(notFoundWrappers > 0 ? { notFoundWrappers } : {}),
  };
}

/** Agrupa servidores por tipo (stream/download) e idioma para respuestas API y UI. */
export function groupServers(servers: StreamServer[]): GroupedServers {
  const normalized = normalizeServerList(servers);
  const streams = normalized.filter((s) => s.kind !== 'download');
  const downloads = normalized.filter((s) => s.kind === 'download');
  const byLanguage: GroupedServers['byLanguage'] = {};
  const languages: string[] = [];

  for (const srv of normalized) {
    const code = srv.language || 'DEFAULT';
    const label = srv.languageLabel || (code === 'DEFAULT' ? 'General' : code);
    if (!byLanguage[code]) {
      byLanguage[code] = { code, label, streams: [], downloads: [] };
      languages.push(code);
    }
    if (srv.kind === 'download') {
      byLanguage[code]!.downloads.push(srv);
    } else {
      byLanguage[code]!.streams.push(srv);
    }
  }

  return { servers: normalized, streams, downloads, languages, byLanguage };
}
