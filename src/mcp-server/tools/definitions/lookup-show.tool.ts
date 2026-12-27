/**
 * @fileoverview tvmaze_lookup_show — resolve a show from its id in another
 * catalog (IMDb, TheTVDB, TVRage) into its TVmaze profile.
 * @module mcp-server/tools/definitions/lookup-show.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

import { getTvmazeService } from '@/services/tvmaze/tvmaze-service.js';
import { field, inline, ShowSummary, showSummaryLines } from './shared-schemas.js';

/** Normalize unambiguous IMDb spellings while preserving the digit string. */
function normalizeImdb(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return `tt${trimmed}`;
  if (/^tt\d+$/i.test(trimmed)) return trimmed.toLowerCase();
  // Match the submitted path before a URL parser can collapse extra segments.
  const link =
    /^(?:https?:\/\/)?(?:(?:www|m)\.)?imdb\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?title\/(tt\d+)\/?(?=[?#]|$)/i.exec(
      trimmed,
    );
  if (link?.[1]) return link[1].toLowerCase();

  // Absolute desktop links already support browser URL resolution.
  const url = URL.parse(trimmed);
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !['imdb.com', 'www.imdb.com'].includes(url.hostname)
  )
    return trimmed;
  const match = /^\/title\/([tT][tT]\d+)\/?$/.exec(url.pathname);
  return match?.[1]?.toLowerCase() ?? trimmed;
}

export const lookupShow = tool('tvmaze_lookup_show', {
  title: 'TVmaze Lookup Show',
  description:
    'Resolve a television show from its id in another catalog — IMDb, TheTVDB, or TVRage — and return the matching TVmaze profile. Use this to cross a show id from another source into TVmaze. A show absent from TVmaze is reported as a miss with guidance, not an error.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'lookup_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The lookup endpoint did not respond after retries.',
      recovery:
        'Wait a few seconds and call tvmaze_lookup_show again, or call tvmaze_search_shows with the show title.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  input: z.discriminatedUnion('source', [
    z.object({
      source: z.literal('imdb').describe('Look up by IMDb title id.'),
      external_id: z
        .preprocess(
          normalizeImdb,
          z
            .string()
            .regex(/^tt\d{7,}$/)
            .describe('IMDb title id including the "tt" prefix, e.g. "tt0903747".'),
        )
        .describe('IMDb title id including the "tt" prefix, e.g. "tt0903747".'),
    }),
    z.object({
      source: z.literal('thetvdb').describe('Look up by TheTVDB series id.'),
      // Repairing a mixed-case discriminator uses the framework's one repair pass.
      external_id: z
        .string()
        .trim()
        .regex(/^\d+$/)
        .describe('TheTVDB series id as digits, e.g. "81189".'),
    }),
    z.object({
      source: z
        .literal('tvrage')
        .describe(
          'Look up by TVRage show id. TVRage is defunct; these ids appear only in older records.',
        ),
      external_id: z.string().trim().regex(/^\d+$/).describe('TVRage show id as digits.'),
    }),
  ]),

  output: z.object({
    found: z.boolean().describe('True when the external id resolved to a TVmaze show.'),
    show: ShowSummary.optional().describe('The resolved show. Absent on a miss.'),
    guidance: z
      .string()
      .optional()
      .describe('What to do next when the lookup missed. Absent on a hit.'),
    source: z.enum(['imdb', 'thetvdb', 'tvrage']).describe('Catalog the lookup was made against.'),
    external_id: z
      .string()
      .describe(
        'Id looked up; IMDb ids use the canonical lowercase tt prefix and original digits.',
      ),
  }),

  async handler(input, ctx) {
    const show = await getTvmazeService().lookupShow(input.source, input.external_id, ctx);
    ctx.log.info('External id lookup completed', {
      source: input.source,
      found: show !== null,
    });

    if (!show) {
      return {
        found: false,
        source: input.source,
        external_id: input.external_id,
        guidance: `No TVmaze show carries the ${input.source} id "${input.external_id}". The show may not be in TVmaze, or the id may belong to a film rather than a series. Call tvmaze_search_shows with the title instead.`,
      };
    }

    return { found: true, show, source: input.source, external_id: input.external_id };
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.show) {
      lines.push(`# ${inline(result.show.name)}`, ...showSummaryLines(result.show));
    }
    if (result.guidance) {
      lines.push('**No match**', field('guidance', result.guidance));
    }
    lines.push(
      `${field('found', result.found)} | ${field('source', result.source)} | ${field('external_id', result.external_id)}`,
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
