/**
 * @fileoverview Shared snapshot of first episodes, independent of caller filters and timezones.
 * @module services/tvmaze/premiere-calendar
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { BoundedCache } from '@cyanheads/mcp-ts-core/utils';
import { normalizeScheduleShow, type TvmazeService } from './tvmaze-service.js';
import type { RawEpisode, ScheduleShow } from './types.js';

interface FirstEpisode {
  episode: RawEpisode & { airdate: string };
  premiere: 'series' | 'season' | undefined;
  show: ScheduleShow & { language?: string; premiered?: string };
}

interface Snapshot {
  fetchedAtMs: number;
  incomplete: number;
  rows: FirstEpisode[];
}

const calendars = new WeakMap<TvmazeService, BoundedCache<Snapshot>>();
const calendarDate = z.iso.date();

function compact(rows: RawEpisode[]): Snapshot {
  const first: FirstEpisode[] = [];
  let incomplete = 0;
  for (const raw of rows) {
    if (raw.number !== 1) continue;
    const show = raw._embedded?.show ?? raw.show;
    const airdate = typeof raw.airdate === 'string' ? raw.airdate.trim() : undefined;
    if (
      !show ||
      !airdate ||
      !calendarDate.safeParse(airdate).success ||
      !Number.isInteger(raw.season) ||
      raw.season < 1
    ) {
      incomplete++;
      continue;
    }
    const { id, name, season, type, url, number, airtime, airstamp, runtime } = raw;
    const premiere =
      season >= 1900
        ? show.premiered === airdate
          ? 'series'
          : undefined
        : season === 1
          ? 'series'
          : 'season';
    first.push({
      episode: {
        id,
        name,
        season,
        type,
        url,
        number,
        airdate,
        airtime: airtime ?? null,
        airstamp: airstamp ?? null,
        runtime: runtime ?? null,
      },
      show: {
        ...normalizeScheduleShow(show, 'linear'),
        ...(show.language ? { language: show.language } : {}),
        ...(show.premiered ? { premiered: show.premiered } : {}),
      },
      premiere,
    });
  }
  first.sort(({ episode: a }, { episode: b }) => a.airdate.localeCompare(b.airdate) || a.id - b.id);
  return { fetchedAtMs: Date.now(), rows: first, incomplete };
}

/** Share public listings across waiters, releasing the upstream request when the last waiter leaves. */
export function premiereCalendar(service: TvmazeService, ctx: Context): Promise<Snapshot> {
  let cache = calendars.get(service);
  if (!cache) {
    cache = new BoundedCache<Snapshot>({
      name: 'tvmaze-premieres',
      ttlMs: 86_400_000,
      maxBytes: 16 * 1024 * 1024,
      now: () => Date.now(),
    });
    calendars.set(service, cache);
  }
  return cache.getOrLoad(
    'worldwide',
    async (signal) => compact(await service.getFullSchedule({ ...ctx, signal })),
    { signal: ctx.signal },
  );
}
