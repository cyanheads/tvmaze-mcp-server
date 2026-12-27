/**
 * @fileoverview Unit and boundary tests for TvmazeService — normalizers, the
 * HTTP boundary (cache, retry, redirects, 404-to-null, 422 reclassification),
 * and the exported free functions (stripHtml, decodeHtmlEntities,
 * assertTimezone, todayIn, normalizeCountry).
 * @module tests/services/tvmaze/tvmaze-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertTimezone,
  decodeHtmlEntities,
  normalizeCastCredit,
  normalizeCountry,
  normalizeCrewCredit,
  normalizeEpisode,
  normalizeGuestCrewCredit,
  normalizeScheduleShow,
  normalizeSeason,
  normalizeShow,
  stripHtml,
  TvmazeService,
  todayIn,
} from '@/services/tvmaze/tvmaze-service.js';
import {
  rawCastCredit,
  rawCrewCredit,
  rawEpisode,
  rawEpisodeNoTime,
  rawEpisodeSpecial,
  rawGuestCrewCredit,
  rawSearchHit,
  rawSeason,
  rawShow,
  rawShowSparse,
  rawShowStreaming,
  tvmazeErrorBody,
} from '../../fixtures/tvmaze-fixtures.js';

const BASE_URL = 'https://tvmaze.test';

function service(overrides: Partial<ConstructorParameters<typeof TvmazeService>[0]> = {}) {
  return new TvmazeService({
    baseUrl: BASE_URL,
    userAgent: 'tvmaze-mcp-server/test',
    requestTimeoutMs: 2_000,
    defaultTimezone: 'UTC',
    defaultCountry: 'US',
    cacheTtlS: 0,
    maxConcurrency: 4,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Free functions
// ---------------------------------------------------------------------------

describe('stripHtml', () => {
  it('preserves literal punctuation and prose around markup', () => {
    expect(stripHtml('<p>M*A*S*H &amp; friends.</p><br>2035. News')).toBe(
      'M*A*S*H & friends.\n\n2035. News',
    );
  });

  it('bounds synopsis cleanup across a 64-fold input span', { timeout: 0 }, () => {
    const measure = (length: number) => {
      const text = '<a'.repeat(length / 2);
      const begin = process.threadCpuUsage();
      for (let i = 0; i < 4; i++) stripHtml(text);
      const cpu = process.threadCpuUsage(begin);
      return cpu.user + cpu.system;
    };
    measure(5000);
    for (let size = 10000; size <= 320000; size *= 2) {
      let ratio = Infinity;
      let fastest = Infinity;
      for (let trial = 0; trial < 3; trial++) {
        const small = measure(5000);
        const large = measure(size);
        fastest = Math.min(fastest, large);
        ratio = Math.min(ratio, large / Math.max(small, 1));
      }
      expect(fastest).toBeLessThan(500000);
      expect(ratio).toBeLessThan(256);
    }
  });

  it('returns empty string for empty input', () => {
    expect(stripHtml('')).toBe('');
  });

  it('removes emphasis tags without generating Markdown', () => {
    const html =
      '<p><b>Bold</b> and <i>italic</i> and <strong>strong</strong> and <em>em</em>.</p>';
    expect(stripHtml(html)).toBe('Bold and italic and strong and em.');
  });

  it('converts <br> to newline and </p> to a blank line (opening <p> is dropped, not a separator)', () => {
    expect(stripHtml('Line one<br>Line two<p>Para one</p><p>Para two</p>')).toBe(
      'Line one\nLine twoPara one\n\nPara two',
    );
  });

  it('drops unrecognized tags without dropping their text', () => {
    expect(stripHtml('<div class="x">Hello <a href="https://x.test">world</a></div>')).toBe(
      'Hello world',
    );
  });

  it('decodes HTML entities inside the summary', () => {
    expect(stripHtml('Tom &amp; Jerry&#39;s &quot;Show&quot;')).toBe('Tom & Jerry\'s "Show"');
  });

  it('collapses three or more consecutive newlines to a blank line', () => {
    expect(stripHtml('<p>A</p><p></p><p>B</p>')).toBe('A\n\nB');
  });
});

describe('decodeHtmlEntities', () => {
  it('decodes named entities', () => {
    expect(decodeHtmlEntities('&amp;&lt;&gt;&quot;&apos;&nbsp;')).toBe('&<>"\' ');
  });

  it('decodes decimal and hex numeric entities', () => {
    expect(decodeHtmlEntities('&#65;&#x42;')).toBe('AB');
  });

  it('leaves an unrecognized named entity untouched', () => {
    expect(decodeHtmlEntities('&frobnicate;')).toBe('&frobnicate;');
  });
});

describe('stripHtml / decodeHtmlEntities — contributor-authored content', () => {
  it('leaves an entity naming an inherited Object property untouched instead of resolving it', () => {
    expect(decodeHtmlEntities('&constructor;')).toBe('&constructor;');
    expect(decodeHtmlEntities('&__proto__;')).toBe('&__proto__;');
    expect(decodeHtmlEntities('&toString;&hasOwnProperty;')).toBe('&toString;&hasOwnProperty;');
  });

  it('leaves an out-of-range numeric entity untouched instead of throwing', () => {
    expect(stripHtml('Before &#1114112; after')).toBe('Before &#1114112; after');
    expect(stripHtml('Before &#x110000; after')).toBe('Before &#x110000; after');
    expect(stripHtml('&#99999999999;')).toBe('&#99999999999;');
  });

  it('strips control characters, including ones smuggled in as numeric entities', () => {
    expect(stripHtml('Now &#x1b;[31mred&#x1b;[0m')).toBe('Now [31mred[0m');
    expect(stripHtml('A\u0000B\u0007C\u009bD')).toBe('ABCD');
    expect(stripHtml('one\u2028two\u2029three')).toBe('onetwothree');
  });

  it('keeps the newlines the paragraph and <br> conversions produce', () => {
    expect(stripHtml('<p>A</p>B<br>C')).toBe('A\n\nB\nC');
  });

  it('does not let entity decoding reintroduce an element the tag pass removed', () => {
    expect(stripHtml('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')).toBe(
      'script>alert(1)/script>',
    );
    expect(stripHtml('&#60;img src=x onerror=alert(1)&#62;')).toBe('img src=x onerror=alert(1)>');
  });

  it('keeps a prose comparison whose < is not an element name', () => {
    expect(stripHtml('<p>a &lt; b and 2 &gt; 1</p>')).toBe('a < b and 2 > 1');
    expect(stripHtml('rated &lt;3 by fans')).toBe('rated <3 by fans');
  });
});

describe('normalizeCountry', () => {
  it('uppercases a lowercase code', () => {
    expect(normalizeCountry('gb')).toBe('GB');
  });

  it('folds UK to GB', () => {
    expect(normalizeCountry('UK')).toBe('GB');
    expect(normalizeCountry('uk')).toBe('GB');
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeCountry(' us ')).toBe('US');
  });

  it('leaves an already-correct code unchanged', () => {
    expect(normalizeCountry('JP')).toBe('JP');
  });
});

describe('assertTimezone', () => {
  it('returns a valid IANA zone name unchanged', () => {
    expect(assertTimezone('America/Los_Angeles')).toBe('America/Los_Angeles');
  });

  it('throws a validationError with reason invalid_timezone for a bogus zone', () => {
    try {
      assertTimezone('Not/AZone');
      throw new Error('expected assertTimezone to throw');
    } catch (error) {
      expect(error).toMatchObject({ data: { reason: 'invalid_timezone' } });
    }
  });
});

describe('todayIn', () => {
  it('returns an ISO calendar date', () => {
    expect(todayIn('UTC')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('resolves a different calendar date per zone at the same instant', () => {
    // 2026-09-19T23:30:00Z is already 2026-09-20 in Tokyo (UTC+9) and still
    // 2026-09-19 in Los Angeles (UTC-7) — proves the zone is actually consulted,
    // not just formatted with a fixed UTC date.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T23:30:00Z'));
    try {
      expect(todayIn('Asia/Tokyo')).toBe('2026-09-20');
      expect(todayIn('America/Los_Angeles')).toBe('2026-09-19');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

describe('normalizeShow', () => {
  it('normalizes a fully-populated show', () => {
    const show = normalizeShow(rawShow());
    expect(show).toMatchObject({
      id: 169,
      name: 'Breaking Bad',
      url: 'https://www.tvmaze.com/shows/169/breaking-bad',
      type: 'Scripted',
      language: 'English',
      status: 'Ended',
      premiered: '2008-01-20',
      ended: '2013-09-29',
      genres: ['Drama', 'Crime', 'Thriller'],
      runtime_minutes: 60,
      average_runtime_minutes: 47,
      rating: 9.3,
      channel: 'AMC',
      channel_type: 'network',
      channel_country: 'US',
      network: { name: 'AMC', country: 'US', timezone: 'America/New_York' },
      externals: { tvrage: 18164, thetvdb: 81189, imdb: 'tt0903747' },
    });
    expect(show.summary).toBe(
      'Breaking Bad follows protagonist Walter White.\n\nA high school chemistry teacher.',
    );
    expect(show.image_url).toContain('original_untouched');
  });

  it('omits optional fields entirely for a sparse show, never coercing to 0/""/false', () => {
    const show = normalizeShow(rawShowSparse());
    expect(show.genres).toEqual([]);
    expect(show.externals).toEqual({});
    expect(show).not.toHaveProperty('rating');
    expect(show).not.toHaveProperty('summary');
    expect(show).not.toHaveProperty('image_url');
    expect(show).not.toHaveProperty('channel');
    expect(show).not.toHaveProperty('channel_type');
    expect(show).not.toHaveProperty('status');
  });

  it('prefers webChannel over network and marks channel_type web_channel', () => {
    const show = normalizeShow(rawShowStreaming());
    expect(show.channel).toBe('Netflix');
    expect(show.channel_type).toBe('web_channel');
    expect(show).not.toHaveProperty('channel_country');
  });

  it('falls back to network when only network is present', () => {
    const show = normalizeShow(rawShow({ webChannel: null }));
    expect(show.channel).toBe('AMC');
    expect(show.channel_type).toBe('network');
  });
});

describe('normalizeEpisode — air time resolution', () => {
  it('resolves an announced airtime into the requested zone (time_known true)', () => {
    const episode = normalizeEpisode(rawEpisode(), 'America/New_York');
    expect(episode.time_known).toBe(true);
    expect(episode.local_date).toBe('2008-01-20');
    expect(episode.local_time).toContain('22:00');
    expect(episode.airstamp).toBe('2008-01-21T03:00:00+00:00');
  });

  it('reports time_known false and the raw airdate for an empty airtime, never inventing a clock time', () => {
    const episode = normalizeEpisode(rawEpisodeNoTime(), 'America/Los_Angeles');
    expect(episode.time_known).toBe(false);
    expect(episode.local_date).toBe('2026-09-18');
    expect(episode.airdate).toBe('2026-09-18');
    expect(episode).not.toHaveProperty('local_time');
  });

  it('omits number for a special, and carries a non-regular type', () => {
    const episode = normalizeEpisode(rawEpisodeSpecial(), 'UTC');
    expect(episode).not.toHaveProperty('number');
    expect(episode.type).toBe('significant_special');
  });

  it.each([null, '', '  '])('omits a missing episode airdate (%j)', (airdate) => {
    const episode = normalizeEpisode(rawEpisode({ airdate }), 'UTC');
    expect(episode).not.toHaveProperty('airdate');
  });

  it('renders the correct local time across a DST boundary in one zone', () => {
    // Same zone (America/New_York), one airstamp in EST and one in EDT.
    const winter = normalizeEpisode(
      rawEpisode({ airstamp: '2026-01-15T17:00:00+00:00' }),
      'America/New_York',
    );
    const summer = normalizeEpisode(
      rawEpisode({ airstamp: '2026-07-15T17:00:00+00:00' }),
      'America/New_York',
    );

    const expectedWinter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }).formatToParts(new Date('2026-01-15T17:00:00+00:00'));
    const expectedSummer = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }).formatToParts(new Date('2026-07-15T17:00:00+00:00'));
    const part = (parts: Intl.DateTimeFormatPart[], type: string) =>
      parts.find((p) => p.type === type)?.value;

    expect(winter.local_date).toBe('2026-01-15');
    expect(winter.local_time).toBe(
      `2026-01-15 ${part(expectedWinter, 'hour')}:${part(expectedWinter, 'minute')} ${part(expectedWinter, 'timeZoneName')}`,
    );
    expect(summer.local_date).toBe('2026-07-15');
    expect(summer.local_time).toBe(
      `2026-07-15 ${part(expectedSummer, 'hour')}:${part(expectedSummer, 'minute')} ${part(expectedSummer, 'timeZoneName')}`,
    );
    // The two offsets genuinely differ — otherwise this test would pass by accident.
    expect(part(expectedWinter, 'timeZoneName')).not.toBe(part(expectedSummer, 'timeZoneName'));
  });

  it('renders the same instant correctly in a second zone (Tokyo, no DST)', () => {
    const episode = normalizeEpisode(
      rawEpisode({ airstamp: '2026-07-15T17:00:00+00:00' }),
      'Asia/Tokyo',
    );
    expect(episode.local_date).toBe('2026-07-16');
    expect(episode.local_time).toContain('02:00');
  });

  it('exposes trimmed airtime when non-empty and omits it when blank, null, or absent', () => {
    expect(normalizeEpisode(rawEpisode({ airtime: ' 20:30 ' }), 'UTC').airtime).toBe('20:30');
    for (const airtime of ['', '   ', null] as const) {
      const episode = normalizeEpisode(rawEpisode({ airtime }), 'UTC');
      expect(episode).not.toHaveProperty('airtime');
      expect(episode.time_known).toBe(false);
    }
    const { airtime: _omitted, ...withoutAirtime } = rawEpisode();
    const absent = normalizeEpisode(withoutAirtime, 'UTC');
    expect(absent).not.toHaveProperty('airtime');
    expect(absent.time_known).toBe(false);
  });

  it('handles undated episodes with null/blank airstamp and airdate without epoch 1970 or TypeError', () => {
    // Live shape: show 10643 S1E3 ("Code of Honor") — airdate "", airtime "19:00", airstamp null.
    const undatedWithAirtime = normalizeEpisode(
      rawEpisode({
        id: 1_854_101,
        name: 'Code of Honor',
        airdate: '',
        airtime: '19:00',
        airstamp: null,
      }),
      'UTC',
    );
    expect(undatedWithAirtime.time_known).toBe(false);
    expect(undatedWithAirtime.airtime).toBe('19:00');
    expect(undatedWithAirtime).not.toHaveProperty('airstamp');
    expect(undatedWithAirtime).not.toHaveProperty('airdate');
    expect(undatedWithAirtime).not.toHaveProperty('local_date');
    expect(undatedWithAirtime).not.toHaveProperty('local_time');

    // Live shape: show 82 S8 special ("Greatest Moments") — airdate "", airtime "", airstamp null.
    const undatedSpecial = normalizeEpisode(
      rawEpisode({
        id: 1_636_493,
        name: 'Greatest Moments',
        number: null,
        type: 'insignificant_special',
        airdate: '',
        airtime: '',
        airstamp: null,
      }),
      'UTC',
    );
    expect(undatedSpecial.time_known).toBe(false);
    expect(undatedSpecial).not.toHaveProperty('airstamp');
    expect(undatedSpecial).not.toHaveProperty('airdate');
    expect(undatedSpecial).not.toHaveProperty('airtime');
    expect(undatedSpecial).not.toHaveProperty('local_date');
    expect(undatedSpecial).not.toHaveProperty('local_time');

    // Null/absent airdate alongside null airstamp must not throw TypeError.
    const { airdate: _omittedAirdate, ...withoutAirdate } = rawEpisode({
      airtime: null,
      airstamp: null,
    });
    for (const raw of [
      rawEpisode({ airdate: null, airtime: null, airstamp: null }),
      withoutAirdate,
    ]) {
      const allNull = normalizeEpisode(raw, 'UTC');
      expect(allNull.time_known).toBe(false);
      expect(allNull).not.toHaveProperty('airstamp');
      expect(allNull).not.toHaveProperty('local_date');
      expect(allNull).not.toHaveProperty('local_time');
    }

    // Null airstamp with a real airdate keeps airdate as local_date, time_known false.
    const dateOnly = normalizeEpisode(
      rawEpisode({ airdate: '2026-09-18', airtime: '', airstamp: null }),
      'America/Los_Angeles',
    );
    expect(dateOnly.time_known).toBe(false);
    expect(dateOnly.airdate).toBe('2026-09-18');
    expect(dateOnly.local_date).toBe('2026-09-18');
    expect(dateOnly).not.toHaveProperty('airstamp');
    expect(dateOnly).not.toHaveProperty('local_time');

    // Empty-string airstamp with non-empty airtime must not fabricate a date or time.
    const blankAirstamp = normalizeEpisode(
      rawEpisode({ airdate: '', airtime: '20:00', airstamp: '' }),
      'UTC',
    );
    expect(blankAirstamp.time_known).toBe(false);
    expect(blankAirstamp.airtime).toBe('20:00');
    expect(blankAirstamp).not.toHaveProperty('airstamp');
    expect(blankAirstamp).not.toHaveProperty('local_date');
    expect(blankAirstamp).not.toHaveProperty('local_time');

    // Valid airstamp with missing airdate and empty airtime falls back to airstamp's YYYY-MM-DD prefix.
    const stampPrefixFallback = normalizeEpisode(
      rawEpisode({ airdate: '', airtime: '', airstamp: '2026-09-18T12:00:00+00:00' }),
      'America/Los_Angeles',
    );
    expect(stampPrefixFallback.time_known).toBe(false);
    expect(stampPrefixFallback.airstamp).toBe('2026-09-18T12:00:00+00:00');
    expect(stampPrefixFallback.local_date).toBe('2026-09-18');
    expect(stampPrefixFallback).not.toHaveProperty('local_time');

    // Unparseable airstamp with blank airdate must not slice garbage into local_date.
    const bogusAirstamp = normalizeEpisode(
      rawEpisode({ airdate: '', airtime: '20:00', airstamp: 'not-a-timestamp' }),
      'UTC',
    );
    expect(bogusAirstamp.time_known).toBe(false);
    expect(bogusAirstamp.airstamp).toBe('not-a-timestamp');
    expect(bogusAirstamp).not.toHaveProperty('local_date');
    expect(bogusAirstamp).not.toHaveProperty('local_time');
  });
});

describe('normalizeSeason', () => {
  it('normalizes a fully-populated season', () => {
    expect(normalizeSeason(rawSeason())).toMatchObject({
      id: 1,
      number: 1,
      episode_order: 7,
      premiere_date: '2008-01-20',
      end_date: '2008-03-09',
      channel: 'AMC',
    });
  });

  it('omits name when empty and channel when neither network nor webChannel is present', () => {
    const season = normalizeSeason(rawSeason({ name: '', network: null, webChannel: null }));
    expect(season).not.toHaveProperty('channel');
  });
});

describe('normalizeCastCredit / normalizeCrewCredit', () => {
  it('normalizes a cast row with character, self, and voice', () => {
    const credit = normalizeCastCredit(rawCastCredit());
    expect(credit).toMatchObject({
      person_name: 'Bryan Cranston',
      person_id: 1,
      character_name: 'Walter White',
      as_self: false,
      voice_only: false,
    });
    expect(credit).not.toHaveProperty('credit_type');
  });

  it('normalizes a crew row with credit_type and no character/self/voice fields', () => {
    const credit = normalizeCrewCredit(rawCrewCredit());
    expect(credit).toMatchObject({
      person_name: 'Vince Gilligan',
      credit_type: 'Executive Producer',
    });
    expect(credit).not.toHaveProperty('character_name');
    expect(credit).not.toHaveProperty('as_self');
    expect(credit).not.toHaveProperty('voice_only');
  });

  it('normalizes a guest-crew row, reading its role from guestCrewType rather than type', () => {
    const credit = normalizeGuestCrewCredit(rawGuestCrewCredit({ guestCrewType: 'Writer' }));
    expect(credit).toEqual({
      person_name: 'Ben Stiller',
      person_url: 'https://www.tvmaze.com/people/39582/ben-stiller',
      person_id: 39_582,
      credit_type: 'Writer',
      person_image_url: 'https://static.tvmaze.com/uploads/images/original_untouched/10/25671.jpg',
    });
  });

  it('omits credit_type on a guest-crew row whose role is missing', () => {
    const credit = normalizeGuestCrewCredit(rawGuestCrewCredit({ guestCrewType: null }));
    expect(credit).not.toHaveProperty('credit_type');
  });
});

describe('normalizeScheduleShow', () => {
  it('keeps only the compact reference fields, dropping the profile', () => {
    expect(normalizeScheduleShow(rawShow())).toEqual({
      id: 169,
      name: 'Breaking Bad',
      url: 'https://www.tvmaze.com/shows/169/breaking-bad',
      type: 'Scripted',
      genres: ['Drama', 'Crime', 'Thriller'],
      channel: 'AMC',
      channel_type: 'network',
      channel_country: 'US',
      network: { name: 'AMC', country: 'US', timezone: 'America/New_York' },
    });
  });

  it('picks the streaming service as the channel and leaves absent fields absent', () => {
    expect(normalizeScheduleShow(rawShowStreaming())).toEqual({
      id: 500,
      name: 'Streaming Show',
      url: 'https://www.tvmaze.com/shows/500/streaming-show',
      type: 'Scripted',
      genres: ['Drama'],
      channel: 'Netflix',
      channel_type: 'web_channel',
      web_channel: { name: 'Netflix' },
    });
    expect(normalizeScheduleShow(rawShowSparse())).toEqual({
      id: 999,
      name: 'A Small Title',
      url: 'https://www.tvmaze.com/shows/999/small-title',
      genres: [],
    });
  });
});

// ---------------------------------------------------------------------------
// HTTP boundary
// ---------------------------------------------------------------------------

describe('TvmazeService HTTP boundary', () => {
  let http: ReturnType<typeof createFetchMock>;

  beforeEach(() => {
    http = createFetchMock();
    http.install();
  });

  afterEach(() => {
    http.restore();
  });

  it('searchShows maps {score, show} rows into ShowSearchHit with match_score', async () => {
    http.route({
      match: `${BASE_URL}/search/shows?q=breaking`,
      respond: Response.json([rawSearchHit({ score: 8.4 })]),
    });
    const svc = service();
    const ctx = createMockContext();
    const hits = await svc.searchShows('breaking', ctx);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id: 169, name: 'Breaking Bad', match_score: 8.4 });
  });

  it('searchShows returns an empty array on a clean empty result', async () => {
    http.route({ match: `${BASE_URL}/search/shows?q=zzzz`, respond: Response.json([]) });
    const hits = await service().searchShows('zzzz', createMockContext());
    expect(hits).toEqual([]);
  });

  it('percent-encodes a query so it cannot inject an extra upstream parameter', async () => {
    http.route({
      match: `${BASE_URL}/search/shows?q=breaking%26country%3DZZ%23x`,
      respond: Response.json([]),
    });
    await service().searchShows('breaking&country=ZZ#x', createMockContext());
    expect(http.calls).toHaveLength(1);
  });

  it('refuses a season id the upstream did not send as a plain integer, rather than fetching the path it composes', async () => {
    // `/seasons/1/../../shows/169/episodes` normalizes to the whole-run route.
    http.route({
      match: `${BASE_URL}/shows/169/episodes`,
      respond: Response.json([rawEpisode()]),
    });
    await expect(
      service().getSeasonEpisodes(
        '1/../../shows/169' as unknown as number,
        'UTC',
        createMockContext(),
      ),
    ).rejects.toThrow();
    expect(http.calls).toHaveLength(0);
  });

  it('getShowDetail returns null on a 404 (bad id)', async () => {
    http.route({
      match: `${BASE_URL}/shows/99999999?embed[]=nextepisode&embed[]=previousepisode&embed[]=seasons&embed[]=akas`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });
    const detail = await service().getShowDetail(99_999_999, 'UTC', createMockContext(), {
      seasons: true,
    });
    expect(detail).toBeNull();
  });

  it('getShowDetail omits next_episode when the embed key is absent (Running show mid-hiatus)', async () => {
    const raw = rawShow({
      status: 'Running',
      ended: null,
      _embedded: { previousepisode: rawEpisode(), seasons: [rawSeason()] },
    });
    http.route({
      match: `${BASE_URL}/shows/169?embed[]=nextepisode&embed[]=previousepisode&embed[]=seasons&embed[]=akas`,
      respond: Response.json(raw),
    });
    const detail = await service().getShowDetail(169, 'UTC', createMockContext(), {
      seasons: true,
    });
    expect(detail?.previous_episode).toBeDefined();
    expect(detail?.next_episode).toBeUndefined();
    expect(detail?.seasons).toHaveLength(1);
  });

  it('lookupShow resolves an id to a show (301-then-follow modeled as the final 200)', async () => {
    http.route({
      match: `${BASE_URL}/lookup/shows?imdb=tt0903747`,
      respond: Response.json(rawShow()),
    });
    const show = await service().lookupShow('imdb', 'tt0903747', createMockContext());
    expect(show?.id).toBe(169);
  });

  it('lookupShow returns null on a 404-with-null-body miss', async () => {
    http.route({
      match: `${BASE_URL}/lookup/shows?imdb=tt0000000`,
      respond: new Response('null', { status: 404 }),
    });
    const show = await service().lookupShow('imdb', 'tt0000000', createMockContext());
    expect(show).toBeNull();
  });

  it('getShowWithSeasons maps the seasons embed', async () => {
    http.route({
      match: `${BASE_URL}/shows/169?embed[]=seasons`,
      respond: Response.json(
        rawShow({ _embedded: { seasons: [rawSeason(), rawSeason({ id: 2, number: 2 })] } }),
      ),
    });
    const result = await service().getShowWithSeasons(169, createMockContext());
    expect(result?.seasons.map((s) => s.number)).toEqual([1, 2]);
  });

  it('getSeasonEpisodes always includes specials (no local filtering at the service layer)', async () => {
    http.route({
      match: `${BASE_URL}/seasons/1/episodes`,
      respond: Response.json([rawEpisode(), rawEpisodeSpecial()]),
    });
    const episodes = await service().getSeasonEpisodes(1, 'UTC', createMockContext());
    expect(episodes).toHaveLength(2);
    expect(episodes?.map((e) => e.type)).toEqual(['regular', 'significant_special']);
  });

  it('getShowEpisodes always requests ?specials=1 and returns the specials with the run, from one cached URL', async () => {
    http.route({
      match: `${BASE_URL}/shows/169/episodes?specials=1`,
      respond: () => Response.json([rawEpisode(), rawEpisodeSpecial()]),
    });
    const svc = service({ cacheTtlS: 300 });
    const first = await svc.getShowEpisodes(169, 'UTC', createMockContext());
    const second = await svc.getShowEpisodes(169, 'UTC', createMockContext());
    expect(first?.map((e) => e.type)).toEqual(['regular', 'significant_special']);
    expect(second).toEqual(first);
    expect(http.calls.map((call) => call.request.url)).toEqual([
      `${BASE_URL}/shows/169/episodes?specials=1`,
    ]);
  });

  it('getShowEpisodes returns null on a 404', async () => {
    http.route({
      match: `${BASE_URL}/shows/99999999/episodes?specials=1`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });
    await expect(
      service().getShowEpisodes(99_999_999, 'UTC', createMockContext()),
    ).resolves.toBeNull();
  });

  it('getEpisodesByDate reads /episodesbydate, keeping specials and resolving air times', async () => {
    http.route({
      match: `${BASE_URL}/shows/2756/episodesbydate?date=2025-03-12`,
      respond: Response.json([
        rawEpisode({ id: 3_166_429, airdate: '2025-03-12', airstamp: '2025-03-13T03:35:00+00:00' }),
        rawEpisodeSpecial({ id: 7 }),
      ]),
    });
    const episodes = await service().getEpisodesByDate(
      2756,
      '2025-03-12',
      'America/New_York',
      createMockContext(),
    );
    expect(episodes?.map((e) => [e.id, e.type, e.local_date])).toEqual([
      [3_166_429, 'regular', '2025-03-12'],
      [7, 'significant_special', '2015-12-25'],
    ]);
  });

  it('getEpisodesByDate returns null on the 404 the route gives for an empty date or a bad show', async () => {
    http.route({
      match: `${BASE_URL}/shows/2756/episodesbydate?date=2025-03-15`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });
    await expect(
      service().getEpisodesByDate(2756, '2025-03-15', 'UTC', createMockContext()),
    ).resolves.toBeNull();
  });

  it('getEpisodesByDate reclassifies a 422 on a non-calendar date as invalid_date', async () => {
    http.route({
      match: `${BASE_URL}/shows/2756/episodesbydate?date=2025-02-30`,
      respond: new Response(tvmazeErrorBody('Unprocessable entity', 'Not a valid ISO date', 422), {
        status: 422,
      }),
    });
    await expect(
      service().getEpisodesByDate(2756, '2025-02-30', 'UTC', createMockContext()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_date' } });
  });

  it('getScheduleFeed normalizes a linear row nested at entry.show', async () => {
    http.route({
      match: `${BASE_URL}/schedule?country=US&date=2026-09-18`,
      respond: Response.json([{ ...rawEpisode(), show: rawShow() }]),
    });
    const entries = await service().getScheduleFeed(
      { kind: 'linear', country: 'US' },
      '2026-09-18',
      'UTC',
      createMockContext(),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ feed: 'linear', show: { id: 169 } });
    // Schedule rows carry the compact reference, not the profile.
    expect(entries[0]?.show).not.toHaveProperty('summary');
    expect(entries[0]?.show).not.toHaveProperty('externals');
  });

  it('getScheduleFeed normalizes a streaming row nested at entry._embedded.show', async () => {
    http.route({
      match: `${BASE_URL}/schedule/web?country=&date=2026-09-18`,
      respond: Response.json([{ ...rawEpisodeNoTime(), _embedded: { show: rawShowStreaming() } }]),
    });
    const entries = await service().getScheduleFeed(
      { kind: 'web-global' },
      '2026-09-18',
      'UTC',
      createMockContext(),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ feed: 'streaming', show: { id: 500, channel: 'Netflix' } });
  });

  it('getScheduleFeed skips a row that carries no show at all (neither shape)', async () => {
    http.route({
      match: `${BASE_URL}/schedule?country=US&date=2026-09-18`,
      respond: Response.json([rawEpisode()]),
    });
    const entries = await service().getScheduleFeed(
      { kind: 'linear', country: 'US' },
      '2026-09-18',
      'UTC',
      createMockContext(),
    );
    expect(entries).toEqual([]);
  });

  it('getShowCredits normalizes both shapes in a single request', async () => {
    http.route({
      match: `${BASE_URL}/shows/169?embed[]=cast&embed[]=crew`,
      respond: Response.json(
        rawShow({ _embedded: { cast: [rawCastCredit()], crew: [rawCrewCredit()] } }),
      ),
    });
    const result = await service().getShowCredits(169, true, createMockContext());
    expect(http.calls).toHaveLength(1);
    const cast = result?.cast;
    const crew = result?.crew;
    expect(cast?.[0]).toMatchObject({
      person_name: 'Bryan Cranston',
      character_name: 'Walter White',
    });
    expect(crew?.[0]).toMatchObject({
      person_name: 'Vince Gilligan',
      credit_type: 'Executive Producer',
    });
    expect(crew?.[0]).not.toHaveProperty('character_name');
  });

  it('getEpisodeCredits reads guest cast and guest crew from one embed request', async () => {
    http.route({
      match: `${BASE_URL}/episodes/2939679?embed[]=guestcast&embed[]=guestcrew`,
      respond: Response.json({
        ...rawEpisode({ id: 2_939_679 }),
        _embedded: { guestcast: [rawCastCredit()], guestcrew: [rawGuestCrewCredit()] },
      }),
    });
    const credits = await service().getEpisodeCredits(2_939_679, true, createMockContext());
    expect(credits?.cast).toEqual([expect.objectContaining({ character_name: 'Walter White' })]);
    expect(credits?.crew).toEqual([
      expect.objectContaining({ person_name: 'Ben Stiller', credit_type: 'Director' }),
    ]);
    expect(http.calls).toHaveLength(1);
  });

  it('getEpisodeCredits reads a missing embed key as an empty list', async () => {
    http.route({
      match: `${BASE_URL}/episodes/11?embed[]=guestcast&embed[]=guestcrew`,
      respond: Response.json({ ...rawEpisode(), _embedded: { guestcast: [] } }),
    });
    await expect(service().getEpisodeCredits(11, true, createMockContext())).resolves.toEqual({
      subject: {
        name: 'Pilot',
        season: 1,
        number: 1,
        airdate: '2008-01-20',
        url: 'https://www.tvmaze.com/episodes/11/breaking-bad-1x01-pilot',
      },
      cast: [],
      crew: [],
    });
  });

  it('getEpisodeCredits returns null on a 404', async () => {
    http.route({
      match: `${BASE_URL}/episodes/99999999?embed[]=guestcast&embed[]=guestcrew`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });
    await expect(
      service().getEpisodeCredits(99_999_999, true, createMockContext()),
    ).resolves.toBeNull();
  });

  it('getEpisodeCredits without crew returns null on a 404', async () => {
    http.route({
      match: `${BASE_URL}/episodes/99999999?embed[]=guestcast`,
      respond: new Response(tvmazeErrorBody('Not Found', '', 404), { status: 404 }),
    });
    const guestCast = await service().getEpisodeCredits(99_999_999, false, createMockContext());
    expect(guestCast).toBeNull();
  });

  it('getPersonCredits projects channel, channel_type, and rating on cast and crew without leaking carrier objects (#31)', async () => {
    http.route({
      match: `${BASE_URL}/people/39582/crewcredits?embed[]=show`,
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
              id: 99_001,
              name: 'Blank Carrier Show',
              rating: null,
              network: { id: 1, name: '   ', country: null },
              webChannel: { id: 2, name: '', country: null },
            }),
          },
        },
      ]),
    });
    http.route({
      match: `${BASE_URL}/people/14245/castcredits?embed[]=show&embed[]=character`,
      respond: Response.json([
        {
          self: false,
          voice: false,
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
      ]),
    });
    http.route({
      match: `${BASE_URL}/people/14245/guestcastcredits?embed[]=episode&embed[]=character`,
      respond: Response.json([
        {
          self: false,
          voice: true,
          _embedded: {
            episode: {
              ...rawEpisode({ id: 5665, rating: { average: 8.1 } }),
              _links: { show: { href: 'https://api.tvmaze.com/shows/84', name: 'Family Guy' } },
            },
          },
        },
      ]),
    });

    const svc = service();
    const ctx = createMockContext();
    const crew = await svc.getPersonCredits(39_582, 'crew', ctx);
    expect(crew).toHaveLength(4);
    expect(crew[0]).toMatchObject({
      show_id: 1728,
      channel: 'Comedy Central',
      channel_type: 'network',
      rating: 7.6,
    });
    expect(crew[1]).toMatchObject({
      show_id: 6778,
      channel: 'IFC',
      channel_type: 'network',
    });
    expect(crew[1]).not.toHaveProperty('rating');
    expect(crew[2]).toMatchObject({
      show_id: 44_933,
      channel: 'Apple TV',
      channel_type: 'web_channel',
      rating: 7.7,
    });
    expect(crew[3]).not.toHaveProperty('channel');
    expect(crew[3]).not.toHaveProperty('channel_type');
    expect(crew[3]).not.toHaveProperty('rating');
    for (const row of crew) {
      expect(row).not.toHaveProperty('channel_country');
      expect(row).not.toHaveProperty('network');
      expect(row).not.toHaveProperty('web_channel');
    }

    const cast = await svc.getPersonCredits(14_245, 'cast', ctx);
    expect(cast[0]).toMatchObject({
      show_id: 27_845,
      channel: 'AMC.com',
      channel_type: 'web_channel',
      rating: 7,
    });
    expect(cast[0]).not.toHaveProperty('channel_country');
    expect(cast[0]).not.toHaveProperty('network');
    expect(cast[0]).not.toHaveProperty('web_channel');

    const guest = await svc.getPersonCredits(14_245, 'guest', ctx);
    expect(guest[0]).toMatchObject({ show_id: 84, episode_id: 5665 });
    expect(guest[0]).not.toHaveProperty('channel');
    expect(guest[0]).not.toHaveProperty('channel_type');
    expect(guest[0]).not.toHaveProperty('rating');
    expect(http.calls).toHaveLength(3);
  });

  it('caches an identical URL — the second call makes no new fetch', async () => {
    http.route({
      match: `${BASE_URL}/shows/169?embed[]=cast`,
      respond: Response.json(rawShow({ _embedded: { cast: [rawCastCredit()] } })),
    });
    const svc = service({ cacheTtlS: 300 });
    const ctx = createMockContext();
    await svc.getShowCredits(169, false, ctx);
    await svc.getShowCredits(169, false, ctx);
    expect(http.calls).toHaveLength(1);
  });

  it('propagates the caller cancellation even for an exact cache hit', async () => {
    http.route({ match: `${BASE_URL}/shows/169?embed[]=cast`, respond: Response.json(rawShow()) });
    const svc = service({ cacheTtlS: 300 });
    await svc.getShowCredits(169, false, createMockContext());
    const reason = new Error('cancelled by caller');
    const aborted = createMockContext({ signal: AbortSignal.abort(reason) });
    await expect(svc.getShowCredits(169, false, aborted)).rejects.toBe(reason);
    expect(http.calls).toHaveLength(1);
  });

  it('does not cache when cacheTtlS is 0', async () => {
    http.route({
      match: `${BASE_URL}/shows/169?embed[]=cast`,
      respond: Response.json(rawShow({ _embedded: { cast: [rawCastCredit()] } })),
    });
    const svc = service({ cacheTtlS: 0 });
    const ctx = createMockContext();
    await svc.getShowCredits(169, false, ctx);
    await svc.getShowCredits(169, false, ctx);
    expect(http.calls).toHaveLength(2);
  });

  it('reclassifies a 422 "Not a valid ISO country code" body as invalid_country', async () => {
    http.route({
      match: `${BASE_URL}/schedule?country=ZZ&date=2026-09-18`,
      respond: new Response(
        tvmazeErrorBody('Unprocessable entity', 'Not a valid ISO country code', 422),
        {
          status: 422,
        },
      ),
    });
    await expect(
      service().getScheduleFeed(
        { kind: 'linear', country: 'ZZ' },
        '2026-09-18',
        'UTC',
        createMockContext(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_country' } });
  });

  it('reclassifies a 422 "Not a valid ISO date" body as invalid_date', async () => {
    http.route({
      match: `${BASE_URL}/schedule?country=US&date=not-a-date`,
      respond: new Response(tvmazeErrorBody('Unprocessable entity', 'Not a valid ISO date', 422), {
        status: 422,
      }),
    });
    await expect(
      service().getScheduleFeed(
        { kind: 'linear', country: 'US' },
        'not-a-date',
        'UTC',
        createMockContext(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_date' } });
  });

  it('retries a 429 and succeeds once the upstream recovers', async () => {
    let attempts = 0;
    http.route({
      match: `${BASE_URL}/search/shows?q=retry-429`,
      respond: () => {
        attempts += 1;
        if (attempts === 1) return new Response('Too Many Requests', { status: 429 });
        return Response.json([rawSearchHit()]);
      },
    });
    const hits = await service().searchShows('retry-429', createMockContext());
    expect(hits).toHaveLength(1);
    expect(attempts).toBe(2);
  }, 10_000);

  it('retries a connection reset and succeeds once the upstream recovers', async () => {
    let attempts = 0;
    http.route({
      match: `${BASE_URL}/search/shows?q=retry-reset`,
      respond: () => {
        attempts += 1;
        if (attempts === 1) {
          const err = new Error('read ECONNRESET') as Error & { code?: string };
          err.code = 'ECONNRESET';
          throw err;
        }
        return Response.json([rawSearchHit()]);
      },
    });
    const hits = await service().searchShows('retry-reset', createMockContext());
    expect(hits).toHaveLength(1);
    expect(attempts).toBe(2);
  }, 10_000);

  it('preserves a non-retryable ServiceUnavailable (HTTP 501) without retrying or rewrapping as retryable', async () => {
    http.route({
      match: `${BASE_URL}/search/shows?q=not-implemented`,
      respond: new Response('Not Implemented', { status: 501 }),
    });

    const err = await service()
      .searchShows('not-implemented', createMockContext())
      .catch((error: unknown) => error);
    expect(http.calls).toHaveLength(1);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { status: 501, retryable: false },
    });
    expect((err as { data?: { reason?: string } }).data?.reason).not.toBe('search_unavailable');
  });

  // Full retry-exhaustion (the *_unavailable reasons) is covered at the tool
  // level in each tool's own test file — it exercises the identical
  // classification path while also asserting the content[] parity the
  // dual-surface error envelope guarantees, so one real-timing wait covers
  // both concerns instead of duplicating it here.
});
