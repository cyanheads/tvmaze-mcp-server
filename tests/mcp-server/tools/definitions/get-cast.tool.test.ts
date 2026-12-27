/**
 * @fileoverview Tests for tvmaze_get_cast — show-scope cast/crew (with the
 * differing cast vs crew shapes), episode-scope guest cast, zero-hit notices,
 * and the show_not_found / episode_not_found error contract.
 * @module tests/mcp-server/tools/definitions/get-cast.tool.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it } from 'vitest';

import { getCast } from '@/mcp-server/tools/definitions/get-cast.tool.js';
import {
  rawCastCredit,
  rawCastCredits,
  rawCrewCredit,
  rawCrewCredits,
  rawEpisode,
  rawEpisodeSpecial,
  rawGuestCrewCredit,
  rawSeason,
  rawShow,
  tvmazeErrorBody,
} from '../../../fixtures/tvmaze-fixtures.js';
import { errorEnvelope } from '../../../helpers/error-envelope.js';
import {
  installTvmazeToolHarness,
  TVMAZE_TEST_BASE_URL,
} from '../../../helpers/tvmaze-tool-harness.js';

const getHttp = installTvmazeToolHarness();

describe('tvmaze_get_cast', () => {
  function showRoutes(
    cast: ReturnType<typeof rawCastCredits>,
    crew: ReturnType<typeof rawCrewCredits>,
  ) {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=cast`,
      respond: () => Response.json(rawShow({ _embedded: { cast } })),
    });
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=cast&embed[]=crew`,
      respond: () => Response.json(rawShow({ _embedded: { cast, crew } })),
    });
  }
  it('matches folded Latin names without losing spelling or treating + as a word', async () => {
    const person = { ...rawCastCredit().person, name: 'Álvaro  Mørte–D’Æß+' };
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=cast`,
      respond: () => Response.json(rawShow({ _embedded: { cast: [rawCastCredit({ person })] } })),
    });
    const input = { scope: 'show', show_id: 169 } as const;
    const result = await runToolContract(getCast, { ...input, name: "ALVARO Morte-D'Aess+" });
    expect(result.structuredContent).toMatchObject({
      cast: [{ person_name: person.name }],
      cast_total: 1,
    });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Álvaro') });
    for (const name of ['Morte Plus', '´', 'Aess plus']) {
      const miss = await runToolContract(getCast, { ...input, name });
      expect(miss.structuredContent).toMatchObject({ cast: [], totalCount: 0 });
    }
  });
  it('finds crew-only roles, keeps crew present, and suggests crew only when excluded', async () => {
    showRoutes([rawCastCredit({ character: null })], [rawCrewCredit()]);
    const missing = await runToolContract(getCast, {
      scope: 'show',
      show_id: 169,
      name: 'executive',
    });
    expect(missing.structuredContent).toMatchObject({
      cast: [],
      cast_total: 0,
      totalCount: 0,
      notice: expect.stringContaining('include_crew: true'),
    });
    expect(getHttp().calls).toHaveLength(1);
    const result = await runToolContract(getCast, {
      scope: 'show',
      show_id: 169,
      name: 'executive',
      include_crew: true,
    });
    expect(result.structuredContent).toMatchObject({
      cast: [],
      crew: [{ credit_type: 'Executive Producer' }],
      cast_total: 0,
      crew_total: 1,
      totalCount: 1,
    });
    const person = await runToolContract(getCast, { scope: 'show', show_id: 169, name: 'BRYAN' });
    expect(person.structuredContent).toMatchObject({
      cast: [{ person_name: 'Bryan Cranston' }],
      totalCount: 1,
    });
    const past = await runToolContract(getCast, {
      scope: 'show',
      show_id: 169,
      name: 'BRYAN',
      cursor: encodeCursor({ offset: 10, limit: 1 }),
    });
    expect(past.structuredContent).toMatchObject({ cast: [], totalCount: 1 });
    expect(past.structuredContent).not.toHaveProperty('notice');
  });
  it.each(['show', 'episode'] as const)(
    'filters %s credits before splitting cast and crew pages',
    async (scope) => {
      const cast = [
        rawCastCredit(),
        rawCastCredit({
          person: { id: 2, name: 'Other', url: 'https://x/2' },
          character: { id: 2, name: 'Other', url: 'https://x/c2' },
        }),
      ];
      const crew = [rawCrewCredit({ type: 'Walter director' })];
      if (scope === 'show') {
        showRoutes(cast, crew);
      } else {
        getHttp().route({
          match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast&embed[]=guestcrew`,
          respond: () =>
            Response.json({
              ...rawEpisode(),
              _embedded: {
                guestcast: cast,
                guestcrew: [rawGuestCrewCredit({ guestCrewType: 'Walter director' })],
              },
            }),
        });
      }
      const subject = scope === 'show' ? { scope, show_id: 169 } : { scope, episode_id: 11 };
      const input = { ...subject, include_crew: true, name: ' WALTER ', limit: 1 };
      const first = await runToolContract(getCast, input);
      expect(first.structuredContent).toMatchObject({
        cast: [{ character_name: 'Walter White' }],
        crew: [],
        cast_total: 1,
        crew_total: 1,
        totalCount: 2,
      });
      const next = await runToolContract(getCast, {
        ...input,
        cursor: (first.structuredContent as { next_cursor: string }).next_cursor,
      });
      expect(next.structuredContent).toMatchObject({
        cast: [],
        crew: [{ credit_type: 'Walter director' }],
        totalCount: 2,
      });
      const miss = await runToolContract(getCast, { ...input, name: 'missing' });
      expect(miss.structuredContent).toMatchObject({
        cast_total: 0,
        crew_total: 0,
        totalCount: 0,
        notice: expect.stringContaining('No credits match'),
      });
      expect((miss.structuredContent as { notice: string }).notice).not.toContain(
        'No cast is recorded',
      );
      const blank = await runToolContract(getCast, { ...input, name: ' ', limit: 50 });
      expect(blank.structuredContent).toMatchObject({ cast_total: 2, crew_total: 1 });
    },
  );
  it.each(['show', 'episode'] as const)(
    'clamps oversized %s pages with honest short and past-end counts',
    async (scope) => {
      const path = scope === 'show' ? '/shows/169?embed[]=cast' : '/episodes/11?embed[]=guestcast';
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}${path}`,
        respond: () =>
          Response.json(
            scope === 'show'
              ? rawShow({ _embedded: { cast: rawCastCredits(3) } })
              : rawEpisode({ _embedded: { guestcast: rawCastCredits(3) } }),
          ),
      });
      const subject = scope === 'show' ? { scope, show_id: 169 } : { scope, episode_id: 11 };
      for (const offset of [0, 500]) {
        const result = await runToolContract(getCast, {
          ...subject,
          limit: 500,
          cursor: encodeCursor({ offset, limit: 2 }),
        });
        const shown = offset === 0 ? 3 : 0;
        expect(result.structuredContent).toMatchObject({
          shown,
          cap: 250,
          has_more: false,
          totalCount: 3,
        });
        expect(result.structuredContent).not.toHaveProperty('truncated');
        expect(
          result.content.map((block) => (block as { text: string }).text).join('\n'),
        ).toContain(`returned ${shown} credits`);
      }
    },
  );
  it('lists the main cast for scope "show" without crew by default', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=cast`,
      respond: Response.json(rawShow({ _embedded: { cast: [rawCastCredit()] } })),
    });

    const result = await runToolContract(getCast, { scope: 'show', show_id: 169 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      cast: [{ person_name: 'Bryan Cranston', character_name: 'Walter White' }],
      scope: 'show',
      subject_id: 169,
      totalCount: 1,
    });
    expect(result.structuredContent).not.toHaveProperty('crew');
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('## Cast');
    expect(text).toContain('Bryan Cranston');
    expect(text).not.toContain('## Crew');
  });

  it('includes crew (different shape: no character/self/voice) when include_crew is set', async () => {
    showRoutes([rawCastCredit()], [rawCrewCredit()]);
    const result = await runToolContract(getCast, {
      scope: 'show',
      show_id: 169,
      include_crew: true,
    });
    expect(result.structuredContent).toMatchObject({
      cast: [{ person_name: 'Bryan Cranston' }],
      crew: [{ person_name: 'Vince Gilligan', credit_type: 'Executive Producer' }],
      totalCount: 2,
    });
    const crewRow = (result.structuredContent as { crew: Array<Record<string, unknown>> }).crew[0];
    expect(crewRow).not.toHaveProperty('character_name');
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('## Crew');
    expect(text).toContain('Vince Gilligan');
  });

  it('omits untrusted parent details on an episode without embeds', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
      respond: Response.json(
        rawEpisode({
          _links: { show: { href: 'https://invalid.test/shows/1', name: 'Untrusted' } },
        }),
      ),
    });
    const result = await runToolContract(getCast, { scope: 'episode', episode_id: 11 });
    expect(result.structuredContent).toMatchObject({ cast: [], subject: { name: 'Pilot' } });
    expect(result.structuredContent).not.toHaveProperty('subject.show_id');
    expect(result.structuredContent).not.toHaveProperty('subject.show_name');
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('## Pilot') });
    expect(getHttp().calls).toHaveLength(1);
  });

  describe('season guest credits', () => {
    const input = { scope: 'season', show_id: 169, season: 1 } as const;
    const profile = `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=seasons`;
    const episodes = `${TVMAZE_TEST_BASE_URL}/seasons/1/episodes?embed[]=guestcast`;
    function routeProfile() {
      getHttp().route({
        match: profile,
        respond: () => Response.json(rawShow({ _embedded: { seasons: [rawSeason()] } })),
      });
    }
    it('preserves episode order, specials and attribution across the crew boundary', async () => {
      routeProfile();
      const both = {
        guestcast: [rawCastCredit()],
        guestcrew: [rawGuestCrewCredit({ guestCrewType: 'Diréctor' })],
      };
      getHttp().route({
        match: `${episodes}&embed[]=guestcrew`,
        respond: () =>
          Response.json([
            rawEpisode({ _embedded: both }),
            rawEpisodeSpecial({ season: 1, number: null, airdate: null, _embedded: both }),
          ]),
      });
      const args = { ...input, include_crew: true, limit: 3 };
      const result = await runToolContract(getCast, args);
      expect(result.structuredContent).toMatchObject({
        subject_id: 1,
        subject: {
          name: 'Breaking Bad',
          show_id: 169,
          season: 1,
          url: 'https://www.tvmaze.com/seasons/1/breaking-bad-season-1',
        },
        cast: [
          { episode_id: 11, episode_number: 1, episode_name: 'Pilot', airdate: '2008-01-20' },
          { episode_id: 12, episode_type: 'significant_special' },
        ],
        crew: [{ episode_id: 11, credit_type: 'Diréctor' }],
        cast_total: 2,
        crew_total: 2,
        totalCount: 4,
      });
      expect(result.structuredContent).not.toHaveProperty('cast.1.episode_number');
      expect(result.structuredContent).not.toHaveProperty('cast.1.airdate');
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining('Breaking Bad — Season 1'),
      });
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining('A Christmas Special'),
      });
      expect(getHttp().calls).toHaveLength(2);
      const next = await runToolContract(getCast, {
        ...args,
        cursor: (result.structuredContent as { next_cursor: string }).next_cursor,
        limit: 500,
      });
      expect(next.structuredContent).toMatchObject({
        cast: [],
        crew: [{ episode_id: 12 }],
        cap: 250,
        shown: 1,
        has_more: false,
      });
      const roles = await runToolContract(getCast, { ...args, name: 'director' });
      expect(roles.structuredContent).toMatchObject({ cast: [], crew_total: 2, totalCount: 2 });
      const miss = await runToolContract(getCast, { ...args, name: 'Pilot' });
      expect(miss.structuredContent).toMatchObject({
        totalCount: 0,
        notice: expect.stringContaining('No credits match'),
      });
      const past = await runToolContract(getCast, {
        ...args,
        cursor: encodeCursor({ offset: 50, limit: 1 }),
      });
      expect(past.structuredContent).toMatchObject({
        cast: [],
        crew: [],
        totalCount: 4,
        has_more: false,
      });
      expect(past.structuredContent).not.toHaveProperty('notice');
    });
    it('defaults to cast only with an empty season', async () => {
      routeProfile();
      getHttp().route({ match: episodes, respond: Response.json([]) });
      const result = await runToolContract(getCast, input);
      expect(result.structuredContent).toMatchObject({
        cast: [],
        totalCount: 0,
        notice: expect.stringContaining('this season'),
      });
      expect(result.structuredContent).not.toHaveProperty('crew');
      expect(result.structuredContent).not.toHaveProperty('crew_total');
    });
    it.each(['show_not_found', 'season_not_found', 'episode_list_unavailable'] as const)(
      'reports %s with recovery',
      async (reason) => {
        const missing = new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 });
        if (reason === 'show_not_found') getHttp().route({ match: profile, respond: missing });
        else routeProfile();
        if (reason === 'episode_list_unavailable')
          getHttp().route({ match: episodes, respond: missing });
        const result = await runToolContract(getCast, {
          ...input,
          season: reason === 'season_not_found' ? 2 : 1,
        });
        expect(errorEnvelope(result.structuredContent).error).toMatchObject({
          data: {
            reason,
            recovery: { hint: expect.stringContaining('tvmaze_get_') },
            ...(reason === 'episode_list_unavailable' ? { retryable: true } : {}),
          },
        });
        expect(result.content[0]).toMatchObject({ text: expect.stringContaining(reason) });
        if (reason === 'season_not_found')
          expect(result.content[0]).toMatchObject({
            text: expect.stringContaining('Available seasons: 1'),
          });
      },
    );
    it('rejects invalid season numbers before fetching', async () => {
      for (const season of [0, -1, 1.5])
        expect((await runToolContract(getCast, { ...input, season })).isError).toBe(true);
      expect(getHttp().calls).toHaveLength(0);
    });
  });
  it('lists an episode’s guest cast for scope "episode"', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
      respond: Response.json(
        rawEpisode({
          _links: { show: { href: 'https://api.tvmaze.com/shows/169', name: 'Breaking Bad' } },
          _embedded: {
            guestcast: [rawCastCredit({ person: { id: 9, url: 'https://x', name: 'Guest Star' } })],
          },
        }),
      ),
    });

    const result = await runToolContract(getCast, { scope: 'episode', episode_id: 11 });
    expect(result.structuredContent).toMatchObject({
      cast: [{ person_name: 'Guest Star' }],
      scope: 'episode',
      subject_id: 11,
      subject: {
        name: 'Pilot',
        show_id: 169,
        show_name: 'Breaking Bad',
        number: 1,
        season: 1,
        airdate: '2008-01-20',
      },
    });
  });

  it('emits a zero-hit notice for scope "show" with no cast recorded', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=cast`,
      respond: Response.json(rawShow({ _embedded: { cast: [] } })),
    });

    const result = await runToolContract(getCast, { scope: 'show', show_id: 169 });
    expect(result.structuredContent).toMatchObject({
      cast: [],
      notice: expect.stringContaining('No cast is recorded for this show'),
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('## Cast\nNot available');
  });

  it('emits a zero-hit notice for scope "episode" with no guest cast recorded', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
      respond: Response.json(rawEpisode({ _embedded: { guestcast: [] } })),
    });

    const result = await runToolContract(getCast, { scope: 'episode', episode_id: 11 });
    expect(result.structuredContent).toMatchObject({
      cast: [],
      notice: expect.stringContaining('No guest cast is recorded for this episode'),
    });
  });

  it('produces show_not_found on both surfaces for a bad show id', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/99999999?embed[]=cast`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });

    const result = await runToolContract(getCast, { scope: 'show', show_id: 99_999_999 });
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'show_not_found' },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('reason show_not_found');
  });

  describe('paging (#3)', () => {
    type CastResult = {
      cast: Array<{ person_id: number }>;
      crew?: Array<{ person_id: number }>;
      next_cursor?: string;
      has_more: boolean;
    };
    const sc = (result: { structuredContent?: unknown }) => result.structuredContent as CastResult;
    const textOf = (result: { content: unknown[] }) =>
      result.content.map((block) => (block as { text: string }).text).join('\n');
    const personIds = (result: { structuredContent?: unknown }) => [
      ...sc(result).cast.map((credit) => credit.person_id),
      ...(sc(result).crew ?? []).map((credit) => credit.person_id),
    ];

    function routeShow(castCount: number, crewCount: number) {
      showRoutes(rawCastCredits(castCount), rawCrewCredits(crewCount));
    }

    it('returns the first 50 cast rows by default, with the full count and a next_cursor', async () => {
      routeShow(120, 0);
      const result = await runToolContract(getCast, { scope: 'show', show_id: 169 });
      expect(sc(result).cast).toHaveLength(50);
      expect(result.structuredContent).toMatchObject({
        has_more: true,
        next_cursor: expect.any(String),
        totalCount: 120,
        cast_total: 120,
        truncated: true,
        shown: 50,
        cap: 50,
      });
      const text = textOf(result);
      expect(text).toContain('**has_more:** true');
      expect(text).toContain(`**next_cursor:** ${sc(result).next_cursor}`);
      expect(text).toContain('**cast_total:** 120');
    });

    it('follows next_cursor to the end, returning every credit exactly once in upstream order', async () => {
      routeShow(120, 0);
      const seen: number[] = [];
      let cursor: string | undefined;
      let last: Awaited<ReturnType<typeof runToolContract>> | undefined;
      for (let call = 0; call < 5; call++) {
        last = await runToolContract(getCast, {
          scope: 'show',
          show_id: 169,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...personIds(last));
        cursor = sc(last).next_cursor;
        if (!cursor) break;
      }
      expect(seen).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
      expect(last?.structuredContent).toMatchObject({ has_more: false });
      expect(last?.structuredContent).not.toHaveProperty('next_cursor');
      expect(last?.structuredContent).not.toHaveProperty('truncated');
    });

    it('pages cast then crew as one sequence, splitting each page back into cast and crew', async () => {
      routeShow(7, 5);
      const input = { scope: 'show' as const, show_id: 169, include_crew: true, limit: 4 };

      const page1 = await runToolContract(getCast, input);
      expect(personIds(page1)).toEqual([1, 2, 3, 4]);
      expect(sc(page1).crew).toEqual([]);
      expect(page1.structuredContent).toMatchObject({
        totalCount: 12,
        cast_total: 7,
        crew_total: 5,
        has_more: true,
      });
      // Crew rows follow on a later page, so this page must not call crew unavailable.
      const text1 = textOf(page1);
      expect(text1).toContain('## Crew');
      expect(text1).not.toMatch(/## Crew\nNot available/);
      expect(text1).toContain('None on this page');

      const page2 = await runToolContract(getCast, {
        ...input,
        cursor: sc(page1).next_cursor,
      });
      // The boundary page carries the tail of cast and the head of crew.
      expect(sc(page2).cast.map((credit) => credit.person_id)).toEqual([5, 6, 7]);
      expect(sc(page2).crew?.map((credit) => credit.person_id)).toEqual([1000]);

      const page3 = await runToolContract(getCast, {
        ...input,
        cursor: sc(page2).next_cursor,
      });
      expect(sc(page3).cast).toEqual([]);
      expect(sc(page3).crew?.map((credit) => credit.person_id)).toEqual([1001, 1002, 1003, 1004]);
      expect(page3.structuredContent).toMatchObject({ has_more: false });
      // Cast rows were on earlier pages — not "unavailable" either.
      expect(textOf(page3)).not.toMatch(/## Cast\nNot available/);

      expect([...personIds(page1), ...personIds(page2), ...personIds(page3)]).toEqual([
        1, 2, 3, 4, 5, 6, 7, 1000, 1001, 1002, 1003, 1004,
      ]);
    });

    it('takes the page size from the current limit on a cursor call', async () => {
      routeShow(30, 0);
      const page1 = await runToolContract(getCast, { scope: 'show', show_id: 169, limit: 3 });
      const page2 = await runToolContract(getCast, {
        scope: 'show',
        show_id: 169,
        limit: 10,
        cursor: sc(page1).next_cursor,
      });
      expect(personIds(page2)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
      expect(page2.structuredContent).toMatchObject({ shown: 10, cap: 10 });
    });

    it('pages scope "episode" the same way', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
        respond: () => Response.json(rawEpisode({ _embedded: { guestcast: rawCastCredits(6) } })),
      });
      const page1 = await runToolContract(getCast, { scope: 'episode', episode_id: 11, limit: 4 });
      expect(personIds(page1)).toEqual([1, 2, 3, 4]);
      expect(page1.structuredContent).toMatchObject({ has_more: true, shown: 4, cap: 4 });
      const page2 = await runToolContract(getCast, {
        scope: 'episode',
        episode_id: 11,
        limit: 4,
        cursor: sc(page1).next_cursor,
      });
      expect(personIds(page2)).toEqual([5, 6]);
      expect(page2.structuredContent).toMatchObject({ has_more: false });
    });

    it('returns an empty page for a cursor past the end', async () => {
      routeShow(3, 0);
      const result = await runToolContract(getCast, {
        scope: 'show',
        show_id: 169,
        cursor: encodeCursor({ offset: 500, limit: 50 }),
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ cast: [], has_more: false, totalCount: 3 });
      expect(textOf(result)).not.toMatch(/## Cast\nNot available/);
    });

    it('rejects a nonpositive or fractional limit', async () => {
      routeShow(3, 0);
      for (const limit of [0, -1, 1.5]) {
        const result = await runToolContract(getCast, { scope: 'show', show_id: 169, limit });
        expect(result.isError).toBe(true);
        expect((result.content[0] as { text: string }).text).toContain('limit');
      }
      expect(getHttp().calls).toHaveLength(0);
    });

    it('keeps the zero-credit notice and sets no truncation fields for a show with no cast', async () => {
      routeShow(0, 0);
      const result = await runToolContract(getCast, { scope: 'show', show_id: 169 });
      expect(result.structuredContent).toMatchObject({
        cast: [],
        has_more: false,
        totalCount: 0,
        notice: expect.stringContaining('No cast is recorded for this show'),
      });
      expect(result.structuredContent).not.toHaveProperty('truncated');
    });
  });

  describe('episode guest crew (#11)', () => {
    const embedUrl = `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast&embed[]=guestcrew`;

    it('returns guest cast and guest crew from one embed request when include_crew is set', async () => {
      getHttp().route({
        match: embedUrl,
        respond: Response.json({
          ...rawEpisode(),
          _embedded: {
            guestcast: rawCastCredits(2),
            guestcrew: [
              rawGuestCrewCredit(),
              rawGuestCrewCredit({
                guestCrewType: 'Writer',
                person: {
                  id: 169_453,
                  url: 'https://www.tvmaze.com/people/169453/dan-erickson',
                  name: 'Dan Erickson',
                  image: null,
                },
              }),
            ],
          },
        }),
      });

      const result = await runToolContract(getCast, {
        scope: 'episode',
        episode_id: 11,
        include_crew: true,
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        cast: [{ person_id: 1 }, { person_id: 2 }],
        crew: [
          { person_name: 'Ben Stiller', credit_type: 'Director' },
          { person_name: 'Dan Erickson', credit_type: 'Writer' },
        ],
        scope: 'episode',
        totalCount: 4,
        crew_total: 2,
      });
      for (const row of (result.structuredContent as { crew: object[] }).crew) {
        expect(row).not.toHaveProperty('character_name');
        expect(row).not.toHaveProperty('as_self');
        expect(row).not.toHaveProperty('voice_only');
      }
      const text = (result.content[0] as { text: string }).text;
      expect(text).toContain('## Crew');
      expect(text).toContain('Ben Stiller');
      expect(text).toContain('**credit_type:** Director');
      expect(getHttp().calls.map((call) => call.request.url)).toEqual([embedUrl]);
    });

    it('renders an empty guest crew as not available', async () => {
      getHttp().route({
        match: embedUrl,
        respond: Response.json({
          ...rawEpisode(),
          _embedded: { guestcast: rawCastCredits(3), guestcrew: [] },
        }),
      });
      const result = await runToolContract(getCast, {
        scope: 'episode',
        episode_id: 11,
        include_crew: true,
      });
      expect(result.structuredContent).toMatchObject({ crew: [], crew_total: 0, totalCount: 3 });
      expect((result.content[0] as { text: string }).text).toContain('## Crew\nNot available');
    });

    it('makes the single ?embed[]=guestcast request and returns no crew key without include_crew', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
        respond: Response.json(rawEpisode({ _embedded: { guestcast: rawCastCredits(1) } })),
      });
      const result = await runToolContract(getCast, { scope: 'episode', episode_id: 11 });
      expect(result.structuredContent).not.toHaveProperty('crew');
      expect(result.structuredContent).not.toHaveProperty('crew_total');
      expect(getHttp().calls.map((call) => call.request.url)).toEqual([
        `${TVMAZE_TEST_BASE_URL}/episodes/11?embed[]=guestcast`,
      ]);
    });

    it('produces episode_not_found for a bad episode id with include_crew', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/episodes/99999999?embed[]=guestcast&embed[]=guestcrew`,
        respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
      });
      const result = await runToolContract(getCast, {
        scope: 'episode',
        episode_id: 99_999_999,
        include_crew: true,
      });
      expect(result.isError).toBe(true);
      expect(errorEnvelope(result.structuredContent).error).toMatchObject({
        data: { reason: 'episode_not_found' },
      });
    });

    it('pages guest crew after guest cast in one sequence', async () => {
      getHttp().route({
        match: embedUrl,
        respond: () =>
          Response.json({
            ...rawEpisode(),
            _embedded: {
              guestcast: rawCastCredits(3),
              guestcrew: [
                rawGuestCrewCredit({ person: { id: 900, url: 'https://x/900', name: 'D' } }),
                rawGuestCrewCredit({
                  guestCrewType: 'Writer',
                  person: { id: 901, url: 'https://x/901', name: 'W' },
                }),
              ],
            },
          }),
      });
      const input = { scope: 'episode' as const, episode_id: 11, include_crew: true, limit: 2 };
      const page1 = await runToolContract(getCast, input);
      const page2 = await runToolContract(getCast, {
        ...input,
        cursor: (page1.structuredContent as { next_cursor: string }).next_cursor,
      });
      const page3 = await runToolContract(getCast, {
        ...input,
        cursor: (page2.structuredContent as { next_cursor: string }).next_cursor,
      });
      const ids = [page1, page2, page3].flatMap((page) => {
        const body = page.structuredContent as {
          cast: Array<{ person_id: number }>;
          crew: Array<{ person_id: number }>;
        };
        return [...body.cast, ...body.crew].map((credit) => credit.person_id);
      });
      expect(ids).toEqual([1, 2, 3, 900, 901]);
      expect(page2.structuredContent).toMatchObject({
        cast: [{ person_id: 3 }],
        crew: [{ person_id: 900, credit_type: 'Director' }],
      });
    });
  });

  it('produces episode_not_found on both surfaces for a bad episode id', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/episodes/99999999?embed[]=guestcast`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });

    const result = await runToolContract(getCast, { scope: 'episode', episode_id: 99_999_999 });
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'episode_not_found' },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('reason episode_not_found');
  });
});
