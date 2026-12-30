/**
 * Questorr – Jellyfin New-Item Poller
 *
 * Periodically reads Jellyfin's /Items API (sorted by DateCreated descending)
 * and sends Discord notifications for newly added movies, series, seasons, and
 * episodes — even if they were NOT requested via Seerr.
 *
 * The poller only ever READS from Jellyfin. It must never start a library scan:
 * POST /Library/Refresh cancels a running scan and starts over, so calling it
 * on an interval keeps large libraries scanning forever.
 *
 * How it works:
 *   1. On start: performs a silent "seed poll" that records all currently visible
 *      items as already seen. No notifications are sent for existing content.
 *   2. On each subsequent poll: fetches the latest items and notifies for any
 *      whose Jellyfin ID has not been seen before.
 *   3. New items go through a persisted queue and leave it once they were
 *      announced or skipped, so an outage or restart does not lose them.
 *   4. Cross-webhook dedup: if the Seerr webhook already sent a MEDIA_AVAILABLE
 *      notification for a TMDB ID in the last 48 hours, the poller skips it.
 *
 * Configuration:
 *   JELLYFIN_POLL_INTERVAL_SECONDS  (default: 300 = 5 min, minimum 30, 0 = disabled)
 *   JELLYFIN_NOTIFY_MOVIES          "true" / "false"
 *   JELLYFIN_NOTIFY_SERIES          "true" / "false"
 *   JELLYFIN_NOTIFY_SEASONS         "true" / "false"
 *   JELLYFIN_NOTIFY_EPISODES        "true" / "false"
 *   JELLYFIN_NOTIFICATION_LIBRARIES { libraryId: channelId, … }
 *   JELLYFIN_CHANNEL_ID             fallback channel when no library mapping matches
 *   JELLYFIN_EPISODE_CHANNEL_ID     overrides all of the above for episodes
 *   JELLYFIN_SEASON_CHANNEL_ID      overrides all of the above for seasons
 */

import { readFileSync, writeFileSync, existsSync, renameSync } from "fs";
import path from "path";
import axios from "axios";
import {
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
} from "discord.js";
import logger from "../utils/logger.js";
import { t, tNotif } from "../utils/botStrings.js";
import { isValidUrl, buildSeerrUrl } from "../utils/url.js";
import { setEmbedImage, setEmbedThumbnail } from "../utils/embedImages.js";
import { shouldPost, markPosted } from "../utils/notificationDispatcher.js";
import { deliverOnce } from "../utils/deliverOnce.js";
import { checkMediaStatus } from "../api/seerr.js";
// Round 12: pendingRequests is populated by the Questorr/Seerr request paths
// (requestButton.js, randomRequestButton.js, commands/search.js). The poller
// reads it to recognize "this title was requested via Questorr" and skip the
// duplicate "Neu in Jellyfin" post — the Seerr MEDIA_AVAILABLE webhook will
// send the proper "Now Available!" notification with the "In Seerr ansehen"
// button and DM the requester.
import { pendingRequests } from "./botState.js";
import { deduplicator, SEED_MARKER } from "../jellyfin/libraryResolver.js";
import {
  fetchLibraryMap,
  getLibraryChannels,
  resolveConfigLibraryId,
  resolveTargetChannel,
} from "../jellyfin/libraryResolver.js";
import {
  JellyfinUnavailableError,
  fetchItemsByIds,
  fetchNewestItems,
  findLibraryByAncestors,
  getJellyfinRequestCount,
  scanAllItemsForUnseen,
  seasonHasEpisodes,
  seedAllItemIds,
} from "../api/jellyfin.js";
import { findBestBackdrop, tmdbGetDetails, tmdbResolveJellyfinItem } from "../api/tmdb.js";
import { CONFIG_PATH } from "../utils/configFile.js";

// ─── State ────────────────────────────────────────────────────────────────────

// The active poller, or null. Every start creates a new object, so work that is
// still in flight from an earlier start can tell that it has been stopped.
// { client, apiKey, baseUrl, timer, stopped, ready, failures }
let currentRun = null;

// Poll and manual full scan share one lock, so they never overlap.
let activePass = null;

async function runExclusive(fn) {
  while (activePass) await activePass.catch(() => {});
  activePass = fn();
  try {
    return await activePass;
  } finally {
    activePass = null;
  }
}

// Round 8: full-library-scan state for the dashboard "Jetzt prüfen" button.
// The scan runs async (fire-and-forget) so the HTTP request returns immediately;
// the dashboard polls /jellyfin/poller-status to watch the progress counters.
let _fullScanInProgress = false;
let _fullScanProgress = null;  // { scanned, newFound, startedAt, hitCap, finishedAt? }

// Stats exposed via getPollerStatus() for the dashboard.
const pollerStats = {
  lastPollAt: null,            // ISO string
  lastPollDurationMs: null,
  lastPollFetchedCount: 0,     // items fetched in most-recent poll
  lastPollNewCount: 0,         // truly-new items in most-recent poll
  totalPolls: 0,
  totalNewItemsAllTime: 0,
};

// ─── Seen-set persistence ─────────────────────────────────────────────────────

const SEEN_ITEMS_FILE = path.join(path.dirname(CONFIG_PATH), "seen-items.json");
// If the saved file is older than this, treat it as stale and do a fresh seed.
// Must be >= CLEANUP_AGE_MS in libraryResolver.js (90 days) so we never
// discard a valid seen-set just because it was saved "too long ago".
const SEEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

function loadSeenItems() {
  try {
    if (!existsSync(SEEN_ITEMS_FILE)) return null;
    const data = JSON.parse(readFileSync(SEEN_ITEMS_FILE, "utf-8"));
    if (!data.savedAt || Date.now() - data.savedAt > SEEN_MAX_AGE_MS) return null;
    return new Map(data.items); // [[id, timestamp], ...]
  } catch {
    return null;
  }
}

function saveSeenItems() {
  try {
    const items = [...deduplicator.seenItems.entries()];
    const tmp = SEEN_ITEMS_FILE + ".tmp";
    writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), items }), "utf-8");
    renameSync(tmp, SEEN_ITEMS_FILE);
  } catch (err) {
    logger.warn(`[Jellyfin Poller] Could not save seen-items: ${err.message}`);
  }
}

// ─── Pending-metadata queue ───────────────────────────────────────────────────
// Items spotted by the poller that don't have full metadata (image + description)
// yet. Persisted to disk so a restart/deploy does NOT lose them — the previous
// in-memory setTimeout approach dropped these on every restart while the item was
// already recorded as "seen", so it was never announced. Map<itemId, firstSeenMs>.
const PENDING_META_FILE = path.join(path.dirname(CONFIG_PATH), "pending-metadata.json");
const pendingMetadata = new Map();

