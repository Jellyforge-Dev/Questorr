/**
 * Finds movies and series in Jellyfin by their TMDB id.
 *
 * Jellyfin has no filter for provider ids: unknown query parameters are ignored,
 * so a filtered request simply returns arbitrary items. Instead, Questorr keeps
 * a small in-memory index of all movies and series (no seasons or episodes):
 *
 *   - It is loaded once, on first use, and again every 6 hours.
 *   - When a title is not in the index, only the items Jellyfin saved since the
 *     last sync are requested. Jellyfin saves an item when it is added and when
 *     its metadata changes.
 *   - A match is checked against Jellyfin before it is used, so deleted or
 *     re-identified items are never returned.
 *
 * Simultaneous lookups share their requests. After a failure, Jellyfin is left
 * alone for at least a minute.
 */

import {
  JellyfinUnavailableError,
  fetchItemsByIds,
  fetchMoviesAndSeries,
  fetchSeasons,
  seasonHasEpisodes,
} from "../api/jellyfin.js";
import logger from "../utils/logger.js";

const REBUILD_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SYNC_MIN_AGE_MS = 10 * 1000;
const SYNC_OVERLAP_MS = 5 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 60 * 1000;
const MAX_COOLDOWN_MS = 60 * 60 * 1000;
const PAGE_SIZE = 1000;

const JELLYFIN_TYPES = { movie: "Movie", tv: "Series" };

let index = null;

function getIndex(apiKey, baseUrl) {
  const key = `${baseUrl}|${apiKey}`;
  if (index?.key !== key) {
    index = {
      key, apiKey, baseUrl,
      items: new Map(), // Jellyfin id → entry
      builtAt: 0,
      syncedAt: 0,
      changedSince: 0, // Jellyfin's clock
      syncing: null,
      verifying: null,
      blockedUntil: 0,
      lastError: null,
    };
  }
  return index;
}

/** Forget everything, e.g. for tests. */
export function resetMediaIndex() {
  index = null;
}

function toEntry(item) {
  const ids = {};
  for (const [name, value] of Object.entries(item.ProviderIds || {})) {
    if (value) ids[name.toLowerCase()] = String(value);
  }
  return {
    id: item.Id,
    type: item.Type,
    ids,
    titles: [item.Name, item.OriginalTitle].filter(Boolean).map(normalizeTitle),
    year: item.ProductionYear ? String(item.ProductionYear) : null,
    created: Date.parse(item.DateCreated) || 0,
  };
}

