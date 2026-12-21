import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import { KV_KEYS } from '../core/config.ts';

export { KV_KEYS };

export interface Env {
  /** D1 gratuito: descubrimiento, fichas, episodios y estado del job. */
  CATALOG_DB: D1Database;
  /** KV gratuito: estado pequeño, meta, índice y último run. */
  CATALOG_CACHE: KVNamespace;
  ADMIN_TOKEN?: string;
  ALLOWED_ORIGIN?: string;
}