function loadPendingMetadata() {
  try {
    if (!existsSync(PENDING_META_FILE)) return;
    const data = JSON.parse(readFileSync(PENDING_META_FILE, "utf-8"));
    if (Array.isArray(data.items)) {
      for (const [id, ts] of data.items) pendingMetadata.set(id, ts);
      if (pendingMetadata.size > 0) logger.info(`[Jellyfin Poller] Restored ${pendingMetadata.size} item(s) awaiting metadata from disk`);
    }
  } catch (err) {
    logger.warn(`[Jellyfin Poller] Could not load pending-metadata: ${err.message}`);
  }
}

function savePendingMetadata() {
  try {
    const tmp = PENDING_META_FILE + ".tmp";
    writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), items: [...pendingMetadata.entries()] }), "utf-8");
    renameSync(tmp, PENDING_META_FILE);
  } catch (err) {
    logger.warn(`[Jellyfin Poller] Could not save pending-metadata: ${err.message}`);
  }
}

// ─── Type config ──────────────────────────────────────────────────────────────

const TYPE_SETTINGS = {
  Movie:   { envKey: "JELLYFIN_NOTIFY_MOVIES",   emoji: "🎬", color: "#1ec8a0", label: "Film" },
  Series:  { envKey: "JELLYFIN_NOTIFY_SERIES",    emoji: "📺", color: "#1ec8a0", label: "Serie" },
  Season:  { envKey: "JELLYFIN_NOTIFY_SEASONS",   channelEnvKey: "JELLYFIN_SEASON_CHANNEL_ID",  emoji: "📀", color: "#17b8c4", label: "Staffel" },
  Episode: { envKey: "JELLYFIN_NOTIFY_EPISODES",  channelEnvKey: "JELLYFIN_EPISODE_CHANNEL_ID", emoji: "▶️",  color: "#17b8c4", label: "Episode" },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getTmdbLanguage() {
  const lang = (process.env.BOT_LANGUAGE || "en").toLowerCase();
  const map = { de: "de-DE", en: "en-US", sv: "sv-SE", fr: "fr-FR", es: "es-ES", pt_br: "pt-BR", pt: "pt-BR", nl: "nl-NL", it: "it-IT", pl: "pl-PL", ru: "ru-RU" };
  return map[lang] || "en-US";
}

function getDateLocale() {
  const lang = (process.env.BOT_LANGUAGE || "en").toLowerCase().split("-")[0];
  const map = { de: "de-DE", en: "en-US", sv: "sv-SE", fr: "fr-FR", es: "es-ES", pt: "pt-BR", nl: "nl-NL", it: "it-IT", pl: "pl-PL", ru: "ru-RU" };
  return map[lang] || "en-US";
}

/**
 * Round 10: Returns true if the item's DateCreated is within the configured
 * "Recently Added" window (default 7 days, env JELLYFIN_RECENT_ADDED_DAYS).
 *
 * This is the SAFETY NET that prevents accidentally spamming Discord with
 * notifications for old library content — even if the seen-items.json is
 * deleted or corrupted, or if a full-scan finds items the seed never tracked,
 * items with DateCreated older than the window are NEVER notified.
 *
 * Set JELLYFIN_RECENT_ADDED_DAYS=0 to disable this filter entirely
 * (power-user mode for one-shot rescans of older content).
 */
function isWithinRecentlyAddedWindow(item) {
  const cutoff = recentlyAddedCutoff();
  if (cutoff === null) return true;
  if (!item || !item.DateCreated) return false;          // no date → can't verify → safer to skip
  const itemTs = new Date(item.DateCreated).getTime();
  if (Number.isNaN(itemTs)) return false;
  return itemTs >= cutoff;
}

/** Oldest DateCreated that is still announced, or null when the filter is off. */
function recentlyAddedCutoff() {
  const days = parseInt(process.env.JELLYFIN_RECENT_ADDED_DAYS ?? "7", 10);
  return Number.isFinite(days) && days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : null;
}

// ─── Public API ───────────────────────────────────────────────────────────────

const MIN_INTERVAL_SEC = 30;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/** Configured poll interval in seconds, 0 when disabled. */
function getIntervalSeconds() {
  const sec = parseInt(process.env.JELLYFIN_POLL_INTERVAL_SECONDS ?? "300", 10);
  return isNaN(sec) || sec <= 0 ? 0 : Math.max(MIN_INTERVAL_SEC, sec);
}

export function startJellyfinPoller(client) {
  stopJellyfinPoller();

  const intervalSec = getIntervalSeconds();
  if (!intervalSec) {
    logger.info("[Jellyfin Poller] Disabled (JELLYFIN_POLL_INTERVAL_SECONDS=0)");
    return;
  }

  const apiKey  = process.env.JELLYFIN_API_KEY;
  const baseUrl = process.env.JELLYFIN_BASE_URL;
  if (!apiKey || !baseUrl) {
    logger.info("[Jellyfin Poller] Jellyfin not configured – poller not started");
    return;
  }

  // Restore items that were waiting when the bot last stopped, so a
  // restart/deploy resumes (rather than loses) their pending notifications.
  loadPendingMetadata();
  lastTotalCount = null;
  lastDeepPollAt = 0;

  logger.info(`[Jellyfin Poller] Starting – polling every ${intervalSec}s (read-only)`);
  currentRun = { client, apiKey, baseUrl, timer: null, stopped: false, ready: false, failures: 0 };
  tick(currentRun);
}

export function stopJellyfinPoller() {
  const run = currentRun;
  if (!run) return;
  currentRun = null;
  run.stopped = true;
  clearTimeout(run.timer);
  // A half-finished seed must not be saved: the next start would take it for the
  // full list and announce everything that is missing from it.
  if (run.ready) saveSeenItems();
  logger.info("[Jellyfin Poller] Stopped");
}

/** One step (seed or poll). Each step arms the next one, so there is only ever one timer. */
async function tick(run) {
  let error = null;
  try {
    if (!run.ready) {
      await seedPoll(run);
      if (run.stopped) return;
      run.ready = true;
      logger.info("[Jellyfin Poller] ✅ Seed poll complete – watching for new items");
    } else if (activePass) {
      logger.debug("[Jellyfin Poller] Manual scan still running – skipping this poll");
    } else {
      await runExclusive(() => poll(run));
    }
  } catch (err) {
    error = err;
  }
  if (run.stopped) return;

  const intervalSec = getIntervalSeconds();
  if (!intervalSec) {
    stopJellyfinPoller();
    return;
  }

  let delayMs = intervalSec * 1000;
  if (error) {
    // Slow down while Jellyfin is struggling: interval, 2x, 4x … up to 10 minutes.
    run.failures++;
    delayMs = Math.max(
      delayMs,
      Math.min(delayMs * 2 ** (run.failures - 1), MAX_BACKOFF_MS),
      Math.min(error.retryAfterMs || 0, MAX_RETRY_AFTER_MS)
    );
    const step = run.ready ? "Poll" : "Seed poll";
    logger.warn(`[Jellyfin Poller] ${step} failed (${error.message}) – attempt ${run.failures}, next try in ${Math.round(delayMs / 1000)}s`);
  } else if (run.failures > 0) {
    logger.info(`[Jellyfin Poller] Jellyfin is reachable again after ${run.failures} failed attempt(s)`);
    run.failures = 0;
  }
  run.timer = setTimeout(() => tick(run), delayMs);
}

// ─── Seed & Poll ──────────────────────────────────────────────────────────────

/**
 * Fetch current items and mark them as seen – no Discord notification.
 * Prevents flooding when the bot starts or restarts.
 * If a recent seen-items file exists on disk, restores from it instead of
 * re-seeding — so items added just before a restart are still detected.
 */
async function seedPoll(run) {
  const stored = loadSeenItems();
  if (stored) {
    for (const [id, ts] of stored) deduplicator.seenItems.set(id, ts);
    logger.info(`[Jellyfin Poller] Restored ${stored.size} seen items from disk (skipping reseed)`);

    // Round 9 migration: a pre-Round-9 seen-items.json has NO SEED_MARKER (all
    // timestamps are real Date.now() from when the seed ran). Detect this and
    // re-mark the bulk-seeded entries so the "Verpasste Items finden" rescan
    // button can find pre-existing items the user never got notifications for.
    //
    // Heuristic: if >90% of entries share the same minute-bucket (i.e. they
    // were all written within one minute = clearly a bulk seed), assume the
    // whole file is a seed and re-mark every entry to SEED_MARKER.
    try {
      const total = deduplicator.seenItems.size;
      if (total > 100) {  // skip for tiny histories where heuristic is noisy
        const bucketCounts = new Map();
        let alreadyHasSeedMarker = false;
        for (const ts of deduplicator.seenItems.values()) {
          if (ts === SEED_MARKER) { alreadyHasSeedMarker = true; break; }
          const bucket = Math.floor(ts / 60_000);  // minute bucket
          bucketCounts.set(bucket, (bucketCounts.get(bucket) || 0) + 1);
        }
        if (!alreadyHasSeedMarker) {
          const maxBucket = Math.max(...bucketCounts.values());
          if (maxBucket / total > 0.9) {
            logger.info(`[Jellyfin Poller] Migration: ${maxBucket}/${total} (${Math.round(maxBucket / total * 100)}%) entries in one minute-bucket — treating as bulk seed, re-marking all as SEED_MARKER`);
            for (const id of deduplicator.seenItems.keys()) {
              deduplicator.seenItems.set(id, SEED_MARKER);
            }
            saveSeenItems();
          }
        }
      }
    } catch (e) {
      logger.warn(`[Jellyfin Poller] Seed-marker migration check failed: ${e.message}`);
    }

    return;
  }

  const total = await seedAllItemIds(run.apiKey, run.baseUrl, (items) => {
    for (const item of items) deduplicator.checkAndRecord(item.Id, { seedMode: true });
  }, { shouldStop: () => run.stopped });
  if (run.stopped) return;
  logger.info(`[Jellyfin Poller] Seeded ${total} items as already seen (no notifications, marked as SEED for future rescan)`);
  saveSeenItems();
}

const PAGE_SIZE = 200;
const DEFAULT_MAX_PAGES = 5;
const HARD_MAX_PAGES = 25;
const DEEP_POLL_INTERVAL_MS = 60 * 60 * 1000;
let lastTotalCount = null;
let lastDeepPollAt = 0;

/**
 * Fetch the items a poll has to look at. Usually the newest page is enough.
 * Items imported with an older date do not show up there, so further pages are
 * read when the page contains something new, when Jellyfin's total item count
 * changed, and at least once an hour. Pages older than the Recently-Added window
 * are never needed, because their items would not be announced anyway.
 */
async function fetchCandidates(run) {
  const isKnown = (item) => deduplicator.seenItems.has(item.Id);
  const cutoff = recentlyAddedCutoff();

  let page = await fetchNewestItems(run.apiKey, run.baseUrl, { limit: PAGE_SIZE });
  const total = page.total;
  const items = [...page.items];
  const deep = !page.items.every(isKnown)
    || total !== lastTotalCount
    || Date.now() - lastDeepPollAt >= DEEP_POLL_INTERVAL_MS;

  if (deep) {
    for (let n = 1; n < HARD_MAX_PAGES && !run.stopped; n++) {
      if (page.items.length < PAGE_SIZE) break;
      if (cutoff !== null && Date.parse(page.items.at(-1).DateCreated) < cutoff) break;
      if (n >= DEFAULT_MAX_PAGES && page.items.every(isKnown)) break;
      page = await fetchNewestItems(run.apiKey, run.baseUrl, { startIndex: n * PAGE_SIZE, limit: PAGE_SIZE });
      items.push(...page.items);
    }
    lastDeepPollAt = Date.now();
  }
  lastTotalCount = total;
  return items;
}

/**
 * Regular poll: fetch recent items, find truly new ones, notify.
 */
async function poll(run) {
  if (!run.client?.isReady()) {
    logger.debug("[Jellyfin Poller] Bot not ready – skipping poll");
    return;
  }

  const startedAt = Date.now();
  const requestsBefore = getJellyfinRequestCount();
  let fetched = 0;
  const newItems = [];
  try {
    const items = await fetchCandidates(run);
    if (run.stopped) return;
    fetched = items.length;

    let outsideWindowCount = 0;
    for (const item of items) {
      if (deduplicator.checkAndRecord(item.Id)) continue;
      // Round 10: only notify items in Jellyfin's "Recently Added" window.
      // Items older than JELLYFIN_RECENT_ADDED_DAYS (default 7) are silently
      // skipped — prevents legacy library content from being notified.
      if (!isWithinRecentlyAddedWindow(item)) {
        outsideWindowCount++;
        logger.debug(`[Jellyfin Poller] Outside Recently-Added window: "${item.Name}" (DateCreated=${item.DateCreated})`);
        continue;
      }
      newItems.push(item);
    }
    if (outsideWindowCount > 0) {
      logger.debug(`[Jellyfin Poller] ${outsideWindowCount} unseen item(s) outside the Recently-Added window`);
    }

    pollerStats.lastPollFetchedCount = fetched;
    pollerStats.lastPollNewCount = newItems.length;
    pollerStats.totalPolls += 1;
    pollerStats.totalNewItemsAllTime += newItems.length;

    enqueue(newItems);
    deduplicator.cleanup();
    saveSeenItems();

    if (newItems.length > 0) {
      logger.info(`[Jellyfin Poller] Found ${newItems.length} new item(s)`);
      await refreshDashboardStats();
    }
    await processQueue(run, newItems);
    return { fetched, new: newItems.length };
  } finally {
    pollerStats.lastPollAt = new Date(startedAt).toISOString();
    pollerStats.lastPollDurationMs = Date.now() - startedAt;
    logger.debug(
      `[Jellyfin Poller] Poll finished: ${getJellyfinRequestCount() - requestsBefore} API call(s), ${fetched} items checked, ` +
      `${newItems.length} new, ${pendingMetadata.size} waiting, ${pollerStats.lastPollDurationMs}ms`
    );
  }
}

// Round 9: new items mean the library counts changed — invalidate the
// dashboard's library stats cache so the next /stats/insights call fetches
// live data instead of stale 5-min cache.
async function refreshDashboardStats() {
  try {
    const { invalidateLibraryCache } = await import("../routes/botRoutes.js");
    invalidateLibraryCache();
  } catch { /* not critical — the cache will refresh on its own TTL */ }
}

// ─── Status / manual trigger (used by /api/jellyfin/poller-* endpoints) ────────

/** Snapshot of the poller's current state for the dashboard. */
export function getPollerStatus() {
  const intervalSec = getIntervalSeconds();
  const enabled = intervalSec > 0;
  const lastPollAgoSeconds = pollerStats.lastPollAt
    ? Math.floor((Date.now() - new Date(pollerStats.lastPollAt).getTime()) / 1000)
    : null;
  return {
    enabled,
    running: !!currentRun,
    initialized: !!currentRun?.ready,
    intervalSeconds: intervalSec,
    lastPollAt: pollerStats.lastPollAt,
    lastPollAgoSeconds,
    lastPollDurationMs: pollerStats.lastPollDurationMs,
    lastPollFetchedCount: pollerStats.lastPollFetchedCount,
    lastPollNewCount: pollerStats.lastPollNewCount,
    totalPolls: pollerStats.totalPolls,
    totalNewItemsAllTime: pollerStats.totalNewItemsAllTime,
    totalItemsTracked: deduplicator?.seenItems?.size ?? 0,
    // Round 8: live progress info for the dashboard "Jetzt prüfen" full-scan
    fullScanInProgress: _fullScanInProgress,
    fullScanProgress: _fullScanProgress,
  };
}

/**
 * Manually trigger a poll cycle.
 *
 * @param {{ mode?: "fast"|"full", limit?: number }} [opts]
 * Neither mode starts a Jellyfin library scan: they only look at what Jellyfin already knows.
 *
 *   - "fast" (default): same as the periodic poll. Sync — returns { fetched, new }.
 *   - "full" (dashboard "Jetzt prüfen"): exhaustive library scan, skips items already in seenIds.
 *     Fire-and-forget. Catches recently-added items that fall outside the top-1000 (e.g. files with
 *     old mtimes). Returns { started: true } immediately; progress in getPollerStatus().fullScanProgress.
 *
 *   Round 10 NOTE: the legacy "rescan" mode (re-evaluating SEED_MARKER items) has been REMOVED.
 *   Instead, all notification paths now filter by the JELLYFIN_RECENT_ADDED_DAYS window — so old
 *   library content can never be accidentally notified, regardless of seenIds state. The
 *   `mode === "rescan"` input is silently mapped to "full" for backward compatibility with old
 *   UI builds; users who genuinely want to rescan pre-existing items can set
 *   JELLYFIN_RECENT_ADDED_DAYS=0 (env) and click "Jetzt prüfen" — that's the power-user path.
 */
export async function triggerManualPoll(opts = {}) {
  let { mode = "fast", limit = 50 } = opts;
  const run = currentRun;
  if (!run) {
    throw new Error("Poller not initialized — start the bot and ensure Jellyfin is configured.");
  }
  if (!run.ready) {
    throw new Error("Seed poll has not completed yet — please wait a moment and try again.");
  }

  // Round 10: legacy "rescan" → silently map to "full" so old UI builds don't break.
  if (mode === "rescan") {
    logger.info(`[Jellyfin Poller] Rescan mode is deprecated — using full scan with Recently-Added filter (set JELLYFIN_RECENT_ADDED_DAYS=0 to scan older items)`);
    mode = "full";
  }

  if (mode === "full") {
    if (_fullScanInProgress) {
      return { started: false, reason: "full scan already in progress", progress: _fullScanProgress };
    }
    _fullScanInProgress = true;
    _fullScanProgress = { mode, scanned: 0, newFound: 0, startedAt: Date.now(), hitCap: false, finishedAt: null };

    // Build the "skip set" — all entries already known (SEED_MARKER + truly notified).
    // Round 10: we no longer differentiate; all seen-IDs are skipped equally. The
    // Recently-Added window filter (applied later) is what guarantees we don't spam.
    const skipIds = new Set();
    let seedCount = 0;
    let trulySeenCount = 0;
    for (const [id, ts] of deduplicator.seenItems) {
      if (ts === SEED_MARKER) seedCount++; else trulySeenCount++;
      skipIds.add(id);
    }

    logger.info(`[Jellyfin Poller] Manual trigger: full library scan starting — skipping ${skipIds.size} known items (${trulySeenCount} truly-notified, ${seedCount} seed-marked). Recently-Added window: ${process.env.JELLYFIN_RECENT_ADDED_DAYS ?? "7"} days.`);

    // Fire-and-forget — HTTP response returns immediately so the dashboard can poll progress.
    runExclusive(async () => {
      try {
        // Round 10: pass minDateCreated so scanAllItemsForUnseen can early-stop once
        // it hits items older than the Recently-Added window (items sorted DESC by DateCreated).
        const { newItems, totalScanned, hitCap, hitDateCutoff } = await scanAllItemsForUnseen(
          run.apiKey, run.baseUrl, skipIds, limit,
          (scanned, newCount) => {
            _fullScanProgress.scanned = scanned;
            _fullScanProgress.newFound = newCount;
          },
          { minDateCreated: recentlyAddedCutoff(), shouldStop: () => run.stopped }
        );
        if (run.stopped) return;
        // A poll may have finished between the click and this scan.
        const rawNew = newItems.filter((item) => !deduplicator.seenItems.has(item.Id));

        // Round 10: split into kept (within window) and dropped (too old).
        // - Kept items: notified + marked seen.
        // - Dropped items: ALSO marked seen so they don't keep showing up on subsequent
        //   "Jetzt prüfen" clicks (wasteful re-scans). They're silently absorbed —
        //   user can re-trigger notifications later by setting JELLYFIN_RECENT_ADDED_DAYS=0
        //   and deleting seen-items.json (power-user path).
        const filtered = [];
        const dropped = [];
        for (const item of rawNew) {
          if (isWithinRecentlyAddedWindow(item)) filtered.push(item);
          else dropped.push(item);
        }
        const windowDays = process.env.JELLYFIN_RECENT_ADDED_DAYS ?? "7";

        _fullScanProgress.scanned = totalScanned;
        _fullScanProgress.newFound = filtered.length;
        _fullScanProgress.hitCap = hitCap;
        logger.info(
          `[Jellyfin Poller] Full scan complete: ${totalScanned} scanned, ${rawNew.length} unseen, ${filtered.length} within Recently-Added window (${dropped.length} dropped as too old, ${windowDays} days)${hitCap ? ` — CAPPED at ${limit}` : ""}${hitDateCutoff ? " — early-stopped at DateCreated cutoff" : ""}`
        );

        enqueue(filtered);
        for (const item of filtered) deduplicator.markNotified(item.Id);
        for (const item of dropped) deduplicator.markNotified(item.Id);
        saveSeenItems();
        if (filtered.length > 0) {
          await refreshDashboardStats();
          await processQueue(run, filtered);
        }
      } catch (e) {
        logger.error(`[Jellyfin Poller] Full scan failed: ${e?.message || e}`);
      } finally {
        _fullScanProgress.finishedAt = Date.now();
        _fullScanInProgress = false;
      }
    });

    return { started: true, mode, limit };
  }

  // Default "fast" mode: same path as periodic poll, blocking.
  if (activePass) return { fetched: 0, new: 0 };
  const result = await runExclusive(() => poll(run));
  return result || { fetched: 0, new: 0 };
}

// ─── Queue ────────────────────────────────────────────────────────────────────

// Maximum time the poller waits for Jellyfin/TMDB to populate full metadata
// (image + description) before falling back to a basic notification.
const METADATA_MAX_WAIT_MS = 30 * 60 * 1000;

// Seasons that only contain missing episodes are never announced. They stay
// queued for a week in case the first episode arrives. That is noticed when the
// episode itself is found, so checking them on every poll would be wasted.
const EMPTY_SEASON_MAX_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
const EMPTY_SEASON_RECHECK_MS = 30 * 60 * 1000;
const emptySeasons = new Map(); // itemId → { seriesId, nextCheckAt }

// Lookups shared by all items of one queue pass (e.g. the episodes of a season).
let passCache = null;

function cachedInPass(key, load) {
  if (!passCache) return load();
  if (!passCache.has(key)) passCache.set(key, load());
  return passCache.get(key);
}

// Test-only accessor for the in-memory pending queue.
export function _pendingMetadataForTests() {
  return pendingMetadata;
}

/** Persist new items before they are marked as seen, so none gets lost in between. */
function enqueue(items) {
  if (items.length === 0) return;
  for (const item of items) {
    pendingMetadata.set(item.Id, Date.now());
    for (const [id, season] of emptySeasons) {
      if (item.Type === "Episode" && season.seriesId === item.SeriesId) season.nextCheckAt = 0;
    }
  }
  savePendingMetadata();
}

/**
 * Work through the queue: first the items just found, then those still waiting.
 * If Jellyfin becomes unavailable the pass ends and everything left stays queued.
 */
async function processQueue(run, newItems = []) {
  if (pendingMetadata.size === 0) return;
  passCache = new Map();
  try {
    await processItems(run, newItems);

    const handled = new Set(newItems.map((item) => item.Id));
    const ids = [...pendingMetadata.keys()].filter(
      (id) => !handled.has(id) && !(emptySeasons.get(id)?.nextCheckAt > Date.now())
    );
    if (run.stopped || ids.length === 0) return;

    const items = await fetchItemsByIds(ids, run.apiKey, run.baseUrl);
    const found = new Set(items.map((item) => item.Id));
    for (const id of ids) {
      // No longer in Jellyfin (deleted/moved). Drop it once it has aged out.
      if (!found.has(id) && Date.now() - pendingMetadata.get(id) >= METADATA_MAX_WAIT_MS) forget(id);
    }
    await processItems(run, items);
  } finally {
    passCache = null;
    savePendingMetadata();
  }
}

function forget(id) {
  pendingMetadata.delete(id);
  emptySeasons.delete(id);
}

async function processItems(run, items) {
  for (const item of items) {
    if (run.stopped) return;
    try {
      const done = await notifyItem(run.client, item, run.apiKey, run.baseUrl, pendingMetadata.get(item.Id));
      if (!done) continue;
    } catch (err) {
      if (run.stopped) return; // stays queued for the next start
      if (err instanceof JellyfinUnavailableError) {
        // Move it to the end, so one problematic item cannot block the others.
        const firstSeen = pendingMetadata.get(item.Id);
        pendingMetadata.delete(item.Id);
        pendingMetadata.set(item.Id, firstSeen);
        throw err;
      }
      logger.error(`[Jellyfin Poller] Error notifying "${item.Name}": ${err.message}`);
    }
    forget(item.Id);
    savePendingMetadata();
  }
}

/** Run one queue pass outside of a poll. */
export async function processPendingMetadata(client, apiKey, baseUrl) {
  await processQueue({ client, apiKey, baseUrl, stopped: false });
}

// ─── Item Notification ────────────────────────────────────────────────────────

// Seerr tracks movies and whole series. Seasons and episodes have TMDB ids of
// their own, which mean nothing to Seerr or belong to an unrelated series.
// Using the id of the parent series instead would be wrong as well: Seerr knows
// almost every series, so nearly all seasons and episodes would be skipped.
function isTrackedBySeerr(itemType) {
  return itemType === "Movie" || itemType === "Series";
}

const SEERR_DECLINED = 3;
const SEERR_PARTIALLY_AVAILABLE = 4;
const SEERR_AVAILABLE = 5;

/**
 * Why the poller leaves a movie or series to Seerr, or null to announce it.
 * Seerr also lists titles nobody requested, e.g. after its own library scan or
 * from Radarr/Sonarr. It sends no webhook for those.
 */
function getSeerrSkipReason(seerr) {
  if (typeof seerr?.status !== "number" || seerr.status < 2) return null;
  const media = seerr.data?.mediaInfo;
  if (!Array.isArray(media?.requests)) {
    return `tracked in Seerr (mediaInfo status ${seerr.status}); the Seerr webhook will deliver the notification`;
  }
  if (media.requests.some((request) => request.status !== SEERR_DECLINED)) {
    return "requested in Seerr; the Seerr webhook will deliver the notification";
  }
  // A replaced file (e.g. a better quality) is a new item for Jellyfin, but
  // Seerr still knows when the title was first added.
  const inLibrary = seerr.status === SEERR_AVAILABLE || seerr.status === SEERR_PARTIALLY_AVAILABLE;
  const cutoff = recentlyAddedCutoff();
  if (inLibrary && cutoff !== null && Date.parse(media.mediaAddedAt) < cutoff) {
    return `not new, in the library since ${media.mediaAddedAt} according to Seerr`;
  }
  return null;
}

// Distinguishes seasons and episodes that carry the TMDB id of their series.
function getDedupNumber(item) {
  if (item.Type === "Season") return item.IndexNumber ?? undefined;
  if (item.Type !== "Episode" || item.ParentIndexNumber == null) return undefined;
  return item.IndexNumber == null ? item.ParentIndexNumber : `${item.ParentIndexNumber}e${item.IndexNumber}`;
}

/**
 * Announce an item, or decide that it is not announced.
 * @returns {Promise<boolean>} false when the item has to wait and be tried again
 */
export async function notifyItem(client, item, apiKey, baseUrl, firstSeen = Date.now()) {
  const itemType = item.Type;
  const typeSettings = TYPE_SETTINGS[itemType];
  if (!typeSettings) return true;

  // Per-type toggle
  if (process.env[typeSettings.envKey] !== "true") {
    logger.debug(`[Jellyfin Poller] Skipping "${item.Name}" – ${typeSettings.envKey} is not "true" (value: "${process.env[typeSettings.envKey]}")`);
    return true;
  }

  const tmdbId  = item.ProviderIds?.Tmdb  || item.ProviderIds?.tmdb  || null;
  const tmdbType = itemType === "Movie" ? "movie" : "tv";

  const seasonNumber = getDedupNumber(item);

  // Round 12: PRIMARY dedup — if this TMDB ID was requested via Questorr/Seerr,
  // skip the poller notification. The Seerr MEDIA_AVAILABLE webhook will send
  // the proper "Now Available!" notification with the Seerr button + DM the
  // requester. This prevents the double-post that became visible after Round 11
  // (faster poll + library-refresh trigger made the poller outpace the webhook).
  if (tmdbId && isTrackedBySeerr(itemType)) {
    const requestKey = `${tmdbId}-${tmdbType}`;
    if (pendingRequests.has(requestKey)) {
      logger.info(`[Jellyfin Poller] Skipping "${item.Name}" — pendingRequest exists (requested via Questorr/Seerr; the Seerr MEDIA_AVAILABLE webhook will deliver the "Now Available!" notification)`);
      return true;
    }
  }

  // SECONDARY dedup via the central dispatcher: skip if Seerr already posted
  // MEDIA_AVAILABLE for this TMDB ID (catches the race where pendingRequests was
  // cleared but the webhook just ran moments ago). The skip is recorded in the
  // audit trail.
  if (tmdbId) {
    const { post } = shouldPost({ eventType: "MEDIA_AVAILABLE", tmdbId, mediaType: tmdbType, source: "jellyfin-poller", title: item.Name, seasonNumber });
    if (!post) {
      logger.debug(`[Jellyfin Poller] Skipping "${item.Name}" – already notified via Seerr webhook`);
      return true;
    }
  }

  if (itemType === "Season") {
    if (!(await seasonHasEpisodes(item, apiKey, baseUrl))) {
      emptySeasons.set(item.Id, { seriesId: item.SeriesId, nextCheckAt: Date.now() + EMPTY_SEASON_RECHECK_MS });
      return Date.now() - firstSeen >= EMPTY_SEASON_MAX_WAIT_MS;
    }
    if (emptySeasons.delete(item.Id)) {
      // Its first episode just arrived: only now does the wait for metadata start.
      firstSeen = Date.now();
      pendingMetadata.set(item.Id, firstSeen);
    }
  }

  // Hold the notification until the item has full metadata — a TMDB id that
  // yields both an image and a description — so we never post a bare card.
  // Jellyfin can take a while to scan/match a freshly imported file, so we
  // re-check every poll for up to ~30 minutes. If metadata never arrives within
  // the window we post a basic notification anyway, so nothing is silently lost.
  if (!(await isMetadataReady(item, apiKey, baseUrl))) {
    if (Date.now() - firstSeen < METADATA_MAX_WAIT_MS) {
      logger.debug(`[Jellyfin Poller] "${item.Name}" is waiting for full metadata (image + description)`);
      return false;
    }
    logger.info(`[Jellyfin Poller] "${item.Name}" still lacks full metadata after ~${Math.round(METADATA_MAX_WAIT_MS / 60000)} min – posting a basic notification`);
  }

  const libraryChannels = getLibraryChannels();
  const libraryMap = new Map();
  let libraryIdMap = new Map();
  if (Object.keys(libraryChannels).length > 0) {
    const loaded = await fetchLibraryMap();
    libraryIdMap = loaded.libraryIdMap;
    for (const lib of loaded.libraries) {
      libraryMap.set(lib.CollectionId, lib);
      if (lib.ItemId !== lib.CollectionId) libraryMap.set(lib.ItemId, lib);
    }
  }
  await doNotify(client, item, apiKey, baseUrl, libraryMap, libraryIdMap, libraryChannels);
  return true;
}

async function isMetadataReady(item, apiKey, baseUrl) {
  const delaySec = parseInt(process.env.JELLYFIN_POLLER_METADATA_DELAY_SECONDS ?? "60", 10);
  if (!process.env.TMDB_API_KEY || isNaN(delaySec) || delaySec <= 0) return true;
  if (item.Type === "Movie" || item.Type === "Series") return hasFullMetadata(item);

  // Until Jellyfin has identified an episode, its name is just the file name.
  const identified = item.Type === "Season" || item.Overview || Object.keys(item.ProviderIds || {}).length > 0;
  if (!identified) return false;

  const series = await fetchParentSeries(item, item.Type, apiKey, baseUrl);
  const details = series?.details;
  if (!details) return false;
  const hasImage = series.season?.poster_path || details.poster_path || findBestBackdrop(details);
  const hasOverview = item.Overview || series.season?.overview || details.overview;
  return !!(hasImage && hasOverview);
}

// True when the item resolves to a TMDB entry that has BOTH an image
// (poster/backdrop) and a description — i.e. the embed will look complete.
// A description may come from Jellyfin's own Overview, but the poller embed only
// uses TMDB images, so a TMDB id is required for the image either way.
export async function hasFullMetadata(item) {
  const tmdbId = item.ProviderIds?.Tmdb || item.ProviderIds?.tmdb || null;
  if (!tmdbId || !process.env.TMDB_API_KEY) return false;
  const tmdbType = item.Type === "Movie" ? "movie" : "tv";
  try {
    const endpoint = tmdbType === "movie"
      ? `https://api.themoviedb.org/3/movie/${tmdbId}`
      : `https://api.themoviedb.org/3/tv/${tmdbId}`;
    const res = await axios.get(endpoint, {
      params: { api_key: process.env.TMDB_API_KEY, language: getTmdbLanguage(), append_to_response: "images" },
      timeout: 8000,
    });
    const d = res.data || {};
    const hasImage = !!(d.poster_path || d.backdrop_path || findBestBackdrop(d));
    const hasOverview = !!((d.overview && d.overview.trim()) || (item.Overview && String(item.Overview).trim()));
    return hasImage && hasOverview;
  } catch {
    return false;
  }
}

export async function doNotify(client, item, apiKey, baseUrl, libraryMap, libraryIdMap, libraryChannels) {
  const itemType = item.Type;
  const typeSettings = TYPE_SETTINGS[itemType];
  if (!typeSettings) return;

  const tmdbId  = item.ProviderIds?.Tmdb  || item.ProviderIds?.tmdb  || null;
  const imdbId  = item.ProviderIds?.Imdb  || item.ProviderIds?.imdb  || null;
  const tmdbType = itemType === "Movie" ? "movie" : "tv";

  const seasonNumber = getDedupNumber(item);

  // TERTIARY dedup (#3): if the title was requested in Seerr (by anyone, including
  // directly in the Seerr UI), the poller must NOT post. The Seerr MEDIA_AVAILABLE
  // webhook will deliver the proper "Now Available!" notification (correct title,
  // overview, Seerr button + DM). This catches the common race where the poller
  // spots the file before Seerr flags availability — the source of the "📺 New in
  // Jellyfin" + "🎉 Now Available!" double-post. Fail-open: any lookup error falls
  // through to post.
  if (tmdbId && isTrackedBySeerr(itemType) && process.env.SEERR_URL && process.env.SEERR_API_KEY) {
    try {
      const seerr = await checkMediaStatus(tmdbId, tmdbType, [], process.env.SEERR_URL, process.env.SEERR_API_KEY);
      const reason = getSeerrSkipReason(seerr);
      if (reason) {
        logger.info(`[Jellyfin Poller] Skipping "${item.Name}" — ${reason}`);
        return;
      }
    } catch (err) {
      logger.debug(`[Jellyfin Poller] Seerr status check failed for "${item.Name}" (TMDB ${tmdbId}): ${err.message} — proceeding with poller notification`);
    }
  }

  logger.info(`[Jellyfin Poller] New ${itemType}: "${item.Name}" (TMDB: ${tmdbId || "—"})`);

  // Resolve Discord channel via library mapping
  let channelId = null;

  if (Object.keys(libraryChannels).length > 0) {
    try {
      // All seasons and episodes of a series are in the same library.
      const rawLibraryId = await cachedInPass(`library:${item.SeriesId || item.Id}`, () =>
        findLibraryByAncestors(item.Id, apiKey, baseUrl, libraryMap, itemType)
      );
      if (rawLibraryId) {
        const configLibraryId = resolveConfigLibraryId(rawLibraryId, libraryIdMap);
        channelId = resolveTargetChannel(configLibraryId, libraryChannels);
        if (channelId) {
          logger.info(`[Jellyfin Poller] Library ${configLibraryId} → channel ${channelId}`);
        }
      }
    } catch (err) {
      if (err instanceof JellyfinUnavailableError) throw err;
      logger.debug(`[Jellyfin Poller] Library lookup failed for "${item.Name}": ${err.message}`);
    }
  }

  // Fallback channel
  if (!channelId) channelId = process.env.JELLYFIN_CHANNEL_ID || null;

  const overrideChannelId = typeSettings.channelEnvKey && process.env[typeSettings.channelEnvKey];
  if (overrideChannelId) {
    channelId = overrideChannelId;
    logger.info(`[Jellyfin Poller] ${itemType} override → channel ${channelId}`);
  }

  if (!channelId) {
    logger.debug(`[Jellyfin Poller] No channel for "${item.Name}" – skipping`);
    return;
  }

  const series  = await fetchParentSeries(item, itemType, apiKey, baseUrl);
  const embed   = await buildEmbed(item, itemType, tmdbId, imdbId, tmdbType, typeSettings, baseUrl, series);
  const buttons = await buildButtons(item, itemType, imdbId, baseUrl, series);

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    if (client.isReady && !client.isReady()) throw new Error("Discord client is not connected");
    logger.warn(`[Jellyfin Poller] Cannot fetch channel ${channelId}`);
    return;
  }

  const msgOptions = { embeds: [embed] };
  if (buttons) msgOptions.components = [buttons];
  const delivery = await deliverOnce(
    tmdbId ? { type: tmdbType, id: tmdbId, number: seasonNumber } : null,
    (options) => channel.send({ ...msgOptions, ...options })
  );
  if (!delivery.sent) {
    logger.info(`[Jellyfin Poller] Skipping "${item.Name}" — the Seerr webhook has just announced it`);
    return;
  }

  logger.info(`[Jellyfin Poller] ✅ Sent notification for "${item.Name}" → channel ${channelId}`);

  // Mark via the central dispatcher so the Seerr MEDIA_AVAILABLE webhook skips
  // the duplicate post, and record the post in the audit trail. Bidirectional:
  // both sources check AND mark, regardless of which fires first.
  markPosted({ eventType: "MEDIA_AVAILABLE", tmdbId, mediaType: tmdbType, source: "jellyfin-poller", title: item.Name, channelId, seasonNumber });
}

