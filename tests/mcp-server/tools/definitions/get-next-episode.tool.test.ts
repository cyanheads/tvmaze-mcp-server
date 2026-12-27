/**
 * @fileoverview Tests for tvmaze_get_next_episode — resolution by id or title,
 * the between-seasons miss (previous_episode carried on the miss), the
 * bad-title-is-a-miss / bad-id-throws split, and the invalid_timezone
 * contract entry.
 * @module tests/mcp-server/tools/definitions/get-next-episode.tool.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';

import { getCast } from '@/mcp-server/tools/definitions/get-cast.tool.js';
import { getEpisodes } from '@/mcp-server/tools/definitions/get-episodes.tool.js';
import { getNextEpisode } from '@/mcp-server/tools/definitions/get-next-episode.tool.js';
import { getPerson } from '@/mcp-server/tools/definitions/get-person.tool.js';
import { getSchedule } from '@/mcp-server/tools/definitions/get-schedule.tool.js';
import { getShow } from '@/mcp-server/tools/definitions/get-show.tool.js';
import { lookupShow } from '@/mcp-server/tools/definitions/lookup-show.tool.js';
import { searchShows } from '@/mcp-server/tools/definitions/search-shows.tool.js';
import {
  rawEpisode,
  rawEpisodeNoTime,
  rawShow,
  rawShowStreaming,
  tvmazeErrorBody,
} from '../../../fixtures/tvmaze-fixtures.js';
import { errorEnvelope } from '../../../helpers/error-envelope.js';
import {
  installTvmazeToolHarness,
  TVMAZE_TEST_BASE_URL,
} from '../../../helpers/tvmaze-tool-harness.js';

const getHttp = installTvmazeToolHarness();
const ID_EMBED_QS = 'embed[]=nextepisode&embed[]=previousepisode';

describe('tvmaze_get_next_episode', () => {
  it('reports the next episode by id, with the previous episode carried too', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?${ID_EMBED_QS}`,
      respond: Response.json(
        rawShow({
          _embedded: {
            nextepisode: rawEpisode({ id: 20, name: 'Next Up' }),
            previousepisode: rawEpisode({ id: 19, name: 'Last One' }),
          },
        }),
      ),
    });

    const result = await runToolContract(getNextEpisode, {
      by: 'id',
      show_id: 169,
      timezone: 'America/Los_Angeles',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: true,
      show: { id: 169 },
      next_episode: { id: 20, name: 'Next Up', airdate: '2008-01-20' },
      previous_episode: { id: 19, name: 'Last One' },
      timezone: 'America/Los_Angeles',
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('## Next: Next Up');
    expect(text).toContain('## Previously');
    expect(text).not.toContain('**No scheduled episode**');
    expect(text).not.toContain('**Show not found**');
  });

  it('resolves by title via singlesearch', async () => {
    getHttp().route({
      match: (req) => req.url.startsWith(`${TVMAZE_TEST_BASE_URL}/singlesearch/shows?q=breaking`),
      respond: Response.json(rawShow({ _embedded: { nextepisode: rawEpisode({ id: 21 }) } })),
    });

    const result = await runToolContract(getNextEpisode, { by: 'title', title: 'breaking bad' });
    expect(result.structuredContent).toMatchObject({ found: true, next_episode: { id: 21 } });
  });

  it('reports a between-seasons miss carrying the previous episode, not an error', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?${ID_EMBED_QS}`,
      respond: Response.json(
        rawShow({
          status: 'Running',
          ended: null,
          _embedded: { previousepisode: rawEpisode({ id: 19, name: 'Last One' }) },
        }),
      ),
    });

    const result = await runToolContract(getNextEpisode, { by: 'id', show_id: 169 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: false,
      miss_reason: 'no_scheduled_episode',
      show: { id: 169 },
      previous_episode: { id: 19 },
      guidance: expect.stringContaining('has no episode on the schedule'),
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('**No scheduled episode**');
    expect(text).not.toContain('**Show not found**');
    expect(text).toContain('## Previously');
  });

  it('reports an unmatched title as a structured miss, not an error', async () => {
    getHttp().route({
      match: (req) => req.url.startsWith(`${TVMAZE_TEST_BASE_URL}/singlesearch/shows?q=`),
      respond: new Response('null', { status: 404 }),
    });

    const result = await runToolContract(getNextEpisode, {
      by: 'title',
      title: 'zzzz nonexistent',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: false,
      miss_reason: 'show_not_found',
      guidance: expect.stringContaining('No show matched "zzzz nonexistent"'),
    });
    expect(result.structuredContent).not.toHaveProperty('show');
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('**Show not found**');
    expect(text).not.toContain('**No scheduled episode**');
  });

  it('throws show_not_found_by_id for a bad id (a supplied id is the caller’s to fix)', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/99999999?${ID_EMBED_QS}`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });

    const result = await runToolContract(getNextEpisode, { by: 'id', show_id: 99_999_999 });
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'show_not_found_by_id' },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('reason show_not_found_by_id');
  });

  it('produces invalid_timezone on both surfaces', async () => {
    const result = await runToolContract(getNextEpisode, {
      by: 'id',
      show_id: 169,
      timezone: 'Not/AZone',
    });
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'invalid_timezone' },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('reason invalid_timezone');
  });

  describe('premiere-feed timezone mismatch notice (#28)', () => {
    it('emits carrier-neutral mismatch notice on both surfaces for US broadcast in Pacific time', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/83?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 83,
            name: 'The Simpsons',
            status: 'Running',
            ended: null,
            network: {
              id: 4,
              name: 'FOX',
              country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
            },
            webChannel: null,
            _embedded: {
              nextepisode: rawEpisode({
                id: 3_839_846,
                airdate: '2026-12-13',
                airtime: '20:00',
                airstamp: '2026-12-14T01:00:00+00:00',
              }),
            },
          }),
        ),
      });

      const result = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 83,
        timezone: 'America/Los_Angeles',
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: true,
        next_episode: { airtime: '20:00', time_known: true },
        notice: expect.stringContaining('America/New_York'),
      });
      const notice = (result.structuredContent as { notice: string }).notice;
      expect(notice).toContain('America/Los_Angeles');
      expect(notice).toContain('20:00');
      expect(notice).toContain('premiere-feed instant');
      const fullText = result.content.map((block) => (block as { text: string }).text).join('\n');
      expect(fullText).toContain('**airtime:** 20:00');
      expect(fullText).toContain(`> ${notice}`);
    });

    it.each([
      ['America/New_York', 'America/Toronto', '2026-12-28T01:00:00Z', '2026-12-27 20:00'],
      ['America/New_York', 'US/Eastern', '2026-12-28T01:00:00Z', '2026-12-27 20:00'],
      ['America/New_York', 'america/new_york', '2026-12-28T01:00:00Z', '2026-12-27 20:00'],
      ['Europe/London', 'UTC', '2026-12-14T15:00:00Z', '2026-12-14 15:00'],
      ['Invalid/Zone', 'UTC', '2026-12-14T15:00:00Z', '2026-12-14 15:00'],
    ])(
      'omits delayed-feed guidance from %s to %s at %s',
      async (source, timezone, airstamp, local) => {
        getHttp().route({
          match: `${TVMAZE_TEST_BASE_URL}/shows/83?${ID_EMBED_QS}`,
          respond: Response.json(
            rawShow({
              network: { name: 'Station', country: { timezone: source } },
              _embedded: { nextepisode: rawEpisode({ airstamp }) },
            }),
          ),
        });
        const result = await runToolContract(getNextEpisode, { by: 'id', show_id: 83, timezone });
        expect(result.structuredContent).toMatchObject({
          found: true,
          next_episode: { local_time: expect.stringContaining(local) },
        });
        expect(result.structuredContent).not.toHaveProperty('notice');
        expect(result.content).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: expect.stringContaining(local) }),
          ]),
        );
        expect(JSON.stringify(result.content)).not.toContain('delayed feeds');
      },
    );

    it('warns when two matching clocks show different programming dates at the same instant', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/83?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            network: { name: 'Station', country: { timezone: 'Pacific/Kiritimati' } },
            _embedded: { nextepisode: rawEpisode({ airstamp: '2026-12-28T01:00:00Z' }) },
          }),
        ),
      });
      const result = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 83,
        timezone: 'Pacific/Honolulu',
      });
      expect(result.structuredContent).toMatchObject({
        notice: expect.stringContaining('Pacific/Kiritimati'),
      });
      expect(JSON.stringify(result.content)).toContain('delayed feeds');
    });

    it('emits mismatch notice for non-US broadcast (Europe/London requested in UTC during summer)', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/3427?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 3427,
            name: 'Escape to the Country',
            status: 'Running',
            ended: null,
            network: {
              id: 12,
              name: 'BBC One',
              country: { name: 'United Kingdom', code: 'GB', timezone: 'Europe/London' },
            },
            webChannel: null,
            _embedded: {
              nextepisode: rawEpisode({
                id: 3_835_090,
                airdate: '2026-06-14',
                airtime: '15:00',
                airstamp: '2026-06-14T14:00:00+00:00',
              }),
            },
          }),
        ),
      });

      const result = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 3427,
        timezone: 'UTC',
      });
      expect(result.structuredContent).toMatchObject({
        found: true,
        notice: expect.stringContaining('Europe/London'),
      });
      expect((result.structuredContent as { notice: string }).notice).toContain('UTC');
      expect(JSON.stringify(result.content)).toContain('delayed feeds');
    });

    it('uses selected carrier schedule_timezone (network-first) on dual-carrier shows', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/72930?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 72_930,
            name: 'GMA3',
            status: 'Running',
            ended: null,
            network: {
              id: 3,
              name: 'ABC',
              country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
            },
            webChannel: {
              id: 2,
              name: 'Hulu',
              country: { name: 'United States', code: 'US', timezone: 'Europe/London' },
            },
            _embedded: {
              nextepisode: rawEpisode({
                id: 3_843_173,
                airdate: '2026-12-07',
                airtime: '13:00',
                airstamp: '2026-12-07T18:00:00+00:00',
              }),
            },
          }),
        ),
      });

      const mismatched = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 72_930,
        timezone: 'Europe/London',
      });
      expect(mismatched.structuredContent).toMatchObject({
        notice: expect.stringContaining('America/New_York'),
      });

      const matched = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 72_930,
        timezone: 'America/New_York',
      });
      expect(matched.structuredContent).not.toHaveProperty('notice');
    });

    it('emits no notice when timezone matches carrier timezone', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/83?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 83,
            network: {
              id: 4,
              name: 'FOX',
              country: { name: 'United States', code: 'US', timezone: 'America/New_York' },
            },
            _embedded: { nextepisode: rawEpisode({ airtime: '20:00' }) },
          }),
        ),
      });

      const result = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 83,
        timezone: 'America/New_York',
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
    });

    it('emits no notice for global streaming carrier without timezone or untimed next episode', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/44933?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShowStreaming({
            id: 44_933,
            name: 'Severance',
            webChannel: { id: 310, name: 'Apple TV', country: null },
            _embedded: { nextepisode: rawEpisode({ airtime: '00:00' }) },
          }),
        ),
      });
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/169?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 169,
            _embedded: { nextepisode: rawEpisodeNoTime() },
          }),
        ),
      });

      const globalStreaming = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 44_933,
        timezone: 'America/Los_Angeles',
      });
      expect(globalStreaming.structuredContent).not.toHaveProperty('notice');

      const untimed = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 169,
        timezone: 'America/Los_Angeles',
      });
      expect(untimed.structuredContent).not.toHaveProperty('notice');
    });

    it('emits no notice on misses (no_scheduled_episode with previous_episode, or show_not_found)', async () => {
      getHttp().route({
        match: `${TVMAZE_TEST_BASE_URL}/shows/526?${ID_EMBED_QS}`,
        respond: Response.json(
          rawShow({
            id: 526,
            name: 'The Office',
            status: 'Ended',
            _embedded: { previousepisode: rawEpisode({ id: 711_203 }) },
          }),
        ),
      });
      getHttp().route({
        match: (req) => req.url.startsWith(`${TVMAZE_TEST_BASE_URL}/singlesearch/shows?q=`),
        respond: new Response('null', { status: 404 }),
      });

      const noNext = await runToolContract(getNextEpisode, {
        by: 'id',
        show_id: 526,
        timezone: 'America/Los_Angeles',
      });
      expect(noNext.structuredContent).not.toHaveProperty('notice');

      const notFound = await runToolContract(getNextEpisode, {
        by: 'title',
        title: 'nonexistent',
        timezone: 'America/Los_Angeles',
      });
      expect(notFound.structuredContent).not.toHaveProperty('notice');
    });
  });

  it('accepts an undated next_episode cleanly without emitting a mismatch notice', async () => {
    getHttp().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/10643?${ID_EMBED_QS}`,
      respond: Response.json(
        rawShow({
          id: 10_643,
          name: 'Captain Video',
          _embedded: {
            nextepisode: rawEpisode({
              id: 1_854_101,
              name: 'Code of Honor',
              airdate: '',
              airtime: '19:00',
              airstamp: null,
            }),
          },
        }),
      ),
    });

    const result = await runToolContract(getNextEpisode, {
      by: 'id',
      show_id: 10_643,
      timezone: 'America/Los_Angeles',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: true,
      next_episode: { id: 1_854_101, time_known: false, airtime: '19:00' },
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
    const next = (result.structuredContent as { next_episode: Record<string, unknown> })
      .next_episode;
    expect(next).not.toHaveProperty('airstamp');
    expect(next).not.toHaveProperty('local_date');
    expect(next).not.toHaveProperty('local_time');
  });

  describe('no_scheduled_episode guidance across statuses (#30)', () => {
    it.each([
      {
        status: 'Ended',
        hasPrev: true,
        expected:
          'The Office has status Ended and has no episode on the schedule. previous_episode carries the most recent air date.',
      },
      {
        status: 'Ended',
        hasPrev: false,
        expected: 'The Office has status Ended and has no episode on the schedule.',
      },
      {
        status: 'Running',
        hasPrev: true,
        expected:
          'The Office has status Running and has no episode on the schedule. previous_episode carries the most recent air date; call tvmaze_get_show later to check whether a new episode has been announced.',
      },
      {
        status: 'Running',
        hasPrev: false,
        expected:
          'The Office has status Running and has no episode on the schedule. Call tvmaze_get_show later to check whether a new episode has been announced.',
      },
      {
        status: 'To Be Determined',
        hasPrev: true,
        expected:
          'The Office has status To Be Determined and has no episode on the schedule. previous_episode carries the most recent air date; call tvmaze_get_show later to check whether a new episode has been announced.',
      },
      {
        status: 'In Development',
        hasPrev: false,
        expected:
          'The Office has status In Development and has no episode on the schedule. Call tvmaze_get_show later to check whether a new episode has been announced.',
      },
      {
        status: null,
        hasPrev: true,
        expected:
          'The Office has no production status recorded and has no episode on the schedule. previous_episode carries the most recent air date; call tvmaze_get_show later to check whether a new episode has been announced.',
      },
      {
        status: null,
        hasPrev: false,
        expected:
          'The Office has no production status recorded and has no episode on the schedule. Call tvmaze_get_show later to check whether a new episode has been announced.',
      },
    ])(
      'formats guidance for status=$status with hasPrev=$hasPrev',
      async ({ status, hasPrev, expected }) => {
        getHttp().route({
          match: `${TVMAZE_TEST_BASE_URL}/shows/526?${ID_EMBED_QS}`,
          respond: Response.json(
            rawShow({
              id: 526,
              name: 'The Office',
              status,
              _embedded: hasPrev ? { previousepisode: rawEpisode({ id: 711_203 }) } : {},
            }),
          ),
        });

        const result = await runToolContract(getNextEpisode, { by: 'id', show_id: 526 });
        expect(result.structuredContent).toMatchObject({
          found: false,
          miss_reason: 'no_scheduled_episode',
          guidance: expected,
        });
      },
    );
  });

  it('declares explicit TVmaze titles across all eight tool definitions (#30)', () => {
    expect(searchShows.title).toBe('TVmaze Search Shows');
    expect(getShow.title).toBe('TVmaze Get Show');
    expect(lookupShow.title).toBe('TVmaze Lookup Show');
    expect(getNextEpisode.title).toBe('TVmaze Get Next Episode');
    expect(getEpisodes.title).toBe('TVmaze Get Episodes');
    expect(getSchedule.title).toBe('TVmaze Get Schedule');
    expect(getCast.title).toBe('TVmaze Get Cast');
    expect(getPerson.title).toBe('TVmaze Get Person');
  });
});
