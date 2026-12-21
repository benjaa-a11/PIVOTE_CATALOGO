/** Cliente HTTP educado: concurrencia acotada, reintentos y backoff. */

import {
  DEFAULT_CONCURRENCY,
  FETCH_RETRIES,
  RETRY_BASE_MS,
  USER_AGENT,
} from './config.ts';

export interface RequestOptions {
  retries?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Ejecuta tareas con un máximo de concurrencia, preservando el orden de salida. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const size = Math.max(1, Math.min(limit || DEFAULT_CONCURRENCY, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await task(items[index]!, index);
    }
  }

  await Promise.all(Array.from({ length: size }, () => worker()));
  return results;
}

/** GET con reintentos en 429/5xx y backoff exponencial + jitter. */
export async function fetchText(url: string, options: RequestOptions = {}): Promise<string> {
  const retries = options.retries ?? FETCH_RETRIES;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9',
    ...options.headers,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });
      if (response.ok) return await response.text();
      const retryable = response.status === 429 || response.status >= 500;
      const error = new HttpError(`HTTP ${response.status} al obtener ${url}`, response.status, url);
      if (!retryable || attempt === retries) throw error;
      lastError = error;
      const retryAfter = Number(response.headers.get('Retry-After'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : RETRY_BASE_MS * 2 ** attempt + Math.random() * 150;
      await sleep(wait);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      lastError = error;
      if (attempt === retries) break;
      await sleep(RETRY_BASE_MS * 2 ** attempt + Math.random() * 150);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Fallo al obtener ${url}: ${String(lastError)}`);
}

export async function fetchJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const raw = await fetchText(url, {
    ...options,
    headers: {
      Accept: 'application/json, text/javascript;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
      ...options.headers,
    },
  });
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Respuesta JSON inválida en ${url}`);
  }
}
