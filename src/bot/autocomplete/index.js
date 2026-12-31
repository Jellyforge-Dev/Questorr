import * as tmdbApi from "../../api/tmdb.js";
import * as seerrApi from "../../api/seerr.js";
import { getSeerrUrl, getSeerrApiKey, getTmdbApiKey } from "../helpers.js";
import { getSeriesByUser } from "../../utils/subscriptionStore.js";
import { searchJellyfinByName } from "../../api/jellyfin.js";
import logger from "../../utils/logger.js";

// Discord accepts an answer for 3 seconds. The rest is for the way to Discord.
const ANSWER_AFTER_MS = 2000;
const DETAILS_UNTIL_MS = 1500;
const ERROR_REASONS = {
  10062: "it arrived too late",
  40060: "Discord already has an answer",
};

// Latest input per user and command, to skip details nobody will look at.
const latestInput = new Map();

/** Result of `promise`, or `fallback` if it takes longer than `ms`. */
async function within(ms, promise, fallback) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, ms), fallback); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ─── Shared: build rich autocomplete choices from TMDB items ──────────────────
// Titles whose details are missing or late are shown without the extra info.
async function buildDetailedChoices(items, request) {
  const loadDetails = request.isLatest() && request.elapsed() < DETAILS_UNTIL_MS;
  return Promise.all(
    items.map(async (item) => {
      try {
        const details = loadDetails && await within(
          DETAILS_UNTIL_MS - request.elapsed(),
          tmdbApi.tmdbGetDetails(item.id, item.media_type, getTmdbApiKey()),
          null
        );
        if (!details) return basicChoice(item);

        const emoji = item.media_type === "movie" ? "🎬" : "📺";
        const date = item.release_date || item.first_air_date || "";
        const year = date ? ` (${date.slice(0, 4)})` : "";

        let extraInfo = "";
        if (item.media_type === "movie") {
          const director = details.credits?.crew?.find(
            (c) => c.job === "Director"
          );
          const directorName = director ? director.name : null;
          const runtime = details.runtime;
          const hours = runtime ? Math.floor(runtime / 60) : 0;
          const minutes = runtime ? runtime % 60 : 0;
          const runtimeStr = runtime ? `${hours}h ${minutes}m` : null;

          if (directorName && runtimeStr) {
            extraInfo = ` — directed by ${directorName} — runtime: ${runtimeStr}`;
          } else if (directorName) {
            extraInfo = ` — directed by ${directorName}`;
          } else if (runtimeStr) {
            extraInfo = ` — runtime: ${runtimeStr}`;
          }
        } else {
          const creator = details.created_by?.[0]?.name;
          const seasonCount = details.number_of_seasons;
          const seasonStr = seasonCount
            ? `${seasonCount} season${seasonCount > 1 ? "s" : ""}`
            : null;

          if (creator && seasonStr) {
            extraInfo = ` — created by ${creator} — ${seasonStr}`;
          } else if (creator) {
            extraInfo = ` — created by ${creator}`;
          } else if (seasonStr) {
            extraInfo = ` — ${seasonStr}`;
          }
        }

        let fullName = `${emoji} ${item.title || item.name}${year}${extraInfo}`;
        if (fullName.length > 98) {
          fullName = fullName.substring(0, 95) + "...";
        }

        return { name: fullName, value: `${item.id}|${item.media_type}` };
      } catch {
        return basicChoice(item);
      }
    })
  );
}

function basicChoice(item) {
  const emoji = item.media_type === "movie" ? "🎬" : "📺";
  const date = item.release_date || item.first_air_date || "";
  const year = date ? ` (${date.slice(0, 4)})` : "";
  let basicName = `${emoji} ${item.title || item.name}${year}`;
  if (basicName.length > 98) {
    basicName = basicName.substring(0, 95) + "...";
  }
  return { name: basicName, value: `${item.id}|${item.media_type}` };
}

