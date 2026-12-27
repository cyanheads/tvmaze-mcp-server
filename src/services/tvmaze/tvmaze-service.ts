/**
 * @fileoverview TVmaze REST API service — the whole HTTP boundary for
 * https://api.tvmaze.com. Owns pacing against the documented per-IP budget,
 * retries, an in-process response cache, and the normalizers that turn TVmaze
 * records into this server's domain shapes. Tool handlers stay thin on top of it.
 * @module services/tvmaze/tvmaze-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { config } from '@cyanheads/mcp-ts-core/config';
import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { Pacer, RequestContext } from '@cyanheads/mcp-ts-core/utils';
import {
  createPacer,
  fetchWithTimeout,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';

import { getServerConfig } from '@/config/server-config.js';
import type {
  Carrier,
  Carriers,
  CastCredit,
  Episode,
  LookupSource,
  Person,
  PersonCredit,
  PersonCreditKind,
  RawCastCredit,
  RawChannel,
  RawCrewCredit,
  RawEpisode,
  RawGuestCrewCredit,
  RawPerson,
  RawPersonCredit,
  RawSearchHit,
  RawSeason,
  RawShow,
  ScheduleEntry,
  ScheduleFeed,
  ScheduleShow,
  Season,
  ShowDetail,
  ShowProfile,
  ShowSearchHit,
  ShowSummary,
} from './types.js';

/** Codes `withRetry` already treats as transient — the set worth restating as an upstream outage. */
const TRANSIENT_CODES: ReadonlySet<JsonRpcErrorCode> = new Set([
  JsonRpcErrorCode.ServiceUnavailable,
  JsonRpcErrorCode.Timeout,
  JsonRpcErrorCode.RateLimited,
]);

/** Entries held by the in-process response cache before the oldest is evicted. */
const MAX_CACHE_ENTRIES = 500;

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

/**
 * A `Map`, not an object literal: the entity name comes from contributor-authored
 * markup, and a plain object would resolve `&constructor;` or `&toString;`
 * through `Object.prototype` and splice a JS internal into the summary.
 */
const HTML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

/** Highest code point `String.fromCodePoint` accepts; anything above throws. */
const MAX_CODE_POINT = 0x10_ff_ff;

/**
 * Characters a terminal or a markdown reader interprets as control rather than
 * prose: the C0 and C1 blocks plus the Unicode line separators. Summaries are
 * contributor-authored, so an escape sequence in one is input to reject, not a
 * fault upstream. Tab and newline are the two a synopsis legitimately carries,
 * and are kept at the replace site.
 */
const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * Decode numeric and the handful of named HTML entities TVmaze summaries use.
 * An entity naming something other than those six, or a code point outside the
 * Unicode range, is left verbatim — the alternative is a JS internal in the
 * output or a `RangeError` that fails the whole call over one bad character.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g,
    (match: string, hex?: string, dec?: string, named?: string) => {
      if (hex !== undefined || dec !== undefined) {
        const codePoint =
          hex === undefined ? Number.parseInt(dec ?? '', 10) : Number.parseInt(hex, 16);
        return codePoint <= MAX_CODE_POINT ? String.fromCodePoint(codePoint) : match;
      }
      return (named === undefined ? undefined : HTML_ENTITIES.get(named)) ?? match;
    },
  );
}

/**
 * A `<` that opens an element name, matched without its tag. It is removed from
 * the *decoded* text, where the surrounding characters are prose: dropping the
 * one character neutralizes the element while leaving a comparison like
 * `a < b` — whose `<` is followed by a space — untouched.
 */
const ELEMENT_OPENER = /<(?=\/?[a-zA-Z])/g;

/**
 * Keep plain text and line breaks in one forward pass. Generated emphasis
 * would be indistinguishable from punctuation in the contributor's prose.
 *
 * Decoding is what makes the second pass necessary: `&lt;script&gt;` is not a
 * tag while the tag pass runs and is one immediately after, so a summary could
 * otherwise hand a live element to a client that renders this text as HTML.
 */
