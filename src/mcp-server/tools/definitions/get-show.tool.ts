/**
 * @fileoverview tvmaze_get_show — full profile for one TVmaze show id, with its
 * season list and the previous and next episode when the source has them.
 * @module mcp-server/tools/definitions/get-show.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import {
  Episode,
  episodeLines,
  field,
  inline,
  NOT_AVAILABLE,
  noticeText,
  SEASON_TABLE_HEADER,
  Season,
  ShowSummary,
  seasonRow,
  showSummaryLines,
  summaryLines,
} from './shared-schemas.js';
import { sourceUnavailable } from './source-unavailable.js';

export const getShow = tool('tvmaze_get_show', {
  title: 'TVmaze Get Show',
  description:
    'Fetch a television show by its TVmaze id with alternate titles, weekly broadcast slot, seasons, and previous and next episodes when available. Use an id from tvmaze_search_shows or tvmaze_lookup_show. For episode lists use tvmaze_get_episodes, and for credits use tvmaze_get_cast.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    sourceUnavailable,
    {
      reason: 'show_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No show exists with the given TVmaze id.',
      recovery:
        'Call tvmaze_search_shows with the show title to find a valid TVmaze id, or tvmaze_lookup_show with an IMDb or TheTVDB id.',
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

  input: z.object({
    show_id: z
      .number()
      .int()
      .positive()
      .describe(
        'TVmaze show id, from tvmaze_search_shows, tvmaze_lookup_show, or tvmaze_get_schedule.',
      ),
    timezone: z
      .string()
      .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
      .optional()
      .describe(
        'IANA timezone name for rendering the previous and next episode air times, e.g. "America/Los_Angeles" or "Europe/London". Defaults to the server-configured timezone.',
      ),
  }),

  output: z.object({
    show: ShowSummary.extend({
      schedule_timezone: z
        .string()
        .optional()
        .describe(
          'IANA timezone of the selected carrier for TVmaze’s usual premiere slot. The network is selected when both carriers are recorded. Absent when the selected carrier does not provide a timezone.',
        ),
      official_site: z.string().optional().describe('Show page on the network or studio site.'),
      schedule_days: z
        .array(z.string())
        .describe(
          'Programming weekdays for the usual premiere slot, e.g. ["Monday"]. A late-night slot can fall on the next calendar day. Empty when no weekly slot is recorded.',
        ),
      schedule_time: z
        .string()
        .optional()
        .describe(
          'TVmaze’s usual premiere slot as a local 24-hour clock label, e.g. "22:00"; schedule_timezone names the selected carrier’s clock when known. Absent when there is no fixed slot.',
        ),
    }).describe('Full show profile.'),
    akas: z
      .array(
        z
          .object({
            name: z.string().describe('Alternate title as recorded by TVmaze.'),
            country: z
              .string()
              .optional()
              .describe(
                "Two-letter country code. Absent for an alternate title in the show's original country.",
              ),
          })
          .describe('One alternate title and its territory.'),
      )
      .describe('Alternate titles in source order. Empty when none are recorded.'),
    seasons: z
      .array(Season.describe('One season of this show.'))
      .describe(
        'Every recorded season in order, including season plots when available for anthologies and other shows. Pass a season number to tvmaze_get_episodes.',
      ),
    next_episode: Episode.optional().describe(
      'The next episode scheduled to air. Absent when none is scheduled — a Running show between seasons has no next episode.',
    ),
    previous_episode: Episode.optional().describe(
      'The most recently aired episode. Absent for a show that has not premiered.',
    ),
    timezone: z.string().describe('IANA timezone the episode times were rendered in.'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Guidance when a Running show has no scheduled next episode. Absent otherwise.'),
  },

  enrichmentTrailer: { notice: { render: noticeText } },

  async handler(input, ctx) {
    const service = getTvmazeService();
    const timezone = service.resolveTimezone(input.timezone);
    const detail = await service.getShowDetail(input.show_id, timezone, ctx, { seasons: true });

    if (!detail) {
      throw ctx.fail('show_not_found', `No TVmaze show has id ${input.show_id}.`, {
        show_id: input.show_id,
      });
    }

    ctx.log.info('Show profile fetched', {
      showId: input.show_id,
      seasons: detail.seasons.length,
    });

    if (detail.show.status === 'Running' && !detail.next_episode) {
      ctx.enrich.notice(
        `${detail.show.name} is listed as Running but has no scheduled next episode; the source has not announced one yet. Call tvmaze_get_show again later, or read previous_episode for the most recent air date.`,
      );
    }

    return { ...detail, timezone };
  },

  format: (result) => {
    const lines: string[] = [`# ${inline(result.show.name)}`, ...showSummaryLines(result.show)];
    lines.push(
      '',
      `${field('official_site', result.show.official_site)} | ${field('schedule_days', result.show.schedule_days)} | ${field('schedule_time', result.show.schedule_time)}`,
      field('schedule_timezone', result.show.schedule_timezone),
      field('timezone', result.timezone),
      '',
      '## Alternate titles (akas)',
    );
    if (!result.akas.length) lines.push('No alternate titles recorded.');
    for (const aka of result.akas) {
      lines.push(
        `- ${field('name', aka.name)} | ${field('country', aka.country ?? 'Original country')}`,
      );
    }
    lines.push('', '## Seasons', ...SEASON_TABLE_HEADER);
    if (result.seasons.length === 0) lines.push(`| ${NOT_AVAILABLE} | | | | | | | | | | |`);
    for (const season of result.seasons) lines.push(seasonRow(season));
    for (const season of result.seasons) {
      if (season.summary) {
        lines.push(
          '',
          `### Season ${season.number} (id ${season.id})`,
          ...summaryLines(season.summary),
        );
      }
    }

    if (result.next_episode) {
      lines.push('', '## Next episode', ...episodeLines(result.next_episode));
    }
    if (result.previous_episode) {
      lines.push('', '## Previous episode', ...episodeLines(result.previous_episode));
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
