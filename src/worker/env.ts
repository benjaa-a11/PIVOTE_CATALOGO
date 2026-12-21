import type { KVNamespace, R2Bucket } from '@cloudflare/workers-types';
import { R2_KEYS } from '../core/config.ts';
import type { PipelineStore } from '../core/pipeline.ts';

export interface WorkflowInstanceLike {
  id: string;
  status(): Promise<unknown>;
  terminate(): Promise<void>;
}

export interface WorkflowLike {
  create(options: { id?: string; params?: unknown }): Promise<WorkflowInstanceLike>;
  get(id: string): Promise<WorkflowInstanceLike>;
}

export interface Env {
  CATALOG_BUCKET: R2Bucket;
  CATALOG_CACHE: KVNamespace;
  SCRAPE_WORKFLOW: WorkflowLike;
  ADMIN_TOKEN: string;
  /** Opcional: restringe CORS a un origen concreto. */
  ALLOWED_ORIGIN?: string;
}

/** Adaptador R2 -> PipelineStore (interfaz compartida con el runner local). */
export function r2Store(env: Env): PipelineStore {
  return {
    async put(key, value) {
      await env.CATALOG_BUCKET.put(key, value, {
        httpMetadata: {
          contentType: key.endsWith('.json')
            ? 'application/json; charset=utf-8'
            : 'application/x-ndjson; charset=utf-8',
        },
      });
    },
    async get(key) {
      const object = await env.CATALOG_BUCKET.get(key);
      return object ? await object.text() : null;
    },
    async list(prefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await env.CATALOG_BUCKET.list({ prefix, cursor, limit: 1000 });
        keys.push(...page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return keys;
    },
  };
}

/** Lee el índice ligero desde R2; devuelve null si aún no se generó. */
export async function readIndexFromR2(env: Env): Promise<unknown | null> {
  const object = await env.CATALOG_BUCKET.get(R2_KEYS.index);
  return object ? JSON.parse(await object.text()) : null;
}
