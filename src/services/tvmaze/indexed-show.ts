/**
 * @fileoverview The persisted show payload shared by the TVmaze index writer and discovery tool.
 * @module services/tvmaze/indexed-show
 */
import { z } from '@cyanheads/mcp-ts-core';

const Carrier = z.object({
  name: z.string().describe('Carrier name as TVmaze records it.'),
  country: z.string().optional().describe('ISO 3166-1 alpha-2 country of this carrier.'),
  timezone: z.string().optional().describe('IANA timezone recorded for this carrier.'),
});

/** TVmaze can record both carriers on a show or season. */
export const carriers = {
  network: Carrier.optional().describe('Broadcast or cable network, when recorded.'),
  web_channel: Carrier.optional().describe('Streaming service, when recorded.'),
};

/** Validate before publishing a generation and again when reading persisted JSON. */
export const IndexedShow = z.object({
  id: z
    .number()
    .describe(
      'TVmaze show id. Pass to tvmaze_get_show, tvmaze_get_episodes, tvmaze_get_cast, or tvmaze_get_next_episode.',
    ),
  name: z.string().describe('TVmaze show title.'),
  url: z
    .string()
    .describe('Canonical TVmaze show URL. Include for attribution when citing or displaying.'),
  type: z.string().optional().describe('Program type, e.g. "Scripted" or "Reality".'),
  language: z.string().optional().describe('Primary production language.'),
  status: z
    .string()
    .optional()
    .describe(
      'Production status, e.g. "Running", "Ended", "To Be Determined" or "In Development".',
    ),
  premiered: z.string().optional().describe('First air date (YYYY-MM-DD).'),
  ended: z.string().optional().describe('Last air date (YYYY-MM-DD), absent while running.'),
  genres: z.array(z.string()).describe('Genres, empty if unlisted.'),
  rating: z.number().optional().describe('Community rating (0–10), absent with too few votes.'),
  ...carriers,
});
