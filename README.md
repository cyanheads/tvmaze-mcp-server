<div align="center">
  <h1>@cyanheads/tvmaze-mcp-server</h1>
  <p><b>Search TVmaze shows and people, next episodes in your timezone, episode guides, daily schedules, and credits via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.5.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/tvmaze-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/tvmaze-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/tvmaze-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/tvmaze-mcp-server/releases/latest/download/tvmaze-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22tvmaze-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ftvmaze-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://tvmaze.caseyjhand.com/mcp](https://tvmaze.caseyjhand.com/mcp)

</div>

---

## Overview

Find a show by title or external ID, browse by genre and carrier, or look up a month of premieres. TVmaze also covers daily schedules, episode guides, local air times, and credits from a whole series down to a single episode. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `tvmaze_search_shows` | Fuzzy title search returning up to 10 shows with channel, status, genres, rating, and external catalog ids |
| `tvmaze_find_shows` | Browse the show index by genre, carrier, country, language, type, status, premiere date, rating or exact title |
| `tvmaze_find_premieres` | Find new and returning series by date range, channel, genre or country |
| `tvmaze_get_show` | Full profile with alternate titles, weekly slot, season plots and links, and the previous and next episode |
| `tvmaze_lookup_show` | Resolve a show from its IMDb, TheTVDB, or TVRage id into the matching TVmaze profile |
| `tvmaze_get_next_episode` | When a show's next episode airs, by TVmaze id or title, converted to a viewer timezone |
| `tvmaze_get_episodes` | Episode guide for one season, one day, a date range, or the whole run, with air times, runtimes, and synopses |
| `tvmaze_get_schedule` | Episodes airing on a date — broadcast and cable networks in one country, streaming services, or both |
| `tvmaze_get_cast` | Main cast and crew for a show, or guest credits for an episode or season, including directors and writers |
| `tvmaze_get_person` | Search person names for candidates, or page one person's cast, guest, or crew credits |

## Capability reference

### `tvmaze_search_shows` <sub>tool</sub>

- Fuzzy title search can match an alternate title. Check `akas` on the full profile to confirm the match. A blank title is rejected
- Returns up to 10 matches without paging. At the ceiling, narrow the title, try `tvmaze_find_shows` for an exact primary title, or use `tvmaze_lookup_show` with a known external ID
- Rows carry the shared show summary plus `match_score`, comparable only within one result set

---

### `tvmaze_find_shows` <sub>tool</sub>

- Supply at least one filter. For example, `{"genre":"Science-Fiction","channel":"Apple TV","premiered_from":"2022"}` finds series from 2022 onward. Combine `country` and `channel` to select a single carrier. Use `language` for the show's primary language
- `premiered_from` and `premiered_to` include both bounds and accept a year or `YYYY-MM-DD`. `title` matches a whole primary title. Unknown genres, types and statuses return the available choices
- `sort` defaults to highest rating first, unrated last. Use `premiered` for the newest series or `name` for alphabetical order. `min_rating` excludes unrated matches. Check `unrated_count`, `totalCount` and `synced_at` across pages
- The first query starts a local index build and returns retryable `index_building`. Allow several minutes and keep the server running. After 24 hours a query starts a refresh while the last completed index remains available. Check the notice for refresh failures

---

### `tvmaze_find_premieres` <sub>tool</sub>

- The default window covers 30 programming dates starting today in the selected timezone. Supply inclusive `start_date` and `end_date` for another window. Use `tvmaze_get_schedule` for past dates
- Filter by `premiere` (`series`, `season` or `any`), `genre` or `channel`. Results are worldwide unless you set `country`, which includes global streaming services
- The daily schedule must list episode one. A year-numbered season counts only when the episode date matches the show's premiere. Other year-numbered starts are counted separately. Check `snapshot_at` and the coverage notice

---

### `tvmaze_get_show` <sub>tool</sub>