// ─── Parent series (seasons/episodes) ─────────────────────────────────────────

// A season's or episode's own TMDB id (if any) does not identify the show, so
// artwork and the Seerr link need the id of the parent series. Display only:
// dedup keeps using the item's own id.
async function fetchParentSeries(item, itemType, apiKey, baseUrl) {
  if ((itemType !== "Season" && itemType !== "Episode") || !item.SeriesId) return null;

  const [seriesItem] = await cachedInPass(`series:${item.SeriesId}`, () =>
    fetchItemsByIds([item.SeriesId], apiKey, baseUrl).catch((err) => {
      if (err instanceof JellyfinUnavailableError) throw err; // retried later
      logger.debug(`[Jellyfin Poller] Series lookup failed for "${item.Name}": ${err.message}`);
      return [];
    })
  );
  const tmdbId = seriesItem?.ProviderIds?.Tmdb || seriesItem?.ProviderIds?.tmdb || null;
  if (!tmdbId) return null;

  const details = process.env.TMDB_API_KEY
    ? await tmdbGetDetails(tmdbId, "tv", process.env.TMDB_API_KEY).catch(() => null)
    : null;
  const seasonNumber = itemType === "Season" ? item.IndexNumber : item.ParentIndexNumber;
  const season = details?.seasons?.find((s) => s.season_number === seasonNumber) || null;
  return { tmdbId, details, season };
}

