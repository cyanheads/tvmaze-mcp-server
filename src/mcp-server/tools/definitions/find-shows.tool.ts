/**
 * @fileoverview tvmaze_find_shows — combined local filters over a completed TVmaze index.
 * @module mcp-server/tools/definitions/find-shows.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { foldChannel, foldName } from '@/services/tvmaze/fold-name.js';
import { IndexedShow } from '@/services/tvmaze/indexed-show.js';
import { getShowIndex } from '@/services/tvmaze/show-index.js';
import { validatedCountry } from '@/services/tvmaze/validated-country.js';
import { DEFAULT_PAGE_SIZE, enrichPage, pageOf } from './paging.js';
import { carrierText, field, inline, noticeText } from './shared-schemas.js';

const text = z.string().trim().optional();
const date = z
  .union([
    z.number().int().min(1000).max(9999).describe('Four-digit year.'),
    z
      .string()
      .trim()
      .regex(/^\d{4}$/)
      .describe('Year as four digits.'),
    z.iso.date().describe('Calendar date in YYYY-MM-DD form.'),
  ])
  .optional();
function boundary(value: z.infer<typeof date>, end: boolean) {
  if (value === undefined) return;
  return String(value).length === 4 ? `${value}-${end ? '12-31' : '01-01'}` : String(value);
}
const ordering = { rating: 'rating DESC', premiered: 'premiered DESC', name: 'title ASC' };

/** Browse matching shows across the full snapshot, with stable ties before slicing. */
export const findShows = tool('tvmaze_find_shows', {
  title: 'TVmaze Find Shows',
  description:
    'Browse shows matching all supplied filters across the TVmaze show index. Pass at least one filter. Use tvmaze_search_shows for fuzzy title matches. First use starts a background download that can take several minutes. After 24 hours a query starts a refresh and returns the previous snapshot.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  errors: [
    {
      reason: 'filter_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No nonblank filter was supplied.',
      recovery: 'Pass a filter such as genre or title.',
    },
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The premiere range is reversed.',
      recovery: 'Set premiered_from on or before premiered_to.',
    },
    {
      reason: 'invalid_country',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The country code is unknown.',
      recovery: 'Pass an ISO alpha-2 country code such as US or GB.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A genre, type or status is unknown.',
      recovery: 'Use a listed value or omit that filter.',
    },
    {
      reason: 'index_building',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The initial show index is building.',
      recovery: 'Try again in a few minutes or use tvmaze_search_shows for a title.',
      retryable: true,
    },
    {
      reason: 'index_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The initial show index failed to build.',
      recovery: 'Retry in a few minutes and contact the server operator if the failure persists.',
      retryable: true,
    },
  ],
  input: z.object({
    genre: text.describe('One genre, for example Crime.'),
    channel: text.describe(
      'Whole broadcast network or streaming service name. Case, Latin accents and plus-sign spelling are ignored.',
    ),
    country: text.describe(
      'ISO alpha-2 country of the same carrier as channel, when both are supplied. UK is accepted for GB.',
    ),
    language: text.describe('Primary language name, for example Danish.'),
    type: text.describe('Program type, for example Scripted.'),
    status: text.describe('Production status, for example Running.'),
    premiered_from: date.describe(
      'Earliest premiere, inclusive. Pass a four-digit year or YYYY-MM-DD.',
    ),
    premiered_to: date.describe(
      'Latest premiere, inclusive. Pass a four-digit year or YYYY-MM-DD.',
    ),
    min_rating: z
      .number()
      .min(0)
      .max(10)
      .optional()
      .describe('Minimum rating, inclusive (0–10). Excludes unrated shows.'),
    title: text.describe(
      'Whole title, ignoring case, Latin accents and typographic punctuation differences.',
    ),
    sort: z
      .enum(['rating', 'premiered', 'name'])
      .default('rating')
      .describe(
        'Highest rating first (unrated last), newest premiere first or alphabetical name. Ties use ascending show id.',
      ),
    limit: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_PAGE_SIZE)
      .describe('Shows per page. Values above 250 are clamped.'),
    cursor: text.describe(
      'Pass next_cursor with the same filters and sort to continue. The current limit sets the page size.',
    ),
  }),
  output: z.object({
    shows: z
      .array(IndexedShow.describe('A matching TVmaze show.'))
      .describe('Matching shows on this page.'),
    unrated_count: z.number().describe('Matching shows without a rating across all pages.'),
    synced_at: z.string().describe('Last successful index sync in UTC (ISO 8601).'),
    has_more: z.boolean().describe('True if another page is available.'),
    next_cursor: text.describe('Pass as cursor for the next page. Absent on the last page.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Matching shows across all pages.'),
    truncated: z.boolean().optional().describe('True when more matching shows remain.'),
    shown: z.number().optional().describe('Shows returned on this page.'),
    cap: z.number().optional().describe('Applied page size when clamped or more shows remain.'),
    notice: text.describe('Paging guidance, empty results or index refresh status.'),
  },
  enrichmentTrailer: { notice: { render: noticeText } },
  async handler(input, ctx) {
    const from = boundary(input.premiered_from, false);
    const to = boundary(input.premiered_to, true);
    if (from && to && from > to)
      throw ctx.fail('invalid_range', 'The earliest premiere exceeds the latest premiere.');
    const where: string[] = [];
    const args: (string | number)[] = [];
    function add(clause: string, ...values: (string | number)[]) {
      where.push(clause);
      args.push(...values);
    }
    if (input.title) add('title = ?', foldName(input.title));
    if (input.language) add('language = ? COLLATE NOCASE', input.language);
    if (input.type) add('type = ? COLLATE NOCASE', input.type);
    if (input.status) add('status = ? COLLATE NOCASE', input.status);
    if (input.genre)
      add('EXISTS (SELECT 1 FROM json_each(genres) WHERE value = ? COLLATE NOCASE)', input.genre);
    if (from) add('premiered >= ?', from);
    if (to) add('premiered <= ?', to);
    if (input.min_rating !== undefined) add('rating >= ?', input.min_rating);
    const country = input.country && validatedCountry(input.country);
    const channel = input.channel && foldChannel(input.channel);
    if (channel && country)
      add(
        '((network = ? AND network_country = ?) OR (web = ? AND web_country = ?))',
        channel,
        country,
        channel,
        country,
      );
    else if (channel) add('(network = ? OR web = ?)', channel, channel);
    else if (country) add('(network_country = ? OR web_country = ?)', country, country);
    if (!where.length)
      throw ctx.fail('filter_required', 'Supply at least one nonblank discovery filter.');

    const result = await getShowIndex().read((db) => {
      const matches = db
        .prepare<{ id: number; rating: number | null }>(
          `SELECT id,rating FROM shows WHERE ${where.join(' AND ')} ORDER BY ${ordering[input.sort]}, id`,
        )
        .all(...args);
      if (!matches.length) {
        for (const key of ['genre', 'type', 'status'] as const) {
          const filter = input[key];
          if (!filter) continue;
          const values = db
            .prepare<{ label: string }>(
              key === 'genre'
                ? 'SELECT DISTINCT value AS label FROM shows,json_each(genres) ORDER BY label'
                : `SELECT DISTINCT ${key} AS label FROM shows WHERE ${key} IS NOT NULL ORDER BY label`,
            )
            .all()
            .map((r) => r.label);
          if (values.length && !values.some((v) => v.toLowerCase() === filter.toLowerCase()))
            throw ctx.fail(
              'unknown_filter',
              `Unknown ${key}. Available values: ${values.join(', ')}.`,
              { field: key, available: values },
            );
        }
      }
      const page = pageOf(matches, input.cursor, input.limit, ctx);
      const fetchShow = db.prepare<{ payload: string }>('SELECT payload FROM shows WHERE id=?');
      const shows = page.items.map(({ id }) => {
        const row = fetchShow.get(id);
        if (!row)
          throw serviceUnavailable('The TVmaze show index could not return a matching record.');
        return IndexedShow.parse(JSON.parse(row.payload));
      });
      return {
        shows,
        page,
        unrated_count: matches.reduce((count, r) => count + Number(r.rating === null), 0),
      };
    }, ctx.signal);
    if (result.kind === 'building')
      throw ctx.fail('index_building', 'The TVmaze show index is building.');
    if (result.kind === 'failed')
      throw ctx.fail('index_failed', 'The previous TVmaze show index build failed.');
    const { shows, page, unrated_count } = result.value;
    const notices = result.notice ? [result.notice] : [];
    if (!page.total) notices.push('No shows matched in this snapshot. Try fewer filters.');
    enrichPage(ctx, page, 'shows', notices);
    return {
      shows,
      unrated_count,
      synced_at: result.syncedAt,
      has_more: !!page.nextCursor,
      ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
    };
  },
  format(result) {
    const lines = [
      field('synced_at', result.synced_at),
      field('unrated_count', result.unrated_count),
    ];
    for (const s of result.shows)
      lines.push(
        '',
        `### ${inline(s.name)}`,
        field('id', s.id),
        field('url', s.url),
        field('type', s.type),
        field('language', s.language),
        field('genres', s.genres),
        field('status', s.status),
        field('premiered', s.premiered),
        field('ended', s.ended),
        field('rating', s.rating),
        `**network:** ${carrierText(s.network)} | **web_channel:** ${carrierText(s.web_channel)}`,
      );
    lines.push(field('has_more', result.has_more), field('next_cursor', result.next_cursor));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
