/**
 * @fileoverview tvmaze_get_episodes — a show's episode guide: one season, one
 * air date, a date range or the whole run paged, with specials filtered locally and counted
 * on every arm.
 * @module mcp-server/tools/definitions/get-episodes.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getTvmazeService, normalizeEpisode } from '@/services/tvmaze/tvmaze-service.js';
import type { Episode as EpisodeShape } from '@/services/tvmaze/types.js';
import { describeSeasons } from './describe-seasons.js';
import { DEFAULT_PAGE_SIZE, enrichPage, pageOf } from './paging.js';
import {
  Episode,
  episodeLines,
  field,
  inline,
  noticeText,
  ShowSummary,
  showSummaryLines,
} from './shared-schemas.js';
import { sourceUnavailable } from './source-unavailable.js';

const calendarDate = z.iso.date();

/**
 * TVmaze can return insignificant specials in a separate tail. Merge only
 * those rows by programming day. Undated regulars stay in source order and
 * never act as insertion points, even when they have a timestamp.
 */
function mergeSpecials(all: EpisodeShape[]): EpisodeShape[] {
  const specials = all.filter((episode) => episode.type === 'insignificant_special');
  if (specials.length === 0) return all;
  specials.sort((a, b) => {
    if (a.airdate === b.airdate) return 0;
    if (!a.airdate) return 1;
    if (!b.airdate) return -1;
    return a.airdate < b.airdate ? -1 : 1;
  });

  const merged: EpisodeShape[] = [];
  let next = 0;
  for (const episode of all) {
    if (episode.type === 'insignificant_special') continue;
    if (episode.airdate) {
      let special = specials[next];
      while (special?.airdate && special.airdate < episode.airdate) {
        merged.push(special);
        special = specials[++next];
      }
    }
    merged.push(episode);
  }
  return merged.concat(specials.slice(next));
}