- `show_id` from `tvmaze_search_shows`, `tvmaze_lookup_show`, or a schedule row; optional IANA `timezone` for episode times
- Returns the full profile (`schedule_days` / `schedule_time`, optional `schedule_timezone`, `official_site`, `externals`) with every season plus `next_episode` / `previous_episode`. A `Running` show with nothing announced comes back with a notice pointing at `previous_episode`
- `akas` lists alternate titles in source order. An alias without a country applies in the show's original country. Each season links to TVmaze and includes its own plot when recorded, useful for anthology series
- A season’s `end_date` can change as TVmaze adds episodes and may reflect a special. It does not confirm a finale
- Shows and seasons expose the recorded `network` and `web_channel` with their own country and timezone when available. The full profile prefers the network for its primary channel and usual premiere slot. `schedule_days` are programming weekdays, so a late-night slot may fall on the next calendar day
- An unknown `show_id` fails as `show_not_found`

---

### `tvmaze_lookup_show` <sub>tool</sub>

- `source` is `imdb` (a `tt` id), `thetvdb`, or `tvrage` (defunct, present only in older records), paired with `external_id`
- IMDb accepts bare digits, uppercase `TT` and title links on `imdb.com`, `www.imdb.com` or `m.imdb.com`, including `m.imdb.com/fr-ca/title/tt11280740/`. The result keeps leading zeros and echoes the canonical `tt` ID
- A show absent from TVmaze is a result, not an error: `found: false` plus `guidance` routing to `tvmaze_search_shows`. A hit echoes `source` and `external_id` and returns the same show summary as search

---

### `tvmaze_get_next_episode` <sub>tool</sub>

- `by: "id"` takes a TVmaze id; `by: "title"` resolves a non-blank title through a stricter single-match search than `tvmaze_search_shows`
- `local_time` converts TVmaze’s premiere-feed instant (`airstamp`) into the requested IANA `timezone`. A `notice` appears only when the viewer and carrier read different dates or times at that instant. Regional delayed feeds may follow the carrier’s `airtime` clock label. When `time_known` is false, there is no usable instant to convert, even if a clock label is present
- Misses carry a typed `miss_reason`: `show_not_found` (title) or `no_scheduled_episode` (with `previous_episode` when available; `Ended` shows omit check-back advice). A `show_id` that resolves to nothing throws `show_not_found_by_id`

---

### `tvmaze_get_episodes` <sub>tool</sub>

- Use `season` for one season, `air_date` (`YYYY-MM-DD`) for a single day, or neither for the full run. A missing season returns `season_not_found` and the available seasons. An empty day gives an empty list with a notice. An impossible day returns `invalid_date`
- Add `air_date_to` to `air_date` for an inclusive range across seasons. This reads the full episode list once alongside the show profile. It reports undated rows separately and counts omitted specials within the range. Neither date can be combined with `season`
- `air_date` matches the source's `airdate`, which can differ by a day from an episode's `local_date` on late-night slots
- `include_specials` defaults to false. Each listing reports how many specials it omitted. When included, `insignificant_special` entries join a season, range or whole run by `airdate` before paging, after other episodes on the same day. Undated insignificant specials come last
- A season notice compares listed regular episodes with `episode_order` when fewer are listed than ordered. It counts the full season, regardless of page size or specials. If TVmaze returns 404 for a known show’s full list or a known season’s list, the tool reports `episode_list_unavailable`
- `limit` (default 50, max 250) sets page size. `next_cursor` / `has_more` continue the listing and `totalCount` counts matches before paging

---

### `tvmaze_get_schedule` <sub>tool</sub>

- `scope` picks the feed. `linear` covers one country's broadcast and cable networks and can include timed local streaming releases. `streaming` reads that country's local web feed when given `country`, or the global web feed when omitted. `all` merges all three feeds
- `date` defaults to today in the requested `timezone`. `country` is ISO 3166-1 alpha-2 (the United Kingdom is `GB`) and falls back to the configured default for `linear` and `all`. `channel` matches either recorded carrier by whole name, including `Disney Plus` for `Disney+`. A miss lists the available names from responding feeds and suggests omitted feeds. `limit` defaults to 50 (max 250)
- Entries carry `feed` (`linear` / `streaming`) and a compact `show` reference (`tvmaze_get_show` returns the full profile). `applied_feeds` names the feeds that answered, e.g. `["linear:GB","web:GB","web:global"]`; one failing feed degrades to a notice instead of failing the call

