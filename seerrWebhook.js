/**
 * Questorr – Seerr Webhook Handler
 *
 * Receives webhook events from Jellyseerr and sends rich Discord embeds.
 * Supported events:
 *   MEDIA_PENDING, MEDIA_APPROVED, MEDIA_AUTO_APPROVED,
 *   MEDIA_AVAILABLE, MEDIA_DECLINED, MEDIA_FAILED,
 *   ISSUE_CREATED, ISSUE_COMMENT, ISSUE_RESOLVED, ISSUE_REOPENED,
 *   TEST_NOTIFICATION
 *
 * Channel routing priority:
 *   1. Root-folder → channel mapping  (SEERR_ROOT_FOLDER_CHANNELS)
 *   2. Jellyfin library → channel mapping (JELLYFIN_NOTIFICATION_LIBRARIES)
 *      matched via TMDB ID lookup against Jellyfin library
 *   3. Media-type → channel mapping (CHANNEL_MOVIES / CHANNEL_SERIES)
 *   4. SEERR_CHANNEL_ID
 *   5. JELLYFIN_CHANNEL_ID
 */

import { readFileSync, writeFileSync, existsSync, renameSync } from "fs";
import path from "path";
import { t, tNotif } from "./src/utils/botStrings.js";
import { markPosted, markApprovalDmSent } from "./src/utils/notificationDispatcher.js";
import { recordNotification } from "./src/utils/notificationAudit.js";
import { deliverOnce, exclusive, isDelivered } from "./src/utils/deliverOnce.js";
import { getRequestIdentity } from "./src/utils/requestIdentity.js";
// Round 12: clean up pendingRequests entries after MEDIA_AVAILABLE so the map
// (which doubles as the poller's "via Questorr" dedup source) doesn't grow
// unbounded over time.
import { botState, pendingRequests, savePendingRequests } from "./src/bot/botState.js";
import {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import axios from "axios";
import logger from "./src/utils/logger.js";
import { isValidUrl, buildSeerrUrl, buildJellyfinUrl } from "./src/utils/url.js";
import { setEmbedImage, setEmbedThumbnail } from "./src/utils/embedImages.js";
import { findBestBackdrop, getTmdbLanguage } from "./src/api/tmdb.js";
import { findJellyfinItemIds } from "./src/jellyfin/mediaIndex.js";
import { CONFIG_PATH } from "./src/utils/configFile.js";
import { getIssueReporter, removeIssueReporter } from "./src/utils/issueReporters.js";
import { buildIssueAdminButtons } from "./src/bot/handlers/issueActions.js";
import { getPendingByMedia } from "./src/utils/requestStore.js";

// ─── Admin Pending Messages persistence ──────────────────────────────────────
// Maps requestId → { channelId, messageId } so the status poller can edit the
// admin embed when Seerr approves/declines from its own UI.

const ADMIN_PENDING_MSGS_PATH = path.join(
  path.dirname(CONFIG_PATH),
  "admin-pending-messages.json"
);

// In-memory map; loaded once on first use
let _adminPendingMsgs = null;

function loadAdminPendingMsgs() {
  if (_adminPendingMsgs) return _adminPendingMsgs;
  try {
    if (existsSync(ADMIN_PENDING_MSGS_PATH)) {
      _adminPendingMsgs = JSON.parse(readFileSync(ADMIN_PENDING_MSGS_PATH, "utf-8"));
    } else {
      _adminPendingMsgs = {};
    }
  } catch {
    _adminPendingMsgs = {};
  }
  return _adminPendingMsgs;
}

function saveAdminPendingMsgs() {
  try {
    const tmp = ADMIN_PENDING_MSGS_PATH + ".tmp";
    writeFileSync(tmp, JSON.stringify(_adminPendingMsgs, null, 2), "utf-8");
    renameSync(tmp, ADMIN_PENDING_MSGS_PATH);
  } catch (err) {
    logger.warn(`[SEERR WEBHOOK] Could not save admin-pending-messages: ${err.message}`);
  }
}

export function recordAdminPendingMsg(requestId, channelId, messageId) {
  const map = loadAdminPendingMsgs();
  map[String(requestId)] = { channelId, messageId };
  saveAdminPendingMsgs();
}

export function getAdminPendingMsg(requestId) {
  return loadAdminPendingMsgs()[String(requestId)] || null;
}

export function removeAdminPendingMsg(requestId) {
  const map = loadAdminPendingMsgs();
  if (map[String(requestId)]) {
    delete map[String(requestId)];
    saveAdminPendingMsgs();
  }
}

// ─── Constants ───────────────────────────────────────────────────────────────

// `label` is a getter so it is resolved LIVE on every access — reflecting the
// current BOT_LANGUAGE and any NOTIF_TITLE_* override without a restart. (It used
// to be a plain string evaluated once at module import, which froze the channel
// title to the language/value present at startup — the DM path already resolved
// it live, hence DM and channel could disagree.)
const EVENT_CONFIG = {
  MEDIA_PENDING: {
    emoji: "⏳",
    get label() { return tNotif("event_pending", "NOTIF_TITLE_MEDIA_PENDING"); },
    color: "#f9e2af",
    adminOnly: true,
  },
  MEDIA_APPROVED: {
    emoji: "✅",
    get label() { return tNotif("event_approved", "NOTIF_TITLE_MEDIA_APPROVED"); },
    color: "#2eb87e",
    adminOnly: false,
  },
  MEDIA_AUTO_APPROVED: {
    emoji: "⚡",
    get label() { return tNotif("event_auto_approved", "NOTIF_TITLE_MEDIA_AUTO_APPROVED"); },
    color: "#2eb87e",
    adminOnly: false,
  },
  MEDIA_AVAILABLE: {
    emoji: "🎉",
    get label() { return tNotif("event_available", "NOTIF_TITLE_MEDIA_AVAILABLE"); },
    color: "#1ec8a0",
    adminOnly: false,
  },
  MEDIA_DECLINED: {
    emoji: "❌",
    get label() { return tNotif("event_declined", "NOTIF_TITLE_MEDIA_DECLINED"); },
    color: "#f38ba8",
    adminOnly: false,
  },
  MEDIA_FAILED: {
    emoji: "💥",
    get label() { return tNotif("event_failed", "NOTIF_TITLE_MEDIA_FAILED"); },
    color: "#f38ba8",
    adminOnly: true,
  },
  ISSUE_CREATED: {
    emoji: "🐛",
    get label() { return tNotif("event_issue_created", "NOTIF_TITLE_ISSUE_CREATED"); },
    color: "#ef9f76",
    adminOnly: false,
  },
  ISSUE_COMMENT: {
    emoji: "💬",
    get label() { return tNotif("event_issue_comment", "NOTIF_TITLE_ISSUE_COMMENT"); },
    color: "#89b4fa",
    adminOnly: false,
  },
  ISSUE_RESOLVED: {
    emoji: "✔️",
    get label() { return tNotif("event_issue_resolved", "NOTIF_TITLE_ISSUE_RESOLVED"); },
    color: "#2eb87e",
    adminOnly: false,
  },
  ISSUE_REOPENED: {
    emoji: "🔄",
    get label() { return tNotif("event_issue_reopened", "NOTIF_TITLE_ISSUE_REOPENED"); },
    color: "#ef9f76",
    adminOnly: false,
  },
  TEST_NOTIFICATION: {
    emoji: "🔔",
    get label() { return tNotif("event_test", "NOTIF_TITLE_TEST"); },
    color: "#89b4fa",
    adminOnly: false,
  },
};

// Live-resolved channel title for an event (emoji + label). Exported for tests.
export function getEventLabel(eventType) {
  const c = EVENT_CONFIG[eventType];
  return c ? c.label : null;
}

// TMDB cache
const tmdbCache = new Map();
const TMDB_CACHE_TTL = 6 * 60 * 60 * 1000;

// Seerr occasionally sends the same event twice within milliseconds. Availability
// is remembered for 48 hours, all other events only for this long, because they
// may happen again (e.g. approved, declined and approved).
const WEBHOOK_DEDUP_WINDOW_MS = 30_000;
// Availability without a request id and season: another one may follow soon.
const UNCLEAR_EVENT_TTL_MS = 30 * 60 * 1000;

// Events for which we fetch rootFolder from the Seerr API when the webhook payload
// doesn't carry it. MEDIA_PENDING is excluded — it goes to the admin channel via a
// separate path, and Seerr hasn't assigned a rootFolder before approval anyway.
const ROOTFOLDER_RELEVANT_EVENTS = new Set([
  "MEDIA_APPROVED",
  "MEDIA_AUTO_APPROVED",
  "MEDIA_AVAILABLE",
  "MEDIA_FAILED",
]);

/**
 * Dedup keys of a webhook: one for the channel message and one for the DM, so
 * that each can fail and be tried again on its own. Seerr sometimes sends the same
 * event twice in a row; different event types, requests and recipients are never
 * treated as the same.
 */
function getDeliveryKeys({ eventType, mediaType, tmdbId, request, extra, discordId }) {
  const { id, exact } = getRequestIdentity(request, extra, mediaType);
  const event = `${eventType}|${mediaType || "?"}|${tmdbId}|${id}`;
  if (!eventType || !tmdbId) return { event, channel: null, dm: null }; // e.g. TEST_NOTIFICATION

  const isAvailable = eventType === "MEDIA_AVAILABLE";
  const ttlMs = !isAvailable ? WEBHOOK_DEDUP_WINDOW_MS : exact ? undefined : UNCLEAR_EVENT_TTL_MS;
  return {
    event,
    // A movie is announced once, by the webhook or by the Jellyfin poller.
    channel: isAvailable && mediaType === "movie" ? { type: "movie", id: tmdbId } : { type: "channel", id: event, ttlMs },
    dm: discordId ? { type: "dm", id: `${event}|${discordId}`, ttlMs } : null,
  };
}

// ─── Channel Resolution ───────────────────────────────────────────────────────

/**
 * Resolve target Discord channel.
 * Priority:
 *   1. Root-folder mapping
 *   2. Jellyfin library mapping (looked up via TMDB ID → Jellyfin item)
 *   3. SEERR_CHANNEL_ID
 *   4. JELLYFIN_CHANNEL_ID
 */

/**
 * Look up the root folder for a media item from Seerr API.
 * Seerr doesn't always include rootFolder in MEDIA_AVAILABLE webhooks.
 *
 * Strategy: use the targeted media endpoint (/movie/{id} or /tv/{id}) which
 * returns all requests for that TMDB ID with their rootFolders — more reliable
 * than the paginated /request list (which caps at 20 results and can miss older
 * requests). Returns null if the media has no Seerr request (e.g. manually
 * marked as available without a prior request), in which case the Jellyfin
 * library lookup in resolveChannel handles routing instead.
 */
async function fetchRootFolderFromSeerr(tmdbId, mediaType, requestId = null) {
  const seerrUrl = process.env.SEERR_URL;
  const seerrApiKey = process.env.SEERR_API_KEY;
  if (!seerrUrl || !seerrApiKey) return null;

  const base = seerrUrl.replace(/\/$/, "");
  const headers = { "X-Api-Key": seerrApiKey };

  try {
    // Primary: use the specific request endpoint if we have a request_id from the
    // webhook payload. This returns the full MediaRequest object — including the
    // rootFolder that Jellyseerr assigns when forwarding the request to Radarr/Sonarr
    // during admin approval (even if Questorr originally omitted it).
    if (requestId) {
      const reqRes = await axios
        .get(`${base}/api/v1/request/${requestId}`, { headers, timeout: 5000 })
        .catch(() => null);
      const directRootFolder = reqRes?.data?.rootFolder;
      logger.debug(
        `[SEERR WEBHOOK] Direct request lookup (id=${requestId}): rootFolder=${directRootFolder ?? "null"}`
      );
      if (directRootFolder) {
        logger.info(
          `[SEERR WEBHOOK] 📁 Root folder from direct request ${requestId}: ${directRootFolder}`
        );
        return directRootFolder;
      }
    }

    // Fallback: query all requests via the TMDB media endpoint. Used when no
    // request_id is available, or when the direct lookup returned null (e.g.
    // Jellyseerr didn't update rootFolder in the request record on approval).
    const endpoint = mediaType === "movie" ? "movie" : "tv";
    const res = await axios
      .get(`${base}/api/v1/${endpoint}/${tmdbId}`, { headers, timeout: 5000 })
      .catch(() => null);

    const reqs = res?.data?.mediaInfo?.requests || [];
    logger.debug(
      `[SEERR WEBHOOK] Media endpoint TMDB ${tmdbId}: mediaInfo.requests has ${reqs.length} item(s), rootFolders=[${reqs.map((r) => r.rootFolder ?? "null").join(", ")}]`
    );
    const rootFolders = reqs.map((r) => r.rootFolder).filter(Boolean);
    if (rootFolders.length > 0) {
      logger.info(
        `[SEERR WEBHOOK] 📁 Root folder from mediaInfo.requests for TMDB ${tmdbId}: ${rootFolders[0]} (${reqs.length} request(s))`
      );
      return rootFolders[0];
    }

    // Tier 3 (Round 8): Jellyseerr's request record can be missing rootFolder
    // when the admin approves without explicitly selecting a path. The downstream
    // Radarr/Sonarr server always knows the actual path though — query it directly.
    // Round 9: Logs upgraded from debug→info so the failure mode is visible.
    try {
      const { fetchArrConnections, fetchMoviePathFromRadarr, fetchSeriesPathFromSonarr } =
        await import("./src/api/seerr.js");
      const { radarr, sonarr } = await fetchArrConnections(seerrUrl, seerrApiKey);

      if (mediaType === "movie") {
        if (radarr.length === 0) {
          logger.info(`[SEERR WEBHOOK] Tier-3 skipped for TMDB ${tmdbId}: no Radarr servers configured in Jellyseerr`);
        } else {
          logger.info(`[SEERR WEBHOOK] Tier-3: querying ${radarr.length} Radarr server(s) for TMDB ${tmdbId}`);
          for (const srv of radarr) {
            const movie = await fetchMoviePathFromRadarr(srv, tmdbId);
            const folder = movie?.rootFolderPath || movie?.path;
            if (folder) {
              logger.info(
                `[SEERR WEBHOOK] 📁 Root folder from Radarr "${srv.name}" for TMDB ${tmdbId}: ${folder}`
              );
              return folder;
            }
          }
          logger.info(`[SEERR WEBHOOK] Tier-3: TMDB ${tmdbId} not found in any of ${radarr.length} Radarr server(s) — falling through`);
        }
      } else if (mediaType === "tv") {
        if (sonarr.length === 0) {
          logger.info(`[SEERR WEBHOOK] Tier-3 skipped for TMDB ${tmdbId}: no Sonarr servers configured in Jellyseerr`);
        } else {
          // Sonarr indexes by TVDB ID — resolve via TMDB external_ids first.
          const tmdbApiKey = process.env.TMDB_API_KEY;
          let tvdbId = null;
          if (tmdbApiKey) {
            const { tmdbGetExternalTvdb } = await import("./src/api/tmdb.js");
            tvdbId = await tmdbGetExternalTvdb(tmdbId, tmdbApiKey);
          }
          if (tvdbId) {
            logger.info(`[SEERR WEBHOOK] Tier-3: querying ${sonarr.length} Sonarr server(s) for TVDB ${tvdbId} (TMDB ${tmdbId})`);
            for (const srv of sonarr) {
              const series = await fetchSeriesPathFromSonarr(srv, tvdbId);
              const folder = series?.rootFolderPath || series?.path;
              if (folder) {
                logger.info(
                  `[SEERR WEBHOOK] 📁 Root folder from Sonarr "${srv.name}" for TVDB ${tvdbId} (TMDB ${tmdbId}): ${folder}`
                );
                return folder;
              }
            }
            logger.info(`[SEERR WEBHOOK] Tier-3: TVDB ${tvdbId} not found in any of ${sonarr.length} Sonarr server(s) — falling through`);
          } else {
            logger.info(
              `[SEERR WEBHOOK] Tier-3 Sonarr skipped: could not resolve TVDB ID for TMDB ${tmdbId} (TMDB_API_KEY missing or external_ids empty)`
            );
          }
        }
      }
    } catch (e) {
      logger.warn(`[SEERR WEBHOOK] Tier-3 Radarr/Sonarr fallback errored: ${e.message}`);
    }

    logger.info(
      `[SEERR WEBHOOK] No rootFolder from Seerr/Radarr/Sonarr for TMDB ${tmdbId} (requestId=${requestId ?? "none"}) — falling back to Jellyfin item path / library lookup`
    );
  } catch (e) {
    logger.debug(`[SEERR WEBHOOK] Could not fetch root folder from Seerr: ${e.message}`);
  }
  return null;
}

/**
 * Media-type channel routing.
 * Returns the channel ID for movie or tv, or null if not configured.
 */
export function resolveMediaTypeChannel(mediaType) {
  if (mediaType === "movie" && process.env.CHANNEL_MOVIES) {
    return process.env.CHANNEL_MOVIES;
  }
  if (mediaType === "tv" && process.env.CHANNEL_SERIES) {
    return process.env.CHANNEL_SERIES;
  }
  return null;
}

/**
 * Match a filesystem path against the configured `SEERR_ROOT_FOLDER_CHANNELS`
 * mapping. Returns the matching channel ID or null.
 *
 * Exported so the Tier-3.5 Jellyfin-item-path fallback in `processEvent` can
 * re-use the exact same matching logic without duplicating normalization.
 */
export function matchRootFolderToChannel(rootFolder) {
  if (!rootFolder) return null;
  try {
    const raw = process.env.SEERR_ROOT_FOLDER_CHANNELS;
    const mappings = typeof raw === "object" && raw !== null
      ? raw
      : JSON.parse(raw || "{}");

    const normalizedRoot = String(rootFolder).replace(/\\/g, "/").toLowerCase().replace(/\/$/, "");
    for (const [folder, channelId] of Object.entries(mappings)) {
      const normalizedFolder = String(folder).replace(/\\/g, "/").toLowerCase().replace(/\/$/, "");
      if (normalizedRoot === normalizedFolder || normalizedRoot.startsWith(normalizedFolder + "/")) {
        return channelId;
      }
    }
  } catch (e) {
    logger.warn("[SEERR WEBHOOK] Failed to parse SEERR_ROOT_FOLDER_CHANNELS:", e.message);
  }
  return null;
}

export async function resolveChannel(rootFolder, tmdbId, mediaType, itemId = undefined) {
  // 1. Root-folder mapping. rootFolder may come from the webhook payload directly
  //    OR from the Seerr API fallback in processEvent — both are authoritative.
  if (rootFolder) {
    const channelId = matchRootFolderToChannel(rootFolder);
    if (channelId) {
      logger.info(`[SEERR WEBHOOK] ✅ Root folder "${rootFolder}" → channel ${channelId}`);
      return channelId;
    }
    logger.debug(`[SEERR WEBHOOK] No root folder match for "${rootFolder}"`);
  }

  // 2. Jellyfin library mapping via TMDB ID
  if (tmdbId && mediaType) {
    try {
      const channelId = await resolveChannelViaJellyfin(tmdbId, mediaType, itemId);
      if (channelId) return channelId;
    } catch (e) {
      logger.debug("[SEERR WEBHOOK] Jellyfin library lookup failed:", e.message);
    }
  }

  // 3. Media-type routing (movie → CHANNEL_MOVIES, tv → CHANNEL_SERIES)
  if (mediaType) {
    const mediaTypeChannel = resolveMediaTypeChannel(mediaType);
    if (mediaTypeChannel) {
      logger.info(`[SEERR WEBHOOK] ✅ Media type "${mediaType}" → channel ${mediaTypeChannel}`);
      return mediaTypeChannel;
    }
  }

  // 4 & 5. Fallbacks
  const fallback = process.env.SEERR_CHANNEL_ID || process.env.JELLYFIN_CHANNEL_ID;
  if (fallback) logger.debug(`[SEERR WEBHOOK] Using fallback channel: ${fallback}`);
  return fallback || null;
}

/**
 * Find a Jellyfin item by TMDB ID. Returns null when there is no reliable match:
 * a missing "Watch Now" button can be added later, a wrong one misleads people.
 * See src/jellyfin/mediaIndex.js for the matching rules.
 */
export async function findVerifiedJellyfinItem(tmdbId, mediaType) {
  try {
    const [itemId] = await findJellyfinItemIds(
      tmdbId, mediaType, process.env.JELLYFIN_API_KEY, process.env.JELLYFIN_BASE_URL,
      () => fetchTmdbDetails(tmdbId, mediaType)
    );
    logger.info(`[SEERR WEBHOOK] ${itemId ? `✅ Jellyfin item ${itemId}` : "No reliable Jellyfin match"} for ${mediaType} TMDB ${tmdbId}`);
    return itemId ?? null;
  } catch (e) {
    logger.warn(`[SEERR WEBHOOK] Jellyfin lookup for TMDB ${tmdbId} failed: ${e.message}`);
    return null;
  }
}

/**
 * Resolve Discord channel via Jellyfin library lookup. Returns null when no
 * channel is mapped, throws when Jellyfin is temporarily unavailable.
 * @param {string|null|Promise<string|null>} [knownItemId] result of an earlier lookup
 */
async function resolveChannelViaJellyfin(tmdbId, mediaType, knownItemId) {
  const apiKey = process.env.JELLYFIN_API_KEY;
  const baseUrl = process.env.JELLYFIN_BASE_URL;
  if (!apiKey || !baseUrl) return null;

  const libraryChannels = (() => {
    try {
      const raw = process.env.JELLYFIN_NOTIFICATION_LIBRARIES;
      return typeof raw === "object" && raw !== null ? raw : JSON.parse(raw || "{}");
    } catch { return {}; }
  })();

  if (Object.keys(libraryChannels).length === 0) return null;

  try {
    const itemId = knownItemId === undefined
      ? await findVerifiedJellyfinItem(tmdbId, mediaType)
      : await knownItemId;
    if (!itemId) return null;

    const { findLibraryByAncestors } = await import("./src/api/jellyfin.js");
    const { fetchLibraryMap } = await import("./src/jellyfin/libraryResolver.js");
    const { libraries } = await fetchLibraryMap();
    if (!libraries || libraries.length === 0) return null;

    logger.info(`[SEERR WEBHOOK] Libraries: ${libraries.map(l => `${l.Name}(${l.ItemId})`).join(", ")}`);

    const libraryMap = new Map();
    for (const lib of libraries) {
      libraryMap.set(lib.CollectionId, lib);
      if (lib.ItemId !== lib.CollectionId) libraryMap.set(lib.ItemId, lib);
    }

    const libraryId = await findLibraryByAncestors(itemId, apiKey, baseUrl, libraryMap, mediaType);
    if (!libraryId) {
      logger.info(`[SEERR WEBHOOK] Could not determine library for item ${itemId}`);
      return null;
    }

    logger.info(`[SEERR WEBHOOK] Item belongs to library ID: ${libraryId}`);
    const channelId = libraryChannels[libraryId];
    if (channelId) {
      logger.info(`[SEERR WEBHOOK] ✅ Library ${libraryId} → channel ${channelId}`);
      return channelId;
    }
    logger.info(`[SEERR WEBHOOK] Library ${libraryId} found but not mapped to a channel`);
    return null;
  } catch (e) {
    if (e.name === "JellyfinUnavailableError") throw e;
    logger.warn("[SEERR WEBHOOK] Jellyfin library lookup error:", e.message);
  }
  return null;
}

/** Match the item's file path in Jellyfin against the root-folder mapping. */
async function resolveChannelViaItemPath(itemId) {
  try {
    const { fetchItemPath } = await import("./src/api/jellyfin.js");
    const itemPath = await fetchItemPath(itemId, process.env.JELLYFIN_API_KEY, process.env.JELLYFIN_BASE_URL);
    const channelId = matchRootFolderToChannel(itemPath);
    if (!channelId) {
      if (itemPath) logger.info(`[SEERR WEBHOOK] Tier-3.5: Jellyfin item path "${itemPath}" did not match any SEERR_ROOT_FOLDER_CHANNELS entry`);
      return null;
    }
    logger.info(`[SEERR WEBHOOK] 📁 Tier-3.5: root folder from Jellyfin item path "${itemPath}" → channel ${channelId}`);
    return { channelId, itemPath };
  } catch (e) {
    logger.debug(`[SEERR WEBHOOK] Tier-3.5 item-path lookup failed: ${e.message}`);
    return null;
  }
}

function resolveAdminChannel() {
  return (
    process.env.SEERR_ADMIN_CHANNEL_ID ||
    process.env.SEERR_CHANNEL_ID ||
    process.env.JELLYFIN_CHANNEL_ID ||
    null
  );
}

// ─── TMDB Helpers ─────────────────────────────────────────────────────────────

async function fetchTmdbDetails(tmdbId, mediaType) {
  if (!tmdbId || !process.env.TMDB_API_KEY) return null;
  const cacheKey = `${mediaType}-${tmdbId}`;
  const cached = tmdbCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < TMDB_CACHE_TTL) return cached.data;
  try {
    const endpoint = mediaType === "movie"
      ? `https://api.themoviedb.org/3/movie/${tmdbId}`
      : `https://api.themoviedb.org/3/tv/${tmdbId}`;
    const res = await axios.get(endpoint, {
      params: {
        api_key: process.env.TMDB_API_KEY,
        language: getTmdbLanguage(),
        append_to_response: "images,external_ids,translations",
      },
      timeout: 8000,
    });
    tmdbCache.set(cacheKey, { data: res.data, timestamp: Date.now() });
    return res.data;
  } catch (e) {
    logger.warn(`[SEERR WEBHOOK] Could not fetch TMDB data for ${mediaType}/${tmdbId}: ${e.message}`);
    return null;
  }
}

