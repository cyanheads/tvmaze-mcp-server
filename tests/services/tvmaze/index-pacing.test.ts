/**
 * @fileoverview Verify that index traffic, including retries, leaves room for interactive lookups.
 * @module tests/services/tvmaze/index-pacing.test
 */
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import { rawShow } from '../../fixtures/tvmaze-fixtures.js';
import { installTvmazeToolHarness } from '../../helpers/tvmaze-tool-harness.js';

const http = installTvmazeToolHarness();
afterEach(() => {
  vi.useRealTimers();
});

it('gives index retries at most half the request window and serves a search during sync', async () => {
  vi.useFakeTimers();
  const service = getTvmazeService();
  const starts: number[] = [];
  let searchAt: number | undefined;
  http().route({
    match: /\/shows\?page=/,
    respond: () => {
      starts.push(Date.now());
      return starts.length === 5
        ? new Response('Busy', { status: 503 })
        : Response.json([rawShow()]);
    },
  });
  http().route({
    match: /\/search\/shows/,
    respond: () => {
      searchAt = Date.now();
      return Response.json([]);
    },
  });
  const controller = new AbortController();
  const walk = async () => {
    for (let page = 0; page < 24; page++) {
      const rows = await service.getIndexPage(page, controller.signal);
      expect(rows?.[0]?.name).toBe('Breaking Bad');
    }
  };
  const sync = walk();
  await vi.advanceTimersByTimeAsync(7_500);
  const read = service.searchShows('Test', createMockContext());
  await vi.advanceTimersByTimeAsync(35_000);
  await Promise.all([sync, read]);
  expect(starts).toHaveLength(25);
  expect(searchAt).toBeGreaterThan(starts[0] ?? Infinity);
  expect(searchAt).toBeLessThan(starts.at(-1) ?? 0);
  for (const first of starts) {
    expect(starts.filter((t) => t >= first && t < first + 10_000).length).toBeLessThanOrEqual(9);
  }
});

it('propagates the cancellation reason without starting an index request', async () => {
  const reason = new Error('operator cancelled');
  await expect(getTvmazeService().getIndexPage(0, AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(http().calls).toHaveLength(0);
});
