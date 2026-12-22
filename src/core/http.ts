/** Cliente HTTP rápido y resiliente: concurrencia acotada, presupuesto de subrequests/tiempo y backoff con jitter. */

import {
  DEFAULT_CONCURRENCY,
  FETCH_RETRIES,
  RETRY_BASE_MS,
  USER_AGENT,
} from './config.ts';

const MAX_RETRY_WAIT_MS = 15_000;

export interface FetchBudget {
  readonly maxSubrequests: number;
  readonly usedSubrequests: number;
  readonly remainingSubrequests: number;
  remainingMs(): number;
  hasCapacity(minSubrequests?: number, minMs?: number): boolean;
  tryConsume(): boolean;
}

export class BudgetExhaustedError extends Error {
  constructor(message = 'Presupuesto del paso agotado') {
    super(message);
    this.name = 'BudgetExhaustedError';
  }
}

/**
 * Crea un presupuesto estricto de subrequests y tiempo de pared por invocación
 * para impedir errores 503 (límite de 50 subrequests o timeout en Cloudflare Workers Free).
 */
export function createStepBudget(maxSubrequests = 40, maxDurationMs = 16_000): FetchBudget {
  const startedAt = Date.now();
  let used = 0;

  return {
    get maxSubrequests() {
      return maxSubrequests;
    },
    get usedSubrequests() {
      return used;
    },
    get remainingSubrequests() {
      return Math.max(0, maxSubrequests - used);
    },
    remainingMs() {
      return Math.max(0, maxDurationMs - (Date.now() - startedAt));
    },
    hasCapacity(minSubrequests = 1, minMs = 2_000) {
      return (maxSubrequests - used) >= minSubrequests && this.remainingMs() >= minMs;
    },
    tryConsume() {
      if (used >= maxSubrequests) return false;
      if (this.remainingMs() <= 500) return false;
      used++;
      return true;
    },
  };
}

export interface RequestOptions {
  retries?: number;
  timeoutMs?: number;
  retryBaseMs?: number;
  maxRetryWaitMs?: number;
  budget?: FetchBudget;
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

function parseRetryAfterMs(header: string | null, capMs: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, capMs);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, capMs);
  }
  return null;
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

/** GET con reintentos en 408/425/429/5xx, control de presupuesto y backoff exponencial + jitter. */
export async function fetchText(url: string, options: RequestOptions = {}): Promise<string> {
  const retries = options.retries ?? FETCH_RETRIES;
  const requestedTimeout = options.timeoutMs ?? 20_000;
  const retryBaseMs = options.retryBaseMs ?? RETRY_BASE_MS;
  const maxRetryWaitMs = options.maxRetryWaitMs ?? MAX_RETRY_WAIT_MS;
  const budget = options.budget;
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9',
    ...options.headers,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (budget && !budget.tryConsume()) {
      if (attempt === 0) throw new BudgetExhaustedError(`Presupuesto agotado antes de obtener ${url}`);
      break;
    }

    const effectiveTimeout = budget
      ? Math.min(requestedTimeout, Math.max(1_500, budget.remainingMs()))
      : requestedTimeout;

    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(effectiveTimeout),
        redirect: 'follow',
      });
      if (response.ok) return await response.text();
      const retryable = response.status === 408
        || response.status === 425
        || response.status === 429
        || response.status >= 500;
      const error = new HttpError(`HTTP ${response.status} al obtener ${url}`, response.status, url);
      if (!retryable || attempt === retries) throw error;
      lastError = error;
      if (budget && !budget.hasCapacity(1, 2_000)) throw error;
      const retryWait = parseRetryAfterMs(response.headers.get('Retry-After'), maxRetryWaitMs);
      const rawWait = retryWait ?? Math.min(retryBaseMs * 2 ** attempt + Math.random() * 120, maxRetryWaitMs);
      const wait = budget ? Math.min(rawWait, Math.max(50, budget.remainingMs() - 1_500)) : rawWait;
      await sleep(wait);
    } catch (error) {
      if (error instanceof BudgetExhaustedError) throw error;
      if (error instanceof HttpError) throw error;
      lastError = error;
      if (attempt === retries) break;
      if (budget && !budget.hasCapacity(1, 2_000)) break;
      const rawWait = Math.min(retryBaseMs * 2 ** attempt + Math.random() * 120, maxRetryWaitMs);
      const wait = budget ? Math.min(rawWait, Math.max(50, budget.remainingMs() - 1_500)) : rawWait;
      await sleep(wait);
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