---

### `tvmaze_get_cast` <sub>tool</sub>

- `scope: "show"` returns the main cast. Use `scope: "episode"` with `episode_id` or `scope: "season"` with `show_id` and `season` for guest credits. Check `subject` to confirm the ID. On a season call, `subject_id` is the season ID and each row identifies its episode, including specials
- Set `include_crew: true` to include series staff or episode directors and writers. For example, `{"scope":"season","show_id":169,"season":5,"name":"MacLaren","include_crew":true}` finds the four directing credits on Breaking Bad season 5
- Optional `name` filters by substring of performer, character, or crew role (crew only with `include_crew: true`). Name and channel comparisons ignore case, Latin accents, quote and dash variants, and repeated whitespace. Paged with `limit` (default 50, max 250) and `cursor`; `cast_total` / `crew_total` count all matching credits
- Cast credits carry `as_self` and `voice_only`; crew credits carry `credit_type` and no character. A show's cast list does not separate recurring from guest performers, so check an episode's guest cast. Missing credits arrive as a notice, not an error

### `tvmaze_get_person` <sub>tool</sub>

- Supply exactly one of `query` (name search) or `person_id` (from cast credits or a candidate). Search returns compact candidates with source scores and never picks one for you; ten candidates may mean the source cap, so narrow the name
- Candidates and the selected person include `birthday` and `deathday` independently when recorded. A missing death date leaves living status unknown
- A `person_id` returns the person and one `credit_kind`: `cast` (default), `guest`, or `crew`; optional `show_id` filters credits to one show before paging, and `limit` (default 50, max 250) and `cursor` apply only here. Guest `episode_id` chains to `tvmaze_get_cast`; `show_id` chains to `tvmaze_get_show` or `tvmaze_get_episodes`
- `order: "newest"` sorts after filtering by show and before paging. Guest credits use episode air dates. Cast and crew use the series premiere date, which may predate the person's work. Undated rows come last. Omit `order` to keep source order
- `crew` covers series-level jobs. For episode directing and writing, use `tvmaze_get_cast` with `include_crew: true` on the episode or season
- Guest credits include `season`, `episode_number`, and `airdate` when known. Cast and crew credits include available `show_premiered`, `show_ended`, `show_status`, `channel`, `channel_type`, and `rating`
- No candidates or credits is an empty success; a missing id is `person_not_found`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

TVmaze-specific:

- No account or API key required. Only `tvmaze_find_shows` needs a writable index directory
- Interactive reads use an in-process cache. Index sync shares the same request budget, using at most nine starts per ten seconds, including retries
- Known air times are computed from `airstamp` (the premiere-feed instant). Episodes also return the source's `airdate` and `airtime` labels when available; on overnight slots `airdate` may differ from the local calendar date, and delayed regional feeds may air at the local clock in `airtime`
- Community-authored HTML summaries are stripped to plain text

Agent-friendly output:

- When `time_known` is false, report only the date if available. An undated episode may retain an `airtime` label without a timestamp. Absent fields render as `Not available`
- Retryable outages include recovery guidance and a retry delay when supplied. An empty optional form field such as `timezone` or `air_date` uses the same default as omission
- Resolution misses are results: `tvmaze_lookup_show` and the title arm of `tvmaze_get_next_episode` return `found: false` with `guidance` for the next call
- Output states what a call covered: the echoed query, `applied_feeds`, pre-page totals, and truncation against the source's caps

## Agent guide

The [TVmaze guide](./skills/tvmaze-guide/SKILL.md) covers schedule coverage, overnight episodes, and credit verification. Plugin and MCPB installs include it. Compatible MCP clients can discover it through the Skills extension.

## Data and licensing

