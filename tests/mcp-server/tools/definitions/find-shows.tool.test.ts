/**
 * @fileoverview Discovery over real SQLite snapshots and the paced TVmaze client.
 * @module tests/mcp-server/tools/definitions/find-shows.tool.test
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findShows } from '@/mcp-server/tools/definitions/find-shows.tool.js';
import { disposeShowIndex, getShowIndex } from '@/services/tvmaze/show-index.js';
import { rawShow } from '../../../fixtures/tvmaze-fixtures.js';
import { errorEnvelope } from '../../../helpers/error-envelope.js';
import {
  installTvmazeToolHarness,
  TVMAZE_TEST_BASE_URL,
} from '../../../helpers/tvmaze-tool-harness.js';

const directory = mkdtempSync(join(tmpdir(), 'tvmaze-test-'));
vi.stubEnv('TVMAZE_MIRROR_DIR', directory);
const http = installTvmazeToolHarness();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Advance the pacer's clock with each simulated network response.
  const fetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    try {
      return await fetch(...args);
    } finally {
      vi.setSystemTime(Date.now() + 2000);
    }
  });
});
afterAll(() => vi.unstubAllEnvs());
afterEach(async () => {
  await disposeShowIndex();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

const first = rawShow({
  id: 3,
  name: 'Café',
  webChannel: { name: 'BBC One', country: { code: 'GB', timezone: 'Europe/London' } },
});
const last = rawShow({ id: 5, premiered: null, rating: { average: null } });
const page = (n: number) => `${TVMAZE_TEST_BASE_URL}/shows?page=${n}`;
function walk(...pages: unknown[][]) {
  http().route(
    ...pages.map((rows, i) => ({ match: page(i), respond: Response.json(rows), once: true })),
    { match: page(pages.length), respond: Response.json([], { status: 404 }), once: true },
  );
}
const find = (input: Record<string, unknown>) => runToolContract(findShows, input);
async function failure(input: Record<string, unknown>, reason: string) {
  const result = await find(input);
  const data = errorEnvelope(result.structuredContent).error?.data;
  expect(data).toMatchObject({ reason, recovery: { hint: expect.any(String) } });
  expect(JSON.stringify(result.content)).toContain(reason);
  return result;
}

it('starts one cold walk under contention, follows short pages, then reopens without fetching', async () => {
  const hold = Promise.withResolvers<Response>();
  http().route(
    { match: page(0), respond: () => hold.promise },
    { match: page(1), respond: Response.json([]) },
    { match: page(2), respond: Response.json([last]) },
    { match: page(3), respond: Response.json([], { status: 404 }) },
  );
  expect(http().calls).toHaveLength(0);
  const controller = new AbortController();
  const [cold, ...readers] = await Promise.all([
    failure({ genre: 'crime' }, 'index_building'),
    ...Array.from({ length: 24 }, () => getShowIndex().read(() => null, controller.signal)),
  ]);
  expect(cold.structuredContent).toMatchObject({ error: { data: { retryable: true } } });
  expect(readers.every((result) => result.kind === 'building')).toBe(true);
  controller.abort();
  hold.resolve(Response.json([first]));
  await getShowIndex().sync();
  await disposeShowIndex();
  const result = await find({ genre: 'CRIME' });
  expect(result.structuredContent).toMatchObject({
    shows: [{ id: 3 }, { id: 5 }],
    totalCount: 2,
    unrated_count: 1,
    synced_at: expect.any(String),
  });
  expect(http().calls.map((c) => c.request.url)).toEqual([page(0), page(1), page(2), page(3)]);
});

it('combines whole titles, same-carrier filters, rating, type, status, genre, language and inclusive dates', async () => {
  walk([first, last]);
  await getShowIndex().sync();
  const input = {
    genre: ' Crime ',
    title: 'cafe',
    channel: 'bbc one',
    country: 'uk',
    min_rating: 9.3,
    language: 'english',
    type: 'scripted',
    status: 'ended',
    premiered_from: 2008,
    premiered_to: '2008-01-20',
  };
  const result = await find(input);
  expect(result.structuredContent).toMatchObject({
    totalCount: 1,
    unrated_count: 0,
    shows: [
      {
        id: 3,
        name: 'Café',
        network: { name: 'AMC', country: 'US' },
        web_channel: { name: 'BBC One', country: 'GB' },
      },
    ],
  });
  const text = JSON.stringify(result.content);
  for (const word of [
    'Café',
    'AMC',
    'BBC One',
    'Europe/London',
    'America/New_York',
    'GB',
    'US',
    '9.3',
    '2008-01-20',
    '2013-09-29',
    'Crime',
    'Scripted',
    'English',
    'Ended',
    first.url,
    'synced_at',
    'unrated_count',
  ])
    expect(text).toContain(word);
  for (const changed of [
    { country: 'US' },
    { channel: 'BBC' },
    { title: 'caf' },
    { language: 'Danish' },
    { min_rating: 9.4 },
    { premiered_from: '2007', premiered_to: 2007 },
  ]) {
    expect((await find({ ...input, ...changed })).structuredContent).toMatchObject({
      totalCount: 0,
      shows: [],
      notice: expect.any(String),
    });
  }
  expect(
    (await find({ premiered_from: '2008-01-20', premiered_to: '2008' })).structuredContent,
  ).toMatchObject({ totalCount: 1 });
  expect((await find({ min_rating: 0 })).structuredContent).toMatchObject({ totalCount: 1 });
});

it('validates before starting, and offers real vocabulary for unknown facets on both surfaces', async () => {
  await failure({ title: ' ', genre: '', sort: 'name' }, 'filter_required');
  await failure({ premiered_from: 2020, premiered_to: '2019-12-31' }, 'invalid_range');
  await failure({ country: 'ZZ' }, 'invalid_country');
  expect(findShows.input.safeParse({ premiered_from: '2023-02-29' }).success).toBe(false);
  expect(findShows.input.safeParse({ premiered_to: '2024-02-29' }).success).toBe(true);
  expect(findShows.input.safeParse({ min_rating: 11 }).success).toBe(false);
  expect(http().calls).toHaveLength(0);
  walk([first]);
  await getShowIndex().sync();
  for (const [key, word] of Object.entries({
    genre: 'Thriller',
    type: 'Scripted',
    status: 'Ended',
  })) {
    const result = await failure({ [key]: 'bogus' }, 'unknown_filter');
    expect(JSON.stringify(result.structuredContent)).toContain(word);
    expect(JSON.stringify(result.content)).toContain(word);
  }
});

it('sorts before paging, breaks ties by id, changes limit and keeps totals past the end', async () => {
  walk([last, first, rawShow({ id: 2, name: 'Zoom', premiered: '1990-01-01' })]);
  await getShowIndex().sync();
  const a = await find({ genre: 'Crime', limit: 1 });
  expect(a.structuredContent).toMatchObject({
    totalCount: 3,
    unrated_count: 1,
    shows: [{ id: 2 }],
    has_more: true,
    shown: 1,
  });
  const cursor = findShows.output.parse(a.structuredContent).next_cursor;
  expect(JSON.stringify(a.content)).toContain(String(cursor));
  const b = await find({ genre: 'Crime', cursor, limit: 999 });
  expect(b.structuredContent).toMatchObject({
    shows: [{ id: 3 }, { id: 5 }],
    cap: 250,
    has_more: false,
  });
  expect((await find({ genre: 'Crime', sort: 'name' })).structuredContent).toMatchObject({
    shows: [{ id: 5 }, { id: 3 }, { id: 2 }],
  });
  expect((await find({ genre: 'Crime', sort: 'premiered' })).structuredContent).toMatchObject({
    shows: [{ id: 3 }, { id: 2 }, { id: 5 }],
  });
  expect(
    (await find({ genre: 'Crime', cursor: encodeCursor({ offset: 9, limit: 1 }) }))
      .structuredContent,
  ).toMatchObject({ totalCount: 3, shows: [], unrated_count: 1 });
});

it('retains the prior generation while stale, after failure, and until a complete replacement deletes old rows', async () => {
  walk([first, last]);
  await getShowIndex().sync();
  vi.setSystemTime(Date.now() + 86_400_000);
  const started = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<Response>();
  http().route(
    { match: page(0), respond: Response.json([rawShow()]), once: true },
    {
      match: page(1),
      respond: () => {
        started.resolve();
        return hold.promise;
      },
      once: true,
    },
  );
  const old = await find({ genre: 'Crime' });
  await started.promise;
  expect((await find({ genre: 'Crime' })).structuredContent).toMatchObject({
    shows: [{ id: 3 }, { id: 5 }],
    synced_at: findShows.output.parse(old.structuredContent).synced_at,
  });
  hold.resolve(Response.json({}, { status: 400 }));
  await expect(getShowIndex().sync()).rejects.toThrow();
  walk([last]);
  const stale = await find({ genre: 'Crime' });
  expect(stale.structuredContent).toMatchObject({
    shows: [{ id: 3 }, { id: 5 }],
    notice: expect.stringMatching(/failed/i),
  });
  expect(JSON.stringify(stale.content)).toMatch(/failed/i);
  await getShowIndex().sync();
  expect((await find({ genre: 'Crime' })).structuredContent).toMatchObject({
    shows: [{ id: 5 }],
    totalCount: 1,
  });
});

it.each([{ genres: [42] }, { status: 42 }, { language: ['English'] }])(
  'preserves the published rows and timestamp when the last page has an invalid field %j',
  async (field) => {
    walk([first]);
    await getShowIndex().sync();
    const saved = findShows.output.parse((await find({ genre: 'Crime' })).structuredContent);
    expect(saved.shows).toMatchObject([{ id: 3 }]);
    walk([last], [{ ...rawShow(), ...field }]);
    await expect(getShowIndex().sync()).rejects.toThrow();
    const result = await find({ genre: 'Crime' });
    expect(result.structuredContent).toMatchObject({
      ...saved,
      notice: expect.stringMatching(/failed/i),
    });
    expect(JSON.stringify(result.content)).toContain('Café');
  },
);

it('reports a failed first build and retries from zero without publishing partial rows', async () => {
  http().route(
    { match: page(0), respond: Response.json([first]), once: true },
    { match: page(1), respond: Response.json({}), once: true },
  );
  await expect(getShowIndex().sync()).rejects.toThrow();
  walk([last]);
  await failure({ genre: 'Crime' }, 'index_failed');
  await getShowIndex().sync();
  expect((await find({ genre: 'Crime' })).structuredContent).toMatchObject({ shows: [{ id: 5 }] });
});

it('cancels an interrupted walk on shutdown and resumes service without publishing staged rows', async () => {
  const started = Promise.withResolvers<AbortSignal>();
  http().route(
    { match: page(0), respond: Response.json([first]), once: true },
    {
      match: page(1),
      once: true,
      respond: (req) =>
        new Promise((_resolve, reject) => {
          started.resolve(req.signal);
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
        }),
    },
  );
  await failure({ genre: 'Crime' }, 'index_building');
  const signal = await started.promise;
  await disposeShowIndex();
  expect(signal.aborted).toBe(true);
  walk([last]);
  await getShowIndex().sync();
  expect((await find({ genre: 'Crime' })).structuredContent).toMatchObject({ shows: [{ id: 5 }] });
});