// ─── Embed Builder ────────────────────────────────────────────────────────────

async function buildEmbed(item, itemType, tmdbId, imdbId, tmdbType, typeSettings, baseUrl, series) {
  const year = item.ProductionYear || null;

  let title = item.Name || "Unbekannter Titel";
  // Round 10: Some Jellyfin items have the year baked into the Name itself
  // (e.g. "Avengers - Endgame (2019)" because the filename had it). If we
  // append ProductionYear blindly we get duplicates like "(2019) (2018)".
  // Skip appending when the title already contains a 4-digit year in parens.
  const yearAlreadyInName = /\(\d{4}\)/.test(title);
  if (year && !yearAlreadyInName) title += ` (${year})`;

  // For Episodes/Seasons: prefix with series name
  if (itemType === "Season" && item.SeriesName) {
    const s = item.IndexNumber != null ? `S${String(item.IndexNumber).padStart(2, "0")}` : "";
    title = `${item.SeriesName}${s ? " – " + s : ""}`;
  } else if (itemType === "Episode" && item.SeriesName) {
    const s = item.ParentIndexNumber != null ? `S${String(item.ParentIndexNumber).padStart(2, "0")}` : "";
    const e = item.IndexNumber != null ? `E${String(item.IndexNumber).padStart(2, "0")}` : "";
    title = `${item.SeriesName} – ${s}${e}: ${item.Name}`;
  }

  const embed = new EmbedBuilder()
    .setColor(typeSettings.color)
    .setAuthor({ name: `${typeSettings.emoji} ${tNotif("jellyfin_new_item", "NOTIF_TITLE_JELLYFIN_NEW")}` })
    .setTitle(title)
    .setTimestamp();

  const footerText = process.env.EMBED_FOOTER_TEXT;
  if (footerText) embed.setFooter({ text: footerText });

  // Enrich via TMDB. tmdbResolveJellyfinItem() guards against a Jellyfin
  // item's ProviderIds.Tmdb actually being a TMDB *collection* id (a separate
  // id namespace from movie/tv) rather than blindly trusting it and showing
  // a wrong poster/overview for the notification.
  let tmdbData = series?.details || null;
  if (tmdbId && process.env.TMDB_API_KEY && (itemType === "Movie" || itemType === "Series")) {
    try {
      const resolved = await tmdbResolveJellyfinItem(tmdbId, tmdbType, process.env.TMDB_API_KEY, year, item.Name);
      tmdbData = resolved?.data || null;
    } catch (_) { /* non-fatal */ }
  }

  const posterPath = series?.season?.poster_path || tmdbData?.poster_path;
  if (posterPath) {
    setEmbedThumbnail(embed, `https://image.tmdb.org/t/p/w500${posterPath}`);
  }

  if (tmdbData) {
    const backdrop = findBestBackdrop(tmdbData);
    if (backdrop) setEmbedImage(embed, `https://image.tmdb.org/t/p/w1280${backdrop}`);
  }

  let overview = series
    ? item.Overview || (itemType === "Season" && series.season?.overview) || tmdbData?.overview || null
    : tmdbData?.overview || item.Overview || null;
  if (!overview) {
    // Round 10: ensure the embed always has SOMETHING to show — even when
    // Jellyfin's metadata-scan failed to populate Overview/Genres/etc. (poor
    // filename, missing IMDb/TMDB id). Build a minimal description from
    // whatever fields we *do* have.
    const parts = [];
    if (Array.isArray(item.Genres) && item.Genres.length > 0) {
      parts.push(item.Genres.slice(0, 3).join(", "));
    }
    if (item.DateCreated) {
      try {
        parts.push(`${t("label_added")}: ${new Date(item.DateCreated).toLocaleDateString(getDateLocale())}`);
      } catch { /* invalid date — skip */ }
    }
    if (parts.length > 0) overview = parts.join(" · ");
  }
  if (overview) {
    if (overview.length > 350) overview = overview.substring(0, 347) + "...";
    embed.setDescription(overview);
  }

  const fields = [];
  const genres = tmdbData?.genres?.map((g) => g.name).join(", ")
              || (Array.isArray(item.Genres) ? item.Genres.join(", ") : null);
  if (genres) fields.push({ name: t("label_genre"), value: genres, inline: true });

  const rating = series
    ? item.CommunityRating || tmdbData?.vote_average
    : tmdbData?.vote_average ?? item.CommunityRating;
  if (rating) fields.push({ name: t("label_rating"), value: `⭐ ${Number(rating).toFixed(1)}/10`, inline: true });

  if (fields.length > 0) embed.addFields(...fields);

  return embed;
}

