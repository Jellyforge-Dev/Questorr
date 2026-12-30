/**
 * Subscription poller — DMs subscribers when a new season of a series they
 * subscribed to appears in Jellyfin. Season count comes from Jellyfin (the user
 * chose "available in library" semantics), compared against the baseline stored
 * at subscribe time.
 *
 * Disabled unless SUBSCRIPTION_POLL_INTERVAL_MINUTES > 0. Default 60.
 */

import { allSeries, addKnownSeasons } from "../utils/subscriptionStore.js";
import { JellyfinUnavailableError } from "../api/jellyfin.js";
import { tmdbGetDetails } from "../api/tmdb.js";
import { getSeasons } from "../jellyfin/mediaIndex.js";
import { nonceFor } from "../utils/deliverOnce.js";
import { t } from "../utils/botStrings.js";
import logger from "../utils/logger.js";
import { botState } from "./botState.js";

const FIRST_CHECK_DELAY_MS = 60 * 1000;
const CANNOT_DM_USER = 50007;
const INVALID_MESSAGE = 50035;

let pollerTimer = null;
let firstCheckTimer = null;
let checking = false;

/**
 * One pass over all subscriptions: DM about every season the user does not know
 * yet. A subscription without known seasons gets them silently first. Nothing is
 * changed while Jellyfin cannot be read.
 */
export async function checkNewSeasons(client) {
  if (!client || checking) return;
  const apiKey = process.env.JELLYFIN_API_KEY;
  const baseUrl = process.env.JELLYFIN_BASE_URL;
  if (!apiKey || !baseUrl) return;

  checking = true;
  const seasonsBySeries = new Map(); // several users may follow the same series
  try {
    for (const sub of allSeries()) {
      try {
        if (!seasonsBySeries.has(sub.tmdbId)) {
          seasonsBySeries.set(sub.tmdbId, await getSeasons(sub.tmdbId, apiKey, baseUrl, {
            known: sub.seasons,
            getDetails: () => tmdbGetDetails(sub.tmdbId, "tv", process.env.TMDB_API_KEY).catch(() => null),
          }));
        }
        await checkSubscription(client, sub, seasonsBySeries.get(sub.tmdbId));
      } catch (err) {
        if (err instanceof JellyfinUnavailableError) {
          logger.warn(`[Subscriptions] Jellyfin is not available (${err.message}) – trying again at the next check`);
          return;
        }
        logger.warn(`[Subscriptions] check failed for "${sub.title}" (${sub.tmdbId}): ${err.message}`);
      }
    }
  } finally {
    checking = false;
  }
}

/**
 * The same buttons as in the DM for an available request, or null. A single new
 * season is linked directly, several ones by their series.
 */
async function buildSeasonButtons(sub, added) {
  try {
    const { buildButtons } = await import("../../seerrWebhook.js");
    const details = await tmdbGetDetails(sub.tmdbId, "tv", process.env.TMDB_API_KEY).catch(() => null);
    const itemId = added.length === 1 ? added[0].id : added[0].seriesId;
    return buildButtons("MEDIA_AVAILABLE", "tv", sub.tmdbId, details?.external_ids?.imdb_id, itemId, "DM");
  } catch (err) {
    logger.warn(`[Subscriptions] No buttons for "${sub.title}": ${err.message}`);
    return null;
  }
}

/** Send the DM; without buttons if Discord does not accept them. */
async function sendSeasonDm(user, sub, added) {
  const numbers = added.map((season) => season.number).join(", ");
  const message = {
    content: t("subscribe_new_season_dm", { title: sub.title || `TMDB ${sub.tmdbId}`, season: numbers }),
    ...nonceFor(`subscription|${sub.discordUserId}|${sub.tmdbId}|${numbers}`),
  };
  const buttons = await buildSeasonButtons(sub, added);
  if (!buttons) return user.send(message);
  try {
    return await user.send({ ...message, components: [buttons].flat() });
  } catch (err) {
    // Any other error may mean that the message has arrived nevertheless.
    if (err.code !== INVALID_MESSAGE) throw err;
    logger.warn(`[Subscriptions] Discord rejected the buttons for "${sub.title}", sending the DM without them: ${err.message}`);
    return user.send(message);
  }
}

async function checkSubscription(client, sub, seasons) {
  if (!sub.seasons) {
    // Had seasons before but is gone now: wait until it can be compared again.
    if (!seasons && sub.seasonCount > 0) return;
    addKnownSeasons(sub.discordUserId, sub.tmdbId, (seasons || []).map((season) => season.number));
    logger.info(`[Subscriptions] "${sub.title}": ${seasons?.length ?? 0} existing season(s) recorded without a DM`);
    return;
  }

  const added = (seasons || []).filter((season) => !sub.seasons.includes(season.number));
  if (added.length === 0) return;
  const numbers = added.map((season) => season.number);

  const user = await client.users.fetch(sub.discordUserId);
  try {
    await sendSeasonDm(user, sub, added);
    logger.info(`[Subscriptions] New season ${numbers.join(", ")} of "${sub.title}" → DM to ${sub.discordUserId}`);
  } catch (err) {
    if (err.code !== CANNOT_DM_USER) throw err;
    logger.warn(`[Subscriptions] ${sub.discordUserId} does not accept DMs – season ${numbers.join(", ")} of "${sub.title}" not delivered`);
  }
  addKnownSeasons(sub.discordUserId, sub.tmdbId, numbers);
}

export function startSubscriptionPoller() {
  stopSubscriptionPoller();
  const minutes = parseInt(process.env.SUBSCRIPTION_POLL_INTERVAL_MINUTES || "60", 10);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    logger.info("[Subscriptions] Poller disabled (SUBSCRIPTION_POLL_INTERVAL_MINUTES=0)");
    return;
  }
  logger.info(`[Subscriptions] Poller starting — every ${minutes} min`);
  const check = () => {
    checkNewSeasons(botState.discordClient).catch((err) =>
      logger.warn(`[Subscriptions] Poll error: ${err.message}`)
    );
  };
  firstCheckTimer = setTimeout(check, FIRST_CHECK_DELAY_MS);
  pollerTimer = setInterval(check, minutes * 60 * 1000);
  firstCheckTimer.unref?.();
  pollerTimer.unref?.();
}

export function stopSubscriptionPoller() {
  clearTimeout(firstCheckTimer);
  clearInterval(pollerTimer);
  firstCheckTimer = null;
  pollerTimer = null;
}
