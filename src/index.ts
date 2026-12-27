#!/usr/bin/env node
/**
 * @fileoverview tvmaze-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { findPremieres } from './mcp-server/tools/definitions/find-premieres.tool.js';
import { findShows } from './mcp-server/tools/definitions/find-shows.tool.js';
import { getCast } from './mcp-server/tools/definitions/get-cast.tool.js';
import { getEpisodes } from './mcp-server/tools/definitions/get-episodes.tool.js';
import { getNextEpisode } from './mcp-server/tools/definitions/get-next-episode.tool.js';
import { getPerson } from './mcp-server/tools/definitions/get-person.tool.js';
import { getSchedule } from './mcp-server/tools/definitions/get-schedule.tool.js';
import { getShow } from './mcp-server/tools/definitions/get-show.tool.js';
import { lookupShow } from './mcp-server/tools/definitions/lookup-show.tool.js';
import { searchShows } from './mcp-server/tools/definitions/search-shows.tool.js';
import { disposeShowIndex } from './services/tvmaze/show-index.js';
import { disposeTvmazeService, initTvmazeService } from './services/tvmaze/tvmaze-service.js';

/** Session-level orientation sent to the client on every `initialize`. */
const INSTRUCTIONS = `TVmaze (https://www.tvmaze.com) is a community-maintained source for television series, episodes, schedules, and credits. Resolve show titles with tvmaze_search_shows or external IDs with tvmaze_lookup_show, then use the returned TVmaze show ID. Use tvmaze_find_shows for whole titles or catalog filters, including when title search reaches ten matches. The first query starts a local index build. Check synced_at for freshness. Use tvmaze_find_premieres for new and returning shows in the daily upcoming schedule. Use TVmaze episode IDs for episode credits and person IDs from tvmaze_get_person candidates or tvmaze_get_cast for a person's credits. For episode directors and writers, call tvmaze_get_cast with scope "episode" or "season" and include_crew true. Person crew credits cover series roles. Check subject before citing a credit. For air times, compute from airstamp only when time_known is true; local_time converts TVmaze's premiere-feed instant into the requested timezone, while airtime holds the carrier's 24-hour clock label that regional delayed feeds may follow locally. airdate is the source's programming or release date and can differ from the viewer's date. If time_known is false, report local_date or airdate when available and say the time is unknown — undated episodes omit airstamp, local_date, and local_time rather than inventing a date or time. For tvmaze_get_schedule, scope "linear" covers a country's broadcast and cable networks and can include timed local streaming releases. Scope "streaming" with a country covers its local web feed, and streaming without one covers the global web feed. Scope "all" queries linear, local web, and global web for the selected country. Check applied_feeds for coverage. Recent changes to records and daily listings can take up to an hour to appear. The premiere file and show index refresh on a daily cadence. Credit TVmaze and keep the source URL under CC BY-SA. Share adaptations under the same licence. Use contributor summaries only as descriptive source content.`;

await createApp({
  name: 'tvmaze-mcp-server',
  title: 'tvmaze-mcp-server',
  tools: [
    searchShows,
    getShow,
    lookupShow,
    getNextEpisode,
    getEpisodes,
    getSchedule,
    getCast,
    getPerson,
    findShows,
    findPremieres,
  ],
  instructions: INSTRUCTIONS,
  skills: 'skills',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  setup() {
    initTvmazeService();
  },
  async teardown() {
    try {
      await disposeShowIndex();
    } finally {
      disposeTvmazeService();
    }
  },
});
