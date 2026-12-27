/**
 * @fileoverview TVmaze outage classification across tool modes and transport retries.
 * @module tests/mcp-server/tools/definitions/source-unavailable.test
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCast } from '@/mcp-server/tools/definitions/get-cast.tool.js';
import { getEpisodes } from '@/mcp-server/tools/definitions/get-episodes.tool.js';
import { getNextEpisode } from '@/mcp-server/tools/definitions/get-next-episode.tool.js';
import { getPerson } from '@/mcp-server/tools/definitions/get-person.tool.js';
import { getShow } from '@/mcp-server/tools/definitions/get-show.tool.js';
import { searchShows } from '@/mcp-server/tools/definitions/search-shows.tool.js';
import { rawEpisode, rawSeason, rawShow } from '../../../fixtures/tvmaze-fixtures.js';
import { errorEnvelope } from '../../../helpers/error-envelope.js';
import { installTvmazeToolHarness } from '../../../helpers/tvmaze-tool-harness.js';

const http = installTvmazeToolHarness();
afterEach(() => {
  vi.useRealTimers();
});

describe('TVmaze outages', () => {
  it('requires the season URL for attribution on credits while the episode list only needs its id', async () => {
    http().route(
      {
        match: /shows\//,
        respond: () =>
          Response.json({ ...rawShow(), _embedded: { seasons: [{ id: 1, number: 1 }] } }),
      },
      { match: /seasons\//, respond: () => Response.json([rawEpisode()]) },
    );
    const episodes = await runToolContract(getEpisodes, { show_id: 169, season: 1 });
    expect(episodes.structuredContent).toMatchObject({ episodes: [{ id: 11 }] });
    const result = await runToolContract(getCast, { scope: 'season', show_id: 169, season: 1 });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'source_unavailable' } },
    });
    expect(http().calls).toHaveLength(3);
  });
  it.each([
    { akas: {} },
    { akas: [null] },
    { akas: [{ name: 'Foreign', country: { name: 'Spain' } }] },
    { akas: [{ name: 'Unknown' }] },
    { seasons: [{ id: 1, number: 1 }] },
    { seasons: [null] },
  ])('reports unusable profile embeds %j before rendering', async (_embedded) => {
    http().route({ match: /.*/, respond: Response.json({ ...rawShow(), _embedded }) });
    const result = await runToolContract(getShow, { show_id: 169 });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'source_unavailable' } },
    });
    expect(JSON.stringify(result.content)).toContain('source_unavailable');
    expect(http().calls).toHaveLength(1);
  });
  it.each(['show', 'episode', 'season'] as const)(
    'rejects malformed %s cast and crew before rendering',
    async (scope) => {
      for (const [role, rows] of [
        ['cast', {}],
        ['cast', [null]],
        ['crew', [{ person: null }]],
      ] as const) {
        const _embedded = { [scope === 'show' ? role : `guest${role}`]: rows };
        const episode = { ...rawEpisode(), _embedded };
        if (scope === 'season')
          http().route({
            match: /shows\//,
            once: true,
            respond: Response.json(rawShow({ _embedded: { seasons: [rawSeason()] } })),
          });
        const body =
          scope === 'show' ? { ...rawShow(), _embedded } : scope === 'season' ? [episode] : episode;
        http().route({ match: /.*/, once: true, respond: Response.json(body) });
        const subject =
          scope === 'episode'
            ? { scope, episode_id: 11 }
            : scope === 'show'
              ? { scope, show_id: 169 }
              : { scope, show_id: 169, season: 1 };
        const result = await runToolContract(getCast, { ...subject, include_crew: true });
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'source_unavailable' } },
        });
        expect(JSON.stringify(result.content)).toContain('source_unavailable');
      }
      expect(http().calls).toHaveLength(scope === 'season' ? 6 : 3);
    },
  );
  it.each([
    ['show', () => runToolContract(getShow, { show_id: 1 })],
    ['next by id', () => runToolContract(getNextEpisode, { by: 'id', show_id: 1 })],
    ['next by title', () => runToolContract(getNextEpisode, { by: 'title', title: 'Severance' })],
    ['episodes', () => runToolContract(getEpisodes, { show_id: 1, season: 1 })],
    ['show credits', () => runToolContract(getCast, { scope: 'show', show_id: 1 })],
    ['episode credits', () => runToolContract(getCast, { scope: 'episode', episode_id: 1 })],
    ['season credits', () => runToolContract(getCast, { scope: 'season', show_id: 1, season: 1 })],
    ['person', () => runToolContract(getPerson, { person_id: 1 })],
  ] as const)('preserves a long Retry-After and explains %s recovery', async (_, call) => {
    http().route({
      match: /.*/,
      respond: () => new Response('busy', { status: 429, headers: { 'Retry-After': '90' } }),
    });
    const result = await call();
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      message: expect.stringMatching(/^TVmaze /),
      data: {
        reason: 'source_unavailable',
        retryable: true,
        retryAfter: 90,
        recovery: { hint: expect.stringContaining('same call') },
      },
    });
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('reason source_unavailable'),
    });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('90 s') });
    expect(result.content[0]).toMatchObject({ text: expect.not.stringContaining('tvmaze.') });
  });
  it.each([500, 200])('handles %i with an HTML body after retries', async (status) => {
    vi.useFakeTimers();
    http().route({
      match: /.*/,
      respond: () => new Response('<html>maintenance</html>', { status }),
    });
    const pending = runToolContract(getShow, { show_id: 1 });
    await vi.advanceTimersByTimeAsync(35000);
    const result = await pending;
    expect(http().calls.length).toBeGreaterThan(1);
    expect(errorEnvelope(result.structuredContent).error).toMatchObject({
      data: { reason: 'source_unavailable', retryable: true },
    });
    expect(result.content[0]).toMatchObject({
      text: expect.not.stringContaining('tvmaze.getShow'),
    });
  });
  it('keeps specific reasons and retry delays on existing paths', async () => {
    http().route({
      match: /.*/,
      respond: () => new Response('busy', { status: 429, headers: { 'Retry-After': '90' } }),
    });
    const r = await runToolContract(searchShows, { query: 'Monk' });
    expect(errorEnvelope(r.structuredContent).error).toMatchObject({
      data: { reason: 'search_unavailable', retryAfter: 90, retryable: true },
    });
  });
  it.each([403, 501])('does not retry or relabel HTTP %i', async (status) => {
    http().route({ match: /.*/, respond: () => new Response('refused', { status }) });
    const r = await runToolContract(getShow, { show_id: 1 });
    expect(r.isError).toBe(true);
    expect(http().calls).toHaveLength(1);
    expect(errorEnvelope(r.structuredContent).error?.data?.reason).not.toBe('source_unavailable');
  });
});
