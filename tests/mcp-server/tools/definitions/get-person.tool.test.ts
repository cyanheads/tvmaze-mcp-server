/**
 * @fileoverview Person search, compact embedded credit projections, paging and errors.
 * @module tests/mcp-server/tools/definitions/get-person.tool.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it, vi } from 'vitest';
import { getPerson } from '@/mcp-server/tools/definitions/get-person.tool.js';
import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import { rawEpisode, rawShow, rawShowSparse } from '../../../fixtures/tvmaze-fixtures.js';
import { errorEnvelope } from '../../../helpers/error-envelope.js';
import {
  TVMAZE_TEST_BASE_URL as BASE,
  installTvmazeToolHarness,
} from '../../../helpers/tvmaze-tool-harness.js';

const getHttp = installTvmazeToolHarness();
const person = {
  id: 1,
  name: 'Mike Vogel',
  url: 'https://www.tvmaze.com/people/1/mike-vogel',
  birthday: '1979-07-17',
  country: { name: 'United States' },
};
const character = {
  id: 1,
  name: 'Dale "Barbie" Barbara',
  url: 'https://www.tvmaze.com/characters/1/under-the-dome-dale-barbie-barbara',
};
const textOf = (result: { content: unknown[] }) =>
  result.content.map((block) => (block as { text: string }).text).join('\n');

describe('tvmaze_get_person', () => {
  function routeCrew() {
    getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
    getHttp().route({
      match: `${BASE}/people/1/crewcredits?embed[]=show`,
      respond: () =>
        Response.json(
          ['2001-01-01', null, '2020-01-01', '2020-01-01', null].map((premiered, i) => ({
            type: `Role ${i}`,
            _embedded: { show: rawShow({ premiered }) },
          })),
        ),
    });
  }

  it('preserves source order for duplicate show credits with sparse dates', async () => {
    routeCrew();
    const result = await runToolContract(getPerson, {
      person_id: 1,
      credit_kind: 'crew',
      show_id: 169,
      limit: 2,
    });
    expect(result.structuredContent).toMatchObject({
      totalCount: 5,
      credits: [{ credit_type: 'Role 0' }, { credit_type: 'Role 1' }],
    });
    expect(textOf(result)).toContain('Showing credits 1');
  });

  it('explains series-level crew coverage even on past-end pages', async () => {
    routeCrew();
    for (const offset of [0, 10]) {
      const result = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: 'crew',
        limit: 1,
        cursor: encodeCursor({ offset, limit: 1 }),
      });
      expect(result.structuredContent).toMatchObject({
        notice: expect.stringContaining('series-level'),
      });
      expect(textOf(result)).toContain('tvmaze_get_cast');
      expect(textOf(result)).toContain('include_crew');
    }
  });

  it('orders filtered crew stably across pages with undated rows last', async () => {
    routeCrew();
    const input = {
      person_id: 1,
      query: ' ',
      credit_kind: 'crew',
      show_id: 169,
      order: 'newest',
    } as const;
    const first = await runToolContract(getPerson, { ...input, limit: 1 });
    expect(first.structuredContent).toMatchObject({
      totalCount: 5,
      credits: [{ credit_type: 'Role 2' }],
    });
    const next = await runToolContract(getPerson, {
      ...input,
      limit: 500,
      cursor: (first.structuredContent as { next_cursor: string }).next_cursor,
    });
    expect(next.structuredContent).toMatchObject({
      credits: [3, 0, 1, 4].map((i) => ({ credit_type: `Role ${i}` })),
      shown: 4,
      cap: 250,
    });
    expect(textOf(next).match(/Role \d/g)).toEqual(['Role 3', 'Role 0', 'Role 1', 'Role 4']);
    const original = await runToolContract(getPerson, { ...input, order: 'source', limit: 1 });
    expect(original.structuredContent).toMatchObject({ credits: [{ credit_type: 'Role 0' }] });
    expect(getHttp().calls).toHaveLength(6);
  });
  it.each(['cast', 'guest'] as const)(
    'orders %s by the relevant source date after filtering',
    async (kind) => {
      getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
      const guest = kind === 'guest';
      const path = guest
        ? 'guestcastcredits?embed[]=episode&embed[]=character'
        : 'castcredits?embed[]=show&embed[]=character';
      getHttp().route({
        match: `${BASE}/people/1/${path}`,
        respond: () =>
          Response.json(
            ['2001-01-01', '2021-01-01', '2022-01-01'].map((date, i) => {
              const id = i === 2 ? 17 : 169;
              const ref = guest
                ? {
                    episode: rawEpisode({
                      airdate: date,
                      _links: { show: { href: `${BASE}/shows/${id}` } },
                    }),
                  }
                : { show: rawShow({ id, premiered: date }) };
              return { _embedded: { ...ref, character: { ...character, name: `Character ${i}` } } };
            }),
          ),
      });
      const result = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: kind,
        show_id: 169,
        order: 'newest',
        limit: 1,
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 2,
        credits: [{ character_name: 'Character 1' }],
      });
      expect(textOf(result)).toContain('Character 1');
    },
  );
  it.each(['source', 'newest'] as const)('rejects order %s in search mode', async (order) => {
    expect((await runToolContract(getPerson, { query: 'Mike', order })).isError).toBe(true);
    expect(getHttp().calls).toHaveLength(0);
  });

  it('keeps guest link parsing bounded across 64 times the input length', async () => {
    let href = '';
    getHttp().route({
      match: `${BASE}/people/1/guestcastcredits?embed[]=episode&embed[]=character`,
      respond: () =>
        Response.json([
          { _embedded: { episode: { ...rawEpisode(), _links: { show: { href } } } } },
        ]),
    });
    const measure = async (length: number) => {
      href = `https://api.tvmaze.com/shows/${'9'.repeat(length)}`;
      const start = process.threadCpuUsage();
      const result = await getTvmazeService().getPersonCredits(1, 'guest', createMockContext());
      const elapsed = process.threadCpuUsage(start);
      expect(result[0]).not.toHaveProperty('show_id');
      return elapsed.user + elapsed.system;
    };
    await measure(5_000);
    const small = await measure(5_000);
    await measure(20_000);
    await measure(80_000);
    const large = await measure(320_000);
    expect(large / Math.max(small, 1)).toBeLessThan(256);
    expect(large).toBeLessThan(2_000_000);
  });
  it('retains cancellation without starting a credit request', async () => {
    const controller = new AbortController();
    getHttp().route({
      match: `${BASE}/people/1`,
      respond: () => {
        controller.abort();
        return Response.json(person);
      },
    });
    const result = await runToolContract(
      getPerson,
      { person_id: 1 },
      { context: { signal: controller.signal } },
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/cancel|abort/i);
    expect(getHttp().calls).toHaveLength(1);
  });
  it.each([
    ['https://api.tvmaze.com/shows/195', 195],
    [`${BASE}/shows/195`, 195],
    ['https://api.tvmaze.com.evil.test/shows/195', undefined],
    ['https://user@api.tvmaze.com/shows/195', undefined],
    ['https://api.tvmaze.com/shows/195/extra', undefined],
    ['https://api.tvmaze.com/shows/0', undefined],
    ['not a URL', undefined],
  ])('projects only a trusted exact guest show link: %s', async (href, expected) => {
    getHttp().route({ match: `${BASE}/people/1`, respond: Response.json(person) });
    getHttp().route({
      match: `${BASE}/people/1/guestcastcredits?embed[]=episode&embed[]=character`,
      respond: Response.json([
        {
          _embedded: {
            episode: { ...rawEpisode(), _links: { show: { href, name: 'Bates Motel' } } },
          },
        },
      ]),
    });
    const result = await runToolContract(getPerson, { person_id: 1, credit_kind: 'guest' });
    expect(result.isError).toBeFalsy();
    expect(
      (result.structuredContent as { credits: Array<{ show_id?: number }> }).credits[0]?.show_id,
    ).toBe(expected);
    expect(getHttp().calls).toHaveLength(2);
  });

  it('uses the selected input id for credits rather than a response-controlled path', async () => {
    getHttp().route({ match: `${BASE}/people/1`, respond: Response.json({ ...person, id: 999 }) });
    getHttp().route({
      match: `${BASE}/people/1/castcredits?embed[]=show&embed[]=character`,
      respond: Response.json([]),
    });
    const result = await runToolContract(getPerson, { person_id: 1 });
    expect(result.isError).toBeFalsy();
    expect(getHttp().calls.map((call) => call.request.url)).toEqual([
      `${BASE}/people/1`,
      `${BASE}/people/1/castcredits?embed[]=show&embed[]=character`,
    ]);
  });

  it('clamps a full credit page and continues with the current call limit', async () => {
    getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
    getHttp().route({
      match: `${BASE}/people/1/castcredits?embed[]=show&embed[]=character`,
      respond: () =>
        Response.json(
          Array.from({ length: 300 }, (_, index) => ({
            _embedded: { show: rawShow({ id: index + 1 }) },
          })),
        ),
    });
    const first = await runToolContract(getPerson, { person_id: 1, limit: 500 });
    expect(first.structuredContent).toMatchObject({
      shown: 250,
      cap: 250,
      totalCount: 300,
      has_more: true,
    });
    const next = await runToolContract(getPerson, {
      person_id: 1,
      limit: 3,
      cursor: (first.structuredContent as { next_cursor: string }).next_cursor,
    });
    expect(next.structuredContent).toMatchObject({
      credits: [{ show_id: 251 }, { show_id: 252 }, { show_id: 253 }],
      shown: 3,
      cap: 3,
    });
  });

  it('maps search retry exhaustion and recovery on both surfaces', async () => {
    getHttp().route({
      match: `${BASE}/search/people?q=Mike`,
      respond: () => new Response('Unavailable', { status: 503 }),
    });
    vi.useFakeTimers();
    try {
      const pending = runToolContract(getPerson, { query: 'Mike' });
      await vi.advanceTimersByTimeAsync(35_000);
      const result = await pending;
      expect(errorEnvelope(result.structuredContent).error).toMatchObject({
        data: {
          reason: 'person_search_unavailable',
          retryable: true,
          recovery: { hint: expect.stringContaining('Wait') },
        },
      });
      expect(textOf(result)).toContain('person_search_unavailable');
      expect(getHttp().calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([0, 1, 2, 10])('returns %i candidates without selecting one', async (count) => {
    getHttp().route({
      match: `${BASE}/search/people?q=Mike`,
      respond: Response.json(
        Array.from({ length: count }, (_, i) => ({
          score: 1 / (i + 1),
          person: { ...person, id: i + 1 },
        })),
      ),
    });
    const result = await runToolContract(getPerson, { query: ' Mike ' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      kind: 'search',
      totalCount: count,
      effectiveQuery: 'Mike',
    });
    expect(result.structuredContent).not.toHaveProperty('person');
    const body = result.structuredContent as { candidates: unknown[]; notice: string };
    expect(body.candidates).toHaveLength(count);
    expect(textOf(result)).toContain(count ? 'Mike Vogel' : 'No person matched');
    if (count === 10) expect(body.notice).toContain('may have capped');
    expect(getHttp().calls).toHaveLength(1);
  });

  it('keeps namesakes in source order with independent dates and scores', async () => {
    const john = {
      id: 89_143,
      name: 'John Smith',
      url: 'https://www.tvmaze.com/people/89143/john-smith',
      birthday: '1931-03-06',
      deathday: '1995-01-25',
    };
    getHttp().route({
      match: `${BASE}/search/people?q=John%20Smith`,
      respond: Response.json([
        {
          score: 1,
          person: {
            ...john,
            id: 357_577,
            url: 'https://www.tvmaze.com/people/357577/john-smith',
            birthday: null,
            deathday: null,
          },
        },
        { score: 0.9, person: john },
      ]),
    });
    const search = await runToolContract(getPerson, { query: 'John Smith' });
    expect(search.structuredContent).toMatchObject({
      candidates: [
        { id: 357_577, match_score: 1 },
        { id: 89_143, match_score: 0.9, birthday: '1931-03-06' },
      ],
    });
    expect(search.structuredContent).not.toHaveProperty('candidates.0.birthday');
    expect(search.structuredContent).not.toHaveProperty('candidates.0.deathday');
    expect(search.structuredContent).toHaveProperty('candidates.1.deathday', '1995-01-25');
    expect(textOf(search)).toContain('**birthday:** Not available\n**deathday:** Not available');
    expect(textOf(search)).toContain('**birthday:** 1931-03-06\n**deathday:** 1995-01-25');
    expect(getHttp().calls).toHaveLength(1);

    getHttp().route({ match: `${BASE}/people/89143`, respond: Response.json(john) });
    getHttp().route({
      match: `${BASE}/people/89143/castcredits?embed[]=show&embed[]=character`,
      respond: Response.json([]),
    });
    const selected = await runToolContract(getPerson, { person_id: 89_143 });
    expect(selected.structuredContent).toMatchObject({
      person: { id: 89_143, birthday: '1931-03-06', deathday: '1995-01-25' },
      credits: [],
    });
    expect(textOf(selected)).toContain('**birthday:** 1931-03-06\n**deathday:** 1995-01-25');
    expect(getHttp().calls).toHaveLength(3);
  });

  it('keeps a death date without a birthday and omits blank dates', async () => {
    getHttp().route({
      match: `${BASE}/search/people?q=Andrew`,
      respond: Response.json([
        {
          score: 1,
          person: {
            id: 403,
            name: 'Andrew Dunbar',
            url: 'https://www.tvmaze.com/people/403/andrew-dunbar',
            deathday: '2019-12-24',
          },
        },
        {
          score: 0.8,
          person: {
            id: 2,
            name: 'Andrew',
            url: 'https://www.tvmaze.com/people/2',
            birthday: ' ',
            deathday: ' ',
          },
        },
      ]),
    });
    const result = await runToolContract(getPerson, { query: 'Andrew' });
    expect(result.structuredContent).toHaveProperty('candidates.0.deathday', '2019-12-24');
    expect(result.structuredContent).not.toHaveProperty('candidates.0.birthday');
    expect(result.structuredContent).not.toHaveProperty('candidates.1.birthday');
    expect(result.structuredContent).not.toHaveProperty('candidates.1.deathday');
    expect(textOf(result)).toContain('**birthday:** Not available\n**deathday:** 2019-12-24');
    expect(textOf(result)).toContain('**birthday:** Not available\n**deathday:** Not available');
  });

  it.each(['cast', 'guest', 'crew'] as const)(
    'projects %s embeds without hydration, including sparse rows',
    async (kind) => {
      const route =
        kind === 'guest'
          ? 'guestcastcredits?embed[]=episode&embed[]=character'
          : kind === 'crew'
            ? 'crewcredits?embed[]=show'
            : 'castcredits?embed[]=show&embed[]=character';
      const embedded =
        kind === 'guest'
          ? {
              episode: {
                ...rawEpisode({ season: 0, number: 0, airdate: '2005-11-30' }),
                _links: { show: { href: 'https://api.tvmaze.com/shows/195', name: 'Bates Motel' } },
              },
              character,
            }
          : {
              show: rawShow({ premiered: '2008-01-20', ended: '2019-10-11', status: 'Ended' }),
              ...(kind === 'cast' ? { character } : {}),
            };
      const sparse =
        kind === 'guest'
          ? { episode: rawEpisode({ number: null, airdate: '' }) }
          : {
              show: rawShow({
                premiered: null,
                ended: '',
                status: null,
                network: null,
                webChannel: null,
                rating: { average: null },
              }),
            };
      getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
      getHttp().route({
        match: `${BASE}/people/1/${route}`,
        respond: () =>
          Response.json([
            {
              _embedded: embedded,
              self: false,
              voice: true,
              ...(kind === 'crew' ? { type: 'Co-Executive Producer' } : {}),
            },
            {},
            { _embedded: sparse },
          ]),
      });
      const first = await runToolContract(getPerson, { person_id: 1, credit_kind: kind, limit: 1 });
      expect(getHttp().calls.map((call) => call.request.url)).toEqual([
        `${BASE}/people/1`,
        `${BASE}/people/1/${route}`,
      ]);
      expect(first.structuredContent).toMatchObject({
        kind: 'person',
        person: { id: 1 },
        credit_kind: kind,
        totalCount: 3,
        has_more: true,
      });
      const body = first.structuredContent as {
        credits: Record<string, unknown>[];
        next_cursor: string;
      };
      expect(body.credits[0]).not.toHaveProperty('summary');
      expect(body.credits[0]).toMatchObject({ show_id: kind === 'guest' ? 195 : 169 });
      if (kind === 'guest') {
        expect(body.credits[0]).toMatchObject({
          episode_id: 11,
          show_url: 'https://www.tvmaze.com/shows/195',
          season: 0,
          episode_number: 0,
          airdate: '2005-11-30',
        });
        expect(body.credits[0]).not.toHaveProperty('channel');
        expect(body.credits[0]).not.toHaveProperty('channel_type');
        expect(body.credits[0]).not.toHaveProperty('rating');
      } else {
        expect(body.credits[0]).toMatchObject({
          show_premiered: '2008-01-20',
          show_ended: '2019-10-11',
          show_status: 'Ended',
          channel: 'AMC',
          channel_type: 'network',
          rating: 9.3,
        });
        expect(body.credits[0]).not.toHaveProperty('channel_country');
        expect(body.credits[0]).not.toHaveProperty('network');
        expect(body.credits[0]).not.toHaveProperty('web_channel');
      }
      expect(textOf(first)).toContain(
        kind === 'guest' ? '**airdate:** 2005-11-30' : '**show_premiered:** 2008-01-20',
      );
      expect(textOf(first)).toContain(
        kind === 'guest' ? '**channel:** Not available' : '**channel:** AMC',
      );
      expect(textOf(first)).toContain(
        kind === 'guest' ? '**channel_type:** Not available' : '**channel_type:** network',
      );
      expect(textOf(first)).toContain(
        kind === 'guest' ? '**rating:** Not available' : '**rating:** 9.3',
      );
      expect(textOf(first)).toContain('**show_id:**');
      const next = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: kind,
        cursor: body.next_cursor,
        limit: 500,
      });
      expect(next.structuredContent).toMatchObject({
        credits: [{}, expect.any(Object)],
        shown: 2,
        cap: 250,
        has_more: false,
      });
      const [absent, incomplete] = (next.structuredContent as typeof body).credits;
      expect(absent).toEqual({});
      for (const field of [
        'episode_number',
        'airdate',
        'show_premiered',
        'show_ended',
        'show_status',
        'channel',
        'channel_type',
        'rating',
      ])
        expect(incomplete).not.toHaveProperty(field);
      expect(textOf(next)).toContain('returned 2 credits');
      const past = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: kind,
        cursor: encodeCursor({ offset: 10, limit: 1 }),
        limit: 500,
      });
      expect(past.structuredContent).toMatchObject({
        credits: [],
        totalCount: 3,
        shown: 0,
        has_more: false,
      });
      expect((past.structuredContent as { notice: string }).notice).not.toContain('No ');
      expect(getHttp().calls).toHaveLength(6);
    },
  );

  it('accepts blank query with an id and returns empty credits honestly', async () => {
    getHttp().route({
      match: `${BASE}/people/1`,
      respond: Response.json({ id: 1, name: 'Sparse', url: person.url }),
    });
    getHttp().route({
      match: `${BASE}/people/1/castcredits?embed[]=show&embed[]=character`,
      respond: Response.json([]),
    });
    const result = await runToolContract(getPerson, { query: ' ', person_id: 1, limit: 500 });
    expect(result.structuredContent).toMatchObject({
      person: { name: 'Sparse' },
      credits: [],
      totalCount: 0,
      shown: 0,
      cap: 250,
    });
    expect(textOf(result)).toContain('No cast credits');
    expect(result.structuredContent).not.toHaveProperty('person.deathday');
    expect(textOf(result)).toContain('**deathday:** Not available');
  });

  it('returns person_not_found and recovery on both surfaces without fetching credits', async () => {
    getHttp().route({
      match: `${BASE}/people/999`,
      respond: new Response('null', { status: 404 }),
    });
    const result = await runToolContract(getPerson, { person_id: 999 });
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'person_not_found', recovery: { hint: expect.stringContaining('query') } },
    });
    expect(textOf(result)).toContain('person_not_found');
    expect(getHttp().calls).toHaveLength(1);
  });

  it.each([
    {},
    { query: ' ' },
    { query: 'Mike', person_id: 1 },
    { query: 'Mike', credit_kind: 'cast' as const },
    { query: 'Mike', show_id: 84 },
    { query: 'Mike', limit: 50 },
    { query: 'Mike', cursor: '' },
    { person_id: 0 },
    { person_id: 1, show_id: 0 },
    { person_id: 1, show_id: -5 },
    { person_id: 1, show_id: 1.5 },
    { person_id: 1, limit: 0 },
    { person_id: 1, limit: 1.5 },
  ])('rejects invalid selection %j before fetching', async (input) => {
    const result = await runToolContract(getPerson, input);
    expect(result.isError).toBe(true);
    expect(getHttp().calls).toHaveLength(0);
  });

  it('names show_id in the query-mode validation error (#29)', async () => {
    const result = await runToolContract(getPerson, { query: 'Mike', show_id: 84 });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain('show_id');
    expect(text).toContain('require person_id');
    expect(getHttp().calls).toHaveLength(0);
  });

  it('declares explicit TVmaze Get Person title (#30)', () => {
    expect(getPerson.title).toBe('TVmaze Get Person');
  });

  describe('channel, channel_type, and rating on cast and crew credits (#31)', () => {
    it('projects network, web_channel, dual-carrier, sparse, and unrated rows at parity on both surfaces', async () => {
      getHttp().route({
        match: `${BASE}/people/39582`,
        respond: Response.json({
          id: 39_582,
          name: 'Ben Stiller',
          url: 'https://www.tvmaze.com/people/39582/ben-stiller',
        }),
      });
      getHttp().route({
        match: `${BASE}/people/39582/crewcredits?embed[]=show`,
        respond: Response.json([
          {
            type: 'Executive Producer',
            _embedded: {
              show: rawShow({
                id: 1728,
                name: 'Big Time in Hollywood, FL',
                rating: { average: 7.6 },
                network: {
                  id: 23,
                  name: 'Comedy Central',
                  country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
                },
                webChannel: null,
              }),
            },
          },
          {
            type: 'Executive Producer',
            _embedded: {
              show: rawShow({
                id: 6778,
                name: 'The Birthday Boys',
                rating: { average: null },
                network: {
                  id: 65,
                  name: 'IFC',
                  country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
                },
                webChannel: null,
              }),
            },
          },
          {
            type: 'Executive Producer',
            _embedded: {
              show: rawShow({
                id: 44_933,
                name: 'Severance',
                rating: { average: 7.7 },
                network: null,
                webChannel: { id: 310, name: 'Apple TV', country: null },
              }),
            },
          },
          {
            type: 'Executive Producer',
            _embedded: {
              show: rawShow({
                id: 27_845,
                name: 'Breaking Bad: Original Minisodes',
                rating: { average: 7 },
                network: {
                  id: 20,
                  name: 'AMC',
                  country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
                },
                webChannel: {
                  id: 142,
                  name: 'AMC.com',
                  country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
                },
              }),
            },
          },
          {
            type: 'Executive Producer',
            _embedded: {
              show: rawShowSparse({
                id: 99_001,
                name: 'Unattached Pilot',
                network: { id: 1, name: '  ', country: null },
                webChannel: null,
              }),
            },
          },
        ]),
      });

      const result = await runToolContract(getPerson, { person_id: 39_582, credit_kind: 'crew' });
      expect(result.isError).toBeFalsy();
      expect(getHttp().calls).toHaveLength(2);
      const credits = (result.structuredContent as { credits: Record<string, unknown>[] }).credits;
      expect(credits).toHaveLength(5);
      expect(credits[0]).toMatchObject({
        show_id: 1728,
        channel: 'Comedy Central',
        channel_type: 'network',
        rating: 7.6,
      });
      expect(credits[1]).toMatchObject({
        show_id: 6778,
        channel: 'IFC',
        channel_type: 'network',
      });
      expect(credits[1]).not.toHaveProperty('rating');
      expect(credits[2]).toMatchObject({
        show_id: 44_933,
        channel: 'Apple TV',
        channel_type: 'web_channel',
        rating: 7.7,
      });
      expect(credits[3]).toMatchObject({
        show_id: 27_845,
        channel: 'AMC.com',
        channel_type: 'web_channel',
        rating: 7,
      });
      expect(credits[4]).not.toHaveProperty('channel');
      expect(credits[4]).not.toHaveProperty('channel_type');
      expect(credits[4]).not.toHaveProperty('rating');
      for (const row of credits) {
        expect(row).not.toHaveProperty('channel_country');
        expect(row).not.toHaveProperty('network');
        expect(row).not.toHaveProperty('web_channel');
      }

      const text = textOf(result);
      expect(text).toContain('**channel:** Comedy Central');
      expect(text).toContain('**channel_type:** network');
      expect(text).toContain('**rating:** 7.6');
      expect(text).toContain('**channel:** Apple TV');
      expect(text).toContain('**channel_type:** web_channel');
      expect(text).toContain('**rating:** 7.7');
      expect(text).toContain('**channel:** AMC.com');
      expect(text).toContain('**rating:** 7\n');
      expect(text).toContain('**channel:** Not available');
      expect(text).toContain('**channel_type:** Not available');
      expect(text).toContain('**rating:** Not available');
    });
  });

  describe('show_id filter before paging (#29)', () => {
    it.each(['cast', 'guest', 'crew'] as const)(
      'filters %s credits by show_id before paging, preserving order and duplicates with zero extra requests',
      async (kind) => {
        const route =
          kind === 'guest'
            ? 'guestcastcredits?embed[]=episode&embed[]=character'
            : kind === 'crew'
              ? 'crewcredits?embed[]=show'
              : 'castcredits?embed[]=show&embed[]=character';
        const makeRow = (showId: number, tag: string) =>
          kind === 'guest'
            ? {
                _embedded: {
                  episode: {
                    ...rawEpisode({ id: Number(`${showId}${tag.length}`), name: tag }),
                    _links: { show: { href: `https://api.tvmaze.com/shows/${showId}`, name: tag } },
                  },
                },
              }
            : {
                ...(kind === 'crew' ? { type: tag } : {}),
                _embedded: {
                  show: rawShow({ id: showId, name: tag }),
                  ...(kind === 'cast' ? { character: { ...character, name: tag } } : {}),
                },
              };
        const untrustedRow =
          kind === 'guest'
            ? {
                _embedded: {
                  episode: {
                    ...rawEpisode({ id: 9999 }),
                    _links: {
                      show: { href: 'https://api.tvmaze.com.evil.test/shows/84', name: 'Spoof' },
                    },
                  },
                },
              }
            : {};

        getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
        getHttp().route({
          match: `${BASE}/people/1/${route}`,
          respond: () =>
            Response.json([
              makeRow(10, 'Other A'),
              makeRow(84, 'First'),
              untrustedRow,
              {},
              makeRow(84, 'Second'),
              makeRow(20, 'Other B'),
              makeRow(84, 'Third'),
            ]),
        });

        const page1 = await runToolContract(getPerson, {
          person_id: 1,
          credit_kind: kind,
          show_id: 84,
          limit: 2,
        });
        expect(page1.isError).toBeFalsy();
        expect(getHttp().calls).toHaveLength(2);
        expect(page1.structuredContent).toMatchObject({
          kind: 'person',
          credit_kind: kind,
          totalCount: 3,
          shown: 2,
          cap: 2,
          truncated: true,
          has_more: true,
        });
        expect(page1.structuredContent).not.toHaveProperty('show_id');
        const body1 = page1.structuredContent as {
          credits: Array<{
            show_id?: number;
            character_name?: string;
            credit_type?: string;
            episode_name?: string;
          }>;
          next_cursor: string;
        };
        expect(body1.credits.map((c) => c.show_id)).toEqual([84, 84]);
        expect(
          body1.credits.map((c) =>
            kind === 'guest' ? c.episode_name : kind === 'crew' ? c.credit_type : c.character_name,
          ),
        ).toEqual(['First', 'Second']);
        expect(textOf(page1)).toContain('**show_id:** 84');

        const page2 = await runToolContract(getPerson, {
          person_id: 1,
          credit_kind: kind,
          show_id: 84,
          cursor: body1.next_cursor,
          limit: 500,
        });
        expect(page2.isError).toBeFalsy();
        expect(page2.structuredContent).toMatchObject({
          totalCount: 3,
          shown: 1,
          cap: 250,
          has_more: false,
        });
        const body2 = page2.structuredContent as typeof body1 & { notice: string };
        expect(
          body2.credits.map((c) =>
            kind === 'guest' ? c.episode_name : kind === 'crew' ? c.credit_type : c.character_name,
          ),
        ).toEqual(['Third']);
        expect(body2.notice).toContain('exceeds the cap 250');

        const past = await runToolContract(getPerson, {
          person_id: 1,
          credit_kind: kind,
          show_id: 84,
          cursor: encodeCursor({ offset: 10, limit: 2 }),
        });
        expect(past.structuredContent).toMatchObject({
          credits: [],
          totalCount: 3,
          has_more: false,
        });
        if (kind === 'crew') {
          expect(past.structuredContent).toHaveProperty(
            'notice',
            'Crew credits are series-level. For episode directors and writers, call tvmaze_get_cast with scope "episode" or "season" and include_crew: true.',
          );
        } else {
          expect(past.structuredContent).not.toHaveProperty('notice');
        }
      },
    );

    it('accepts blank query with person_id and show_id', async () => {
      getHttp().route({ match: `${BASE}/people/1`, respond: Response.json(person) });
      getHttp().route({
        match: `${BASE}/people/1/castcredits?embed[]=show&embed[]=character`,
        respond: Response.json([{ _embedded: { show: rawShow({ id: 84 }) } }]),
      });
      const result = await runToolContract(getPerson, { query: '  ', person_id: 1, show_id: 84 });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ totalCount: 1, credits: [{ show_id: 84 }] });
    });

    it('suggests omitting show_id on zero matches only when other credits exist for that credit_kind', async () => {
      getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
      getHttp().route({
        match: `${BASE}/people/1/guestcastcredits?embed[]=episode&embed[]=character`,
        respond: () =>
          Response.json([
            {
              _embedded: {
                episode: {
                  ...rawEpisode(),
                  _links: { show: { href: 'https://api.tvmaze.com/shows/169', name: 'Other' } },
                },
              },
            },
          ]),
      });

      const result = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: 'guest',
        show_id: 999_999,
        limit: 500,
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        credits: [],
        totalCount: 0,
        shown: 0,
        cap: 250,
        has_more: false,
      });
      const notice = (result.structuredContent as { notice: string }).notice;
      expect(notice).toContain('999999');
      expect(notice).toContain('Omit show_id');
      expect(notice).toContain('credit_kind');
      expect(notice).toContain('exceeds the cap 250');
      expect(textOf(result)).toContain('999999');
      expect(textOf(result)).toContain('Omit show_id');
    });

    it('does not suggest omitting show_id when the person has zero credits of that credit_kind', async () => {
      getHttp().route({ match: `${BASE}/people/1`, respond: () => Response.json(person) });
      getHttp().route({
        match: `${BASE}/people/1/crewcredits?embed[]=show`,
        respond: () => Response.json([]),
      });

      const result = await runToolContract(getPerson, {
        person_id: 1,
        credit_kind: 'crew',
        show_id: 999_999,
        limit: 500,
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        credits: [],
        totalCount: 0,
        shown: 0,
        cap: 250,
        has_more: false,
      });
      const notice = (result.structuredContent as { notice: string }).notice;
      expect(notice).toContain('999999');
      expect(notice).toContain('credit_kind');
      expect(notice).toContain('exceeds the cap 250');
      expect(notice).not.toMatch(/omit show_id|remove show_id/i);
      expect(notice).toContain('no series-level crew credits recorded');
      expect(textOf(result)).toContain('series-level');
      expect(textOf(result)).toContain('999999');
      expect(textOf(result)).not.toMatch(/omit show_id|remove show_id/i);
    });
  });

  it('advertises one flat serializable input object', () => {
    const schema = z.toJSONSchema(getPerson.input);
    expect(schema.type).toBe('object');
    expect(schema).not.toHaveProperty('oneOf');
  });
});
