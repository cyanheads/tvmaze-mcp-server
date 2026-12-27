/**
 * @fileoverview Worldwide premiere calendar by source programming date.
 * @module mcp-server/tools/definitions/find-premieres.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { foldChannel, foldName } from '@/services/tvmaze/fold-name.js';
import { premiereCalendar } from '@/services/tvmaze/premiere-calendar.js';
import { getTvmazeService, normalizeEpisode, todayIn } from '@/services/tvmaze/tvmaze-service.js';
import type { Carrier } from '@/services/tvmaze/types.js';
import { validatedCountry } from '@/services/tvmaze/validated-country.js';
import { DEFAULT_PAGE_SIZE, enrichPage, pageOf } from './paging.js';
import {
  Episode,
  episodeLines,
  field,
  inline,
  noticeText,
  ScheduleShow,
  ShowSummary,
  scheduleShowLines,
} from './shared-schemas.js';
import { sourceUnavailable } from './source-unavailable.js';

const kind = z.enum(['series', 'season']);
const premiereShow = ScheduleShow.extend({
  language: ShowSummary.shape.language,
  premiered: ShowSummary.shape.premiered,
});

/** List future episode ones without fetching individual shows or daily feeds. */
export const findPremieres = tool('tvmaze_find_premieres', {
  title: 'TVmaze Find Premieres',
  description:
    'Find upcoming series and season premieres worldwide by inclusive programming date. Episode 1 starts a series in season 1 and a new season thereafter. For season numbers of 1900 or higher only a match to the recorded series premiere date counts. TVmaze caches the full schedule daily and only listed episodes appear.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  errors: [
    sourceUnavailable,
    {
      reason: 'invalid_timezone',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The runtime does not recognize the timezone.',
      recovery: 'Pass an IANA timezone such as America/Los_Angeles or omit timezone.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_country',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The country code is unassigned.',
      recovery: 'Pass an ISO 3166-1 alpha-2 code such as US or GB.',
      thrownBy: 'service',
    },
    {
      reason: 'past_start',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The start precedes today in the selected zone.',
      recovery: 'Use tvmaze_get_schedule for past dates or choose today or later.',
    },
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The end precedes the start.',
      recovery: 'Choose an end_date on or after start_date.',
    },
  ],
  input: z.object({
    start_date: z.iso
      .date()
      .optional()
      .describe(
        'First programming date (YYYY-MM-DD), today or later. Defaults to today in timezone.',
      ),
    end_date: z.iso
      .date()
      .optional()
      .describe(
        'Last programming date (YYYY-MM-DD), inclusive. Defaults to 29 days after start_date.',
      ),
    premiere: z
      .enum(['series', 'season', 'any'])
      .default('any')
      .describe('Choose new series, returning seasons or both.'),
    country: z
      .string()
      .regex(/^[A-Za-z]{2}$/)
      .optional()
      .describe(
        'ISO 3166-1 alpha-2 carrier country, including global web services. Omit for worldwide. UK maps to GB.',
      ),
    channel: z
      .string()
      .trim()
      .optional()
      .describe(
        'Whole network or web channel name, ignoring case and Latin accents. Plus matches +. When combined with country the same carrier must match both. Blank means all.',
      ),
    genre: z
      .string()
      .trim()
      .optional()
      .describe('Whole genre such as Drama, case-insensitive. Blank means all.'),
    timezone: z
      .string()
      .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
      .optional()
      .describe('IANA timezone for today and converted times. Defaults to the server timezone.'),
    limit: z
      .number()
      .int()
      .min(1)
      .default(DEFAULT_PAGE_SIZE)
      .describe('Maximum premieres per page. Values above 250 are clamped to 250.'),
    cursor: z
      .string()
      .optional()
      .describe(
        'Pass next_cursor from the preceding page with the same filters and dates. Omit for the first page.',
      ),
  }),
  output: z.object({
    premieres: z
      .array(
        Episode.extend({
          premiere: kind.describe('Series debut or returning season.'),
          show: premiereShow.describe(
            'Show identity, language, genres, premiere date and carriers where listed.',
          ),
        }).describe('One first episode and its show.'),
      )
      .describe('Matching first episodes in programming date then episode ID order.'),
    start_date: z.string().describe('First programming date included.'),
    end_date: z.string().describe('Last programming date included.'),
    timezone: z.string().describe('Timezone used for air times and today.'),
    snapshot_at: z.string().describe('UTC instant the server loaded the schedule.'),
    snapshot_age_seconds: z
      .number()
      .describe('Elapsed whole seconds since this server loaded the schedule.'),
    omitted_year_seasons: z
      .number()
      .describe(
        'Year-numbered first episodes matching dates and show filters without a confirmed series debut, before filtering by premiere kind.',
      ),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
    has_more: z.boolean().describe('True when more premieres follow.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Matching premieres before paging.'),
    truncated: z.boolean().optional().describe('True when additional results remain.'),
    shown: z.number().optional().describe('Rows returned when clamped or truncated.'),
    cap: z.number().optional().describe('Applied page size when clamped or truncated.'),
    notice: z.string().describe('Schedule freshness, coverage, omissions and paging guidance.'),
  },
  enrichmentTrailer: { notice: { render: noticeText } },
  async handler(input, ctx) {
    const service = getTvmazeService();
    const timezone = service.resolveTimezone(input.timezone);
    const today = todayIn(timezone);
    const start = input.start_date ?? today;
    if (start < today)
      throw ctx.fail('past_start', `The premiere calendar starts today (${today}).`);
    const end =
      input.end_date ??
      new Date(Math.min(Date.parse(start) + 29 * 86_400_000, Date.parse('9999-12-31')))
        .toISOString()
        .slice(0, 10);
    if (end < start) throw ctx.fail('invalid_range', 'end_date precedes start_date.');
    const country = input.country ? validatedCountry(input.country) : undefined;
    const channel = input.channel ? foldChannel(input.channel) : undefined;
    const genre = input.genre ? foldName(input.genre) : undefined;
    const matches = (carrier: Carrier | undefined, web: boolean) =>
      carrier !== undefined &&
      (country === undefined ||
        carrier.country === country ||
        (web && carrier.country === undefined)) &&
      (channel === undefined || (channel !== '' && foldChannel(carrier.name) === channel));
    const snapshot = await premiereCalendar(service, ctx);
    let omitted = 0;
    const entries = [];
    for (const { episode, show, premiere } of snapshot.rows) {
      if (episode.airdate < start || episode.airdate > end) continue;
      if (
        genre !== undefined &&
        (!genre || !show.genres.some((value) => foldName(value) === genre))
      )
        continue;
      if (
        (country || channel !== undefined) &&
        !matches(show.network, false) &&
        !matches(show.web_channel, true)
      )
        continue;
      if (!premiere) {
        omitted++;
        continue;
      }
      if (input.premiere === 'any' || input.premiere === premiere)
        entries.push({ episode, show, premiere });
    }
    const page = pageOf(entries, input.cursor, input.limit, ctx);
    const notices = [
      'TVmaze caches this schedule daily. This server keeps a snapshot for 24 hours. Only listed episodes are covered.',
    ];
    if (omitted)
      notices.push(
        `${omitted} year-numbered first episode(s) omitted because the series premiere date was absent or different.`,
      );
    if (snapshot.incomplete)
      notices.push(
        `${snapshot.incomplete} first episode(s) in the worldwide schedule lacked a show, date or season and could not be classified.`,
      );
    if (!page.total)
      notices.push('No matching premieres are listed. Try wider dates or fewer filters.');
    enrichPage(ctx, page, 'premieres', notices);
    return {
      premieres: page.items.map(({ episode, show, premiere }) => ({
        ...normalizeEpisode(episode, timezone),
        show,
        premiere,
      })),
      start_date: start,
      end_date: end,
      timezone,
      snapshot_at: new Date(snapshot.fetchedAtMs).toISOString(),
      snapshot_age_seconds: Math.floor((Date.now() - snapshot.fetchedAtMs) / 1000),
      omitted_year_seasons: omitted,
      has_more: page.nextCursor !== undefined,
      ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
    };
  },
  format: (result) => {
    const lines = [
      '# TVmaze premieres',
      [
        field('start_date', result.start_date),
        field('end_date', result.end_date),
        field('timezone', result.timezone),
      ].join(' | '),
      [
        field('snapshot_at', result.snapshot_at),
        field('snapshot_age_seconds', result.snapshot_age_seconds),
        field('omitted_year_seasons', result.omitted_year_seasons),
      ].join(' | '),
    ];
    for (const entry of result.premieres) {
      lines.push(
        '',
        `## ${inline(entry.show.name)}`,
        field('premiere', entry.premiere),
        ...scheduleShowLines(entry.show),
        field('language', entry.show.language),
        field('premiered', entry.show.premiered),
        ...episodeLines(entry),
      );
    }
    lines.push('', field('has_more', result.has_more), field('next_cursor', result.next_cursor));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