// ─── Tag Autocomplete ─────────────────────────────────────────────────────────
async function getTagChoices(focusedValue) {
  const allTags = await seerrApi.fetchTags(getSeerrUrl(), getSeerrApiKey());

  const filteredTags = Array.isArray(allTags)
    ? allTags.filter((tag) => {
      const label = tag.label || tag.name || "";
      return label.toLowerCase().includes(focusedValue.toLowerCase());
    })
    : [];

  const uniqueTags = [];
  const seenLabels = new Set();

  for (const tag of filteredTags) {
    const label = tag.label || tag.name;
    if (label && !seenLabels.has(label)) {
      seenLabels.add(label);
      uniqueTags.push({ name: label, value: label });
    }
  }

  return uniqueTags.slice(0, 25);
}

// ─── Quality Profile Autocomplete ─────────────────────────────────────────────
async function getQualityChoices(interaction, focusedValue) {
  const titleOption = interaction.options.getString("title");
  let mediaType = null;

  if (titleOption && titleOption.includes("|")) {
    const parts = titleOption.split("|");
    mediaType = parts[1];
  }

  const serverOption = interaction.options.getString("server");
  let selectedServerId = null;

  if (serverOption && serverOption.includes("|")) {
    const parts = serverOption.split("|");
    const parsedServerId = parseInt(parts[0], 10);

    if (!isNaN(parsedServerId)) {
      selectedServerId = parsedServerId;
    } else {
      logger.warn(
        `Invalid server option in autocomplete - non-numeric serverId: ${parts[0]}`
      );
    }
  }

  const allProfiles = await seerrApi.fetchQualityProfiles(
    getSeerrUrl(),
    getSeerrApiKey()
  );

  const filteredProfiles = allProfiles.filter((profile) => {
    const name = profile.name || "";
    const matchesSearch = name
      .toLowerCase()
      .includes(focusedValue.toLowerCase());

    let matchesType = true;
    if (mediaType) {
      matchesType =
        (mediaType === "movie" && profile.type === "radarr") ||
        (mediaType === "tv" && profile.type === "sonarr");
    }

    let matchesServer = true;
    if (selectedServerId !== null) {
      matchesServer = profile.serverId === selectedServerId;
    }

    return matchesSearch && matchesType && matchesServer;
  });

  const uniqueProfiles = [];
  const seenNames = new Set();

  for (const profile of filteredProfiles) {
    const displayName = `${profile.name} (${profile.serverName})`;
    const key = `${profile.id}-${profile.serverId}`;
    if (!seenNames.has(key)) {
      seenNames.add(key);
      uniqueProfiles.push({
        name:
          displayName.length > 100
            ? displayName.substring(0, 97) + "..."
            : displayName,
        value: `${profile.id}|${profile.serverId}|${profile.type}`,
      });
    }
  }

  return uniqueProfiles.slice(0, 25);
}

// ─── Server Autocomplete ──────────────────────────────────────────────────────
async function getServerChoices(interaction, focusedValue) {
  const titleOption = interaction.options.getString("title");
  let mediaType = null;

  if (titleOption && titleOption.includes("|")) {
    const parts = titleOption.split("|");
    mediaType = parts[1];
  }

  const allServers = await seerrApi.fetchServers(
    getSeerrUrl(),
    getSeerrApiKey()
  );

  const filteredServers = allServers.filter((server) => {
    const name = server.name || "";
    const matchesSearch = name
      .toLowerCase()
      .includes(focusedValue.toLowerCase());

    if (mediaType) {
      const matchesType =
        (mediaType === "movie" && server.type === "radarr") ||
        (mediaType === "tv" && server.type === "sonarr");
      return matchesSearch && matchesType;
    }

    return matchesSearch;
  });

  const serverChoices = filteredServers.map((server) => {
    const typeEmoji = server.type === "radarr" ? "🎬" : "📺";
    const displayName = `${typeEmoji} ${server.name}${server.isDefault ? " (default)" : ""}`;
    return {
      name:
        displayName.length > 100
          ? displayName.substring(0, 97) + "..."
          : displayName,
      value: `${server.id}|${server.type}`,
    };
  });

  return serverChoices.slice(0, 25);
}