export function stripHtml(html: string): string {
  if (!html) return '';
  let text = '';
  let from = 0;
  while (from < html.length) {
    const start = html.indexOf('<', from);
    if (start < 0) break;
    const end = html.indexOf('>', start + 1);
    if (end < 0) break;
    text += html.slice(from, start);
    const tag = html.slice(start + 1, end);
    if (/^br\s*\/?$/i.test(tag)) text += '\n';
    else if (/^\/p\s*$/i.test(tag)) text += '\n\n';
    else if (!tag) text += '<>';
    from = end + 1;
  }
  return decodeHtmlEntities(text + html.slice(from))
    .replace(ELEMENT_OPENER, '')
    .replace(CONTROL_CHARACTERS, (character) =>
      character === '\n' || character === '\t' ? character : '',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/**
 * Validate an IANA zone name against the runtime's own tzdata.
 * `Intl.DateTimeFormat` throws `RangeError` on an unknown zone, which doubles
 * as the validator — no timezone library is involved.
 */
export function assertTimezone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch (error) {
    throw validationError(
      `"${timeZone}" is not an IANA timezone name this runtime recognizes.`,
      { reason: 'invalid_timezone' },
      { cause: error },
    );
  }
}

/** Break an instant into its calendar and clock parts in one IANA zone. */
export function zonedParts(instant: Date, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(instant);
  const out: Record<string, string> = {};
  for (const part of parts) out[part.type] = part.value;
  return out;
}

/** The calendar date `now` falls on in one IANA zone, as `YYYY-MM-DD`. */
export function todayIn(timeZone: string): string {
  const parts = zonedParts(new Date(), timeZone);
  return `${parts.year ?? '0000'}-${parts.month ?? '01'}-${parts.day ?? '01'}`;
}

/**
 * Resolve an episode's air time into the requested zone.
 *
 * An empty upstream `airtime` or missing/unparseable `airstamp` means TVmaze
 * holds no usable broadcast instant — an accompanying `airstamp` with no
 * `airtime` is a placeholder (a global streaming release commonly sits at
 * `T12:00:00+00:00`), and `new Date(null)` would silently yield the Unix epoch
 * `1970-01-01`. Those rows report `time_known: false`, omit `local_time`, and
 * carry `local_date` only when a non-empty `airdate` (or a valid `airstamp`'s
 * `YYYY-MM-DD` prefix) is present.
 */
function resolveAirTime(
  raw: { airdate: string; airtime: string; airstamp: string },
  timeZone: string,
): Pick<Episode, 'local_date' | 'local_time' | 'time_known'> {
  const instant = raw.airstamp ? new Date(raw.airstamp) : undefined;
  const validInstant = instant !== undefined && !Number.isNaN(instant.getTime());

  if (!raw.airtime || !validInstant) {
    const fallbackDate = raw.airdate || (validInstant ? raw.airstamp.slice(0, 10) : undefined);
    return {
      ...(fallbackDate ? { local_date: fallbackDate } : {}),
      time_known: false,
    };
  }

  const parts = zonedParts(instant, timeZone);
  const localDate = `${parts.year ?? '0000'}-${parts.month ?? '01'}-${parts.day ?? '01'}`;
  return {
    local_date: localDate,
    local_time:
      `${localDate} ${parts.hour ?? '00'}:${parts.minute ?? '00'} ${parts.timeZoneName ?? ''}`.trim(),
    time_known: true,
  };
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

/**
 * Uppercase a country code and fold the common `UK` mistake onto the ISO code
 * TVmaze actually accepts. `UK` is rejected upstream with 422; `GB` succeeds.
 */
export function normalizeCountry(code: string): string {
  const upper = code.trim().toUpperCase();
  return upper === 'UK' ? 'GB' : upper;
}

function normalizeCarrier(raw: RawChannel | null | undefined): Carrier | undefined {
  if (!raw?.name?.trim()) return undefined;
  return {
    name: raw.name,
    ...(raw.country?.code?.trim() ? { country: raw.country.code } : {}),
    ...(raw.country?.timezone?.trim() ? { timezone: raw.country.timezone } : {}),
  };
}

function carriersOf(raw: Pick<RawShow, 'network' | 'webChannel'>): Carriers {
  const network = normalizeCarrier(raw.network);
  const web = normalizeCarrier(raw.webChannel);
  return { ...(network ? { network } : {}), ...(web ? { web_channel: web } : {}) };
}

function selectedCarrier(carriers: Carriers, preferred: keyof Carriers) {
  const alternate = preferred === 'network' ? 'web_channel' : 'network';
  const type = carriers[preferred] ? preferred : alternate;
  const carrier = carriers[type];
  return carrier ? { type, carrier } : undefined;
}

function channelFields(selected: ReturnType<typeof selectedCarrier>) {
  if (!selected) return {};
  const { type, carrier } = selected;
  return {
    channel: carrier.name,
    channel_type: type,
    ...(carrier.country ? { channel_country: carrier.country } : {}),
  };
}

/** Normalize discovery fields without parsing a synopsis for every show in the catalog. */
export function normalizeIndexedShow(raw: RawShow) {
  return {
    id: raw.id,
    name: raw.name,
    url: raw.url,
    ...(raw.type ? { type: raw.type } : {}),
    ...(raw.language ? { language: raw.language } : {}),
    ...(raw.status ? { status: raw.status } : {}),
    genres: raw.genres ?? [],
    ...(raw.premiered ? { premiered: raw.premiered } : {}),
    ...(raw.ended ? { ended: raw.ended } : {}),
    ...(typeof raw.rating?.average === 'number' ? { rating: raw.rating.average } : {}),
    ...carriersOf(raw),
  };
}

/** Normalize a show record into the show summary search, lookup, and episode tools share. */
export function normalizeShow(
  raw: RawShow,
  preferred: keyof Carriers = 'web_channel',
): ShowSummary {
  const externals = raw.externals ?? {};
  const summary = raw.summary ? stripHtml(raw.summary) : '';
  const show = normalizeIndexedShow(raw);
  return {
    ...show,
    ...(typeof raw.runtime === 'number' ? { runtime_minutes: raw.runtime } : {}),
    ...(typeof raw.averageRuntime === 'number'
      ? { average_runtime_minutes: raw.averageRuntime }
      : {}),
    ...channelFields(selectedCarrier(show, preferred)),
    externals: {
      ...(externals.imdb ? { imdb: externals.imdb } : {}),
      ...(typeof externals.thetvdb === 'number' ? { thetvdb: externals.thetvdb } : {}),
      ...(typeof externals.tvrage === 'number' ? { tvrage: externals.tvrage } : {}),
    },
    ...(raw.image?.original ? { image_url: raw.image.original } : {}),
    ...(summary ? { summary } : {}),
  };
}

/** Normalize a show record into the compact reference a schedule row carries. */
export function normalizeScheduleShow(
  raw: RawShow,
  feed: ScheduleEntry['feed'] = 'streaming',
): ScheduleShow {
  const carriers = carriersOf(raw);
  return {
    id: raw.id,
    name: raw.name,
    url: raw.url,
    ...(raw.type ? { type: raw.type } : {}),
    genres: raw.genres ?? [],
    ...carriers,
    ...channelFields(selectedCarrier(carriers, feed === 'linear' ? 'network' : 'web_channel')),
  };
}

/** Preserve the first schedule row and fill its absent carriers from a duplicate. */
export function mergeScheduleCarriers(first: ScheduleEntry, later: ScheduleEntry): ScheduleEntry {
  const network = first.show.network ?? later.show.network;
  const web = first.show.web_channel ?? later.show.web_channel;
  if (network === first.show.network && web === first.show.web_channel) return first;
  const { channel, channel_type, channel_country, ...show } = first.show;
  const carriers = { ...(network ? { network } : {}), ...(web ? { web_channel: web } : {}) };
  return {
    ...first,
    show: {
      ...show,
      ...carriers,
      ...channelFields(
        selectedCarrier(carriers, first.feed === 'linear' ? 'network' : 'web_channel'),
      ),
    },
  };
}

/** Normalize a show record into the full profile `/shows/{id}` carries. */
export function normalizeShowProfile(raw: RawShow): ShowProfile {
  const show = normalizeShow(raw, 'network');
  const timezone = show.channel_type && show[show.channel_type]?.timezone;
  return {
    ...show,
    ...(raw.officialSite ? { official_site: raw.officialSite } : {}),
    schedule_days: raw.schedule?.days ?? [],
    ...(raw.schedule?.time ? { schedule_time: raw.schedule.time } : {}),
    ...(timezone ? { schedule_timezone: timezone } : {}),
  };
}

/** Normalize an episode record, resolving its air time into `timeZone`. */
export function normalizeEpisode(raw: RawEpisode, timeZone: string): Episode {
  const summary = raw.summary ? stripHtml(raw.summary) : '';
  const airdate = typeof raw.airdate === 'string' ? raw.airdate.trim() : '';
  const airtime = typeof raw.airtime === 'string' ? raw.airtime.trim() : '';
  const airstamp = typeof raw.airstamp === 'string' ? raw.airstamp.trim() : '';
  return {
    id: raw.id,
    name: raw.name,
    url: raw.url,
    season: raw.season,
    ...(typeof raw.number === 'number' ? { number: raw.number } : {}),
    type: raw.type,
    ...(airdate ? { airdate } : {}),
    ...(airtime ? { airtime } : {}),
    ...(airstamp ? { airstamp } : {}),
    ...resolveAirTime({ airdate, airtime, airstamp }, timeZone),
    ...(typeof raw.runtime === 'number' ? { runtime_minutes: raw.runtime } : {}),
    ...(typeof raw.rating?.average === 'number' ? { rating: raw.rating.average } : {}),
    ...(raw.image?.original ? { image_url: raw.image.original } : {}),
    ...(summary ? { summary } : {}),
  };
}

/** Normalize a season header. */
export function normalizeSeason(raw: RawSeason): Season {
  const summary = raw.summary ? stripHtml(raw.summary) : '';
  const carriers = carriersOf(raw);
  const channel = selectedCarrier(carriers, 'web_channel')?.carrier.name;
  return {
    id: raw.id,
    number: raw.number,
    url: raw.url,
    ...(summary ? { summary } : {}),
    ...(raw.name ? { name: raw.name } : {}),
    ...(typeof raw.episodeOrder === 'number' ? { episode_order: raw.episodeOrder } : {}),
    ...(raw.premiereDate ? { premiere_date: raw.premiereDate } : {}),
    ...(raw.endDate ? { end_date: raw.endDate } : {}),
    ...carriers,
    ...(channel ? { channel } : {}),
  };
}

/** Normalize a cast row — `{ person, character, self, voice }`. */
export function normalizeCastCredit(raw: RawCastCredit): CastCredit {
  return {
    person_name: raw.person.name,
    person_url: raw.person.url,
    person_id: raw.person.id,
    ...(raw.character?.name ? { character_name: raw.character.name } : {}),
    ...(raw.character?.url ? { character_url: raw.character.url } : {}),
    ...(typeof raw.self === 'boolean' ? { as_self: raw.self } : {}),
    ...(typeof raw.voice === 'boolean' ? { voice_only: raw.voice } : {}),
    ...(raw.person.image?.original ? { person_image_url: raw.person.image.original } : {}),
  };
}

/** Normalize a crew row — `{ type, person }`, with no character, self, or voice. */
export function normalizeCrewCredit(raw: RawCrewCredit): CastCredit {
  return {
    person_name: raw.person.name,
    person_url: raw.person.url,
    person_id: raw.person.id,
    ...(raw.type ? { credit_type: raw.type } : {}),
    ...(raw.person.image?.original ? { person_image_url: raw.person.image.original } : {}),
  };
}

/** Normalize an episode guest-crew row — `{ person, guestCrewType }`, keyed differently from show crew. */
export function normalizeGuestCrewCredit(raw: RawGuestCrewCredit): CastCredit {
  return {
    person_name: raw.person.name,
    person_url: raw.person.url,
    person_id: raw.person.id,
    ...(raw.guestCrewType ? { credit_type: raw.guestCrewType } : {}),
    ...(raw.person.image?.original ? { person_image_url: raw.person.image.original } : {}),
  };
}

/** Keep person identity and the source's optional disambiguators. */
function normalizePerson(raw: RawPerson): Person {
  const birthday = raw.birthday?.trim();
  const deathday = raw.deathday?.trim();
  return {
    id: raw.id,
    name: raw.name,
    url: raw.url,
    ...(raw.country?.name ? { country: raw.country.name } : {}),
    ...(birthday ? { birthday } : {}),
    ...(deathday ? { deathday } : {}),
    ...(raw.image?.original ? { image_url: raw.image.original } : {}),
  };
}

/** Only trusted links can supply an episode's parent show identity. */
function linkedShow(episode: RawEpisode, configuredOrigin: string) {
  const link = episode._links?.show;
  const url = link?.href ? URL.parse(link.href) : null;
  const match =
    url &&
    (url.origin === 'https://api.tvmaze.com' || url.origin === configuredOrigin) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
      ? /^\/shows\/([1-9]\d*)$/.exec(url.pathname)
      : null;
  const linkedId = match ? Number(match[1]) : undefined;
  return linkedId && Number.isSafeInteger(linkedId)
    ? { show_id: linkedId, ...(link?.name ? { show_name: link.name } : {}) }
    : undefined;
}

/** Project embedded credit identities; guest show links never trigger a lookup. */
function normalizePersonCredit(raw: RawPersonCredit, configuredOrigin: string): PersonCredit {
  const { show, episode, character } = raw._embedded ?? {};
  const linked = episode && linkedShow(episode, configuredOrigin);
  const selected = show ? selectedCarrier(carriersOf(show), 'web_channel') : undefined;
  return {
    ...(show
      ? {
          show_id: show.id,
          show_name: show.name,
          show_url: show.url,
          ...(show.premiered?.trim() ? { show_premiered: show.premiered } : {}),
          ...(show.ended?.trim() ? { show_ended: show.ended } : {}),
          ...(show.status?.trim() ? { show_status: show.status } : {}),
          ...(selected ? { channel: selected.carrier.name, channel_type: selected.type } : {}),
          ...(typeof show.rating?.average === 'number' ? { rating: show.rating.average } : {}),
        }
      : linked
        ? { ...linked, show_url: `https://www.tvmaze.com/shows/${linked.show_id}` }
        : {}),
    ...(episode
      ? {
          episode_id: episode.id,
          episode_name: episode.name,
          episode_url: episode.url,
          ...(typeof episode.season === 'number' ? { season: episode.season } : {}),
          ...(typeof episode.number === 'number' ? { episode_number: episode.number } : {}),
          ...(episode.airdate?.trim() ? { airdate: episode.airdate } : {}),
        }
      : {}),
    ...(character
      ? { character_id: character.id, character_name: character.name, character_url: character.url }
      : {}),
    ...(raw.type ? { credit_type: raw.type } : {}),
    ...(typeof raw.self === 'boolean' ? { as_self: raw.self } : {}),
    ...(typeof raw.voice === 'boolean' ? { voice_only: raw.voice } : {}),
  };
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

/**
 * Size-bounded TTL map keyed by full request URL. It lives in the service and
 * not in `ctx.state` on purpose: TVmaze responses are public and identical for
 * every tenant, and the point of caching them is to collapse identical bursts
 * onto one shared egress rate budget — a tenant-scoped store would hold N
 * copies and collapse nothing.
 */
class ResponseCache {
  private readonly entries = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string): { value: unknown } | undefined {
    if (this.ttlMs <= 0) return undefined;
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Re-insert so the Map's insertion order doubles as a recency list.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return { value: hit.value };
  }

  set(key: string, value: unknown): void {
    if (this.ttlMs <= 0) return;
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  clear(): void {
    this.entries.clear();
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Render an id that came out of an upstream document into a URL path segment.
 * A response body is a system edge, so the `number` the record type promises is
 * a claim, not a fact: a string there would otherwise be interpolated straight
 * into the next request's path, where `..` segments resolve against the base
 * URL and silently redirect the call to a different endpoint.
 */
function pathId(value: number, fieldName: string): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw serializationError(`TVmaze returned a record whose ${fieldName} is not an integer.`, {
      field: fieldName,
    });
  }
  return String(value);
}

// A missing embed means no rows. A present but unreadable list cannot establish that.
const identity = z.object({ id: z.int(), name: z.string(), url: z.string().min(1) });
const credits = z.array(z.object({ person: identity })).optional();
const showCredits = identity.extend({
  _embedded: z.object({ cast: credits, crew: credits }).nullish(),
});
const episodeCredits = identity.extend({
  _embedded: z.object({ guestcast: credits, guestcrew: credits }).nullish(),
});
const seasonCredits = z.array(episodeCredits);
const seasonHeader = z.object({
  id: z.int(),
  number: z.int(),
  summary: z.string().nullish(),
});
const showSeasons = z.object({
  _embedded: z.object({ seasons: z.array(seasonHeader).optional() }).nullish(),
});
const showProfile = z.object({
  _embedded: z
    .object({
      seasons: z.array(seasonHeader.extend({ url: z.string().min(1) })).optional(),
      akas: z
        .array(
          z.object({
            name: z.string(),
            // Only an explicit null identifies a title in the original country.
            country: z.object({ code: z.string().regex(/^[A-Za-z]{2}$/) }).nullable(),
          }),
        )
        .optional(),
    })
    .nullish(),
});

/** How one upstream request should classify its failures. */
interface RequestOptions {
  /** Bulk inputs have their own storage and must not evict interactive responses. */
  bulk?: 'index' | 'schedule';
  /** Check the requested embeds once, before admitting a response to the cache. */
  embeds?: z.ZodType;
  /** Map an upstream 404 onto `null` instead of letting it surface as a thrown NotFound. */
  notFoundAsNull?: boolean;
  /** Log label for the retry ladder. */
  operation: string;
  /** Override the shared source_unavailable reason for routes with specific recovery. */
  unavailableReason?: string;
}

export class TvmazeService {
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly requestTimeoutMs: number;
  private readonly defaultTimezone: string;
  private readonly defaultCountry: string;
  private readonly cache: ResponseCache;
  private readonly pacer: Pacer;
  private readonly indexPacer = createPacer({
    name: 'tvmaze-index',
    limits: [{ requests: 9, perMs: 10_000 }],
    minStartGapMs: Math.ceil(10_000 / 9),
    maxConcurrent: 1,
  });

  constructor(options: {
    baseUrl: string;
    userAgent: string;
    requestTimeoutMs: number;
    defaultTimezone: string;
    defaultCountry: string;
    cacheTtlS: number;
    maxConcurrency: number;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.userAgent = options.userAgent;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.defaultTimezone = options.defaultTimezone;
    this.defaultCountry = normalizeCountry(options.defaultCountry);
    this.cache = new ResponseCache(options.cacheTtlS * 1000, MAX_CACHE_ENTRIES);
    this.pacer = createPacer({
      name: 'tvmaze',
      // TVmaze documents "at least 20 calls every 10 seconds per IP"; 18 keeps headroom.
      limits: [{ requests: 18, perMs: 10_000 }],
      // A window alone would permit all 18 starts inside one millisecond.
      minStartGapMs: 50,
      maxConcurrent: options.maxConcurrency,
      maxQueueDepth: 64,
      // Closes the gate for every queued caller on a 429, honoring Retry-After.
      cooldown: { baseMs: 2_000, maxMs: 30_000 },
    });
  }

  /** Release the pacer's dispatch timer and reject anything still queued. */
  dispose(): void {
    this.indexPacer.dispose();
    this.pacer.dispose();
    this.cache.clear();
  }

  /** The IANA zone a tool call resolves to — the caller's, or the configured default. */
  resolveTimezone(requested: string | undefined): string {
    return assertTimezone(requested?.trim() || this.defaultTimezone);
  }

  /** The ISO 3166-1 alpha-2 country a schedule call resolves to. */
  resolveCountry(requested: string | undefined): string {
    return requested?.trim() ? normalizeCountry(requested) : this.defaultCountry;
  }

  // -------------------------------------------------------------------------
  // Shows
  // -------------------------------------------------------------------------

  /** Walk ID buckets until TVmaze responds with the terminal 404, including short pages. */
  getIndexPage(page: number, signal: AbortSignal): Promise<RawShow[] | null> {
    const ctx = requestContextService.createRequestContext({ operation: 'tvmaze.getIndexPage' });
    return this.fetchJson<RawShow[]>(
      `/shows?page=${page}`,
      { ...ctx, signal },
      {
        operation: 'tvmaze.getIndexPage',
        notFoundAsNull: true,
        bulk: 'index',
      },
    );
  }

  /** Fetch the daily file without retaining the unfiltered response. */
  async getFullSchedule(ctx: Context): Promise<RawEpisode[]> {
    const rows = await this.fetchJson<RawEpisode[]>('/schedule/full', ctx, {
      operation: 'tvmaze.getFullSchedule',
      bulk: 'schedule',
    });
    if (!Array.isArray(rows)) {
      throw serviceUnavailable('TVmaze returned an unreadable schedule.', {
        reason: 'source_unavailable',
        retryable: true,
      });
    }
    return rows;
  }

  /** Fuzzy title search. The source hard-caps this at 10 rows and offers no paging. */
  async searchShows(query: string, ctx: Context): Promise<ShowSearchHit[]> {
    const rows = await this.fetchJson<RawSearchHit[]>(
      `/search/shows?q=${encodeURIComponent(query)}`,
      ctx,
      { operation: 'tvmaze.searchShows', unavailableReason: 'search_unavailable' },
    );
    return (rows ?? []).map((row) => ({ ...normalizeShow(row.show), match_score: row.score }));
  }

  /** Include seasons and alternate titles only for the full profile. */
  async getShowDetail(
    showId: number,
    timeZone: string,
    ctx: Context,
    options: { seasons: boolean },
  ): Promise<ShowDetail | null> {
    const embeds = options.seasons
      ? 'embed[]=nextepisode&embed[]=previousepisode&embed[]=seasons&embed[]=akas'
      : 'embed[]=nextepisode&embed[]=previousepisode';
    const raw = await this.fetchJson<RawShow>(`/shows/${showId}?${embeds}`, ctx, {
      operation: 'tvmaze.getShow',
      embeds: showProfile,
      notFoundAsNull: true,
    });
    return raw ? this.toShowDetail(raw, timeZone) : null;
  }

  /** Resolve a title to one best-match show, with the previous/next episode embeds. */
  async singleSearchShow(
    title: string,
    timeZone: string,
    ctx: Context,
  ): Promise<ShowDetail | null> {
    const raw = await this.fetchJson<RawShow>(
      `/singlesearch/shows?q=${encodeURIComponent(title)}&embed[]=nextepisode&embed[]=previousepisode`,
      ctx,
      { operation: 'tvmaze.singleSearchShow', notFoundAsNull: true, embeds: showProfile },
    );
    return raw ? this.toShowDetail(raw, timeZone) : null;
  }

  /** Resolve an external catalog id. The endpoint answers 301; fetch follows it. */
  async lookupShow(
    source: LookupSource,
    externalId: string,
    ctx: Context,
  ): Promise<ShowSummary | null> {
    const raw = await this.fetchJson<RawShow>(
      `/lookup/shows?${source}=${encodeURIComponent(externalId)}`,
      ctx,
      {
        operation: 'tvmaze.lookupShow',
        notFoundAsNull: true,
        unavailableReason: 'lookup_unavailable',
      },
    );
    return raw ? normalizeShow(raw) : null;
  }

  // -------------------------------------------------------------------------
  // Episodes
  // -------------------------------------------------------------------------

  /**
   * A show's identity together with its season list, in one request. The
   * seasons embed is what maps a season *number* onto the season *id* the
   * episode route needs, and what names the seasons that do exist when the
   * requested one does not.
   */
  async getShowWithSeasons(
    showId: number,
    ctx: Context,
  ): Promise<{ show: ShowSummary; seasons: Season[] } | null> {
    const raw = await this.fetchJson<RawShow>(`/shows/${showId}?embed[]=seasons`, ctx, {
      operation: 'tvmaze.getShowWithSeasons',
      embeds: showSeasons,
      notFoundAsNull: true,
    });
    if (!raw) return null;
    return {
      show: normalizeShow(raw),
      seasons: (raw._embedded?.seasons ?? []).map(normalizeSeason),
    };
  }

  /**
   * One season's episodes. This route always includes specials and ignores
   * `?specials=1`; like every episode route here, the caller filters them.
   */
  async getSeasonEpisodes(
    seasonId: number,
    timeZone: string,
    ctx: Context,
  ): Promise<Episode[] | null> {
    const rows = await this.fetchJson<RawEpisode[]>(
      `/seasons/${pathId(seasonId, 'season id')}/episodes`,
      ctx,
      { operation: 'tvmaze.getSeasonEpisodes', notFoundAsNull: true },
    );
    return rows ? rows.map((row) => normalizeEpisode(row, timeZone)) : null;
  }

  /**
   * A show's whole run, specials included. `?specials=1` is a strict superset
   * of the default response — its regular rows are the default route's, in
   * the same order — so asking for it always lets the caller filter locally and
   * count what it dropped, and both settings of the filter share one cache entry.
   */
  getShowEpisodeList(showId: number, ctx: Context): Promise<RawEpisode[] | null> {
    return this.fetchJson<RawEpisode[]>(`/shows/${showId}/episodes?specials=1`, ctx, {
      operation: 'tvmaze.getShowEpisodes',
      notFoundAsNull: true,
    });
  }

  /** Normalize every episode only for a whole-run listing. */
  async getShowEpisodes(showId: number, timeZone: string, ctx: Context): Promise<Episode[] | null> {
    const rows = await this.getShowEpisodeList(showId, ctx);
    return rows ? rows.map((row) => normalizeEpisode(row, timeZone)) : null;
  }

  /**
   * The episodes the source dates to one day — matched on its `airdate`, the
   * broadcaster's programming day — specials included. The route answers the
   * same 404 for a show that does not exist and for a date with nothing on it,
   * so `null` means only "nothing here"; the caller tells the two apart from the
   * show profile. A non-calendar date is a 422, re-thrown as `invalid_date`.
   */
  async getEpisodesByDate(
    showId: number,
    date: string,
    timeZone: string,
    ctx: Context,
  ): Promise<Episode[] | null> {
    const rows = await this.fetchJson<RawEpisode[]>(
      `/shows/${showId}/episodesbydate?date=${encodeURIComponent(date)}`,
      ctx,
      { operation: 'tvmaze.getEpisodesByDate', notFoundAsNull: true },
    );
    return rows ? rows.map((row) => normalizeEpisode(row, timeZone)) : null;
  }

  // -------------------------------------------------------------------------
  // Schedule
  // -------------------------------------------------------------------------

  /**
   * One schedule feed for one date. The linear and streaming feeds nest the
   * show differently — `entry.show` against `entry._embedded.show` — and this
   * is where the two collapse into one shape.
   */
  async getScheduleFeed(
    feed: ScheduleFeed,
    date: string,
    timeZone: string,
    ctx: Context,
  ): Promise<ScheduleEntry[]> {
    const path =
      feed.kind === 'linear'
        ? `/schedule?country=${encodeURIComponent(feed.country)}&date=${encodeURIComponent(date)}`
        : feed.kind === 'web'
          ? `/schedule/web?country=${encodeURIComponent(feed.country)}&date=${encodeURIComponent(date)}`
          : `/schedule/web?country=&date=${encodeURIComponent(date)}`;

    const rows = await this.fetchJson<RawEpisode[]>(path, ctx, {
      operation: `tvmaze.getSchedule.${feed.kind}`,
      unavailableReason: 'schedule_unavailable',
    });

    const label = feed.kind === 'linear' ? 'linear' : 'streaming';
    const entries: ScheduleEntry[] = [];
    for (const row of rows ?? []) {
      const show = row.show ?? row._embedded?.show;
      if (!show) continue;
      entries.push({
        ...normalizeEpisode(row, timeZone),
        show: normalizeScheduleShow(show, label),
        feed: label,
      });
    }
    return entries;
  }

  // -------------------------------------------------------------------------
  // Credits
  // -------------------------------------------------------------------------

  /** Fuzzy person candidates; never choose a candidate for the caller. */
  async searchPeople(
    query: string,
    ctx: Context,
  ): Promise<Array<Person & { match_score: number }>> {
    const rows = await this.fetchJson<Array<{ score: number; person: RawPerson }>>(
      `/search/people?q=${encodeURIComponent(query)}`,
      ctx,
      { operation: 'tvmaze.searchPeople', unavailableReason: 'person_search_unavailable' },
    );
    return (rows ?? []).map((row) => ({ ...normalizePerson(row.person), match_score: row.score }));
  }

  /** Person profile, or null when the id does not exist. */
  async getPerson(personId: number, ctx: Context): Promise<Person | null> {
    const raw = await this.fetchJson<RawPerson>(`/people/${personId}`, ctx, {
      operation: 'tvmaze.getPerson',
      notFoundAsNull: true,
    });
    return raw ? normalizePerson(raw) : null;
  }

  /** Only the requested credit route, with all references embedded in one request. */
  async getPersonCredits(
    personId: number,
    kind: PersonCreditKind,
    ctx: Context,
  ): Promise<PersonCredit[]> {
    const route =
      kind === 'guest' ? 'guestcastcredits' : kind === 'crew' ? 'crewcredits' : 'castcredits';
    const embed =
      kind === 'guest'
        ? 'embed[]=episode&embed[]=character'
        : kind === 'cast'
          ? 'embed[]=show&embed[]=character'
          : 'embed[]=show';
    const rows = await this.fetchJson<RawPersonCredit[]>(
      `/people/${personId}/${route}?${embed}`,
      ctx,
      { operation: 'tvmaze.getPersonCredits' },
    );
    const origin = new URL(this.baseUrl).origin;
    return (rows ?? []).map((row) => normalizePersonCredit(row, origin));
  }

  /** Fetch identity and main credits together so even an empty page identifies its show. */
  async getShowCredits(showId: number, includeCrew: boolean, ctx: Context) {
    const raw = await this.fetchJson<RawShow>(
      `/shows/${showId}?embed[]=cast${includeCrew ? '&embed[]=crew' : ''}`,
      ctx,
      { operation: 'tvmaze.getShowCredits', notFoundAsNull: true, embeds: showCredits },
    );
    if (!raw) return null;
    return {
      subject: { name: raw.name, url: raw.url },
      cast: (raw._embedded?.cast ?? []).map(normalizeCastCredit),
      crew: includeCrew ? (raw._embedded?.crew ?? []).map(normalizeCrewCredit) : undefined,
    };
  }

  /** Guest credits and the credited episode, without hydrating the parent show. */
  async getEpisodeCredits(episodeId: number, includeCrew: boolean, ctx: Context) {
    const raw = await this.fetchJson<RawEpisode>(
      `/episodes/${episodeId}?embed[]=guestcast${includeCrew ? '&embed[]=guestcrew' : ''}`,
      ctx,
      { operation: 'tvmaze.getEpisodeCredits', notFoundAsNull: true, embeds: episodeCredits },
    );
    if (!raw) return null;
    return {
      subject: {
        name: raw.name,
        url: raw.url,
        season: raw.season,
        ...linkedShow(raw, new URL(this.baseUrl).origin),
        ...(typeof raw.number === 'number' ? { number: raw.number } : {}),
        ...(raw.airdate?.trim() ? { airdate: raw.airdate } : {}),
      },
      cast: (raw._embedded?.guestcast ?? []).map(normalizeCastCredit),
      crew: includeCrew
        ? (raw._embedded?.guestcrew ?? []).map(normalizeGuestCrewCredit)
        : undefined,
    };
  }

  /** Preserve source episode order separately for cast and crew, including specials. */
  async getSeasonCredits(seasonId: number, includeCrew: boolean, ctx: Context) {
    const rows = await this.fetchJson<RawEpisode[]>(
      `/seasons/${pathId(seasonId, 'season id')}/episodes?embed[]=guestcast${includeCrew ? '&embed[]=guestcrew' : ''}`,
      ctx,
      { operation: 'tvmaze.getSeasonCredits', notFoundAsNull: true, embeds: seasonCredits },
    );
    if (!rows) return null;
    const cast: CastCredit[] = [];
    const crew: CastCredit[] | undefined = includeCrew ? [] : undefined;
    for (const episode of rows) {
      const fields = {
        episode_id: episode.id,
        episode_name: episode.name,
        episode_type: episode.type,
        ...(typeof episode.number === 'number' ? { episode_number: episode.number } : {}),
        ...(episode.airdate?.trim() ? { airdate: episode.airdate } : {}),
      };
      for (const row of episode._embedded?.guestcast ?? [])
        cast.push({ ...normalizeCastCredit(row), ...fields });
      if (crew)
        for (const row of episode._embedded?.guestcrew ?? [])
          crew.push({ ...normalizeGuestCrewCredit(row), ...fields });
    }
    return { cast, crew };
  }

  // -------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------

  private toShowDetail(raw: RawShow, timeZone: string): ShowDetail {
    const embedded = raw._embedded ?? {};
    return {
      show: normalizeShowProfile(raw),
      akas: (embedded.akas ?? []).map(({ name, country }) => ({
        name,
        ...(country?.code ? { country: country.code } : {}),
      })),
      seasons: (embedded.seasons ?? []).map(normalizeSeason),
      ...(embedded.nextepisode
        ? { next_episode: normalizeEpisode(embedded.nextepisode, timeZone) }
        : {}),
      ...(embedded.previousepisode
        ? { previous_episode: normalizeEpisode(embedded.previousepisode, timeZone) }
        : {}),
    };
  }

  /**
   * GET one JSON document. Retry sits outside the pacer so every attempt
   * re-queues and is re-paced, and it wraps the parse as well as the fetch —
   * an HTML error page served with a 200 is then transient rather than a
   * serialization failure.
   */
  private async fetchJson<T>(
    path: string,
    ctx: RequestContext & { signal: AbortSignal },
    options: RequestOptions,
  ): Promise<T | null> {
    ctx.signal.throwIfAborted();
    const url = `${this.baseUrl}${path}`;
    const cached = options.bulk ? undefined : this.cache.get(url);
    if (cached) return cached.value as T | null;

    try {
      const value = await withRetry<T>(
        ({ signal, remainingMs }) => {
          const request = async (paced: AbortSignal) => {
            const response = await fetchWithTimeout(
              url,
              Math.min(this.requestTimeoutMs, remainingMs),
              ctx,
              {
                signal: paced,
                headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
                ...(options.notFoundAsNull ? { expectedStatuses: [404] } : {}),
              },
            );
            const json = await response.json();
            if (json === null) throw serviceUnavailable('TVmaze returned no data.');
            return json as T;
          };
          // Limit actual index starts, including retries, within the shared IP budget.
          return this.pacer.run(
            options.bulk === 'index'
              ? (paced) => this.indexPacer.run(request, { signal: paced })
              : request,
            { signal },
          );
        },
        {
          operation: options.operation,
          context: ctx,
          signal: ctx.signal,
          // TVmaze asks a client to "back off for a few seconds" on a 429.
          baseDelayMs: 1_500,
          deadlineMs: this.requestTimeoutMs * 3,
        },
      );
      if (options.embeds && !options.embeds.safeParse(value).success)
        throw serviceUnavailable('TVmaze returned an unreadable embed.');
      if (!options.bulk) this.cache.set(url, value);
      return value;
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      return this.classifyFailure(error, options);
    }
  }

  /**
   * Turn an upstream failure into the shape the calling tool declared, or into
   * `null` for a miss. Returning `null` here is what keeps every `ctx.fail`
   * lexically inside a handler, which is the only place the error-contract
   * lints can see it.
   */
  private classifyFailure(error: unknown, options: RequestOptions): null {
    if (error instanceof McpError) {
      const status = error.data?.status;
      if (status === 404 && options.notFoundAsNull) return null;
      if (status === 422) throw this.upstreamRejection(error);
      if (!TRANSIENT_CODES.has(error.code) || error.data?.retryable === false) throw error;
    }
    const data = error instanceof McpError ? error.data : undefined;
    const attempts = data?.retryAttempts;
    const message =
      typeof attempts === 'number'
        ? `TVmaze did not return a usable response after ${attempts} attempt${attempts === 1 ? '' : 's'}.`
        : 'TVmaze did not return a usable response.';
    throw serviceUnavailable(
      message,
      {
        reason: options.unavailableReason ?? 'source_unavailable',
        retryable: true,
        ...(typeof data?.retryAfter === 'number' ? { retryAfter: data.retryAfter } : {}),
      },
      { cause: error },
    );
  }

  /**
   * TVmaze answers an unrecognized country or a non-calendar date with 422 and
   * a body naming which one. The rejection is re-thrown carrying the calling
   * tool's contract reason, from which the framework fills the declared
   * recovery hint on both client surfaces.
   */
  private upstreamRejection(error: McpError): McpError {
    const body = typeof error.data?.body === 'string' ? error.data.body : '';
    if (/country/i.test(body)) {
      return validationError(
        'TVmaze rejected the country code — it is not an ISO 3166-1 country the source recognizes.',
        { reason: 'invalid_country' },
        { cause: error },
      );
    }
    return validationError(
      'TVmaze rejected the date — it is not a real calendar date.',
      { reason: 'invalid_date' },
      { cause: error },
    );
  }
}

// ---------------------------------------------------------------------------
// Init / accessor
// ---------------------------------------------------------------------------

let _service: TvmazeService | undefined;

/** Construct the singleton. Called from `createApp({ setup })`. */
export function initTvmazeService(): void {
  const serverConfig = getServerConfig();
  _service = new TvmazeService({
    baseUrl: serverConfig.baseUrl,
    userAgent:
      serverConfig.userAgent ??
      `tvmaze-mcp-server/${config.mcpServerVersion} (+https://github.com/cyanheads/tvmaze-mcp-server)`,
    requestTimeoutMs: serverConfig.requestTimeoutMs,
    defaultTimezone: serverConfig.defaultTimezone,
    defaultCountry: serverConfig.defaultCountry,
    cacheTtlS: serverConfig.cacheTtlS,
    maxConcurrency: serverConfig.maxConcurrency,
  });
}

/** Release the singleton's pacer. Called from `createApp({ teardown })`. */
export function disposeTvmazeService(): void {
  _service?.dispose();
  _service = undefined;
}

/** The initialized service. */
export function getTvmazeService(): TvmazeService {
  if (!_service) {
    throw new Error('TvmazeService not initialized — call initTvmazeService() in setup()');
  }
  return _service;
}