// ─── Main Handler ─────────────────────────────────────────────────────────────

export async function handleSeerrWebhook(req, res, client) {
  if (res) res.status(200).send("OK");

  const data = req.body;

  logger.info(`[SEERR WEBHOOK] ▶ Received event: ${data?.notification_type || "UNKNOWN"} | Subject: ${data?.subject || "–"}`);
  logger.debug(`[SEERR WEBHOOK] Full payload: ${JSON.stringify(data, null, 2)}`);

  if (!data || !data.notification_type) {
    logger.warn("[SEERR WEBHOOK] Empty or invalid payload – ignoring");
    return;
  }

  const eventType = data.notification_type;
  const cfg = EVENT_CONFIG[eventType];

  if (!cfg) {
    logger.warn(`[SEERR WEBHOOK] Unknown notification_type "${eventType}" – ignoring`);
    return;
  }

  if (!client || !client.isReady()) {
    logger.warn(`[SEERR WEBHOOK] Discord bot not ready – dropping event ${eventType}`);
    return;
  }

  try {
    await processEvent(data, eventType, cfg, client);
  } catch (err) {
    logger.error(`[SEERR WEBHOOK] Failed to process event ${eventType}:`, err);
  }
}

// ─── Event Processor ──────────────────────────────────────────────────────────

