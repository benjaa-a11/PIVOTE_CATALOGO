import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createStepBudget, fetchText, BudgetExhaustedError } from '../src/core/http.ts';
import { createExecutionContext, createMemoryStorage } from '../src/node/memory-storage.ts';
import { advanceJobDetailed, startJob } from '../src/worker/engine.ts';
import { handleRequest } from '../src/worker/api.ts';

const fixturesDir = path.join(process.cwd(), 'fixtures');
const movieListHtml = fs.readFileSync(path.join(fixturesDir, 'peliculas_list.html'), 'utf8');
const seriesListHtml = fs.readFileSync(path.join(fixturesDir, 'series_list.html'), 'utf8');
const movieDetailHtml = fs.readFileSync(path.join(fixturesDir, 'movie_xibalba.html'), 'utf8');
const seriesDetailHtml = fs.readFileSync(path.join(fixturesDir, 'series_detail.html'), 'utf8');
const episodeJson = fs.readFileSync(path.join(fixturesDir, 'episode.json'), 'utf8');

function makeEnv() {
  const storage = createMemoryStorage();
  const env = {
    CATALOG_DB: storage.db,
    CATALOG_CACHE: storage.kv,
    ADMIN_TOKEN: '',
    ALLOWED_ORIGIN: '*',
  };
  return { storage, env, ctx: createExecutionContext() };
}

