import { handleRequest } from './worker/api.ts';
import type { Env } from './worker/env.ts';
import { CatalogScrapeWorkflow } from './worker/workflow.ts';

export { CatalogScrapeWorkflow };

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