async function processEvent(data, eventType, cfg, client) {
  const { subject, message, image, media, request, issue, comment, extra = [] } = data;

  const mediaType = media?.media_type || null;
  const tmdbId = media?.tmdbId || null;
  let rootFolder = request?.rootFolder || null;

  // Issue events are private: the conversation is reporter ⇄ Seerr/admins only.
  // They must NEVER be routed to public/library channels. /report already posts
  // ISSUE_CREATED to the admin channel with the correct Discord reporter, so the
  // webhook only: (a) surfaces direct-in-Seerr issues (no /report mapping) to the
  // admin channel, and (b) DMs the reporter about follow-ups. Then it returns.
  if (typeof eventType === "string" && eventType.startsWith("ISSUE_")) {
    const issueId = issue?.issue_id || issue?.id;
    try {
      if (eventType === "ISSUE_CREATED") {
        // Only surface issues that did NOT originate from /report (those already
        // posted to admin) — i.e. issues filed directly in Seerr.
        //
        // Race: Seerr can fire this webhook before /report's own
        // recordIssueReporter() call (which only runs once its createIssue()
        // await resolves) has had a chance to run, since the webhook is a
        // separate incoming request that isn't ordered relative to that
        // continuation. Without this, the two code paths would both decide
        // "not yet recorded" and both post — a guaranteed double-post, not
        // just an occasional race. Give recordIssueReporter() a brief moment
        // to catch up before concluding this issue is unrelated to /report.
        let reporterRecord = issueId ? getIssueReporter(issueId) : null;
        if (issueId && !reporterRecord) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          reporterRecord = getIssueReporter(issueId);
        }
        if (!issueId || !reporterRecord) {
          const adminChannelId = resolveAdminChannel();
          if (adminChannelId) {
            const adminChannel = await client.channels.fetch(adminChannelId);
            if (adminChannel) {
              const e = new EmbedBuilder()
                .setColor("#f0a05a")
                .setTitle(t("report_admin_title"))
                .setDescription(subject || "")
                .setTimestamp();
              if (issue?.issue_type) e.addFields({ name: t("report_field_type"), value: String(issue.issue_type), inline: true });
              if (issue?.reportedBy_username) e.addFields({ name: t("report_field_reporter"), value: issue.reportedBy_username, inline: true });
              if (message) e.addFields({ name: t("report_field_message"), value: message, inline: false });
              const sendOpts = { embeds: [e] };
              if (issueId) sendOpts.components = [buildIssueAdminButtons(issueId)];
              await adminChannel.send(sendOpts);
            }
          }
        }
      } else if (issueId) {
        // ISSUE_COMMENT / ISSUE_RESOLVED / ISSUE_REOPENED → DM the reporter only.
        const reporter = getIssueReporter(issueId);
        if (reporter?.discordUserId) {
          const user = await client.users.fetch(reporter.discordUserId);
          if (user) {
            const titleStr = reporter.title || subject || "";
            const e = new EmbedBuilder();
            if (eventType === "ISSUE_RESOLVED") {
              e.setColor("#2ecc8e").setTitle(t("dm_issue_resolved_title")).setDescription(t("dm_issue_resolved_body", { title: titleStr }));
            } else if (eventType === "ISSUE_REOPENED") {
              e.setColor("#f0a05a").setTitle(t("dm_issue_reopened_title")).setDescription(t("dm_issue_reopened_body", { title: titleStr }));
            } else {
              e.setColor("#17b8c4").setTitle(t("dm_issue_comment_title")).setDescription(t("dm_issue_comment_body", { title: titleStr }));
            }
            if (comment?.comment_message) e.addFields({ name: t("dm_issue_resolved_comment"), value: comment.comment_message });
            await user.send({ embeds: [e] });
            logger.info(`[SEERR WEBHOOK] DM'd issue ${issueId} reporter about ${eventType}`);
          }
        }
        if (eventType === "ISSUE_RESOLVED") removeIssueReporter(issueId);
      }
    } catch (e) {
      logger.warn(`[SEERR WEBHOOK] Issue event ${eventType} handling failed: ${e.message}`);
    }
    return; // issue events never reach channel routing
  }

  const discordId = wantsRequesterDm(eventType) ? await findDiscordIdForSeerrUser(data) : null;
  const keys = getDeliveryKeys({ eventType, mediaType, tmdbId, request, extra, discordId });
  // The same event may arrive twice at the same time.
  await exclusive(`event|${keys.event}`, () => processNotification(data, eventType, cfg, client, keys, discordId));
}