// ─── Trending Autocomplete ────────────────────────────────────────────────────
async function getTrendingChoices(focusedValue, request) {
  const trendingResults = await tmdbApi.tmdbGetTrending(getTmdbApiKey());
  const filtered = trendingResults
    .filter((r) => r.media_type === "movie" || r.media_type === "tv")
    .filter((r) => {
      const title = r.title || r.name || "";
      return title.toLowerCase().includes(focusedValue.toLowerCase());
    })
    .slice(0, 10);

  return buildDetailedChoices(filtered, request);
}

// ─── Status Autocomplete ──────────────────────────────────────────────────────
async function getStatusChoices(focusedValue) {
  if (!focusedValue) return [];
  const results = await tmdbApi.tmdbSearch(focusedValue, getTmdbApiKey());
  const choices = results.slice(0, 10).map((r) => {
    const title = r.title || r.name || "Unknown";
    const year = r.release_date?.slice(0, 4) || r.first_air_date?.slice(0, 4) || "";
    const typeEmoji = r.media_type === "movie" ? "🎬" : "📺";
    const label = `${typeEmoji} ${title}${year ? ` (${year})` : ""}`;
    return {
      name: label.length > 100 ? label.substring(0, 97) + "..." : label,
      value: `${r.id}|${r.media_type}|${title}`,
    };
  });
  return choices;
}

// /report: suggest only titles that actually exist on the Jellyfin server, so
// users can't open issues on content that isn't there.
async function getReportChoices(interaction, focusedValue) {
  if (!focusedValue || focusedValue.trim().length < 2) return [];
  const apiKey = process.env.JELLYFIN_API_KEY;
  const baseUrl = process.env.JELLYFIN_BASE_URL;
  if (!apiKey || !baseUrl) return [];
  const sub = interaction.options.getSubcommand(false);
  const typeFilter = sub === "movie" ? "movie" : sub === "series" ? "tv" : null;
  const results = await searchJellyfinByName(focusedValue, apiKey, baseUrl, 25, typeFilter);
  const choices = results.slice(0, 10).map((r) => {
    const typeEmoji = r.type === "movie" ? "🎬" : "📺";
    const label = `${typeEmoji} ${r.name}${r.year ? ` (${r.year})` : ""}`;
    return {
      name: label.length > 100 ? label.substring(0, 97) + "..." : label,
      value: `${r.tmdbId}|${r.type}|${r.name}`,
    };
  });
  return choices;
}

// ─── Default Search Autocomplete ──────────────────────────────────────────────
async function getSearchChoices(focusedValue, request) {
  // Min-length guard: Discord fires autocomplete on every keystroke. Querying
  // TMDB for 1-char input wastes calls and returns noise — wait for 2+ chars.
  if (!focusedValue || focusedValue.trim().length < 2) return [];

  const results = await tmdbApi.tmdbSearch(focusedValue, getTmdbApiKey());
  const filtered = results
    .filter((r) => r.media_type === "movie" || r.media_type === "tv")
    .slice(0, 10);

  return buildDetailedChoices(filtered, request);
}

// TV-only autocomplete for /subscribe series (subscribing to a movie makes no sense).
async function getSeriesChoices(focusedValue, request) {
  if (!focusedValue || focusedValue.trim().length < 2) return [];
  const results = await tmdbApi.tmdbSearch(focusedValue, getTmdbApiKey());
  const filtered = results.filter((r) => r.media_type === "tv").slice(0, 10);
  return buildDetailedChoices(filtered, request);
}

// Autocomplete for /subscribe remove — lists only the caller's own subscriptions.
async function getSubscriptionRemoveChoices(interaction, focusedValue) {
  const q = (focusedValue || "").toLowerCase();
  const choices = getSeriesByUser(interaction.user.id)
    .filter((s) => !q || (s.title || "").toLowerCase().includes(q))
    .slice(0, 25)
    .map((s) => ({ name: (s.title || `TMDB ${s.tmdbId}`).slice(0, 100), value: `${s.tmdbId}|tv|${s.title || ""}`.slice(0, 100) }));
  return choices;
}

