/**
 * @fileoverview Main show credits or episode and season guest credits, paged cast first.
 * @module mcp-server/tools/definitions/get-cast.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { foldName } from '@/services/tvmaze/fold-name.js';

import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import type { CastCredit as CastCreditShape } from '@/services/tvmaze/types.js';
import { describeSeasons } from './describe-seasons.js';
import { DEFAULT_PAGE_SIZE, enrichPage, pageOf } from './paging.js';
import {
  Airdate,
  CastCredit,
  castCreditLines,
  field,
  inline,
  NOT_AVAILABLE,
  noticeText,
} from './shared-schemas.js';
import { sourceUnavailable } from './source-unavailable.js';

const Subject = z.object({
  name: z.string().describe('Show or episode title. Season credits use the show title.'),
  url: z.string().describe('Canonical TVmaze page for the show, episode or season.'),
  show_id: z.number().optional().describe('Parent show id when available.'),
  show_name: z.string().optional().describe('Parent show title when available.'),
  season: z.number().optional().describe('Season number for a season or episode.'),
  number: z.number().optional().describe('Episode number when assigned.'),
  airdate: Airdate,
});

/** Paging inputs shared by all scopes. */
const pagingInput = {
  name: z
    .string()
    .trim()
    .optional()
    .describe(
      'Match a substring of the performer, character or requested crew role, ignoring case, Latin accents and differences in quotes, dashes and spacing. Blank means no filter. Set include_crew to search crew.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .default(DEFAULT_PAGE_SIZE)
    .describe(
      'Maximum credits to return in this call, cast and crew together. Requests above 250 are clamped to 250. Applies to every page, including a call that passes cursor. A long-running series carries over a thousand cast credits.',
    ),
  cursor: z
    .string()
    .optional()
    .describe(
      'Continuation token from a previous call’s next_cursor. It carries only the position to resume from; the page size comes from limit. Omit for the first page.',
    ),
};

/**
 * What an empty credit list on this page renders as. `Not available` only when
 * the list is empty across every page — cast precedes crew in the sequence, so
 * a page can hold none of a list whose rows sit on other pages.
 */
function emptyListLine(total: number): string {
  return total === 0
    ? NOT_AVAILABLE
    : `None on this page — ${total} in total, on other pages of this sequence.`;
}

export const getCast = tool('tvmaze_get_cast', {
  title: 'TVmaze Get Cast',
  description:
    'List the credited cast of a show with the characters they play, optionally with crew; or list the guest cast of one episode or a whole season (show_id and season, including specials), optionally with its guest crew such as the director and writers. Results are paged: cast rows come first, then crew rows, and each page splits them back into cast and crew. The source records no recurring-versus-guest distinction on a show’s cast list, so a name’s absence from it does not mean the performer never appeared — check an episode’s guest cast for that.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    sourceUnavailable,
    {
      reason: 'season_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The show has no season with the requested number.',
      recovery: 'Call tvmaze_get_show and retry tvmaze_get_cast with a listed season number.',
    },
    {
      reason: 'episode_list_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'TVmaze returned 404 for a known season’s episode list.',
      recovery: 'Check the season with tvmaze_get_show and retry tvmaze_get_cast later.',
      retryable: true,
    },
    {
      reason: 'show_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No show exists with the given TVmaze id.',
      recovery:
        'Call tvmaze_search_shows with the show title to find a valid TVmaze id, then call tvmaze_get_cast again.',
    },
    {
      reason: 'episode_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No episode exists with the given TVmaze id.',
      recovery:
        'Call tvmaze_get_episodes for the show to find a valid episode id, then call tvmaze_get_cast again.',
    },
  ],

  input: z.discriminatedUnion('scope', [
    z.object({
      scope: z.literal('show').describe('List the show’s main cast.'),
      show_id: z
        .number()
        .int()
        .positive()
        .describe(
          'TVmaze show id, from tvmaze_search_shows, tvmaze_lookup_show, or tvmaze_get_schedule.',
        ),
      include_crew: z
        .boolean()
        .default(false)
        .describe(
          'Also list the show’s crew credits — producers, creators, and other series-level roles, with no episode attribution. Off by default; a long-running series carries hundreds and they are rarely what a cast question is asking for.',
        ),
      ...pagingInput,
    }),
    z.object({
      scope: z
        .literal('season')
        .describe('List guest credits across a season, including specials.'),
      show_id: z
        .number()
        .int()
        .positive()
        .describe('TVmaze show id from tvmaze_search_shows or tvmaze_get_show.'),
      season: z
        .number()
        .int()
        .positive()
        .describe('Season number from tvmaze_get_show, not the season id.'),
      include_crew: z
        .boolean()
        .default(false)
        .describe('Also list episode guest crew such as directors and writers. Off by default.'),
      ...pagingInput,
    }),
    z.object({
      scope: z.literal('episode').describe('List one episode’s guest cast.'),
      episode_id: z
        .number()
        .int()
        .positive()
        .describe(
          'TVmaze episode id, from tvmaze_get_episodes, tvmaze_get_next_episode, tvmaze_get_schedule, or tvmaze_get_show.',
        ),
      include_crew: z
        .boolean()
        .default(false)
        .describe(
          'Also list the episode’s guest crew — who directed and wrote it, as TVmaze credits them. Off by default.',
        ),
      ...pagingInput,
    }),
  ]),

  output: z.object({
    cast: z
      .array(CastCredit.describe('One cast credit.'))
      .describe(
        'Cast credits on this page — for scope "show", the main cast; for episode and season scopes, episode guest cast. Empty on a page past the last cast row.',
      ),
    crew: z
      .array(CastCredit.describe('One crew credit.'))
      .optional()
      .describe(
        'Crew credits on this page — for scope "show", the show’s crew; for episode and season scopes, episode guest crew. Present, possibly empty, whenever include_crew was set; crew rows follow every cast row, so a page that ends inside the cast carries none.',
      ),
    cast_total: z.number().describe('Matching cast credits across every page.'),
    crew_total: z
      .number()
      .optional()
      .describe('Matching crew credits across every page. Present when include_crew was set.'),
    subject: Subject.describe('Identity of the credited show, episode or season.'),
    scope: z.enum(['show', 'episode', 'season']).describe('Which credit list was returned.'),
    subject_id: z
      .number()
      .describe('TVmaze id the credits belong to — a show, episode or season id, matching scope.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor to fetch the next page. Absent on the last page.'),
    has_more: z.boolean().describe('True when more credits remain beyond this page.'),
  }),

  enrichment: {
    totalCount: z.number().describe('Matching credits across every page, cast plus crew.'),
    truncated: z.boolean().optional().describe('True when more matching credits remain.'),
    shown: z.number().optional().describe('Number of credits returned on this page.'),
    cap: z
      .number()
      .optional()
      .describe('Applied page size, at most 250; present when clamped or more rows remain.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when the page was truncated, or when no cast is recorded — every one that applies, joined. Absent otherwise.',
      ),
  },

  enrichmentTrailer: { notice: { render: noticeText } },

  async handler(input, ctx) {
    const service = getTvmazeService();

    let subjectId: number;
    let subject: z.infer<typeof Subject>;
    let cast: CastCreditShape[];
    let crew: CastCreditShape[] | undefined;
    if (input.scope === 'season') {
      const profile = await service.getShowWithSeasons(input.show_id, ctx);
      if (!profile)
        throw ctx.fail('show_not_found', `No TVmaze show has id ${input.show_id}.`, {
          show_id: input.show_id,
        });
      const { show, seasons } = profile;
      const season = seasons.find((item) => item.number === input.season);
      if (!season)
        throw ctx.fail(
          'season_not_found',
          `Season ${input.season} not found for ${show.name}. Available seasons: ${describeSeasons(seasons)}.`,
          { show_id: input.show_id, season: input.season },
        );
      if (!season.url)
        throw ctx.fail('source_unavailable', 'TVmaze did not supply a page URL for this season.');
      subjectId = season.id;
      subject = {
        name: show.name,
        url: season.url,
        show_id: show.id,
        show_name: show.name,
        season: season.number,
      };
      const credits = await service.getSeasonCredits(season.id, input.include_crew, ctx);
      if (!credits)
        throw ctx.fail(
          'episode_list_unavailable',
          `TVmaze has no available episode list for show ${input.show_id}, season ${input.season}.`,
        );
      ({ cast, crew } = credits);
    } else if (input.scope === 'show') {
      subjectId = input.show_id;
      const credits = await service.getShowCredits(subjectId, input.include_crew, ctx);
      if (!credits)
        throw ctx.fail('show_not_found', `No TVmaze show has id ${subjectId}.`, {
          show_id: subjectId,
        });
      ({ subject, cast, crew } = credits);
    } else {
      subjectId = input.episode_id;
      const credits = await service.getEpisodeCredits(subjectId, input.include_crew, ctx);
      if (!credits)
        throw ctx.fail('episode_not_found', `No TVmaze episode has id ${subjectId}.`, {
          episode_id: subjectId,
        });
      ({ subject, cast, crew } = credits);
    }
    const fragments: string[] = [];
    if (!cast.length && !input.name) {
      fragments.push(
        input.scope === 'show'
          ? 'No cast is recorded for this show. TVmaze is community-maintained and credits are often missing on smaller titles; call tvmaze_get_cast with scope "episode" on a specific episode for its guest cast.'
          : `No guest cast is recorded for this ${input.scope}. Call tvmaze_get_cast with scope "show" for the main cast.`,
      );
    }

    if (input.name) {
      const needle = foldName(input.name);
      const matches = (credit: CastCreditShape) =>
        [credit.person_name, credit.character_name, credit.credit_type].some(
          (value) => needle !== '' && value !== undefined && foldName(value).includes(needle),
        );
      cast = cast.filter(matches);
      crew = crew?.filter(matches);
      if (cast.length + (crew?.length ?? 0) === 0) {
        fragments.push(
          `No credits match name "${input.name}". Remove name to browse all credits.${input.include_crew ? '' : ' Set include_crew: true to search crew roles too.'}`,
        );
      }
    }

    // Cast then crew as one sequence; the split point on this page is wherever
    // the cast ends, clamped to the page.
    const page = pageOf([...cast, ...(crew ?? [])], input.cursor, input.limit, ctx);
    const castEnd = Math.min(Math.max(cast.length - page.offset, 0), page.items.length);

    ctx.log.info('Credits fetched', {
      scope: input.scope,
      subjectId,
      cast: cast.length,
      crew: crew?.length ?? 0,
      returned: page.items.length,
    });
    enrichPage(ctx, page, 'credits', fragments);

    return {
      cast: page.items.slice(0, castEnd),
      ...(crew ? { crew: page.items.slice(castEnd) } : {}),
      cast_total: cast.length,
      ...(crew ? { crew_total: crew.length } : {}),
      scope: input.scope,
      subject,
      subject_id: subjectId,
      ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
      has_more: page.nextCursor !== undefined,
    };
  },

  format: (result) => {
    const { subject } = result;
    const lines: string[] = [
      `## ${inline(subject.name)}${result.scope === 'season' ? ` — Season ${subject.season}` : ''}`,
      field('url', subject.url),
      ...(subject.season !== undefined ||
      subject.show_id !== undefined ||
      subject.show_name !== undefined
        ? [
            field('show_id', subject.show_id),
            field('show_name', subject.show_name),
            field('season', subject.season),
          ]
        : []),
      ...(result.scope === 'episode' ||
      subject.number !== undefined ||
      subject.airdate !== undefined
        ? [field('number', subject.number), field('airdate', subject.airdate)]
        : []),
      `${field('scope', result.scope)} | ${field('subject_id', result.subject_id)}`,
      `${field('cast_total', result.cast_total)} | ${field('crew_total', result.crew_total)}`,
      '',
      '## Cast',
    ];
    if (result.cast.length === 0) lines.push(emptyListLine(result.cast_total));
    for (const credit of result.cast) lines.push('', ...castCreditLines(credit));

    if (result.crew) {
      lines.push('', '## Crew');
      if (result.crew.length === 0) lines.push(emptyListLine(result.crew_total ?? 0));
      for (const credit of result.crew) lines.push('', ...castCreditLines(credit));
    }

    lines.push(
      '',
      `${field('has_more', result.has_more)} | ${field('next_cursor', result.next_cursor)}`,
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
