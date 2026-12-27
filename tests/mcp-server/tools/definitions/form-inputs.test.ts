/**
 * @fileoverview Empty optional inputs in read-only calls must reach the same branch as omission.
 * @module tests/mcp-server/tools/definitions/form-inputs.test
 */
import { type AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getEpisodes } from '@/mcp-server/tools/definitions/get-episodes.tool.js';
import { getNextEpisode } from '@/mcp-server/tools/definitions/get-next-episode.tool.js';
import { getSchedule } from '@/mcp-server/tools/definitions/get-schedule.tool.js';
import { getShow } from '@/mcp-server/tools/definitions/get-show.tool.js';
import { rawEpisode, rawSeason, rawShow } from '../../../fixtures/tvmaze-fixtures.js';
import {
  installTvmazeToolHarness,
  TVMAZE_TEST_BASE_URL,
} from '../../../helpers/tvmaze-tool-harness.js';

const http = installTvmazeToolHarness();
describe('read-only form inputs', () => {
  it('advertises the same canonical timezone in both next-episode modes', () => {
    const timezone = { pattern: String.raw`^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$` };
    expect(z.toJSONSchema(getNextEpisode.input, { io: 'input' })).toMatchObject({
      oneOf: [
        { properties: { timezone }, required: ['by', 'show_id'] },
        { properties: { timezone }, required: ['by', 'title'] },
      ],
    });
  });
  it.each([
    { by: ' ID ', show_id: 169 },
    { by: ' Title ', title: ' Breaking Bad ' },
  ])('combines a repaired $by selector with blank or padded timezones', async (selector) => {
    http().route({ match: /.*/, respond: () => Response.json(rawShow()) });
    for (const [timezone, expected] of [
      ['', 'UTC'],
      [' Europe/Paris ', 'Europe/Paris'],
    ] as const) {
      const result = await runToolContract<AnyToolDefinition>(getNextEpisode, {
        ...selector,
        timezone,
      });
      expect(result.structuredContent).toMatchObject({ show: { id: 169 }, timezone: expected });
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining(`**timezone:** ${expected}`),
      });
    }
    for (const timezone of ['Mars/Base', ' /Bad', '   ']) {
      const result = await runToolContract<AnyToolDefinition>(getNextEpisode, {
        ...selector,
        timezone,
      });
      expect(result.isError).toBe(true);
    }
    expect(http().calls).toHaveLength(2);
  });
  it.each([
    ['profile', () => runToolContract(getShow, { show_id: 169, timezone: '' })],
    ['next by id', () => runToolContract(getNextEpisode, { by: 'id', show_id: 169, timezone: '' })],
    [
      'next by title',
      () => runToolContract(getNextEpisode, { by: 'title', title: 'Breaking Bad', timezone: '' }),
    ],
  ] as const)('uses the configured timezone for %s', async (_, call) => {
    http().route({
      match: /.*/,
      respond: Response.json(rawShow({ _embedded: { seasons: [], nextepisode: rawEpisode() } })),
    });
    const result = await call();
    expect(result.structuredContent).toMatchObject({ show: { id: 169 }, timezone: 'UTC' });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('**timezone:** UTC') });
    expect(http().calls).toHaveLength(1);
  });
  it('resolves a season when a form also sends an empty date and timezone', async () => {
    http().route({
      match: `${TVMAZE_TEST_BASE_URL}/shows/169?embed[]=seasons`,
      respond: Response.json(rawShow({ _embedded: { seasons: [rawSeason()] } })),
    });
    http().route({
      match: `${TVMAZE_TEST_BASE_URL}/seasons/1/episodes`,
      respond: Response.json([rawEpisode()]),
    });
    const result = await runToolContract(getEpisodes, {
      show_id: 169,
      season: 1,
      air_date: '',
      timezone: '',
    });
    expect(result.structuredContent).toMatchObject({
      season: 1,
      timezone: 'UTC',
      episodes: [{ id: 11 }],
    });
    expect(result.structuredContent).not.toHaveProperty('air_date');
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('**timezone:** UTC') });
    expect(http().calls).toHaveLength(2);
  });
  it('uses today and the default country for a blank schedule form', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-09-18T01:00:00Z'));
      http().route({
        match: `${TVMAZE_TEST_BASE_URL}/schedule?country=US&date=2026-09-18`,
        respond: Response.json([]),
      });
      const result = await runToolContract(getSchedule, { timezone: '', date: '', country: '' });
      expect(result.structuredContent).toMatchObject({
        date: '2026-09-18',
        timezone: 'UTC',
        applied_feeds: ['linear:US'],
      });
      expect(result.content).toContainEqual(
        expect.objectContaining({ text: expect.stringContaining('linear:US') }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
