/**
 * @fileoverview Lazy persistent TVmaze discovery index. The published table changes
 * in the same transaction as MirrorService's completion stamp.
 * @module services/tvmaze/show-index
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { defineMirror, type SqliteHandle, sqliteMirrorStore } from '@cyanheads/mcp-ts-core/mirror';
import { getServerConfig } from '@/config/server-config.js';
import { foldChannel, foldName } from './fold-name.js';
import { IndexedShow } from './indexed-show.js';
import { getTvmazeService, normalizeIndexedShow } from './tvmaze-service.js';
import type { RawShow } from './types.js';

const DAY_MS = 86_400_000;

function row(raw: RawShow) {
  const parsed = IndexedShow.safeParse(normalizeIndexedShow(raw));
  if (!parsed.success) throw serviceUnavailable('TVmaze returned a malformed show index record.');
  const show = parsed.data;
  const { id, name, url, type, language, status, genres, premiered, rating, network, web_channel } =
    show;
  if (!Number.isSafeInteger(id) || !name || !url) {
    throw serviceUnavailable('TVmaze returned an incomplete show index record.');
  }
  return {
    id,
    title: foldName(name),
    type: type ?? null,
    language: language ?? null,
    status: status ?? null,
    genres: JSON.stringify(genres),
    premiered: premiered ?? null,
    rating: rating ?? null,
    network: network ? foldChannel(network.name) : null,
    network_country: network?.country ?? null,
    web: web_channel ? foldChannel(web_channel.name) : null,
    web_country: web_channel?.country ?? null,
    payload: JSON.stringify(show),
  };
}

function createMirror() {
  const { baseUrl, mirrorDir } = getServerConfig();
  // Overrides can point at an entirely different catalog. Keep credentials out of paths.
  const source = createHash('sha256').update(baseUrl).digest('hex');
  const store = sqliteMirrorStore({
    path: join(mirrorDir, `shows-${source}.sqlite`),
    table: 'staging',
    primaryKey: 'id',
    columns: {
      id: 'INTEGER',
      title: 'TEXT',
      type: 'TEXT',
      language: 'TEXT',
      status: 'TEXT',
      genres: 'TEXT',
      premiered: 'TEXT',
      rating: 'REAL',
      network: 'TEXT',
      network_country: 'TEXT',
      web: 'TEXT',
      web_country: 'TEXT',
      payload: 'TEXT',
    },
    migrations: [
      {
        version: 1,
        up(db) {
          db.exec(`
          CREATE TABLE shows AS SELECT * FROM staging WHERE 0;
          CREATE UNIQUE INDEX show_id ON shows(id);
          CREATE INDEX show_title ON shows(title);
          CREATE TRIGGER publish_shows AFTER UPDATE OF status ON mirror_sync_state
          WHEN NEW.status = 'complete'
          BEGIN
            DELETE FROM shows;
            INSERT INTO shows SELECT * FROM staging;
            DELETE FROM staging;
          END;
        `);
        },
      },
    ],
  });
  return defineMirror({
    name: 'tvmaze-shows',
    store,
    async *sync({ signal }) {
      // A killed writer can leave staged pages. Discard them under the new writer's lease.
      const leftovers = (await store.raw()).prepare<{ id: number }>('SELECT id FROM staging').all();
      if (leftovers.length) yield { records: [], tombstones: leftovers.map((r) => String(r.id)) };
      let seen = false;
      for (let page = 0; ; page++) {
        signal.throwIfAborted();
        const rows = await getTvmazeService().getIndexPage(page, signal);
        if (rows === null && seen) return;
        if (!Array.isArray(rows))
          throw serviceUnavailable('TVmaze did not return a usable show index.');
        if (rows.length) seen = true;
        yield { records: rows.map(row) };
      }
    },
  });
}

type Snapshot<T> =
  | { kind: 'building' }
  | { kind: 'failed' }
  | { kind: 'ready'; value: T; syncedAt: string; notice?: string };

function createIndex() {
  const mirror = createMirror();
  const controller = new AbortController();
  let running: ReturnType<typeof mirror.runSync> | undefined;
  let failed = false;

  function sync() {
    running ??= mirror.runSync({ mode: 'init', signal: controller.signal }).finally(() => {
      running = undefined;
    });
    return running;
  }

  // Keep the handled promise for teardown. A second process holding the lease is building too.
  let background: Promise<void> | undefined;
  function start() {
    if (running) return;
    failed = false;
    background = sync().then(
      () => {},
      (error) => {
        failed = !(error instanceof McpError && error.data?.reason === 'sync_locked');
      },
    );
  }

  return {
    sync,
    async read<T>(query: (db: SqliteHandle) => T, signal: AbortSignal): Promise<Snapshot<T>> {
      signal.throwIfAborted();
      const db = await mirror.raw();
      signal.throwIfAborted();
      controller.signal.throwIfAborted();
      // A CLI in another process can publish between any two statements.
      return db.transaction(() => {
        const state = db
          .prepare<{ status: string; completed_at: string | null }>(
            'SELECT status,completed_at FROM mirror_sync_state WHERE id=1',
          )
          .get();
        if (!state) throw serviceUnavailable('The TVmaze show index has no sync state.');
        const failedPreviously = failed || state.status === 'error';
        const syncedAt = state.completed_at;
        if (!syncedAt) {
          start();
          return { kind: failedPreviously ? 'failed' : 'building' };
        }
        const stale = Date.now() - Date.parse(syncedAt) >= DAY_MS;
        if (stale) start();
        const value = query(db);
        const notice = failedPreviously
          ? 'The last index refresh failed. Results use the last successful snapshot.'
          : stale || state.status === 'in_progress'
            ? 'The show index is refreshing. Results use the last successful snapshot.'
            : undefined;
        return { kind: 'ready', value, syncedAt, ...(notice ? { notice } : {}) };
      });
    },
    async close() {
      controller.abort();
      await background;
      await mirror.close();
    },
  };
}

let index: ReturnType<typeof createIndex> | undefined;

/** Shared by discovery calls in this process. The CLI uses the same on-disk writer lease. */
export function getShowIndex() {
  index ??= createIndex();
  return index;
}

/** Stop fetching and release the SQLite connection before disposing the HTTP pacer. */
export async function disposeShowIndex() {
  await index?.close();
  index = undefined;
}