/** Send the channel message and the DM of an event, as far as they are still missing. */
async function processNotification(data, eventType, cfg, client, keys, discordId) {
  const { subject, message, image, media, request, issue, comment, extra = [] } = data;
  const mediaType = media?.media_type || null;
  const tmdbId = media?.tmdbId || null;
  let rootFolder = request?.rootFolder || null;

  const dmOnly = eventType === "MEDIA_DECLINED" ||
    ((eventType === "MEDIA_APPROVED" || eventType === "MEDIA_AUTO_APPROVED") && process.env.APPROVAL_DM_ONLY !== "false");
  const channelDone = dmOnly || isDelivered(keys.channel);
  if (channelDone && (!discordId || isDelivered(keys.dm))) {
    if (!dmOnly || discordId) {
      logger.info(`[SEERR WEBHOOK] 🔁 Duplicate ${eventType} for "${subject}" (TMDB ${tmdbId}) – already delivered, skipping`);
    }
    if (eventType === "MEDIA_AVAILABLE") {
      recordNotification({ eventType, tmdbId, mediaType, source: "seerr-webhook", title: subject, status: "skipped", reason: "already-notified" });
      clearPendingRequest(tmdbId, mediaType);
    }
    return;
  }

  // Webhook payloads never carry request.rootFolder (Seerr's notification template
  // simply doesn't include it), so we always fetch it from the Seerr API for the
  // events where channel-routing matters. Skipped for MEDIA_PENDING because those
  // go to the admin channel via a separate path, and rootFolder isn't reliably
  // populated until Seerr forwards the request to Radarr/Sonarr anyway.
  // For manually-marked items with no Seerr request, the API returns no requests
  // and routing falls through to the Jellyfin library lookup.
  if (!rootFolder && tmdbId && mediaType && ROOTFOLDER_RELEVANT_EVENTS.has(eventType)) {
    // Pass the webhook's request_id so we can fetch the specific request directly —
    // more reliable than scanning mediaInfo.requests on the movie endpoint.
    const requestId = request?.request_id || null;
    rootFolder = await fetchRootFolderFromSeerr(tmdbId, mediaType, requestId);
  }

  logger.info(
    `[SEERR WEBHOOK] Processing ${eventType} | Media: "${subject}" | Type: ${mediaType} | TMDB: ${tmdbId} | RootFolder: ${rootFolder || "none"}`
  );

  // Step 1: Fetch TMDB data FIRST so title is available for Jellyfin fallback search
  const tmdbDetails = await fetchTmdbDetails(tmdbId, mediaType);
  const imdbId = tmdbDetails?.external_ids?.imdb_id || null;
  logger.info(`[SEERR WEBHOOK] TMDB data: ${tmdbDetails ? "✅" : "❌"} | IMDb: ${imdbId || "not found"}`);

  // Step 2: Resolve channel + Jellyfin item ID in parallel (TMDB cache is now populated)
  const rootFolderChannel = matchRootFolderToChannel(rootFolder);
  const itemLookup = findJellyfinItemId(tmdbId, mediaType);
  const [channelIdResolved, jellyfinItemId] = await Promise.all([
    cfg.adminOnly ? Promise.resolve(resolveAdminChannel()) : resolveChannel(rootFolder, tmdbId, mediaType, itemLookup),
    itemLookup,
  ]);

  let channelId = channelIdResolved;
  const fallback = process.env.SEERR_CHANNEL_ID || process.env.JELLYFIN_CHANNEL_ID || null;

  // Step 2a (Round 9 — Tier 3.5): If the channel resolved to the fallback AND we
  // found the item in Jellyfin, retry the root-folder match using the Jellyfin
  // item's filesystem path. Covers the Avengers case: Jellyseerr writes
  // rootFolder=null, Radarr doesn't have the movie (manually added to Jellyfin),
  // but the Jellyfin item itself has a Path like `/Jellyfin_ext/.../Filme/...`
  // which directly matches a SEERR_ROOT_FOLDER_CHANNELS entry.
  if (!cfg.adminOnly && jellyfinItemId && (!channelId || channelId === fallback)) {
    const match = await resolveChannelViaItemPath(jellyfinItemId);
    if (match) {
      channelId = match.channelId;
      rootFolder = rootFolder || match.itemPath;  // record for downstream embed/retry
    }
  }

  // Step 2b: Retry Jellyfin library lookup for MEDIA_AVAILABLE if item wasn't found
  // (Race condition: Seerr fires MEDIA_AVAILABLE before Jellyfin has scanned the file)
  const retryDelay = parseInt(process.env.JELLYFIN_RETRY_DELAY_SECONDS || "30", 10);
  const usedFallback = channelId === fallback;

  logger.info(`[SEERR WEBHOOK] Target channel: ${channelId || "none"} | Jellyfin item: ${jellyfinItemId || "not found"}`);

  // Build embed and buttons
  const requesterAvatarUrl = eventType === "MEDIA_PENDING"
    ? await resolveRequesterAvatar(data, tmdbId, mediaType, client)
    : null;
  const embed = await buildEmbed(data, eventType, cfg, tmdbDetails, mediaType, tmdbId, subject, message, image, request, issue, comment, extra, requesterAvatarUrl);
  const tmdbCollectionId = tmdbDetails?.belongs_to_collection?.id || null;
  const buttons = buildButtons(eventType, mediaType, tmdbId, imdbId, jellyfinItemId, "CHANNEL", tmdbCollectionId);

  // The channel message and the DM do not depend on each other: if one of them
  // fails, the other one is still sent.
  let sentMessage = null;
  if (eventType === "MEDIA_PENDING") {
    await sendPendingToAdmins({ client, keys, embed, buttons, requestId: request?.request_id || null });
  } else if (!dmOnly) {
    sentMessage = await sendToChannel({ client, keys, channelId, embed, buttons, eventType, mediaType, tmdbId, subject });
  }

  // Seerr often reports a title as available before Jellyfin has scanned the file.
  // Keep looking, to add the "Watch Now" button and to correct the channel. A
  // channel that came from the root folder is authoritative and stays.
  if (
    sentMessage &&
    eventType === "MEDIA_AVAILABLE" &&
    !cfg.adminOnly &&
    retryDelay > 0 &&
    tmdbId &&
    mediaType &&
    (usedFallback || !jellyfinItemId)
  ) {
    scheduleJellyfinRetry({
      client, retryDelay, tmdbId, mediaType, subject,
      channelId, usedFallback,
      messageId: sentMessage.id,
      canMove: !rootFolderChannel,
      hasWatchButton: !!jellyfinItemId,
      buildMessage: async (itemId) => {
        const newEmbed = await buildEmbed(data, eventType, cfg, tmdbDetails, mediaType, tmdbId, subject, message, image, request, issue, comment, extra);
        const newButtons = buildButtons(eventType, mediaType, tmdbId, imdbId, itemId, "CHANNEL", tmdbCollectionId);
        return { embeds: [newEmbed], components: newButtons ? [newButtons].flat() : [] };
      },
    });
  }

  if (!discordId) return;
  const dm = await deliverOnce(keys.dm, (options) =>
    sendRequesterDm(data, eventType, cfg, client, embed, buttons, { tmdbId, imdbId, jellyfinItemId, discordId, options })
  );
  if (dm.duplicate) logger.debug(`[SEERR WEBHOOK] DM for ${eventType} "${subject}" was already delivered`);
}