export const getEpisodes = tool('tvmaze_get_episodes', {
  title: 'TVmaze Get Episodes',
  description:
    'List episodes with air times, runtimes and synopses. Pass season for a cheaper single-season lookup or air_date for one programming day. Add air_date_to for an inclusive range across seasons, or omit all three for the whole run. Ranges and whole runs fetch the full episode list before paging. Specials are excluded and counted unless include_specials is set.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    sourceUnavailable,
    {
      reason: 'show_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No show exists with the given TVmaze id.',
      recovery:
        'Call tvmaze_search_shows with the show title to find a valid TVmaze id, then call tvmaze_get_episodes again.',
    },
    {
      reason: 'season_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The show has no season with the requested number.',
      recovery:
        'Call tvmaze_get_show for this id to see the seasons it has, then call tvmaze_get_episodes with one of those numbers.',
    },
    {
      reason: 'episode_list_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'TVmaze returned 404 for the episode list of a known show or season.',
      recovery:
        'Call tvmaze_get_show to check the season list, then retry tvmaze_get_episodes later.',
      retryable: true,
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The air_date is well-formed but not a real calendar date.',
      recovery:
        'Pass a real calendar date as YYYY-MM-DD in air_date, or pass season instead to list the whole season.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_timezone',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The timezone is not an IANA zone name the runtime recognizes.',
      recovery:
        'Pass an IANA timezone name such as "America/New_York" or "Europe/London", or omit timezone to use the server default.',
      thrownBy: 'service',
    },
  ],

  input: z
    .object({
      show_id: z
        .number()
        .int()
        .positive()
        .describe(
          'TVmaze show id, from tvmaze_search_shows, tvmaze_lookup_show, or tvmaze_get_schedule.',
        ),
      season: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Season number to list, as numbered in the season list from tvmaze_get_show. Omit, together with air_date, to list every episode of the series. Daily shows number seasons by calendar year.',
        ),
      air_date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe(
          'Single date or inclusive start (YYYY-MM-DD). Matches the broadcaster’s programming day (airdate), which can differ from local_date on a late-night slot. Cannot be combined with season.',
        ),
      air_date_to: calendarDate
        .optional()
        .describe(
          'Inclusive last programming day (YYYY-MM-DD). Requires air_date and excludes season. For viewer dates, start with adjacent programming days and check local_date on timed episodes. Widen as needed.',
        ),
      include_specials: z
        .boolean()
        .default(false)
        .describe(
          'Include specials alongside regular episodes. Off by default because specials roughly double the result count on a series that has many; when off, notice reports how many were left out.',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .default(DEFAULT_PAGE_SIZE)
        .describe(
          'Maximum episodes to return in this call. Requests above 250 are clamped to 250. Applies to every page, including a call that passes cursor. Raise it for a short series; the default keeps a long run inside a reasonable response size.',
        ),
      cursor: z
        .string()
        .optional()
        .describe(
          'Continuation token from a previous call’s next_cursor. It carries only the position to resume from; the page size comes from limit. Omit for the first page.',
        ),
      timezone: z
        .string()
        .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
        .optional()
        .describe(
          'IANA timezone name for the air times, e.g. "America/Los_Angeles". Defaults to the server-configured timezone.',
        ),
    })
    .refine((input) => input.season === undefined || input.air_date === undefined, {
      message:
        'season and air_date cannot be combined. Pass season or a programming date selection.',
      path: ['air_date'],
    })
    .refine(
      ({ air_date, air_date_to }) =>
        air_date_to === undefined ||
        (air_date !== undefined &&
          calendarDate.safeParse(air_date).success &&
          air_date <= air_date_to),
      {
        message: 'air_date_to requires a valid air_date on or before air_date_to.',
        path: ['air_date_to'],
      },
    ),

  output: z.object({
    episodes: z
      .array(Episode.describe('One episode of this show.'))
      .describe(
        'TVmaze airing order. For a range, season or the whole run, insignificant specials follow same-day episodes by airdate, with undated insignificant specials last. Other episodes keep source order.',
      ),
    show: ShowSummary.describe('The show the episodes belong to.'),
    season: z
      .number()
      .optional()
      .describe('Season number listed. Present only for a season lookup.'),
    air_date: z
      .string()
      .optional()
      .describe(
        'Single programming date or inclusive start, YYYY-MM-DD. Absent unless air_date was given.',
      ),
    air_date_to: z
      .string()
      .optional()
      .describe('Inclusive end date, YYYY-MM-DD. Present only for a range.'),
    undated_count: z
      .number()
      .optional()
      .describe(
        'Episodes across the whole run excluded from a range because they lack a usable programming date. Includes specials.',
      ),
    timezone: z.string().describe('IANA timezone the air times were rendered in.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor to fetch the next page. Absent on the last page.'),
    has_more: z.boolean().describe('True when more episodes remain beyond this page.'),
  }),

  enrichment: {
    totalCount: z.number().describe('Episodes matching before the page limit was applied.'),
    truncated: z.boolean().optional().describe('True when more matching episodes remain.'),
    shown: z.number().optional().describe('Number of episodes returned on this page.'),
    cap: z
      .number()
      .optional()
      .describe('Applied page size, at most 250; present when clamped or more rows remain.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Combined guidance for paging, clamped limits, empty listings, undated rows, omitted specials and seasons with fewer listed regular episodes than ordered. Absent otherwise.',
      ),
  },

  enrichmentTrailer: { notice: { render: noticeText } },

  async handler(input, ctx) {
    const service = getTvmazeService();
    const timezone = service.resolveTimezone(input.timezone);

    const singleDate = input.air_date_to === undefined ? input.air_date : undefined;
    let undated = 0;
    // Filter long runs before time conversion. The season path needs the profile first.
    async function listEpisodes() {
      if (singleDate !== undefined)
        return service.getEpisodesByDate(input.show_id, singleDate, timezone, ctx);
      if (input.season !== undefined) return null;
      const { air_date: start, air_date_to: end } = input;
      if (!start || !end) return service.getShowEpisodes(input.show_id, timezone, ctx);
      const rows = await service.getShowEpisodeList(input.show_id, ctx);
      if (!rows) return null;
      const selected: EpisodeShape[] = [];
      for (const row of rows) {
        const date = typeof row.airdate === 'string' ? row.airdate.trim() : undefined;
        if (!date || !calendarDate.safeParse(date).success) {
          undated++;
          continue;
        }
        if (date >= start && date <= end) selected.push(normalizeEpisode(row, timezone));
      }
      return selected;
    }
    const [profile, listed] = await Promise.all([
      service.getShowWithSeasons(input.show_id, ctx),
      listEpisodes(),
    ]);
    // The date route answers the same 404 for a missing show as for an empty
    // date, so the profile is what decides whether the show exists.
    if (!profile) {
      throw ctx.fail('show_not_found', `No TVmaze show has id ${input.show_id}.`, {
        show_id: input.show_id,
      });
    }
    const show = profile.show;

    let all = listed;
    let order: number | undefined;
    if (input.season !== undefined) {
      const season = profile.seasons.find((candidate) => candidate.number === input.season);
      if (!season) {
        throw ctx.fail(
          'season_not_found',
          `Season ${input.season} not found for ${show.name}. Available seasons: ${describeSeasons(profile.seasons)}.`,
          { show_id: input.show_id, season: input.season },
        );
      }
      order = season.episode_order;
      all = await service.getSeasonEpisodes(season.id, timezone, ctx);
    }
    if (all === null) {
      if (singleDate === undefined) {
        const scope = input.season === undefined ? '' : `, season ${input.season}`;
        throw ctx.fail(
          'episode_list_unavailable',
          `TVmaze has no available episode list for show ${input.show_id}${scope}.`,
        );
      }
      all = [];
    }

    // Every route this tool reads returns specials, so one local filter keeps
    // one contract across the arms and always knows how many it dropped.
    const matching = input.include_specials
      ? singleDate === undefined
        ? mergeSpecials(all)
        : all
      : all.filter((episode) => episode.type === 'regular');
    const omitted = all.length - matching.length;

    const fragments: string[] = [];
    const dates = input.air_date_to
      ? `${input.air_date} through ${input.air_date_to}`
      : input.air_date;
    if (undated)
      fragments.push(
        `${undated} undated episode(s) across the whole run could not be placed in this range.`,
      );
    if (input.air_date !== undefined) {
      if (all.length === 0) {
        fragments.push(
          input.air_date_to
            ? `No episode of ${show.name} is dated ${dates}. Try a wider programming date range.`
            : `No episode of ${show.name} is dated ${input.air_date}. air_date matches the source’s airdate, the broadcaster’s programming day, which can differ by a day from local_date on a late-night slot. Call again with season in place of air_date to see that season’s dates.`,
        );
      }
    } else if (input.season === undefined) {
      if (all.length === 0) {
        fragments.push(
          `${show.name} has no episodes recorded yet. Call tvmaze_get_show to check its status and announced seasons.`,
        );
      }
    } else if (all.length === 0) {
      fragments.push(
        `Season ${input.season} of ${show.name} has no episodes recorded. Call tvmaze_get_show to see which seasons exist.`,
      );
    }
    if (omitted > 0) {
      const scope =
        input.air_date !== undefined
          ? `dated ${dates}`
          : input.season === undefined
            ? 'across the whole run'
            : 'in this season';
      fragments.push(
        `${omitted} special(s) ${scope} were omitted. Call again with include_specials true to include them.`,
      );
    }

    if (order !== undefined) {
      const regular = input.include_specials
        ? all.reduce((count, episode) => count + Number(episode.type === 'regular'), 0)
        : matching.length;
      if (regular < order) {
        fragments.push(
          `Season ${input.season} has ${order} episode${order === 1 ? '' : 's'} ordered. TVmaze lists ${regular} regular episode${regular === 1 ? '' : 's'}.`,
        );
      }
    }

    const page = pageOf(matching, input.cursor, input.limit, ctx);
    ctx.log.info('Episode guide fetched', {
      showId: input.show_id,
      season: input.season,
      airDate: input.air_date,
      airDateTo: input.air_date_to,
      matching: matching.length,
      omittedSpecials: omitted,
      returned: page.items.length,
    });

    enrichPage(ctx, page, 'episodes', fragments);

    return {
      episodes: page.items,
      show,
      ...(input.season === undefined ? {} : { season: input.season }),
      ...(input.air_date === undefined ? {} : { air_date: input.air_date }),
      ...(input.air_date_to === undefined
        ? {}
        : { air_date_to: input.air_date_to, undated_count: undated }),
      timezone,
      ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
      has_more: page.nextCursor !== undefined,
    };
  },

  format: (result) => {
    const scope =
      result.air_date !== undefined
        ? result.air_date_to
          ? `air dates ${result.air_date} through ${result.air_date_to}`
          : `air date ${result.air_date}`
        : result.season === undefined
          ? 'all episodes'
          : `Season ${result.season}`;
    const echo = [
      field('season', result.season),
      ...(result.air_date === undefined ? [] : [field('air_date', result.air_date)]),
      ...(result.air_date_to === undefined
        ? []
        : [field('air_date_to', result.air_date_to), field('undated_count', result.undated_count)]),
      field('timezone', result.timezone),
    ];
    const lines: string[] = [
      `# ${inline(result.show.name)} — ${scope}`,
      echo.join(' | '),
      ...showSummaryLines(result.show),
    ];
    for (const episode of result.episodes) {
      lines.push('', ...episodeLines(episode));
    }
    lines.push(
      '',
      `${field('has_more', result.has_more)} | ${field('next_cursor', result.next_cursor)}`,
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
