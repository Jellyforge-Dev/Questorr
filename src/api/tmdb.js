/**
 * TMDB (The Movie Database) API Client
 * Handles all TMDB API interactions with caching
 */

import axios from "axios";
import cache from "../utils/cache.js";
import logger from "../utils/logger.js";
import { TIMEOUTS } from "../lib/constants.js";
import { withRetry } from "../utils/axiosRetry.js";
import { coalesce } from "../utils/coalesce.js";

/** Map BOT_LANGUAGE to TMDB locale code */
export function getTmdbLanguage() {
  const lang = (process.env.BOT_LANGUAGE || "en").toLowerCase();
  const map = { en: "en-US", de: "de-DE", sv: "sv-SE", fr: "fr-FR", es: "es-ES", pt_br: "pt-BR", it: "it-IT", nl: "nl-NL", pt: "pt-PT", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN", ru: "ru-RU", pl: "pl-PL", da: "da-DK", no: "no-NO", fi: "fi-FI", cs: "cs-CZ", hu: "hu-HU", ro: "ro-RO", tr: "tr-TR" };
  return map[lang] || "en-US";
}

/**
 * Search for movies and TV shows
 * @param {string} query - Search query
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Array>} Search results
 */
export async function tmdbSearch(query, apiKey) {
  // Check cache first
  const cached = cache.tmdbSearch(query);
  if (cached) {
    return cached;
  }

  // Fetch from API
  const url = "https://api.themoviedb.org/3/search/multi";
  const language = getTmdbLanguage();
  return coalesce(`tmdb-search|${language}|${query.toLowerCase().trim()}`, async () => {
    try {
      const res = await withRetry(
        () => axios.get(url, {
          params: { api_key: apiKey, query, include_adult: false, page: 1, language },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: `TMDB search "${query}"` }
      );
      const results = res.data.results || [];
      cache.tmdbSearch(query, results);
      return results;
    } catch (err) {
      logger.error(`TMDB search failed for query "${query}": ${err.message}`);
      throw err;
    }
  });
}

/**
 * Get trending movies and TV shows
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Array>} Trending results
 */
export async function tmdbGetTrending(apiKey) {
  // Check cache first
  const cached = cache.tmdbTrending();
  if (cached) {
    return cached;
  }

  // Fetch from API
  const url = "https://api.themoviedb.org/3/trending/all/week";
  const language = getTmdbLanguage();
  return coalesce(`tmdb-trending|${language}`, async () => {
    try {
      const res = await withRetry(
        () => axios.get(url, {
          params: { api_key: apiKey, language },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: "TMDB trending" }
      );
      const results = res.data.results || [];
      cache.tmdbTrending(results);
      return results;
    } catch (err) {
      logger.error(`TMDB trending fetch failed: ${err.message}`);
      throw err;
    }
  });
}

/**
 * Get detailed information about a movie or TV show
 * @param {number} id - TMDB ID
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Object>} Media details
 */
export async function tmdbGetDetails(id, mediaType, apiKey) {
  // Check cache first
  const cached = cache.tmdbDetails(id, mediaType);
  if (cached) {
    return cached;
  }

  // Fetch from API
  const url =
    mediaType === "movie"
      ? `https://api.themoviedb.org/3/movie/${id}`
      : `https://api.themoviedb.org/3/tv/${id}`;
  const language = getTmdbLanguage();
  return coalesce(`tmdb-details|${language}|${mediaType}|${id}`, async () => {
    try {
      const res = await withRetry(
        () => axios.get(url, {
          params: {
            api_key: apiKey,
            language,
            append_to_response: mediaType === "movie"
              ? "images,credits,external_ids,release_dates,watch/providers"
              : "images,credits,external_ids,content_ratings,watch/providers",
          },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: `TMDB details ${mediaType}/${id}` }
      );
      const details = res.data;
      cache.tmdbDetails(id, mediaType, details);
      return details;
    } catch (err) {
      logger.error(`TMDB details fetch failed for ${mediaType} ${id}: ${err.message}`);
      throw err;
    }
  });
}

/**
 * Get similar movies or TV shows
 * @param {number} id - TMDB ID
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Array>} Similar titles
 */
export async function tmdbGetSimilar(id, mediaType, apiKey) {
  const endpoint = mediaType === "movie"
    ? `https://api.themoviedb.org/3/movie/${id}/recommendations`
    : `https://api.themoviedb.org/3/tv/${id}/recommendations`;
  try {
    const res = await withRetry(
      () => axios.get(endpoint, {
        params: {
          api_key: apiKey,
          language: getTmdbLanguage(),
          page: 1,
        },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB recommendations ${mediaType}/${id}` }
    );
    return res.data?.results || [];
  } catch (err) {
    logger.error(`TMDB recommendations fetch failed for ${mediaType} ${id}: ${err.message}`);
    return [];
  }
}

/**
 * Get genre/keyword-based "similar titles" — distinct from the
 * personalised "recommendations" endpoint above. Used by /similar.
 *
 * TMDB exposes a separate `/similar` endpoint that performs cluster
 * analysis on shared keywords/genres, which yields different (and
 * usually broader) results than `/recommendations`.
 */
export async function tmdbGetSimilarTitles(id, mediaType, apiKey) {
  const endpoint = mediaType === "movie"
    ? `https://api.themoviedb.org/3/movie/${id}/similar`
    : `https://api.themoviedb.org/3/tv/${id}/similar`;
  try {
    const res = await withRetry(
      () => axios.get(endpoint, {
        params: {
          api_key: apiKey,
          language: getTmdbLanguage(),
          page: 1,
        },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB similar ${mediaType}/${id}` }
    );
    return res.data?.results || [];
  } catch (err) {
    logger.error(`TMDB similar fetch failed for ${mediaType} ${id}: ${err.message}`);
    return [];
  }
}

/**
 * Get external IDs (IMDb) for a movie or TV show
 * @param {number} id - TMDB ID
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<string|null>} IMDb ID
 */
export async function tmdbGetExternalImdb(id, mediaType, apiKey) {
  // Check cache first
  const cached = cache.tmdbExternalIds(id, mediaType);
  if (cached) {
    return cached;
  }

  // Fetch from API
  const url =
    mediaType === "movie"
      ? `https://api.themoviedb.org/3/movie/${id}/external_ids`
      : `https://api.themoviedb.org/3/tv/${id}/external_ids`;
  try {
    const res = await withRetry(
      () => axios.get(url, {
        params: { api_key: apiKey },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB external IDs ${mediaType}/${id}` }
    );
    const imdbId = res.data.imdb_id || null;
    cache.tmdbExternalIds(id, mediaType, imdbId);
    return imdbId;
  } catch (err) {
    logger.error(`TMDB external IDs fetch failed for ${mediaType} ${id}: ${err.message}`);
    throw err;
  }
}

/**
 * Get the TVDB ID for a TV show from TMDB external IDs.
 * Sonarr indexes series by TVDB ID, not TMDB — this resolver lets us bridge
 * the gap when looking up a series rootFolder from Sonarr directly.
 *
 * @param {number} tmdbId - TMDB ID of a TV series
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<number|null>} TVDB ID or null if not available
 */
export async function tmdbGetExternalTvdb(tmdbId, apiKey) {
  try {
    const res = await withRetry(
      () => axios.get(`https://api.themoviedb.org/3/tv/${tmdbId}/external_ids`, {
        params: { api_key: apiKey },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB external TVDB tv/${tmdbId}` }
    );
    return res.data?.tvdb_id || null;
  } catch (err) {
    logger.warn(`TMDB external TVDB fetch failed for tv/${tmdbId}: ${err.message}`);
    return null;
  }
}

/**
 * Find the best backdrop image for a media item
 * @param {Object} details - Media details object
 * @returns {string|null} Backdrop path
 */
export function findBestBackdrop(details) {
  if (details.images?.backdrops?.length > 0) {
    const englishBackdrop = details.images.backdrops.find(
      (b) => b.iso_639_1 === "en"
    );
    if (englishBackdrop) return englishBackdrop.file_path;
  }
  return details.backdrop_path;
}

// Cache for recently picked media to avoid duplicates
const recentlyPickedMedia = new Set();
const MAX_RECENT = 20; // Remember last 20 picks

/**
 * Get a smart random media recommendation
 * Uses multiple strategies to ensure variety and avoid duplicates
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Object>} Random media item with details
 */
export async function tmdbGetRandomMedia(apiKey) {
  try {
    if (!apiKey) return null;

    const strategies = ["trending", "upcoming", "discover-variety", "discover-niche"];
    const strategy = strategies[Math.floor(Math.random() * strategies.length)];

    let results = [];

    try {
      if (strategy === "trending") {
        results = await getTrendingMedia(apiKey);
      } else if (strategy === "upcoming") {
        results = await getUpcomingMedia(apiKey);
      } else if (strategy === "discover-variety") {
        results = await getDiscoverVarietyMedia(apiKey);
      } else if (strategy === "discover-niche") {
        results = await getDiscoverNicheMedia(apiKey);
      }
    } catch (err) {
      // Strategy failed, fallback below
    }

    if (results.length === 0) {
      results = await tmdbGetTrending(apiKey);
    }

    const validResults = results.filter(
      (r) => r.media_type === "movie" || r.media_type === "tv"
    );

    if (validResults.length === 0) return null;

    const freshResults = validResults.filter((r) => !recentlyPickedMedia.has(`${r.id}-${r.media_type}`));
    let candidateResults = freshResults.length > 0 ? freshResults : validResults;
    candidateResults = candidateResults.sort(() => Math.random() - 0.5);

    const randomItem = candidateResults[0];
    if (!randomItem) return null;

    const mediaKey = `${randomItem.id}-${randomItem.media_type}`;
    recentlyPickedMedia.add(mediaKey);
    if (recentlyPickedMedia.size > MAX_RECENT) {
      const firstKey = recentlyPickedMedia.values().next().value;
      recentlyPickedMedia.delete(firstKey);
    }

    try {
      const details = await tmdbGetDetails(
        randomItem.id,
        randomItem.media_type,
        apiKey
      );
      return {
        ...randomItem,
        details,
      };
    } catch (err) {
      return randomItem;
    }
  } catch (error) {
    logger.debug(`Error getting random media: ${error.message}`);
    return null;
  }
}

async function getTrendingMedia(apiKey) {
  try {
    const trendingResults = await tmdbGetTrending(apiKey);
    if (trendingResults.length > 10) {
      const startIdx = Math.floor(Math.random() * Math.max(1, trendingResults.length - 10));
      return trendingResults.slice(startIdx, startIdx + 15);
    }
    return trendingResults;
  } catch (error) {
    return [];
  }
}

async function getUpcomingMedia(apiKey) {
  try {
    const mediaType = Math.random() < 0.5 ? "movie" : "tv";
    const url = `https://api.themoviedb.org/3/${mediaType}/${mediaType === "movie" ? "upcoming" : "on_the_air"}`;
    
    const res = await axios.get(url, {
      params: {
        api_key: apiKey,
        language: getTmdbLanguage(),
        page: Math.floor(Math.random() * 3) + 1,
      },
      timeout: TIMEOUTS.TMDB_API,
    });

    return (res.data.results || []).map((r) => ({
      ...r,
      media_type: mediaType,
    }));
  } catch (error) {
    logger.debug(`Upcoming fetch failed: ${error.message}`);
    return [];
  }
}

/**
 * Get upcoming movies and on-the-air TV shows from TMDB
 * @param {string} apiKey - TMDB API key
 * @param {string} type - 'movie', 'tv', or 'all'
 * @returns {Promise<Array>} Upcoming releases
 */
export async function tmdbGetUpcoming(apiKey, type = "all") {
  const results = [];
  try {
    if (type === "all" || type === "movie") {
      const movieRes = await withRetry(
        () => axios.get("https://api.themoviedb.org/3/movie/upcoming", {
          params: { api_key: apiKey, language: getTmdbLanguage(), region: "US" },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: "TMDB upcoming movies" }
      );
      results.push(...(movieRes.data.results || []).map(r => ({ ...r, media_type: "movie" })));
    }
    if (type === "all" || type === "tv") {
      const tvRes = await withRetry(
        () => axios.get("https://api.themoviedb.org/3/tv/on_the_air", {
          params: { api_key: apiKey, language: getTmdbLanguage() },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: "TMDB on-the-air TV" }
      );
      results.push(...(tvRes.data.results || []).map(r => ({ ...r, media_type: "tv" })));
    }
  } catch (err) {
    logger.error(`TMDB upcoming fetch failed: ${err.message}`);
    throw err;
  }
  // Filter out titles with release dates in the past
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = results.filter(r => {
    const date = r.release_date || r.first_air_date || "";
    return date >= today;
  });
  // Sort by release/air date ascending
  upcoming.sort((a, b) => {
    const dateA = a.release_date || a.first_air_date || "";
    const dateB = b.release_date || b.first_air_date || "";
    return dateA.localeCompare(dateB);
  });
  return upcoming;
}

/**
 * Get genre list from TMDB
 * @param {string} apiKey - TMDB API key
 * @param {string} mediaType - 'movie' or 'tv'
 * @returns {Promise<Array>} Genre list [{id, name}]
 */
export async function tmdbGetGenres(apiKey, mediaType = "movie") {
  const cached = cache.tmdbGenres(mediaType);
  if (cached) return cached;

  const url = `https://api.themoviedb.org/3/genre/${mediaType}/list`;
  const language = getTmdbLanguage();
  return coalesce(`tmdb-genres|${language}|${mediaType}`, async () => {
    try {
      const res = await withRetry(
        () => axios.get(url, {
          params: { api_key: apiKey, language },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: `TMDB genres ${mediaType}` }
      );
      return cache.tmdbGenres(mediaType, res.data.genres || []);
    } catch (err) {
      logger.error(`TMDB genre list fetch failed: ${err.message}`);
      return [];
    }
  });
}

/**
 * Discover media by genre, year, and rating
 * @param {string} apiKey - TMDB API key
 * @param {Object} opts - { mediaType, genreId, year, minRating, page }
 * @returns {Promise<Array>} Discovery results
 */
export async function tmdbDiscover(apiKey, { mediaType = "movie", genreId, year, minRating, page = 1 } = {}) {
  const url = `https://api.themoviedb.org/3/discover/${mediaType}`;
  const params = {
    api_key: apiKey,
    language: getTmdbLanguage(),
    sort_by: "popularity.desc",
    "vote_count.gte": 50,
    page,
    include_adult: false,
  };
  if (genreId) params.with_genres = genreId;
  if (year) {
    if (mediaType === "movie") params.primary_release_year = year;
    else params.first_air_date_year = year;
  }
  if (minRating) params["vote_average.gte"] = minRating;

  try {
    const res = await withRetry(
      () => axios.get(url, { params, timeout: TIMEOUTS.TMDB_API }),
      { label: `TMDB discover ${mediaType}` }
    );
    return (res.data.results || []).map(r => ({ ...r, media_type: mediaType }));
  } catch (err) {
    logger.error(`TMDB discover failed: ${err.message}`);
    return [];
  }
}

/**
 * Get videos (trailers) for a movie or TV show
 * @param {number} id - TMDB ID
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<string|null>} YouTube trailer URL or null
 */
export async function tmdbGetTrailer(id, mediaType, apiKey) {
  const url = `https://api.themoviedb.org/3/${mediaType}/${id}/videos`;
  try {
    const res = await withRetry(
      () => axios.get(url, {
        params: { api_key: apiKey, language: getTmdbLanguage() },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB videos ${mediaType}/${id}` }
    );
    const videos = res.data.results || [];
    // Prefer official YouTube trailers, then teasers
    const trailer = videos.find(v => v.site === "YouTube" && v.type === "Trailer")
      || videos.find(v => v.site === "YouTube" && v.type === "Teaser")
      || videos.find(v => v.site === "YouTube");
    return trailer ? `https://www.youtube.com/watch?v=${trailer.key}` : null;
  } catch (err) {
    logger.debug(`TMDB trailer fetch failed for ${mediaType}/${id}: ${err.message}`);
    return null;
  }
}

/**
 * Get collection details (franchise)
 * @param {number} collectionId - TMDB collection ID
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Object|null>} Collection with parts
 */
export async function tmdbGetCollection(collectionId, apiKey) {
  const url = `https://api.themoviedb.org/3/collection/${collectionId}`;
  try {
    const res = await withRetry(
      () => axios.get(url, {
        params: { api_key: apiKey, language: getTmdbLanguage() },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB collection ${collectionId}` }
    );
    return res.data;
  } catch (err) {
    logger.error(`TMDB collection fetch failed for ${collectionId}: ${err.message}`);
    return null;
  }
}

/**
 * Search TMDB collections by name.
 * @param {string} query
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Array>} Collection search results
 */
export async function tmdbSearchCollection(query, apiKey) {
  if (!query || !query.trim()) return [];
  const url = "https://api.themoviedb.org/3/search/collection";
  try {
    const res = await withRetry(
      () => axios.get(url, {
        params: { api_key: apiKey, query, language: getTmdbLanguage() },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB collection search "${query}"` }
    );
    return res.data?.results || [];
  } catch (err) {
    logger.error(`TMDB collection search failed for "${query}": ${err.message}`);
    return [];
  }
}

// Suffix words some libraries append to a franchise/collection folder's name
// (localized: German/English/French/Spanish/Portuguese/Swedish) — stripped
// before a name-based collection search so "Toy Story Filmreihe" searches as
// just "Toy Story" rather than a string TMDB is unlikely to match verbatim.
const COLLECTION_SUFFIX_RE = new RegExp(
  "\\s*[:\\-–—]?\\s*(filmreihe|reihe|sammlung|kollektion|film\\s*series|" +
  "collection|saga|anthology|trilog(?:y|ie)|colecci[oó]n|cole[cç][aã]o|samling)\\s*$",
  "i"
);

function stripCollectionSuffix(name) {
  return String(name || "").replace(/\s*\(\d{4}\)\s*$/, "").replace(COLLECTION_SUFFIX_RE, "").trim();
}

function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Resolve TMDB details for an id sourced from a Jellyfin item's
 * ProviderIds.Tmdb field, defending against Jellyfin occasionally storing a
 * TMDB *Collection* id in that field instead of a proper Movie/TV id — TMDB
 * keeps a separate numeric id space per entity type, so the wrong-type id can
 * still resolve to real-but-unrelated movie/tv data instead of failing
 * outright (e.g. a "Pirates of the Caribbean Filmreihe" library entry whose
 * stored id is actually the TMDB *collection* id, silently returning an
 * unrelated show's details when queried as a TV id) — or, as observed in
 * practice, to no valid id at all for either entity type.
 *
 * Cross-checks the release year — a language-independent signal, unlike the
 * title text — against `expectedYear` (Jellyfin's own ProductionYear), and
 * unconditionally checks the collection endpoint for the same id in parallel,
 * preferring it whenever TMDB has real (named) data there. If NEITHER the
 * movie/tv nor the id-based collection lookup panned out and `itemName` was
 * given, falls back to a name-based TMDB collection search (some library
 * entries — often named "<Franchise> Filmreihe"/"... Collection" — simply
 * carry no usable ProviderIds.Tmdb at all).
 *
 * @param {string|number} tmdbId
 * @param {"movie"|"tv"} mediaType
 * @param {string} apiKey
 * @param {number|null} [expectedYear] - Jellyfin's ProductionYear, if known
 * @param {string|null} [itemName] - Jellyfin's item Name, for the name-search fallback
 * @returns {Promise<{type: "movie"|"tv"|"collection", data: Object}|null>}
 *   `data.title` for movie, `data.name` for tv/collection. `null` means no
 *   trustworthy match was found — treat tmdbId as unusable for this item.
 */
export async function tmdbResolveJellyfinItem(tmdbId, mediaType, apiKey, expectedYear, itemName) {
  if (!tmdbId || !apiKey) return null;

  // Check the collection endpoint unconditionally, in parallel with movie/tv,
  // and PREFER it whenever TMDB has real data there — not just as a fallback
  // when the movie/tv response "looks" wrong. A first attempt only fell back
  // to the collection check when the movie/tv release date was missing or
  // mismatched, which silently never triggered whenever the colliding
  // movie/tv id happened to also carry a plausible-looking date. A random,
  // unrelated movie/tv id coincidentally ALSO being a populated, named TMDB
  // collection at the exact same number is vanishingly unlikely, so a
  // successful collection lookup is already strong evidence on its own.
  const [details, asCollection] = await Promise.all([
    tmdbGetDetails(tmdbId, mediaType, apiKey).catch(() => null),
    tmdbGetCollection(tmdbId, apiKey).catch(() => null),
  ]);

  if (asCollection && asCollection.name) {
    logger.info(
      `[tmdbResolveJellyfinItem] id ${tmdbId} resolved as TMDB collection "${asCollection.name}" ` +
      `(requested as ${mediaType}) — using /collection/${tmdbId} instead.`
    );
    return { type: "collection", data: asCollection };
  }

  if (details) {
    const dateStr = mediaType === "movie" ? details.release_date : details.first_air_date;
    const detailYear = dateStr ? parseInt(String(dateStr).slice(0, 4), 10) : null;
    const yearMismatch = !!(expectedYear && detailYear && Math.abs(detailYear - expectedYear) > 1);
    if (!yearMismatch) {
      return { type: mediaType, data: details };
    }
    logger.warn(
      `[tmdbResolveJellyfinItem] id ${tmdbId} (${mediaType}) resolved to "${details.title || details.name}" ` +
      `(${detailYear}) but expected year ${expectedYear} doesn't match, and no collection match either — ` +
      `treating this id as untrustworthy.`
    );
  }

  // Neither the id-based movie/tv nor id-based collection lookup panned out.
  // Some library entries (often named "<Franchise> Filmreihe"/"... Collection")
  // simply carry no usable ProviderIds.Tmdb at all — last resort, search TMDB
  // collections by name.
  if (itemName) {
    const query = stripCollectionSuffix(itemName);
    if (query) {
      const results = await tmdbSearchCollection(query, apiKey).catch(() => []);
      if (results.length > 0) {
        const wanted = normalizeForMatch(query);
        const best = results.find((r) => normalizeForMatch(r.name).includes(wanted) || wanted.includes(normalizeForMatch(r.name)))
          || results[0];
        logger.info(
          `[tmdbResolveJellyfinItem] No usable id for "${itemName}" (tmdbId ${tmdbId}) — ` +
          `found by name search: TMDB collection ${best.id} ("${best.name}").`
        );
        return { type: "collection", data: best };
      }
    }
  }

  return null;
}

/**
 * Search for a person
 * @param {string} query - Person name
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Array>} Person results
 */
export async function tmdbSearchPerson(query, apiKey) {
  const cached = cache.tmdbPersonSearch(query);
  if (cached) return cached;

  const url = "https://api.themoviedb.org/3/search/person";
  const language = getTmdbLanguage();
  return coalesce(`tmdb-person|${language}|${query.toLowerCase().trim()}`, async () => {
    try {
      const res = await withRetry(
        () => axios.get(url, {
          params: { api_key: apiKey, query, language, page: 1 },
          timeout: TIMEOUTS.TMDB_API,
        }),
        { label: `TMDB person search "${query}"` }
      );
      return cache.tmdbPersonSearch(query, res.data.results || []);
    } catch (err) {
      logger.error(`TMDB person search failed for "${query}": ${err.message}`);
      return [];
    }
  });
}

/**
 * Get person details with combined credits
 * @param {number} personId - TMDB person ID
 * @param {string} apiKey - TMDB API key
 * @returns {Promise<Object|null>} Person details with credits
 */
export async function tmdbGetPerson(personId, apiKey) {
  const url = `https://api.themoviedb.org/3/person/${personId}`;
  try {
    const res = await withRetry(
      () => axios.get(url, {
        params: {
          api_key: apiKey,
          language: getTmdbLanguage(),
          append_to_response: "combined_credits",
        },
        timeout: TIMEOUTS.TMDB_API,
      }),
      { label: `TMDB person ${personId}` }
    );
    return res.data;
  } catch (err) {
    logger.error(`TMDB person fetch failed for ${personId}: ${err.message}`);
    return null;
  }
}

async function getDiscoverVarietyMedia(apiKey) {
  try {
    // Get a good mix of genres and popularity ranges
    const genres = [28, 12, 14, 18, 27, 35, 37, 53, 80, 99, 878, 10402, 9648, 10749, 10751, 10752];
    const randomGenre = genres[Math.floor(Math.random() * genres.length)];
    const mediaType = Math.random() < 0.5 ? "movie" : "tv";
    
    const url = `https://api.themoviedb.org/3/discover/${mediaType}`;
    
    const res = await axios.get(url, {
      params: {
        api_key: apiKey,
        with_genres: randomGenre,
        sort_by: "popularity.desc",
        "vote_count.gte": 100, // HQ filter
        language: getTmdbLanguage(),
        page: Math.floor(Math.random() * 5) + 1,
      },
      timeout: TIMEOUTS.TMDB_API,
    });

    return (res.data.results || []).map((r) => ({
      ...r,
      media_type: mediaType,
    }));
  } catch (error) {
    logger.debug(`Discover variety fetch failed: ${error.message}`);
    return [];
  }
}

async function getDiscoverNicheMedia(apiKey) {
  try {
    // Find hidden gems: less popular but well-rated
    const mediaType = Math.random() < 0.5 ? "movie" : "tv";
    const url = `https://api.themoviedb.org/3/discover/${mediaType}`;
    
    const res = await axios.get(url, {
      params: {
        api_key: apiKey,
        sort_by: "vote_average.desc",
        "vote_count.gte": 200, // Ensure quality
        "vote_count.lte": 5000, // Avoid huge blockbusters
        "vote_average.gte": 7.0, // Only good ratings
        language: getTmdbLanguage(),
        page: Math.floor(Math.random() * 10) + 1, // Pages 1-10 for variety
      },
      timeout: TIMEOUTS.TMDB_API,
    });

    return (res.data.results || []).map((r) => ({
      ...r,
      media_type: mediaType,
    }));
  } catch (error) {
    logger.debug(`Discover niche fetch failed: ${error.message}`);
    return [];
  }
}

/**
 * Extract content rating from TMDB details (already fetched via append_to_response).
 * @param {Object} tmdbDetails - Details object from tmdbGetDetails
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {string} [country] - ISO 3166-1 country code (e.g. "US", "DE")
 * @returns {string|null} Content rating string or null
 */
export function extractContentRating(tmdbDetails, mediaType, country) {
  if (!tmdbDetails || !country) return null;
  const cc = country.toUpperCase();

  if (mediaType === "movie") {
    const releases = tmdbDetails.release_dates?.results;
    if (!Array.isArray(releases)) return null;
    const entry = releases.find(r => r.iso_3166_1 === cc);
    if (!entry) return null;
    // Pick the first non-empty certification
    for (const rd of entry.release_dates) {
      if (rd.certification) return rd.certification;
    }
    return null;
  }

  // TV
  const ratings = tmdbDetails.content_ratings?.results;
  if (!Array.isArray(ratings)) return null;
  const entry = ratings.find(r => r.iso_3166_1 === cc);
  return entry?.rating || null;
}

/**
 * Extract streaming providers from TMDB details (already fetched via append_to_response).
 * Returns only flatrate (subscription) providers for the given country.
 * @param {Object} tmdbDetails - Details object from tmdbGetDetails
 * @param {string} [country] - ISO 3166-1 country code (e.g. "US", "DE")
 * @returns {string[]} Array of provider names, empty if none
 */
export function extractWatchProviders(tmdbDetails, country) {
  if (!tmdbDetails || !country) return [];
  const cc = country.toUpperCase();
  const providers = tmdbDetails["watch/providers"]?.results?.[cc]?.flatrate;
  if (!Array.isArray(providers)) return [];
  return providers.map(p => p.provider_name);
}