/** @returns {Promise<object|null>} the message, or null when none was sent now */
async function sendToChannel({ client, keys, channelId, embed, buttons, eventType, mediaType, tmdbId, subject }) {
  if (!channelId) {
    logger.error(`[SEERR WEBHOOK] ❌ No Discord channel configured for ${eventType} – set SEERR_CHANNEL_ID`);
    return null;
  }
  const isAvailable = eventType === "MEDIA_AVAILABLE" && tmdbId && mediaType;
  let delivery;
  try {
    const channel = await client.channels.fetch(channelId);
    const messageOptions = { embeds: [embed] };
    if (buttons) messageOptions.components = [buttons].flat();
    delivery = await deliverOnce(keys.channel, (options) => channel.send({ ...messageOptions, ...options }));
  } catch (err) {
    logger.error(`[SEERR WEBHOOK] ❌ Could not send ${eventType} for "${subject}" to channel ${channelId}: ${err.message}`);
    return null;
  }

  if (delivery.sent) {
    logger.info(`[SEERR WEBHOOK] ✅ Sent ${eventType} notification for "${subject}" to channel ${channelId}`);
    // Tells the poller about the post and records it in the audit trail.
    if (isAvailable) markPosted({ eventType, tmdbId, mediaType, source: "seerr-webhook", title: subject, channelId });
  } else {
    logger.info(`[SEERR WEBHOOK] ${eventType} for "${subject}" (TMDB ${tmdbId}) is already in the channel – not posted again`);
    if (isAvailable) {
      recordNotification({ eventType, tmdbId, mediaType, source: "seerr-webhook", title: subject, channelId, status: "skipped", reason: "already-notified" });
    }
  }
  if (isAvailable) clearPendingRequest(tmdbId, mediaType);
  return delivery.sent ? delivery.result : null;
}

// Once a title was announced, the poller no longer needs the "via Questorr" marker.
function clearPendingRequest(tmdbId, mediaType) {
  const requestKey = `${tmdbId}-${mediaType === "movie" ? "movie" : "tv"}`;
  if (!pendingRequests.has(requestKey)) return;
  pendingRequests.delete(requestKey);
  savePendingRequests();
  logger.debug(`[SEERR WEBHOOK] Cleaned up pendingRequests entry for ${requestKey}`);
}

/** Post a new request with approve/decline buttons in the admin channel. */
async function sendPendingToAdmins({ client, keys, embed, buttons, requestId }) {
  const adminChannelId = resolveAdminChannel();
  if (!adminChannelId) return;
  try {
    const adminChannel = await client.channels.fetch(adminChannelId);
    const adminOptions = { embeds: [embed] };
    // Build admin action row with approve/decline + link buttons
    const adminButtons = [];
    if (requestId) {
      adminButtons.push(
        new ButtonBuilder()
          .setCustomId(`seerr_approve|${requestId}`)
          .setLabel(t("btn_approve"))
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`seerr_decline|${requestId}`)
          .setLabel(t("btn_decline"))
          .setStyle(ButtonStyle.Danger)
      );
    }
    if (buttons) {
      // Pull every component from buildButtons (link buttons + Collection button if any).
      // No filter by style: buildButtons does not emit approve/decline, so duplication
      // is not a concern. Anything it returns belongs on the admin row.
      const rows = Array.isArray(buttons) ? buttons : [buttons];
      for (const row of rows) adminButtons.push(...row.components);
    }
    if (adminButtons.length > 0) {
      const adminRows = chunkButtonsIntoRows(adminButtons);
      adminOptions.components = Array.isArray(adminRows) ? adminRows : [adminRows];
    }
    const delivery = await deliverOnce(keys.channel, (options) => adminChannel.send({ ...adminOptions, ...options }));
    if (!delivery.sent) return;
    // Persist message reference so the status poller can edit it later
    if (requestId) recordAdminPendingMsg(requestId, adminChannelId, delivery.result.id);
    logger.info(`[SEERR WEBHOOK] ✅ Sent MEDIA_PENDING with approve/decline to admin channel ${adminChannelId}`);
  } catch (err) {
    logger.error(`[SEERR WEBHOOK] ❌ Failed to send to admin channel: ${err.message}`);
  }
}

// ─── Jellyfin Item Lookup ─────────────────────────────────────────────────────

const ITEM_LOOKUP_MAX_WAIT_MS = 15 * 1000;

