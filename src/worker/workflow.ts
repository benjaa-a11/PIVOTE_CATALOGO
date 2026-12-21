/**
 * Workflow de Cloudflare: ejecuta el scrape COMPLETO solo cuando se dispara
 * manualmente. Cada lote es un step durable con reintentos; los datos viven en
 * R2 y los estados pequeños se publican en KV al finalizar.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { KV_KEYS, R2_KEYS } from '../core/config.ts';
import {
  assemble, buildQueue, discoverBatch, enrichBatch, initJob,
} from '../core/pipeline.ts';
import type { JobState } from '../core/pipeline.ts';
import type { CatalogMeta } from '../core/types.ts';
import { r2Store, type Env } from './env.ts';

export interface ScrapeParams {
  mode?: 'full' | 'lite';
  /** Etiqueta legible opcional; el ID real del workflow es el ID del job. */
  label?: string;
}

const RETRY = {
  retries: { limit: 3, delay: 5_000, backoff: 'exponential' as const },
  timeout: 600_000,
};

export class CatalogScrapeWorkflow extends WorkflowEntrypoint<Env, ScrapeParams> {
  async run(event: WorkflowEvent<ScrapeParams>, step: WorkflowStep) {
    const jobId = event.instanceId;
    const mode = event.payload?.mode === 'lite' ? 'lite' : 'full';
    const store = r2Store(this.env);
    const bucket = this.env.CATALOG_BUCKET;
    const cache = this.env.CATALOG_CACHE;

    try {
      const initial: JobState = await step.do(
        `01-init-${jobId}`,
        RETRY,
        () => initJob(store, jobId, mode),
      );

      for (const type of ['movie', 'series'] as const) {
        for (let i = 0; i < initial.listBatches[type]; i++) {
          await step.do(`02-discover-${type}-${i}`, RETRY, () =>
            discoverBatch(store, jobId, type, i),
          );
        }
      }

      const queued: JobState = await step.do(`03-queue-${jobId}`, RETRY, () =>
        buildQueue(store, jobId),
      );

      for (let i = 0; i < queued.titleBatches; i++) {
        await step.do(`04-enrich-${i}`, RETRY, () => enrichBatch(store, jobId, i));
      }

      const meta: CatalogMeta = await step.do<CatalogMeta>(
        `05-assemble-${jobId}`,
        { ...RETRY, timeout: 1_800_000 },
        () => assemble(store, jobId),
      );

      await step.do(`06-publish-${jobId}`, RETRY, async () => {
        const manifestRaw = await bucket.get(R2_KEYS.manifest);
        const catalogRaw = await bucket.get(R2_KEYS.catalog);
        const indexRaw = await bucket.get(R2_KEYS.index);
        if (!manifestRaw || !catalogRaw || !indexRaw) {
          throw new Error('Faltan artefactos publicados en R2');
        }
        const catalog = await catalogRaw.json<{ movies: unknown[]; series: unknown[] }>();
        const index = JSON.parse(await indexRaw.text());

        await cache.put(KV_KEYS.manifest, await manifestRaw.text());
        await cache.put(KV_KEYS.index, JSON.stringify(index));
        await cache.put(KV_KEYS.catalog, JSON.stringify({
          key: R2_KEYS.catalog,
          bytes: catalogRaw.size,
          etag: catalogRaw.httpEtag,
          generatedAt: meta.generatedAt,
        }));
        await cache.put(KV_KEYS.lastRun, JSON.stringify({
          jobId, status: 'complete', mode, meta,
          finishedAt: new Date().toISOString(),
        }));
        await cache.put(KV_KEYS.state, JSON.stringify({ status: 'idle', activeJobId: null }));
        return { published: true, titles: catalog.movies.length + catalog.series.length };
      });

      return { jobId, mode, meta };
    } catch (error) {
      await step.do(`99-mark-error-${jobId}`, { retries: { limit: 1, delay: 1_000 } }, async () => {
        await cache.put(KV_KEYS.state, JSON.stringify({ status: 'error', activeJobId: jobId }));
        await cache.put(KV_KEYS.lastRun, JSON.stringify({
          jobId, status: 'error', mode,
          error: error instanceof Error ? error.message : String(error),
          finishedAt: new Date().toISOString(),
        }));
      });
      throw error;
    }
  }
}