// ─── Button Builder ───────────────────────────────────────────────────────────

async function buildButtons(item, itemType, imdbId, baseUrl, series) {
  const components = [];
  const serverId = process.env.JELLYFIN_SERVER_ID || "";
  const jfBase = (baseUrl || "").replace(/\/$/, "");

  // Read button visibility from the central per-event matrix (NOTIF_BUTTONS_MEDIA_AVAILABLE).
  // Legacy JELLYFIN_POLLER_SHOW_BUTTON_* keys are kept as overrides for backward compat:
  // if they are explicitly set, they take priority over the matrix value.
  let showSeerr, showWatch, showImdb, showLetterboxd;
  try {
    const { getEventButtons } = await import("../../seerrWebhook.js");
    const btns = getEventButtons("MEDIA_AVAILABLE", "CHANNEL");
    showSeerr      = btns.showSeerr;
    showWatch      = process.env.JELLYFIN_POLLER_SHOW_BUTTON_WATCH      !== undefined
                       ? process.env.JELLYFIN_POLLER_SHOW_BUTTON_WATCH !== "false"
                       : btns.showWatch;
    showImdb       = process.env.JELLYFIN_POLLER_SHOW_BUTTON_IMDB       !== undefined
                       ? process.env.JELLYFIN_POLLER_SHOW_BUTTON_IMDB !== "false"
                       : btns.showImdb;
    showLetterboxd = process.env.JELLYFIN_POLLER_SHOW_BUTTON_LETTERBOXD !== undefined
                       ? process.env.JELLYFIN_POLLER_SHOW_BUTTON_LETTERBOXD !== "false"
                       : btns.showLetterboxd;
  } catch {
    // Fallback to global toggles if import fails
    showSeerr      = process.env.EMBED_SHOW_BUTTON_SEERR       !== "false";
    showWatch      = process.env.EMBED_SHOW_BUTTON_WATCH       !== "false";
    showImdb       = process.env.EMBED_SHOW_BUTTON_IMDB        !== "false";
    showLetterboxd = process.env.EMBED_SHOW_BUTTON_LETTERBOXD  !== "false";
  }

  if (showSeerr && series) {
    const seerrUrl = buildSeerrUrl("tv", series.tmdbId);
    if (isValidUrl(seerrUrl)) {
      components.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t("btn_view_seerr")).setURL(seerrUrl)
      );
    }
  }

  if (showWatch && jfBase && item.Id) {
    const watchUrl = `${jfBase}/web/index.html#!/details?id=${item.Id}&serverId=${serverId}`;
    if (isValidUrl(watchUrl)) {
      components.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(t("btn_watch_now_short")).setURL(watchUrl)
      );
    }
  }

  if (showImdb && imdbId) {
    const imdbUrl = `https://www.imdb.com/title/${imdbId}/`;
    if (isValidUrl(imdbUrl)) {
      components.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("IMDb").setURL(imdbUrl)
      );
    }
  }

  if (showLetterboxd && imdbId && itemType === "Movie") {
    const lboxdUrl = `https://letterboxd.com/imdb/${imdbId}`;
    if (isValidUrl(lboxdUrl)) {
      components.push(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Letterboxd").setURL(lboxdUrl)
      );
    }
  }

  if (components.length === 0) return null;
  return new ActionRowBuilder().addComponents(components);
}