// Only upper/lower case, Unicode notation and spacing may differ.
function normalizeTitle(title) {
  return String(title).normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Run a request, but not while Jellyfin is recovering from an earlier failure. */
async function guarded(idx, request) {
  if (Date.now() < idx.blockedUntil) throw idx.lastError;
  try {
    return await request();
  } catch (err) {
    const cooldown = Math.min(Math.max(FAILURE_COOLDOWN_MS, err.retryAfterMs || 0), MAX_COOLDOWN_MS);
    idx.blockedUntil = Date.now() + cooldown;
    idx.lastError = err;
    logger.warn(`[Media Index] Jellyfin request failed (${err.message}) – next lookup in ${Math.round(cooldown / 1000)}s at the earliest`);
    throw err;
  }
}

async function loadItems(idx, savedSince) {
  const items = [];
  let serverTime;
  let page;
  do {
    page = await fetchMoviesAndSeries(idx.apiKey, idx.baseUrl, { startIndex: items.length, limit: PAGE_SIZE, savedSince });
    serverTime ??= page.serverTime;
    items.push(...page.items);
  } while (page.items.length === PAGE_SIZE);
  return { items, serverTime };
}

/** Load the index if needed. With `refresh`, also fetch what changed recently. */
async function sync(idx, { refresh = false } = {}) {
  if (idx.syncing) await idx.syncing;
  const expired = Date.now() - idx.builtAt >= REBUILD_INTERVAL_MS;
  if (!expired && !(refresh && Date.now() - idx.syncedAt >= SYNC_MIN_AGE_MS)) return;
  // Several callers may have waited for the same sync: the first one starts the next.
  if (idx.syncing) return sync(idx, { refresh });

  idx.syncing = guarded(idx, async () => {
    const startedAt = Date.now();
    const { items, serverTime } = await loadItems(idx, expired ? undefined : new Date(idx.changedSince).toISOString());
    if (expired) {
      // Jellyfin may still be starting or have lost its libraries.
      if (items.length === 0) throw new JellyfinUnavailableError(new Error("Jellyfin returned no movies or series"));
      idx.items = new Map();
      idx.builtAt = startedAt;
    }
    for (const item of items) idx.items.set(item.Id, toEntry(item));
    idx.syncedAt = Date.now();
    idx.changedSince = serverTime - SYNC_OVERLAP_MS;
    logger.debug(`[Media Index] ${expired ? "Loaded" : "Updated"}: ${items.length} item(s) read, ${idx.items.size} in index, ${Date.now() - startedAt}ms`);
  }).finally(() => { idx.syncing = null; });
  return idx.syncing;
}

/** Re-read entries from Jellyfin. Lookups made at the same time share one request. */
function verify(idx, ids) {
  if (!idx.verifying) {
    const batch = { ids: new Set() };
    batch.done = Promise.resolve().then(() => {
      idx.verifying = null;
      return guarded(idx, async () => {
        const items = await fetchItemsByIds([...batch.ids], idx.apiKey, idx.baseUrl, { fields: "ProviderIds,OriginalTitle,DateCreated" });
        for (const id of batch.ids) idx.items.delete(id);
        for (const item of items) idx.items.set(item.Id, toEntry(item));
      });
    });
    idx.verifying = batch;
  }
  ids.forEach((id) => idx.verifying.ids.add(id));
  return idx.verifying.done;
}

function findByTmdbId(idx, type, tmdbId) {
  return [...idx.items.values()]
    .filter((entry) => entry.type === type && entry.ids.tmdb === String(tmdbId))
    .sort((a, b) => b.created - a.created);
}

/**
 * Match an item that has no TMDB id (yet): by IMDb/TVDB id, or by identical type,
 * title and year if there is exactly one such item. An item that carries another
 * TMDB, IMDb or TVDB id is never matched.
 */
function findWithoutTmdbId(idx, type, details) {
  const externalIds = {
    imdb: details.external_ids?.imdb_id || details.imdb_id,
    tvdb: details.external_ids?.tvdb_id,
  };
  const sameId = (entry, name) => entry.ids[name] && externalIds[name] && entry.ids[name] === String(externalIds[name]);
  const otherId = (entry, name) => entry.ids[name] && externalIds[name] && entry.ids[name] !== String(externalIds[name]);
  const entries = [...idx.items.values()].filter((entry) => entry.type === type);

  const byId = entries.filter((e) => !e.ids.tmdb && (sameId(e, "imdb") || sameId(e, "tvdb")) && !otherId(e, "imdb") && !otherId(e, "tvdb"));
  if (byId.length > 0) return byId.length === 1 ? byId[0] : null;

  const year = (details.release_date || details.first_air_date || "").slice(0, 4);
  if (!year) return null;
  const titles = new Set(
    [
      details.title, details.name, details.original_title, details.original_name,
      ...(details.translations?.translations || []).flatMap((tr) => [tr.data?.title, tr.data?.name]),
    ].filter(Boolean).map(normalizeTitle)
  );
  const byTitle = entries.filter((e) => e.year === year && e.titles.some((title) => titles.has(title)));
  if (byTitle.length !== 1) return null;
  const [entry] = byTitle;
  return entry.ids.tmdb || otherId(entry, "imdb") || otherId(entry, "tvdb") ? null : entry;
}

/**
 * Jellyfin ids of a movie or series, newest first. Usually one; more if the title
 * exists in several libraries. Empty when Jellyfin does not have it.
 * Throws when Jellyfin cannot be asked, so "missing" and "unknown" stay distinct.
 *
 * @param {string|number} tmdbId
 * @param {"movie"|"tv"} mediaType
 * @param {() => Promise<object|null>} [getDetails] TMDB details; enables matching
 *   items without a TMDB id and is only called when it is needed
 * @returns {Promise<string[]>}
 */
export async function findJellyfinItemIds(tmdbId, mediaType, apiKey, baseUrl, getDetails) {
  const type = JELLYFIN_TYPES[mediaType];
  if (!tmdbId || !type || !apiKey || !baseUrl) return [];
  const idx = getIndex(apiKey, baseUrl);

  await sync(idx);
  const known = findByTmdbId(idx, type, tmdbId);
  if (known.length > 0) {
    await verify(idx, known.map((entry) => entry.id));
    const verified = findByTmdbId(idx, type, tmdbId);
    if (verified.length > 0) return verified.map((entry) => entry.id);
  }

  await sync(idx, { refresh: true });
  const added = findByTmdbId(idx, type, tmdbId);
  if (added.length > 0) return added.map((entry) => entry.id);

  const details = await getDetails?.();
  if (!details) return [];
  const candidate = findWithoutTmdbId(idx, type, details);
  if (!candidate) return [];
  await verify(idx, [candidate.id]);
  const confirmed = findWithoutTmdbId(idx, type, details);
  return confirmed ? [confirmed.id] : [];
}

/** Id of a movie or series by its exact TMDB id, or null if missing or unknown. */
export async function findJellyfinItemByTmdbId(tmdbId, mediaType, apiKey, baseUrl) {
  try {
    return (await findJellyfinItemIds(tmdbId, mediaType, apiKey, baseUrl))[0] ?? null;
  } catch (err) {
    logger.debug(`[Media Index] Lookup of ${mediaType} ${tmdbId} failed: ${err.message}`);
    return null;
  }
}

/**
 * Seasons of a series that have at least one episode with a file, without
 * specials. Null when the series is not in Jellyfin. Throws when Jellyfin cannot
 * be asked. Seasons listed in `known` are not checked for episodes again.
 * @returns {Promise<{number: number, id: string, seriesId: string}[]|null>}
 */
export async function getSeasons(tmdbId, apiKey, baseUrl, { known = [], getDetails } = {}) {
  const seriesIds = await findJellyfinItemIds(tmdbId, "tv", apiKey, baseUrl, getDetails);
  if (seriesIds.length === 0) return null;

  const seasons = new Map();
  for (const seriesId of seriesIds) {
    for (const season of await fetchSeasons(seriesId, apiKey, baseUrl)) {
      const number = season.IndexNumber;
      if (!(number >= 1) || seasons.has(number)) continue;
      if (known.includes(number) || (await seasonHasEpisodes({ ...season, SeriesId: seriesId }, apiKey, baseUrl))) {
        seasons.set(number, { number, id: season.Id, seriesId });
      }
    }
  }
  return [...seasons.values()].sort((a, b) => a.number - b.number);
}

/** Only the numbers of getSeasons(). */
export async function getSeasonNumbers(...args) {
  return (await getSeasons(...args))?.map((season) => season.number) ?? null;
}