Data comes from [TVmaze](https://www.tvmaze.com) and is licensed **CC BY-SA**. Credit TVmaze as the source and keep the `url` field that every show, episode, and person record carries — linking back is what satisfies attribution. Under ShareAlike, an adaptation of this data must be shared under the same licence.

TVmaze allows at least 20 calls per ten seconds per IP. The server budgets 18 and backs off on HTTP 429. Ordinary responses can lag by an hour upstream, plus the local cache (`TVMAZE_CACHE_TTL_S`, default 300 seconds). The full schedule and show index have separate daily caches.

## Getting started

### Public Hosted Instance

A public instance is available at `https://tvmaze.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "tvmaze-mcp-server": {
      "type": "streamable-http",
      "url": "https://tvmaze.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

Add the following to your MCP client configuration file. No API key is required.

```json
{
  "mcpServers": {
    "tvmaze-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/tvmaze-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "tvmaze-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/tvmaze-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "tvmaze-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/tvmaze-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).
- No TVmaze account or API key. Set `TVMAZE_DEFAULT_TIMEZONE` and `TVMAZE_DEFAULT_COUNTRY` once if the calls should default to somewhere other than UTC and the US.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/tvmaze-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd tvmaze-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment (optional):**

```sh
cp .env.example .env
# every variable is optional — edit only what you want to override
```

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `TVMAZE_BASE_URL` | TVmaze API base URL. Override to point at an enterprise endpoint. | `https://api.tvmaze.com` |
| `TVMAZE_USER_AGENT` | `User-Agent` sent on every upstream request; TVmaze asks that clients identify themselves. | server name, version, and repository URL |
| `TVMAZE_DEFAULT_TIMEZONE` | IANA timezone used when a tool call omits `timezone`. | `UTC` |
| `TVMAZE_DEFAULT_COUNTRY` | ISO 3166-1 alpha-2 country used for `tvmaze_get_schedule` scopes `linear` and `all` when `country` is omitted. | `US` |
| `TVMAZE_CACHE_TTL_S` | Interactive response cache in seconds. `0` disables this cache. | `300` |
| `TVMAZE_MIRROR_DIR` | Writable directory for the persistent SQLite show index. | `~/.cache/tvmaze-mcp-server` locally, `/usr/src/app/.mirror` in Docker |
| `TVMAZE_MAX_CONCURRENCY` | Concurrent upstream requests (1–16). | `4` |
| `TVMAZE_REQUEST_TIMEOUT_MS` | Per-request timeout in milliseconds (1000–120000). | `10000` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for the HTTP server. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | Path the MCP server is mounted at. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode; this server is always `stateless`. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<project-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log a failed tool call's arguments and result (key-name redaction only). | `false` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Show index

To prebuild the index after `bun run rebuild`, run `bun run mirror:init` from the checkout. An installed package also provides `tvmaze-mirror-init`. Use the same `TVMAZE_MIRROR_DIR` and `TVMAZE_BASE_URL` as the server. The first successful sync makes the catalog searchable. Bun uses its built-in SQLite driver and Node uses `better-sqlite3`.

### Docker

```sh
docker build -t tvmaze-mcp-server .
docker run --rm -p 3010:3010 -v tvmaze-index:/usr/src/app/.mirror tvmaze-mcp-server
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/tvmaze-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point for tool registration, the agent guide, server instructions, and the service lifecycle. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and the output schemas they share. |
| `src/services/tvmaze` | TVmaze REST client — pacing, retries, response cache, and normalization into the domain types. |
| `tests/` | Unit and integration tests mirroring `src/`. |
| `skills/` | Published guide for agents using the TVmaze tools. |
| `docs/` | Design document and the generated project tree. |

## Development guide

See [`CLAUDE.md`/`AGENTS.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging; every upstream call goes through `TvmazeService`, never `fetch` from a handler
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Keep the upstream boundary in the service: validate raw → normalize to the domain type → return the output schema, and never fabricate a missing field — an absent air time stays absent

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](./LICENSE) for details.