// Does not hold a notification back when Jellyfin is slow; the retry continues later.
async function findJellyfinItemId(tmdbId, mediaType) {
  if (!tmdbId || !mediaType) return null;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ITEM_LOOKUP_MAX_WAIT_MS);
  });
  try {
    return await Promise.race([findVerifiedJellyfinItem(tmdbId, mediaType), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ─── Embed Builder ────────────────────────────────────────────────────────────

// Media events' subject/message come straight from Seerr's webhook payload,
// formatted in whatever language Seerr itself is configured for — independent
// of Questorr's own BOT_LANGUAGE. TMDB is already fetched via getTmdbLanguage()
// (tied to BOT_LANGUAGE), so for real media events prefer its title/overview —
// the year suffix mirrors Seerr's own "Title (YYYY)" formatting — falling back
// to Seerr's subject/message only when TMDB data isn't available.
const MEDIA_EVENT_TYPES = new Set([
  "MEDIA_PENDING", "MEDIA_APPROVED", "MEDIA_AUTO_APPROVED",
  "MEDIA_AVAILABLE", "MEDIA_DECLINED", "MEDIA_FAILED",
]);

export function localizedTitle(tmdbDetails, mediaType) {
  const name = tmdbDetails?.title || tmdbDetails?.name;
  if (!name) return null;
  const dateStr = mediaType === "movie" ? tmdbDetails.release_date : tmdbDetails.first_air_date;
  const year = dateStr ? dateStr.slice(0, 4) : null;
  return year ? `${name} (${year})` : name;
}

// Avatar for the "Requested by" footer. Discord's servers load the image, so a
// Discord CDN URL is preferred: Seerr's own avatar is usually a path relative to
// SEERR_URL, which is often only reachable in the local network.
export async function resolveRequesterAvatar(data, tmdbId, mediaType, client) {
  const pendingRecord = tmdbId != null ? getPendingByMedia(tmdbId, mediaType) : null;
  if (pendingRecord?.discordAvatarUrl) return pendingRecord.discordAvatarUrl;

  const discordId = await findDiscordIdForSeerrUser(data);
  if (discordId) {
    try {
      const user = await client.users.fetch(discordId);
      return user.displayAvatarURL({ size: 128 });
    } catch (err) {
      logger.debug(`[SEERR WEBHOOK] Could not load Discord avatar for ${discordId}: ${err.message}`);
    }
  }

  const seerrUrl = process.env.SEERR_URL;
  const seerrAvatar = data.request?.requestedBy_avatar;
  if (!seerrAvatar || !seerrUrl) return null;
  return seerrAvatar.startsWith("http") ? seerrAvatar : `${seerrUrl.replace(/\/+$/, "")}${seerrAvatar}`;
}

async function buildEmbed(data, eventType, cfg, tmdbDetails, mediaType, tmdbId, subject, message, image, request, issue, comment, extra, requesterAvatarUrl = null) {
  const isMediaEvent = MEDIA_EVENT_TYPES.has(eventType);
  const titleOverride = isMediaEvent ? localizedTitle(tmdbDetails, mediaType) : null;
  const overviewOverride = isMediaEvent ? tmdbDetails?.overview : null;

  const embed = new EmbedBuilder()
    .setColor(cfg.color)
    .setAuthor({ name: `${cfg.emoji} ${cfg.label}` })
    .setTitle(titleOverride || subject || "Questorr Notification")
    .setTimestamp();

  const footerText = process.env.EMBED_FOOTER_TEXT;
  const requesterName = request?.requestedBy_username;

  if (requesterName && eventType === "MEDIA_PENDING") {
    const requesterFooter = t("requested_by").replace("{{user}}", requesterName);
    const combinedFooter = footerText ? `${requesterFooter} \u2022 ${footerText}` : requesterFooter;
    embed.setFooter(requesterAvatarUrl ? { text: combinedFooter, iconURL: requesterAvatarUrl } : { text: combinedFooter });
  } else if (footerText) {
    embed.setFooter({ text: footerText });
  }

  // Poster thumbnail
  if (tmdbDetails?.poster_path) {
    setEmbedThumbnail(embed, `https://image.tmdb.org/t/p/w500${tmdbDetails.poster_path}`);
  } else if (image && isValidUrl(image)) {
    setEmbedThumbnail(embed, image);
  }

  // Backdrop for media events
  if (["MEDIA_AVAILABLE", "MEDIA_APPROVED", "MEDIA_AUTO_APPROVED"].includes(eventType) && tmdbDetails) {
    const backdropPath = findBestBackdrop(tmdbDetails);
    if (backdropPath) {
      setEmbedImage(embed, `https://image.tmdb.org/t/p/w1280${backdropPath}`);
    }
  }

  if (overviewOverride) embed.setDescription(overviewOverride);
  else if (message) embed.setDescription(message);

  switch (eventType) {
    case "MEDIA_PENDING":
    case "MEDIA_APPROVED":
    case "MEDIA_AUTO_APPROVED":
    case "MEDIA_AVAILABLE":
    case "MEDIA_DECLINED":
    case "MEDIA_FAILED": {
      const fields = [];
      if (mediaType) {
        fields.push({ name: t("field_type"), value: mediaType === "movie" ? t("field_type_movie") : t("field_type_tv"), inline: true });
      }
      if (request?.requestedBy_username && ["MEDIA_PENDING", "MEDIA_DECLINED", "MEDIA_FAILED"].includes(eventType)) {
        fields.push({ name: t("field_requested_by"), value: request.requestedBy_username, inline: true });
      }
      if ((eventType === "MEDIA_DECLINED" || eventType === "MEDIA_FAILED") && request?.comment) {
        fields.push({ name: t("field_reason"), value: request.comment, inline: false });
      }
      if (Array.isArray(extra) && extra.length > 0) {
        for (const item of extra) {
          if (item.name && item.value) {
            fields.push({ name: item.name, value: String(item.value), inline: true });
          }
        }
      }
      if (fields.length > 0) embed.addFields(...fields);
      break;
    }
    case "ISSUE_CREATED":
    case "ISSUE_REOPENED": {
      const fields = [];
      if (issue?.issue_type) fields.push({ name: t("field_issue_type"), value: issue.issue_type, inline: true });
      if (issue?.reportedBy_username) fields.push({ name: t("field_reported_by"), value: issue.reportedBy_username, inline: true });
      if (mediaType) fields.push({ name: t("field_type"), value: mediaType === "movie" ? t("field_type_movie") : t("field_type_tv"), inline: true });
      if (fields.length > 0) embed.addFields(...fields);
      break;
    }
    case "ISSUE_COMMENT": {
      if (comment?.comment_message) embed.setDescription(comment.comment_message);
      if (comment?.commentedBy_username) embed.addFields({ name: t("field_commented_by"), value: comment.commentedBy_username, inline: true });
      break;
    }
    case "ISSUE_RESOLVED": {
      if (issue?.resolvedBy_username) embed.addFields({ name: t("field_resolved_by"), value: issue.resolvedBy_username, inline: true });
      break;
    }
    case "TEST_NOTIFICATION":
      embed.setDescription(message || "Seerr webhook connection is working correctly! ✅");
      break;
    default:
      break;
  }

  return embed;
}

// ─── Button Builder ───────────────────────────────────────────────────────────

export function getEventButtons(eventType, variant = "CHANNEL") {
  // Per-event button config: NOTIF_BUTTONS_MEDIA_AVAILABLE=seerr,watch,-letterboxd,-imdb
  // Positive = always show, -negative = always hide, missing = use global toggle
  // For DM variant: NOTIF_BUTTONS_MEDIA_AVAILABLE_DM with the same format.
  // DM resolution order: NOTIF_BUTTONS_<EVENT>_DM → all OFF (DMs default to no buttons,
  // except MEDIA_AVAILABLE which inherits CHANNEL config for backward compat).
  const isDm = variant === "DM";
  const envKey = isDm ? `NOTIF_BUTTONS_${eventType}_DM` : `NOTIF_BUTTONS_${eventType}`;
  const custom = process.env[envKey];
  const parseCustom = (raw) => {
    const parts = raw.toLowerCase().split(",").map((s) => s.trim());
    const on  = parts.filter((p) => !p.startsWith("-"));
    const off = parts.filter((p) =>  p.startsWith("-")).map((p) => p.slice(1));
    const glob = {
      showSeerr:      process.env.EMBED_SHOW_BUTTON_SEERR      !== "false",
      showWatch:      process.env.EMBED_SHOW_BUTTON_WATCH       !== "false",
      showLetterboxd: process.env.EMBED_SHOW_BUTTON_LETTERBOXD  !== "false",
      showImdb:       process.env.EMBED_SHOW_BUTTON_IMDB        !== "false",
    };
    return {
      showSeerr:      on.includes("seerr")      ? true : off.includes("seerr")      ? false : glob.showSeerr,
      showWatch:      on.includes("watch")      ? true : off.includes("watch")      ? false : glob.showWatch,
      showLetterboxd: on.includes("letterboxd") ? true : off.includes("letterboxd") ? false : glob.showLetterboxd,
      showImdb:       on.includes("imdb")       ? true : off.includes("imdb")       ? false : glob.showImdb,
    };
  };

  if (custom !== undefined && custom !== "") return parseCustom(custom);

  if (isDm) {
    // Backward-compat: MEDIA_AVAILABLE DMs historically inherited CHANNEL buttons.
    // Other events default to no buttons in DMs.
    if (eventType === "MEDIA_AVAILABLE") {
      return getEventButtons(eventType, "CHANNEL");
    }
    return { showSeerr: false, showWatch: false, showLetterboxd: false, showImdb: false };
  }

  // Channel default: global toggles
  return {
    showSeerr:      process.env.EMBED_SHOW_BUTTON_SEERR      !== "false",
    showWatch:      process.env.EMBED_SHOW_BUTTON_WATCH       !== "false",
    showLetterboxd: process.env.EMBED_SHOW_BUTTON_LETTERBOXD  !== "false",
    showImdb:       process.env.EMBED_SHOW_BUTTON_IMDB        !== "false",
  };
}

export function buildButtons(eventType, mediaType, tmdbId, imdbId, jellyfinItemId, variant = "CHANNEL", tmdbCollectionId = null) {
  const components = [];

  const { showSeerr, showWatch, showImdb, showLetterboxd } = getEventButtons(eventType, variant);

  // View on Seerr
  if (showSeerr) {
    const seerrUrl = buildSeerrUrl(mediaType, tmdbId);
    if (seerrUrl && isValidUrl(seerrUrl)) {
      components.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(t("btn_view_seerr"))
          .setURL(seerrUrl)
      );
    }
  }

  // Watch Now on Jellyfin – only for MEDIA_AVAILABLE
  if (showWatch && eventType === "MEDIA_AVAILABLE" && jellyfinItemId) {
    const watchUrl = buildJellyfinUrl(jellyfinItemId);
    if (watchUrl && isValidUrl(watchUrl)) {
      components.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(t("btn_watch_now"))
          .setURL(watchUrl)
      );
    }
  }

  // Letterboxd – movies only
  if (showLetterboxd && imdbId && mediaType === "movie") {
    const lboxdUrl = `https://letterboxd.com/imdb/${imdbId}`;
    if (isValidUrl(lboxdUrl)) {
      components.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(t("btn_letterboxd"))
          .setURL(lboxdUrl)
      );
    }
  }

  // IMDb
  if (showImdb && imdbId) {
    const imdbUrl = `https://www.imdb.com/title/${imdbId}/`;
    if (isValidUrl(imdbUrl)) {
      components.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(t("btn_imdb"))
          .setURL(imdbUrl)
      );
    }
  }

  // Collection button — movies that belong to a TMDB collection. Skipped in DMs
  // (the channel post already exposes it; the DM-receiving user is also the
  // requester and can use the channel button).
  if (tmdbCollectionId && mediaType === "movie" && variant !== "DM") {
    components.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Secondary)
        .setCustomId(`collection_show|${tmdbId}`)
        .setLabel(t("btn_collection"))
    );
  }

  if (components.length === 0) return null;
  return chunkButtonsIntoRows(components);
}