test('StepBudget enforces strict subrequest limit and throws BudgetExhaustedError before 503', async () => {
  const realFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls++;
    return new Response('ok', { status: 200 });
  };
  try {
    const budget = createStepBudget(2, 10_000);
    assert.equal(await fetchText('https://example.test/1', { budget }), 'ok');
    assert.equal(await fetchText('https://example.test/2', { budget }), 'ok');
    assert.equal(budget.remainingSubrequests, 0);
    await assert.rejects(
      () => fetchText('https://example.test/3', { budget }),
      (err) => err instanceof BudgetExhaustedError,
    );
    assert.equal(networkCalls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('parallel multi-lane advanceJobDetailed deduplicates work across 4 concurrent lanes in fast mode and skips in incremental mode', async () => {
  const { env, ctx, storage } = makeEnv();
  const realFetch = globalThis.fetch;
  const fetchCounts = new Map();

  const sampleListMovie = `
    <html><body>
      <div class="Posters">
        <a href="https://pelisplushd.bz/pelicula/peli-uno" class="Posters-link"><img src="https://img/1.jpg"><p>Peli Uno</p><span>2024</span></a>
        <a href="https://pelisplushd.bz/pelicula/peli-dos" class="Posters-link"><img src="https://img/2.jpg"><p>Peli Dos</p><span>2025</span></a>
        <a href="https://pelisplushd.bz/pelicula/peli-tres" class="Posters-link"><img src="https://img/3.jpg"><p>Peli Tres</p><span>2025</span></a>
        <a href="https://pelisplushd.bz/pelicula/peli-cuatro" class="Posters-link"><img src="https://img/4.jpg"><p>Peli Cuatro</p><span>2026</span></a>
      </div>
      <ul class="pagination"><li class="page-item"><a class="page-link" href="?page=1">1</a></li></ul>
    </body></html>`;

  const sampleListSeries = `
    <html><body>
      <div class="Posters">
        <a href="https://pelisplushd.bz/serie/serie-uno" class="Posters-link"><img src="https://img/s1.jpg"><p>Serie Uno</p><span>2025</span></a>
      </div>
      <ul class="pagination"><li class="page-item"><a class="page-link" href="?page=1">1</a></li></ul>
    </body></html>`;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
    if (url.includes('/peliculas')) return new Response(sampleListMovie, { status: 200 });
    if (url.includes('/series')) return new Response(sampleListSeries, { status: 200 });
    if (url.includes('/pelicula/')) return new Response(movieDetailHtml, { status: 200 });
    if (url.includes('/serie/')) return new Response(seriesDetailHtml, { status: 200 });
    if (url.includes('embed69.org')) {
      throw new Error('fast mode must not call embed69.org during bulk scrape');
    }
    return new Response(episodeJson, { status: 200 });
  };

  try {
    // 1. Run fast mode with 4 concurrent lanes firing simultaneously
    const started = await startJob(env, new Request('https://test.local/api/scrape'), ctx, 'fast', 1, false);
    assert.equal(started.job.mode, 'fast');

    for (let round = 0; round < 15; round++) {
      const results = await Promise.all([
        advanceJobDetailed(env, started.jobId),
        advanceJobDetailed(env, started.jobId),
        advanceJobDetailed(env, started.jobId),
        advanceJobDetailed(env, started.jobId),
      ]);
      if (results.some((r) => r?.job.finished === 1)) break;
    }

    const doneJob = storage.tables.jobs.get(started.jobId);
    assert.equal(doneJob?.phase, 'done');
    assert.equal(doneJob?.errors, 0);
    assert.equal(storage.tables.titles.size, 5);

    // Every movie detail URL must have been fetched AT MOST once despite 4 parallel lanes
    for (const slug of ['peli-uno', 'peli-dos', 'peli-tres', 'peli-cuatro']) {
      const u = `https://pelisplushd.bz/pelicula/${slug}`;
      assert.equal(fetchCounts.get(u), 1, `URL ${u} should be fetched exactly once`);
      const stored = JSON.parse(storage.tables.titles.get(`movie:${slug}`).data);
      assert.equal(stored.imdbId, 'tt2783862');
      // Never leak embed69 wrapper URLs in fast mode
      assert.equal(stored.servers.length, 0);
    }

    // 2. Run incremental mode over the same 5 titles -> ZERO detail fetches!
    fetchCounts.clear();
    const incStart = await handleRequest(
      new Request('https://test.local/api/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'fast', pageLimit: 1, incremental: true }),
      }),
      env,
      ctx,
    );
    assert.equal(incStart.status, 202);
    const incBody = await incStart.json();
    assert.equal(incBody.incremental, true);

    let totalSkipped = 0;
    for (let step = 0; step < 10; step++) {
      const stepRes = await advanceJobDetailed(env, incBody.jobId);
      totalSkipped += stepRes?.metrics.skipped ?? 0;
      if (stepRes?.job.finished === 1) break;
    }

    assert.equal(totalSkipped, 5);
    assert.equal(fetchCounts.get('https://pelisplushd.bz/pelicula/peli-uno') ?? 0, 0);
    assert.equal(storage.tables.jobs.get(incBody.jobId)?.phase, 'done');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('enrichTitles releases unstarted rows cleanly when StepBudget is exhausted mid-batch (no lost titles or false errors)', async () => {
  const { env, ctx, storage } = makeEnv();
  const realFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/peliculas')) return new Response(movieListHtml, { status: 200 });
    if (url.includes('/series')) return new Response(seriesListHtml, { status: 200 });
    if (url.includes('/pelicula/')) return new Response(movieDetailHtml, { status: 200 });
    if (url.includes('/serie/')) return new Response(seriesDetailHtml, { status: 200 });
    return new Response(episodeJson, { status: 200 });
  };

  try {
    const started = await startJob(env, new Request('https://test.local/api/scrape'), ctx, 'fast', 1, false);
    // Step 1: discover page 1 (24 movies + 24 series = 48 titles)
    const d1 = await advanceJobDetailed(env, started.jobId);
    assert.equal(d1?.job.phase, 'enrichTitles');

    // Step 2: enrichTitles with tiny subrequest budget = 3 -> should only process 3 and release the rest back to status=0!
    const tinyBudget = createStepBudget(3, 10_000);
    const e1 = await advanceJobDetailed(env, started.jobId, tinyBudget);
    assert.equal(e1?.job.errors, 0);
    assert.equal(e1?.metrics.subrequests, 3);
    assert.equal(e1?.job.processed_titles, 3);

    let pendingCount = 0;
    let claimedCount = 0;
    for (const row of storage.tables.discovered.values()) {
      if (row.status === 0) pendingCount++;
      if (row.status === 1) claimedCount++;
    }
    assert.equal(claimedCount, 0, 'no rows should stay stuck in claimed state');
    assert.ok(pendingCount > 0, 'unstarted rows must be released back to pending');
  } finally {
    globalThis.fetch = realFetch;
  }
});
