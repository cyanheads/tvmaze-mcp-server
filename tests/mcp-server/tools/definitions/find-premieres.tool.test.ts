/**
 * @fileoverview Premiere classification, coverage, filtering and snapshot lifecycle.
 * @module tests/mcp-server/tools/definitions/find-premieres.tool.test
 */
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findPremieres } from '@/mcp-server/tools/definitions/find-premieres.tool.js';
import { premiereCalendar } from '@/services/tvmaze/premiere-calendar.js';
import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import type { RawEpisode } from '@/services/tvmaze/types.js';
import {
  rawEpisode,
  rawShow,
  rawShowSparse,
  rawShowStreaming,
} from '../../../fixtures/tvmaze-fixtures.js';
import {
  installTvmazeToolHarness,
  TVMAZE_TEST_BASE_URL,
} from '../../../helpers/tvmaze-tool-harness.js';

const http = installTvmazeToolHarness();
const url = `${TVMAZE_TEST_BASE_URL}/schedule/full`;
const date = '2027-01-01';
const now = Date.parse('2027-01-01T01:00:00Z');
function first(id: number, extra: Partial<RawEpisode> = {}) {
  return rawEpisode({
    id,
    airdate: date,
    airstamp: '2027-01-02T03:00:00Z',
    _embedded: { show: rawShow() },
    ...extra,
  });
}
function schedule(rows: RawEpisode[]) {
  http().route({ match: url, respond: Response.json(rows) });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('tvmaze_find_premieres', () => {
  it('classifies first episodes, counts ambiguous years and orders by programming date then id', async () => {
    schedule([
      first(1, { airdate: '2027-01-30', season: 2 }),
      first(5, { season: 2027 }),
      first(4, { season: 1900, _embedded: { show: rawShow({ premiered: date }) } }),
      first(2, { number: 2 }),
      first(3, { airtime: '', show: rawShowSparse(), _embedded: null }),
      first(6, { airdate: '2027-01-31' }),
      first(7, { airdate: '2026-12-31' }),
    ]);
    const result = await runToolContract(findPremieres, {
      limit: 2,
      channel: '',
      genre: '',
      timezone: '',
      country: '',
      start_date: '',
      end_date: '',
    });
    expect(result.structuredContent).toMatchObject({
      premieres: [
        { id: 3, premiere: 'series', time_known: false },
        {
          id: 4,
          premiere: 'series',
          show: {
            language: 'English',
            genres: ['Drama', 'Crime', 'Thriller'],
            network: { name: 'AMC' },
          },
        },
      ],
      totalCount: 3,
      start_date: date,
      end_date: '2027-01-30',
      omitted_year_seasons: 1,
      has_more: true,
      snapshot_age_seconds: 0,
    });
    const text = JSON.stringify(result.content);
    for (const value of [
      'series',
      'English',
      'Drama',
      'AMC',
      'https://www.tvmaze.com/shows/169',
      'https://www.tvmaze.com/episodes/11',
      '2027-01-30',
      'time not announced',
      '1 year-numbered',
      'next_cursor',
      'daily',
      'listed',
      'snapshot_age_seconds',
    ])
      expect(text).toContain(value);
    const last = await runToolContract(findPremieres, {
      cursor: (result.structuredContent as { next_cursor: string }).next_cursor,
      limit: 1,
    });
    expect(last.structuredContent).toMatchObject({
      premieres: [{ id: 1, premiere: 'season' }],
      totalCount: 3,
      has_more: false,
    });
    expect(JSON.stringify(last.content)).toContain('**premiere:** season');
    expect(http().calls).toHaveLength(1);
  });
  it('matches whole channels and country jointly and includes global services', async () => {
    const dual = rawShow({ webChannel: { name: 'Télé+', country: { code: 'GB' } } });
    schedule([
      first(1, { _embedded: { show: dual } }),
      first(2, { season: 2, _embedded: { show: rawShowStreaming() } }),
      first(3, { season: 2027 }),
      first(4, {
        _embedded: { show: rawShow({ network: { name: 'AMC News', country: { code: 'US' } } }) },
      }),
    ]);
    for (const [filter, ids] of [
      [{ country: 'uk', channel: 'Tele Plus', genre: 'DRAMA', premiere: 'series' }, [1]],
      [{ country: 'us', channel: 'Tele Plus' }, []],
      [{ country: 'GB', genre: 'drama', premiere: 'season' }, [2]],
      [{ country: 'US', channel: 'amc' }, [1]],
      [{ country: 'CA', channel: 'Netflix' }, [2]],
      [{ channel: '\u0301' }, []],
    ] as const) {
      const result = await runToolContract(findPremieres, filter);
      expect(result.structuredContent).toMatchObject({
        premieres: ids.map((id) => ({ id })),
        totalCount: ids.length,
      });
      if (!ids.length) expect(JSON.stringify(result.content)).toContain('No matching');
      if ('channel' in filter && filter.channel === 'Tele Plus' && ids.length) {
        expect(result.structuredContent).toMatchObject({ omitted_year_seasons: 0 });
        expect(JSON.stringify(result.content)).toContain('Télé+');
      }
    }
  });
  it('discloses unclassifiable rows and preserves a confirmed year debut at equal bounds', async () => {
    schedule([
      first(1, { _embedded: null }),
      first(2, { airdate: '2027-02-29' }),
      first(3, { airdate: null }),
      first(4, { season: 0 }),
      first(5, { season: 2027, _embedded: { show: rawShow({ premiered: null }) } }),
      first(6, { season: 2027, _embedded: { show: rawShow({ premiered: date }) } }),
    ]);
    const result = await runToolContract(findPremieres, {
      start_date: date,
      end_date: date,
      premiere: 'series',
    });
    expect(result.structuredContent).toMatchObject({
      premieres: [{ id: 6, premiere: 'series' }],
      omitted_year_seasons: 1,
      notice: expect.stringContaining('4 first episode(s)'),
    });
    expect(JSON.stringify(result.content)).toContain('4 first episode(s)');
  });
  it('coalesces callers while resolving today and air times per viewer', async () => {
    schedule([first(1)]);
    const [utc, pacific] = await Promise.all([
      runToolContract(findPremieres, {}),
      runToolContract(findPremieres, { timezone: 'America/Los_Angeles' }),
    ]);
    expect(utc.structuredContent).toMatchObject({
      start_date: date,
      premieres: [{ local_time: '2027-01-02 03:00 UTC' }],
    });
    expect(pacific.structuredContent).toMatchObject({
      start_date: '2026-12-31',
      premieres: [{ local_time: '2027-01-01 19:00 PST' }],
    });
    expect(JSON.stringify(pacific.content)).toContain('2027-01-01 19:00 PST');
    expect(http().calls).toHaveLength(1);
  });
  it('reports a clamp and a past-end cursor independently of a filter miss', async () => {
    schedule(Array.from({ length: 251 }, (_, i) => first(i + 1, { airtime: '' })));
    const capped = await runToolContract(findPremieres, { limit: 300 });
    expect(capped.structuredContent).toMatchObject({
      shown: 250,
      cap: 250,
      totalCount: 251,
      has_more: true,
    });
    expect(JSON.stringify(capped.content)).toContain('exceeds the cap 250');
    const past = await runToolContract(findPremieres, {
      cursor: encodeCursor({ offset: 500, limit: 1 }),
    });
    expect(past.structuredContent).toMatchObject({
      premieres: [],
      totalCount: 251,
      has_more: false,
    });
    expect(JSON.stringify(past.content)).not.toContain('No matching');
  });
  it.each([
    [{ start_date: '2026-12-31' }, 'past_start'],
    [{ end_date: '2026-12-31' }, 'invalid_range'],
    [{ country: 'ZZ' }, 'invalid_country'],
    [{ timezone: 'Mars/Base' }, 'invalid_timezone'],
    [{ start_date: '2027-02-29' }, 'invalid_arguments'],
    [{ end_date: '2027-04-31' }, 'invalid_arguments'],
    [{ country: 'USA' }, 'invalid_arguments'],
    [{ limit: 0 }, 'invalid_arguments'],
  ] as const)('rejects %o before fetching', async (input, reason) => {
    const result = await runToolContract(findPremieres, input);
    expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
    expect(JSON.stringify(result.content)).toContain(reason);
    if (reason === 'past_start')
      expect(JSON.stringify(result.content)).toContain('tvmaze_get_schedule');
    expect(http().calls).toHaveLength(0);
  });
  it('refreshes after a day without sliding expiry on a hit', async () => {
    let id = 0;
    http().route({
      match: url,
      respond: () => Response.json([first(++id, { airdate: '2027-01-02' })]),
    });
    await runToolContract(findPremieres, {});
    vi.setSystemTime(now + 86_399_000);
    const hit = await runToolContract(findPremieres, {});
    expect(hit.structuredContent).toMatchObject({
      snapshot_age_seconds: 86399,
      premieres: [{ id: 1 }],
    });
    vi.setSystemTime(now + 86_400_000);
    const refreshed = await runToolContract(findPremieres, {});
    expect(refreshed.structuredContent).toMatchObject({
      snapshot_age_seconds: 0,
      premieres: [{ id: 2 }],
    });
  });
  it('surfaces a retryable unreadable schedule and permits a fresh load', async () => {
    let calls = 0;
    http().route({ match: url, respond: () => Response.json(++calls === 1 ? {} : []) });
    const failed = await runToolContract(findPremieres, {});
    expect(failed.structuredContent).toMatchObject({
      error: { data: { reason: 'source_unavailable', retryable: true } },
    });
    expect(JSON.stringify(failed.content)).toContain('source_unavailable');
    vi.setSystemTime(now + 1000);
    const empty = await runToolContract(findPremieres, {});
    expect(empty.structuredContent).toMatchObject({ premieres: [], totalCount: 0 });
    expect(JSON.stringify(empty.content)).toContain('No matching');
  });
  it('lets either waiter leave and cancels the load only when both have left', async () => {
    const service = getTvmazeService();
    const started = Promise.withResolvers<AbortSignal>();
    vi.spyOn(service, 'getFullSchedule').mockImplementationOnce(
      ({ signal }) =>
        new Promise((_, reject) => {
          started.resolve(signal);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const a = new AbortController(),
      b = new AbortController();
    const one = premiereCalendar(service, createMockContext({ signal: a.signal }));
    const two = premiereCalendar(service, createMockContext({ signal: b.signal }));
    const signal = await started.promise;
    a.abort();
    await expect(one).rejects.toMatchObject({ name: 'AbortError' });
    expect(signal.aborted).toBe(false);
    b.abort();
    await expect(two).rejects.toMatchObject({ name: 'AbortError' });
    expect(signal.aborted).toBe(true);
    schedule([first(1)]);
    expect((await premiereCalendar(service, createMockContext())).rows).toHaveLength(1);
  });
});