/**
 * Split a flat list of ButtonBuilders into ActionRows of max 5 buttons each.
 * Returns either a single ActionRowBuilder (if ≤5) or an array of rows.
 * Callers should normalize via `Array.isArray(result) ? result : [result]`.
 */
function chunkButtonsIntoRows(components) {
  if (components.length <= 5) {
    return new ActionRowBuilder().addComponents(components);
  }
  const rows = [];
  for (let i = 0; i < components.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(components.slice(i, i + 5)));
  }
  return rows;
}

// NOTIFY_ON_AVAILABLE gates only the "now available" DM (dashboard checkbox).
// Default on; set to "false" to suppress availability DMs while keeping the
// channel post and all other DMs (pending/approved/declined) unaffected.
function wantsRequesterDm(eventType) {
  if (eventType === "MEDIA_AVAILABLE" && process.env.NOTIFY_ON_AVAILABLE === "false") {
    logger.debug("[SEERR WEBHOOK] Skipping MEDIA_AVAILABLE DM — NOTIFY_ON_AVAILABLE is false");
    return false;
  }
  return !!DM_EVENT_META[eventType];
}

// ─── DM Requester ────────────────────────────────────────────────────────────

// Per-event metadata for DM rendering. `dmKey` selects the i18n keys
// (dm_<dmKey>_author / dm_<dmKey>_description); `color` is the embed color.
const DM_EVENT_META = {
  MEDIA_PENDING:       { dmKey: "pending",        color: "#f0a500", titleEnvKey: "NOTIF_TITLE_MEDIA_PENDING" },
  MEDIA_APPROVED:      { dmKey: "approved",       color: "#1ec8a0", titleEnvKey: "NOTIF_TITLE_MEDIA_APPROVED" },
  MEDIA_AUTO_APPROVED: { dmKey: "auto_approved",  color: "#1ec8a0", titleEnvKey: "NOTIF_TITLE_MEDIA_AUTO_APPROVED" },
  MEDIA_DECLINED:      { dmKey: "declined",       color: "#e74c3c", titleEnvKey: "NOTIF_TITLE_MEDIA_DECLINED" },
  MEDIA_AVAILABLE:     { dmKey: "available",      color: "#2ecc71", titleEnvKey: "NOTIF_TITLE_MEDIA_AVAILABLE" },
};

/**
 * Send a status DM to the requester.
 *
 * @param {Object} data       Webhook payload (or synthetic equivalent)
 * @param {string} eventType  MEDIA_PENDING / MEDIA_APPROVED / etc.
 * @param {Object} cfg        Routing config (currently unused inside DM, kept for parity)
 * @param {Object} client     Discord client
 * @param {Object} embed      Original channel embed (used for thumbnail/image inheritance)
 * @param {Object} _legacyButtons  Ignored — DM buttons are now built per-event from
 *                                 NOTIF_BUTTONS_<EVENT>_DM. Kept for signature stability.
 * @param {Object} ctx        Optional { tmdbId, imdbId, jellyfinItemId } to enable rich link buttons.
 */
export async function sendRequesterDm(data, eventType, cfg, client, embed, _legacyButtons, ctx = {}) {
  if (!wantsRequesterDm(eventType)) return false;
  const meta = DM_EVENT_META[eventType];

  const discordId = ctx.discordId ?? await findDiscordIdForSeerrUser(data);
  if (!discordId) {
    logger.debug(`[SEERR WEBHOOK] No Discord ID found for DM (event: ${eventType}, user: ${data.request?.requestedBy_username || "unknown"})`);
    return false;
  }

  try {
    const user = await client.users.fetch(discordId);
    // Reuse the already-localized title from the channel embed (built via
    // buildEmbed(), which prefers TMDB's BOT_LANGUAGE-fetched title over
    // Seerr's own subject) instead of re-reading data.subject directly.
    const title = embed?.data?.title || data.subject || "Questorr Notification";
    const mediaType = data.media?.media_type;
    const mediaTypeLabel = mediaType === "movie" ? t("field_type_movie") : t("field_type_tv");
    const footerText = process.env.EMBED_FOOTER_TEXT;

    // The configured per-event notification title (dashboard Step 7) applies to
    // both the channel embed and the DM author. tNotif returns the custom title
    // when set, otherwise the default DM author string.
    const authorText = meta.titleEnvKey
      ? tNotif(`dm_${meta.dmKey}_author`, meta.titleEnvKey)
      : t(`dm_${meta.dmKey}_author`);
    const description = t(`dm_${meta.dmKey}_description`, { title });

    const fields = [];
    if (mediaType) {
      fields.push({ name: t("dm_field_type"), value: mediaTypeLabel, inline: true });
    }
    if (eventType === "MEDIA_DECLINED" && data.request?.comment) {
      fields.push({ name: t("dm_field_reason"), value: data.request.comment, inline: false });
    }

    const dmEmbed = new EmbedBuilder()
      .setColor(meta.color)
      .setAuthor({ name: authorText })
      .setTitle(title)
      .setDescription(description)
      .setTimestamp();

    if (footerText) dmEmbed.setFooter({ text: footerText });
    if (fields.length > 0) dmEmbed.addFields(...fields);
    if (embed?.data?.thumbnail) setEmbedThumbnail(dmEmbed, embed.data.thumbnail.url);
    if (embed?.data?.image && eventType === "MEDIA_AVAILABLE") setEmbedImage(dmEmbed, embed.data.image.url);

    // Build DM-specific buttons via the per-event "DM" variant config.
    const tmdbId = ctx.tmdbId ?? data.media?.tmdbId;
    const imdbId = ctx.imdbId ?? null;
    const jellyfinItemId = ctx.jellyfinItemId ?? null;
    const dmButtons = buildButtons(eventType, mediaType, tmdbId, imdbId, jellyfinItemId, "DM");

    const dmOptions = { embeds: [dmEmbed] };
    if (dmButtons) dmOptions.components = Array.isArray(dmButtons) ? dmButtons : [dmButtons];

    await user.send({ ...dmOptions, ...ctx.options });
    logger.info(`[SEERR WEBHOOK] ✉️ Sent DM to Discord user ${discordId} for ${eventType} – "${title}"`);

    // Cross-source dedup: mark approval/decline DMs so the status poller and
    // the Discord approve/decline button handler skip duplicates. Goes through
    // the dispatcher so it also lands in the audit trail.
    if (
      eventType === "MEDIA_APPROVED" ||
      eventType === "MEDIA_AUTO_APPROVED" ||
      eventType === "MEDIA_DECLINED"
    ) {
      const realRequestId = data.request?.request_id;
      const reqId = realRequestId ?? tmdbId;
      // tmdbId alone is a weaker fallback key than Seerr's real request_id — two
      // genuinely separate requests for the same title (e.g. season 1 last
      // month, season 2 today) would collide under the default 48h TTL. Give
      // the fallback a short TTL: still comfortably longer than the status
      // poller's default 120s interval (so cross-source dedup still works),
      // but short enough to not block an unrelated future request.
      const ttlMs = realRequestId ? undefined : 30 * 60 * 1000;
      if (reqId) markApprovalDmSent({ eventType, requestId: reqId, source: "seerr-webhook", title, tmdbId, ttlMs });
    }
    return true;
  } catch (err) {
    logger.warn(`[SEERR WEBHOOK] Could not send DM to ${discordId}: ${err.message}`);
    return false;
  }
}

/**
 * Find the Discord ID for the user who made a Seerr request,
 * by looking up the Seerr user ID in USER_MAPPINGS.
 */