// ─── Genre Autocomplete ──────────────────────────────────────────────────────
async function getGenreChoices(interaction, focusedValue) {
  const mediaType = interaction.options.getString("type") || "movie";
  const genres = await tmdbApi.tmdbGetGenres(getTmdbApiKey(), mediaType);

  const filtered = genres
    .filter((g) => g.name.toLowerCase().includes(focusedValue.toLowerCase()))
    .slice(0, 25)
    .map((g) => ({
      name: g.name,
      value: String(g.id),
    }));

  return filtered;
}

// ─── Person/Cast Autocomplete ────────────────────────────────────────────────
async function getPersonChoices(focusedValue) {
  if (!focusedValue) return [];
  const results = await tmdbApi.tmdbSearchPerson(focusedValue, getTmdbApiKey());
  const choices = results.slice(0, 10).map((p) => {
    const knownFor = p.known_for?.slice(0, 2).map(k => k.title || k.name).join(", ") || "";
    let label = p.name;
    if (knownFor) label += ` — ${knownFor}`;
    if (label.length > 100) label = label.substring(0, 97) + "...";
    return { name: label, value: String(p.id) };
  });
  return choices;
}

// ─── Main autocomplete dispatcher ─────────────────────────────────────────────
async function getChoices(interaction, request) {
  const focusedOption = interaction.options.getFocused(true);
  const focusedValue = focusedOption.value;

  // Route by option name first (shared across commands)
  if (focusedOption.name === "tag") return getTagChoices(focusedValue);
  if (focusedOption.name === "quality") return getQualityChoices(interaction, focusedValue);
  if (focusedOption.name === "server") return getServerChoices(interaction, focusedValue);
  if (focusedOption.name === "genre") return getGenreChoices(interaction, focusedValue);

  // Route by command name
  if (interaction.commandName === "trending") return getTrendingChoices(focusedValue, request);
  if (interaction.commandName === "status") return getStatusChoices(focusedValue);
  if (interaction.commandName === "report") return getReportChoices(interaction, focusedValue);
  if (interaction.commandName === "cast") return getPersonChoices(focusedValue);
  if (interaction.commandName === "subscribe") {
    return interaction.options.getSubcommand() === "remove"
      ? getSubscriptionRemoveChoices(interaction, focusedValue)
      : getSeriesChoices(focusedValue, request);
  }

  // Default: search autocomplete (used by /search, /request, /collection)
  return getSearchChoices(focusedValue, request);
}

/**
 * Answers every interaction exactly once and in time, with whatever is known by
 * then. A lookup that takes longer continues and fills the cache for the next
 * input. After a failed answer there is no second one: it could only fail too.
 */
export async function handleAutocomplete(interaction) {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const inputKey = `${interaction.user?.id}|${interaction.commandName}`;
  const input = Symbol(inputKey);
  latestInput.set(inputKey, input);
  const request = { elapsed, isLatest: () => latestInput.get(inputKey) === input };

  let choices = [];
  try {
    choices = await within(ANSWER_AFTER_MS, getChoices(interaction, request), null);
    if (!choices) {
      logger.warn(`[Autocomplete] /${interaction.commandName}: no result after ${ANSWER_AFTER_MS} ms, sending an empty list`);
    }
  } catch (err) {
    logger.error(`[Autocomplete] /${interaction.commandName}: lookup failed:`, err);
  }
  if (request.isLatest()) latestInput.delete(inputKey);

  try {
    await interaction.respond((choices || []).map(({ name, value }) => ({ name: name.slice(0, 100), value: value.slice(0, 100) })));
  } catch (err) {
    const reason = ERROR_REASONS[err.code] || "Discord did not accept it";
    logger.warn(`[Autocomplete] /${interaction.commandName}: answer after ${elapsed()} ms failed, ${reason}: ${err.message}`);
  }
}
