import type { ExecutionContext } from '@cloudflare/workers-types';
import { handleRequest } from './worker/api.ts';
import type { Env } from './worker/env.ts';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