// Discord IDs are snowflakes: 17–20 digit numeric strings. Used to reject
// unrendered template placeholders and other junk before hitting the Discord API.
function isSnowflake(v) {
  return typeof v === "string" && /^\d{17,20}$/.test(v.trim());
}

export async function findDiscordIdForSeerrUser(data) {
  // First try: a real Discord ID embedded in the webhook payload. Discord IDs
  // are snowflakes (17–20 digit numeric strings). Crucially we must NOT accept
  // anything else here: Seerr leaves the {{requestedBy_settings_discordId}}
  // template placeholder UNRENDERED when the requester has no Discord ID set in
  // Seerr. Returning that literal string would (a) make client.users.fetch throw
  // "not snowflake" and (b) short-circuit the USER_MAPPINGS fallback entirely —
  // breaking DMs for everyone. So validate, and otherwise fall through.
  const payloadDiscordId = data.request?.requestedBy_settings_discordId;
  if (isSnowflake(payloadDiscordId)) {
    return payloadDiscordId.trim();
  }
  if (payloadDiscordId) {
    logger.warn(
      `[SEERR WEBHOOK] Ignoring non-snowflake requestedBy_settings_discordId ("${payloadDiscordId}") from the webhook payload — ` +
      "the requester has no Discord ID in Seerr, or the webhook JSON placeholder was not rendered. Falling back to USER_MAPPINGS."
    );
  }

  return findMappedDiscordId(data) ?? getListedDiscordId(data);
}

/**
 * Newer Seerr versions send a list instead, rendered as "id1,id2". It is only used
 * when it contains exactly one id: with several ids nobody knows which one is meant,
 * and a mapping made in the dashboard always comes first.
 */
function getListedDiscordId(data) {
  const ids = [data.request?.requestedBy_settings_discordIds ?? ""].flat()
    .flatMap((value) => String(value).split(",")).map((id) => id.trim()).filter(Boolean);
  const unique = [...new Set(ids)];
  if (unique.length === 1 && isSnowflake(unique[0])) return unique[0];
  if (unique.length > 1) {
    logger.warn(`[SEERR WEBHOOK] The requester has ${unique.length} Discord IDs in Seerr. Map one of them in dashboard Step 5 to receive DMs.`);
  }
  return null;
}

function findMappedDiscordId(data) {
  // Look up via USER_MAPPINGS by Seerr username or ID.
  // Match is case-insensitive and whitespace-trimmed because the Seerr webhook's
  // requestedBy_username and the stored display name often differ only in casing.
  try {
    const raw = process.env.USER_MAPPINGS;
    const mappings = typeof raw === "string" ? JSON.parse(raw) : (raw || []);

    if (!Array.isArray(mappings) || mappings.length === 0) {
      logger.warn(
        "[SEERR WEBHOOK] No mapped Discord user: no USER_MAPPINGS configured and the webhook payload carried no requestedBy_settings_discordId(s). " +
        "Map the requester in dashboard Step 5, or add {{requestedBy_settings_discordId}} to the Seerr webhook JSON."
      );
      return null;
    }

    const seerrUsername = data.request?.requestedBy_username;
    if (!seerrUsername) {
      logger.warn(
        "[SEERR WEBHOOK] No mapped Discord user: the webhook payload has no requestedBy_username (and no requestedBy_settings_discordId). " +
        "Update the Seerr webhook JSON template to include {{requestedBy_username}}."
      );
      return null;
    }

    const norm = (v) => String(v ?? "").trim().toLowerCase();
    const target = norm(seerrUsername);
    const match = mappings.find(
      (m) =>
        norm(m.seerrDisplayName) === target ||
        norm(m.seerrUsername) === target ||
        norm(m.seerrUserId) === target
    );

    if (match?.discordUserId && isSnowflake(String(match.discordUserId))) {
      logger.debug(`[SEERR WEBHOOK] Found Discord ID ${match.discordUserId} for Seerr user "${seerrUsername}"`);
      return String(match.discordUserId).trim();
    }
    if (match?.discordUserId) {
      logger.warn(`[SEERR WEBHOOK] USER_MAPPINGS entry for "${seerrUsername}" has an invalid discordUserId ("${match.discordUserId}") — not a Discord snowflake. Fix it in dashboard Step 5.`);
      return null;
    }

    const known = mappings
      .map((m) => m.seerrDisplayName || m.seerrUsername || m.seerrUserId)
      .filter(Boolean)
      .join(", ");
    logger.warn(
      `[SEERR WEBHOOK] No mapped Discord user: no USER_MAPPINGS entry matches Seerr requester "${seerrUsername}". ` +
      `Mapped Seerr users: [${known}]. The mapped name must equal the Seerr requestedBy_username (dashboard Step 5).`
    );
  } catch (e) {
    logger.warn("[SEERR WEBHOOK] USER_MAPPINGS lookup failed:", e.message);
  }

  return null;
}

// ─── Jellyfin Retry (Background) ─────────────────────────────────────────────

const RETRY_MAX_DELAY_SECONDS = 30 * 60;
const RETRY_MAX_DURATION_MS = 6 * 60 * 60 * 1000;
const UNKNOWN_MESSAGE = 10008;

/**
 * Keep looking for an item that was not found in Jellyfin when its notification
 * was sent. Waits retryDelay, then twice as long each time (up to 30 minutes), and
 * gives up after 6 hours. Once found, the message gets its "Watch Now" button or
 * moves to the right channel. It is never posted a second time.
 */
function scheduleJellyfinRetry(ctx) {
  const { retryDelay, tmdbId, mediaType, subject, channelId, usedFallback, messageId, canMove, hasWatchButton, buildMessage } = ctx;
  if (!messageId) return;
  const startedAt = Date.now();
  let delaySeconds = retryDelay;
  let posted = true; // false after the old message was deleted and before the new one is sent

  // The client is replaced when the bot restarts, e.g. after saving the settings.
  const getClient = () => (ctx.client?.isReady() ? ctx.client : botState.discordClient);

  const scheduleNext = () => {
    if (Date.now() + delaySeconds * 1000 - startedAt > RETRY_MAX_DURATION_MS) {
      logger.info(`[SEERR WEBHOOK] "${subject}" was not found in Jellyfin within 6 hours – the message stays as it is`);
      return;
    }
    logger.info(`[SEERR WEBHOOK] ⏳ Next Jellyfin lookup for "${subject}" in ${delaySeconds}s`);
    setTimeout(async () => {
      try {
        if (await tryUpdate()) return;
      } catch (err) {
        logger.warn(`[SEERR WEBHOOK] Could not update the message for "${subject}": ${err.message}`);
      }
      scheduleNext();
    }, delaySeconds * 1000).unref?.();
    delaySeconds = Math.max(retryDelay, Math.min(delaySeconds * 2, RETRY_MAX_DELAY_SECONDS));
  };

  // Returns true when nothing is left to do.
  const tryUpdate = async () => {
    const client = getClient();
    if (!client?.isReady()) return false;
    const itemId = await findVerifiedJellyfinItem(tmdbId, mediaType);
    if (!itemId) return false;

    let target = null;
    if (canMove) {
      target = await resolveChannelViaJellyfin(tmdbId, mediaType, itemId);
      if (!target && usedFallback) target = (await resolveChannelViaItemPath(itemId))?.channelId;
    }
    const move = !!target && target !== channelId;
    if (posted && !move && hasWatchButton) return true;

    const oldChannel = await client.channels.fetch(channelId);
    const newChannel = move ? await client.channels.fetch(target) : oldChannel;
    const newMessage = await buildMessage(itemId);

    if (posted) {
      try {
        const old = await oldChannel.messages.fetch(messageId);
        if (!move) {
          await old.edit({ components: newMessage.components });
          logger.info(`[SEERR WEBHOOK] ✏️ Watch-Now button added to "${subject}"`);
          return true;
        }
        await old.delete();
        posted = false;
      } catch (err) {
        if (err.code !== UNKNOWN_MESSAGE) throw err;
        logger.info(`[SEERR WEBHOOK] The message for "${subject}" was deleted in Discord – nothing to update`);
        return true;
      }
    }

    try {
      await newChannel.send(newMessage);
      logger.info(`[SEERR WEBHOOK] ✅ Moved "${subject}" to channel ${newChannel.id ?? target}`);
    } catch (err) {
      if (newChannel === oldChannel) throw err;
      logger.warn(`[SEERR WEBHOOK] Could not post "${subject}" in channel ${target} (${err.message}) – posting it in the previous channel again`);
      await oldChannel.send(newMessage);
    }
    return true;
  };

  scheduleNext();
}

// ─── Cleanup ──────────────────────────────────────────────────────────────────

setInterval(() => {
  const now = Date.now();
  let cleaned = 0;
  for (const [key, val] of tmdbCache.entries()) {
    if (now - val.timestamp > TMDB_CACHE_TTL) {
      tmdbCache.delete(key);
      cleaned++;
    }
  }
  if (cleaned > 0) logger.debug(`[SEERR WEBHOOK] Cleaned ${cleaned} stale TMDB cache entries`);
}, 60 * 60 * 1000);
