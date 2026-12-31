import { t, tNotif } from "../utils/botStrings.js";
import {
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
} from "discord.js";
import * as tmdbApi from "../api/tmdb.js";
import { jellyfinAuthHeaders } from "../api/jellyfin.js";
import { isValidUrl, isLikelyPublicUrl } from "../utils/url.js";
import { setEmbedImage, setEmbedThumbnail } from "../utils/embedImages.js";
import { parseButtonConfig } from "./helpers.js";
import { normalizeSeerrUrl } from "../utils/seerrUrl.js";
import logger from "../utils/logger.js";

let dailyRandomPickTimer = null;

/** Returns ms until the next occurrence of HH:MM today-or-tomorrow. */
function msUntilTime(hour, minute) {
  const now = new Date();
  const next = new Date();
  next.setHours(hour, minute, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next - now;
}

/** Stops both daily jobs of this module. */
export function stopDailyPicks() {
  clearTimeout(dailyRandomPickTimer);
  clearTimeout(dailyRecommendationTimer);
  dailyRandomPickTimer = null;
  dailyRecommendationTimer = null;
}

export function scheduleDailyRandomPick(client) {
  if (dailyRandomPickTimer) {
    clearTimeout(dailyRandomPickTimer);
    clearInterval(dailyRandomPickTimer);
    dailyRandomPickTimer = null;
  }

  const enabled = process.env.DAILY_RANDOM_PICK_ENABLED === "true";
  if (!enabled) return;

  const channelId = process.env.DAILY_RANDOM_PICK_CHANNEL_ID;
  if (!channelId) {
    logger.warn("Daily Random Pick is enabled but no channel is configured. Skipping.");
    return;
  }

  const timeStr = (process.env.DAILY_RANDOM_PICK_TIME || "").trim();
  const timeMatch = timeStr.match(/^([01]\d|2[0-3]):([0-5]\d)$/);

  if (timeMatch) {
    // ── Time-based scheduling ──────────────────────────────────────────────
    const hour   = parseInt(timeMatch[1], 10);
    const minute = parseInt(timeMatch[2], 10);

    const scheduleNext = () => {
      const delay = msUntilTime(hour, minute);
      logger.info(`📅 Daily Random Pick: next at ${timeStr} (in ${Math.round(delay / 60000)} min)`);
      dailyRandomPickTimer = setTimeout(async () => {
        await sendDailyRandomPick(client).catch((e) =>
          logger.error("Error sending daily random pick:", e)
        );
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  } else {
    // ── Interval-based scheduling (legacy) ────────────────────────────────
    const intervalMinutes = parseInt(process.env.DAILY_RANDOM_PICK_INTERVAL || "1440");
    if (intervalMinutes < 1) {
      logger.warn("Daily Random Pick interval must be at least 1 minute. Skipping.");
      return;
    }
    const intervalMs = intervalMinutes * 60 * 1000;
    logger.info(`📅 Daily Random Pick scheduled every ${intervalMinutes} minute${intervalMinutes !== 1 ? "s" : ""}`);

    // No immediate send here — scheduleDailyRandomPick() runs on every config
    // save (see jobScheduler.js), not just on bot start, so sending
    // immediately fired an unwanted notification on every "Save Settings"
    // click. The first real send now happens once intervalMs has elapsed,
    // matching the time-based branch above (which never sends immediately).
    dailyRandomPickTimer = setInterval(async () => {
      await sendDailyRandomPick(client);
    }, intervalMs);
  }
}

export async function sendDailyRandomPick(client) {
  try {
    const TMDB_API_KEY = process.env.TMDB_API_KEY;
    const channelId = process.env.DAILY_RANDOM_PICK_CHANNEL_ID;

    if (!TMDB_API_KEY || !channelId) return;

    const randomMedia = await tmdbApi.tmdbGetRandomMedia(TMDB_API_KEY);
    if (!randomMedia) {
      logger.warn("Could not fetch random media for daily pick");
      return;
    }

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel) {
      logger.warn(`Daily Random Pick channel not found: ${channelId}`);
      return;
    }

    const mediaType = randomMedia.media_type;
    const isMovie = mediaType === "movie";
    const title = isMovie ? randomMedia.title : randomMedia.name;
    const year = isMovie
      ? randomMedia.release_date?.slice(0, 4)
      : randomMedia.first_air_date?.slice(0, 4);
    const details = randomMedia.details || randomMedia;

    const emoji = isMovie ? "🎬" : "📺";
    const backdrop = randomMedia.backdrop_path
      ? `https://image.tmdb.org/t/p/w1280${randomMedia.backdrop_path}`
      : null;

    let overview = randomMedia.overview || t("no_description");
    if (overview.length > 300) {
      overview = overview.substring(0, 297) + "...";
    }

    const embed = new EmbedBuilder()
      .setAuthor({ name: tNotif("daily_random_pick", "NOTIF_TITLE_DAILY_RANDOM") })
      .setTitle(`${title}${year ? ` (${year})` : ""}`)
      .setDescription(overview)
      .setColor("#f5a962")
      .addFields({
        name: t("field_rating"),
        value: randomMedia.vote_average
          ? `⭐ ${randomMedia.vote_average.toFixed(1)}/10`
          : "N/A",
        inline: true,
      });

    if (details.genres && Array.isArray(details.genres)) {
      const genreNames = details.genres.map((g) => g.name).join(", ");
      if (genreNames) {
        embed.addFields({ name: t("label_genre"), value: genreNames, inline: true });
      }
    }

    if (backdrop && isValidUrl(backdrop)) {
      setEmbedImage(embed, backdrop);
    }

    const footerText = process.env.EMBED_FOOTER_TEXT;
    if (footerText) embed.setFooter({ text: footerText });

    const buttonComponents = [];
    const _showDR = parseButtonConfig("NOTIF_BUTTONS_DAILY_RANDOM");

    let imdbId = null;
    if (details.external_ids?.imdb_id) {
      imdbId = details.external_ids.imdb_id;
    }

    // Seerr media page (button comes BEFORE letterboxd/imdb to match other notifications)
    const seerrBase = normalizeSeerrUrl(process.env.SEERR_URL || "");
    if (_showDR("seerr") && seerrBase && randomMedia.id) {
      const seerrPageUrl = `${seerrBase}/${mediaType}/${randomMedia.id}`;
      if (isValidUrl(seerrPageUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_view_seerr"))
            .setURL(seerrPageUrl)
        );
      }
    }

    // YouTube trailer (best-effort fetch from TMDB)
    if (_showDR("trailer") && randomMedia.id && process.env.TMDB_API_KEY) {
      try {
        const trailerUrl = await tmdbApi.tmdbGetTrailer(randomMedia.id, mediaType, process.env.TMDB_API_KEY);
        if (trailerUrl && isValidUrl(trailerUrl)) {
          buttonComponents.push(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel(t("btn_trailer"))
              .setURL(trailerUrl)
          );
        }
      } catch (err) {
        logger.debug(`[Daily Random] trailer fetch failed: ${err.message}`);
      }
    }

    if (_showDR("letterboxd") && isMovie && imdbId) {
      const letterboxdUrl = `https://letterboxd.com/imdb/${imdbId}/`;
      if (isValidUrl(letterboxdUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_letterboxd"))
            .setURL(letterboxdUrl)
        );
      }
    }

    if (_showDR("imdb") && imdbId) {
      const imdbUrl = `https://www.imdb.com/title/${imdbId}/`;
      if (isValidUrl(imdbUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_imdb"))
            .setURL(imdbUrl)
        );
      }
    }

    buttonComponents.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Primary)
        .setLabel(t("btn_request"))
        .setCustomId(`request_random_${randomMedia.id}_${mediaType}`)
    );

    // Discord caps an action row at 5 buttons. Trim and warn rather than crash.
    const trimmed = buttonComponents.slice(0, 5);
    const button = new ActionRowBuilder().addComponents(trimmed);

    await channel.send({ embeds: [embed], components: [button] });

    logger.info(`Sent daily random pick: ${title} (${randomMedia.id} - ${mediaType})`);
  } catch (error) {
    logger.error(`Failed to send daily random pick: ${error.message}`);
  }
}

// ─── Daily Recommendation (from Jellyfin library) ─────────────────────────────

let dailyRecommendationTimer = null;

export function scheduleDailyRecommendation(client) {
  if (dailyRecommendationTimer) {
    clearTimeout(dailyRecommendationTimer);
    clearInterval(dailyRecommendationTimer);
    dailyRecommendationTimer = null;
  }

  const enabled = process.env.DAILY_RECOMMENDATION_ENABLED === "true";
  if (!enabled) return;

  const channelId = process.env.DAILY_RECOMMENDATION_CHANNEL_ID;
  if (!channelId) {
    logger.warn("[Daily Recommendation] Enabled but no channel configured. Skipping.");
    return;
  }

  const timeStr = (process.env.DAILY_RECOMMENDATION_TIME || "").trim();
  const timeMatch = timeStr.match(/^([01]\d|2[0-3]):([0-5]\d)$/);

  if (timeMatch) {
    // ── Time-based scheduling ──────────────────────────────────────────────
    const hour   = parseInt(timeMatch[1], 10);
    const minute = parseInt(timeMatch[2], 10);

    const scheduleNext = () => {
      const delay = msUntilTime(hour, minute);
      logger.info(`📅 Daily Recommendation: next at ${timeStr} (in ${Math.round(delay / 60000)} min)`);
      dailyRecommendationTimer = setTimeout(async () => {
        await sendDailyRecommendation(client).catch((e) =>
          logger.error("[Daily Recommendation] Error:", e)
        );
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  } else {
    // ── Interval-based scheduling (legacy) ────────────────────────────────
    const intervalMinutes = parseInt(process.env.DAILY_RECOMMENDATION_INTERVAL || "1440");
    const intervalMs = intervalMinutes * 60 * 1000;
    logger.info(`📅 Daily Recommendation scheduled every ${intervalMinutes} minute(s)`);

    // No immediate send here — scheduleDailyRecommendation() runs on every
    // config save (see jobScheduler.js), not just on bot start, so sending
    // immediately fired an unwanted notification on every "Save Settings"
    // click. The first real send now happens once intervalMs has elapsed,
    // matching the time-based branch above (which never sends immediately).
    dailyRecommendationTimer = setInterval(async () => {
      await sendDailyRecommendation(client);
    }, intervalMs);
  }
}

export async function sendDailyRecommendation(client) {
  try {
    const apiKey = process.env.JELLYFIN_API_KEY;
    const baseUrl = process.env.JELLYFIN_BASE_URL;
    const serverId = process.env.JELLYFIN_SERVER_ID;
    const channelId = process.env.DAILY_RECOMMENDATION_CHANNEL_ID;
    const tmdbApiKey = process.env.TMDB_API_KEY;

    if (!apiKey || !baseUrl || !channelId) {
      logger.warn("[Daily Recommendation] Missing Jellyfin config or channel ID");
      return;
    }

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel) {
      logger.warn(`[Daily Recommendation] Channel not found: ${channelId}`);
      return;
    }

    // Fetch random items from Jellyfin library
    const { default: axios } = await import("axios");
    const base = baseUrl.replace(/\/$/, "");

    // Get total count first
    const countRes = await axios.get(`${base}/Items`, {
      headers: jellyfinAuthHeaders(apiKey),
      params: {
        Recursive: true,
        IncludeItemTypes: "Movie,Series",
        Limit: 1,
      },
      timeout: 8000,
    });

    const total = countRes.data?.TotalRecordCount || 0;
    if (total === 0) {
      logger.warn("[Daily Recommendation] No items found in Jellyfin library");
      return;
    }

    // Pick a random starting index
    const startIndex = Math.floor(Math.random() * Math.max(1, total - 1));

    const itemsRes = await axios.get(`${base}/Items`, {
      headers: jellyfinAuthHeaders(apiKey),
      params: {
        Recursive: true,
        IncludeItemTypes: "Movie,Series",
        Fields: "Overview,Genres,ProviderIds,ProductionYear,CommunityRating",
        StartIndex: startIndex,
        Limit: 1,
      },
      timeout: 8000,
    });

    const item = itemsRes.data?.Items?.[0];
    if (!item) {
      logger.warn("[Daily Recommendation] Could not fetch random item from Jellyfin");
      return;
    }

    logger.info(`[Daily Recommendation] Picked: "${item.Name}" (${item.Type})`);

    const isMovie = item.Type === "Movie";
    const emoji = isMovie ? "🎬" : "📺";
    const year = item.ProductionYear;
    const tmdbId = item.ProviderIds?.Tmdb;
    const imdbId = item.ProviderIds?.Imdb;

    // Try to get backdrop from TMDB for better quality
    let backdropUrl = null;
    let posterUrl = null;

    // Some Jellyfin items (in particular collection/compilation entries) end up
    // with a stale or wrong ProviderIds.Tmdb value — e.g. a TMDB *collection* ID
    // that happens to collide with an unrelated movie/tv ID in TMDB's separate
    // movie/tv ID namespace. Blindly trusting it produced a Seerr link, poster
    // and overview for a completely different title while the Jellyfin "Watch
    // Now" link (built from Jellyfin's own item ID, not TMDB) stayed correct.
    // tmdbResolveJellyfinItem() cross-checks the release year and, if that's
    // inconclusive (a genuine collection has no release date at all — exactly
    // what a naive year-check would miss), also tries the collection endpoint.
    let tmdbOverview = null;
    let tmdbMismatch = false;
    let tmdbResolvedType = isMovie ? "movie" : "tv";
    if (tmdbId && tmdbApiKey) {
      const resolved = await tmdbApi.tmdbResolveJellyfinItem(tmdbId, tmdbResolvedType, tmdbApiKey, year, item.Name);
      if (!resolved) {
        tmdbMismatch = true;
        logger.warn(
          `[Daily Recommendation] TMDB id ${tmdbId} (${tmdbResolvedType}) on Jellyfin item "${item.Name}" (${year}) ` +
          `did not resolve to a matching movie/tv/collection — treating ProviderIds.Tmdb as unreliable ` +
          `for this item (skipping TMDB overview/poster/Seerr link).`
        );
      } else {
        tmdbResolvedType = resolved.type;
        const tmdb = resolved.data;
        if (tmdb.backdrop_path) backdropUrl = `https://image.tmdb.org/t/p/w1280${tmdb.backdrop_path}`;
        if (tmdb.poster_path) posterUrl = `https://image.tmdb.org/t/p/w500${tmdb.poster_path}`;
        if (tmdb.overview) tmdbOverview = tmdb.overview;
      }
    }

    // Fallback to Jellyfin backdrop — but only if the Jellyfin base looks
    // publicly reachable. A LAN/loopback URL can't be fetched by Discord's
    // image proxy and would just render as a broken/empty image, so we skip it
    // and let the TMDB poster thumbnail carry the embed instead.
    if (!backdropUrl && isLikelyPublicUrl(base)) {
      backdropUrl = `${base}/Items/${item.Id}/Images/Backdrop?maxWidth=1280`;
    }

    // Prefer TMDB overview (respects BOT_LANGUAGE) over Jellyfin text
    let overview = tmdbOverview || item.Overview || t("no_description");
    if (overview.length > 300) overview = overview.substring(0, 297) + "...";

    const genres = Array.isArray(item.Genres) ? item.Genres.join(", ") : "";
    const rating = item.CommunityRating ? `⭐ ${item.CommunityRating.toFixed(1)}/10` : "N/A";

    // Build Jellyfin Watch URL
    const watchUrl = serverId
      ? `${base}/web/index.html#!/details?id=${item.Id}&serverId=${serverId}`
      : null;

    const embed = new EmbedBuilder()
      .setAuthor({ name: tNotif("daily_recommendation", "NOTIF_TITLE_DAILY_RECOMMENDATION") })
      .setTitle(`${item.Name}${year ? ` (${year})` : ""}`)
      .setDescription(overview)
      .setColor("#1ec8a0")
      .setTimestamp();

    if (posterUrl) setEmbedThumbnail(embed, posterUrl);
    if (backdropUrl && isValidUrl(backdropUrl)) setEmbedImage(embed, backdropUrl);
    const recFooter = process.env.EMBED_FOOTER_TEXT;
    if (recFooter) embed.setFooter({ text: recFooter });

    const fields = [];
    if (genres) fields.push({ name: t("label_genre"), value: genres, inline: true });
    fields.push({ name: t("label_rating"), value: rating, inline: true });
    if (fields.length > 0) embed.addFields(...fields);

    // Buttons
    const buttonComponents = [];
    const _showRec = parseButtonConfig("NOTIF_BUTTONS_DAILY_RECOMMENDATION");

    if (_showRec("watch") && watchUrl && isValidUrl(watchUrl)) {
      buttonComponents.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(t("btn_watch_now_short"))
          .setURL(watchUrl)
      );
    }

    // Seerr media page — tmdbResolvedType is "movie"/"tv"/"collection" and
    // matches Seerr's own URL scheme (/movie/{id}, /tv/{id}, /collection/{id}).
    const seerrBase = normalizeSeerrUrl(process.env.SEERR_URL || "");
    if (_showRec("seerr") && seerrBase && tmdbId && !tmdbMismatch) {
      const seerrPageUrl = `${seerrBase}/${tmdbResolvedType}/${tmdbId}`;
      if (isValidUrl(seerrPageUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_view_seerr"))
            .setURL(seerrPageUrl)
        );
      }
    }

    // YouTube trailer (best-effort) — not applicable to collections.
    if (_showRec("trailer") && tmdbId && tmdbApiKey && !tmdbMismatch && tmdbResolvedType !== "collection") {
      try {
        const trailerUrl = await tmdbApi.tmdbGetTrailer(tmdbId, tmdbResolvedType, tmdbApiKey);
        if (trailerUrl && isValidUrl(trailerUrl)) {
          buttonComponents.push(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel(t("btn_trailer"))
              .setURL(trailerUrl)
          );
        }
      } catch (err) {
        logger.debug(`[Daily Recommendation] trailer fetch failed: ${err.message}`);
      }
    }

    if (_showRec("imdb") && imdbId) {
      const imdbUrl = `https://www.imdb.com/title/${imdbId}/`;
      if (isValidUrl(imdbUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_imdb"))
            .setURL(imdbUrl)
        );
      }
    }

    if (_showRec("letterboxd") && isMovie && imdbId) {
      const letterboxdUrl = `https://letterboxd.com/imdb/${imdbId}`;
      if (isValidUrl(letterboxdUrl)) {
        buttonComponents.push(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t("btn_letterboxd"))
            .setURL(letterboxdUrl)
        );
      }
    }

    // Discord caps an action row at 5 buttons.
    const trimmed = buttonComponents.slice(0, 5);
    const components = trimmed.length > 0
      ? [new ActionRowBuilder().addComponents(trimmed)]
      : [];

    await channel.send({ embeds: [embed], components });
    logger.info(`[Daily Recommendation] ✅ Sent recommendation: "${item.Name}"`);
  } catch (err) {
    logger.error("[Daily Recommendation] Failed:", err.message);
  }
}
