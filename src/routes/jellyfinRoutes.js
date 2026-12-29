import { Router } from "express";
import axios from "axios";
import { authenticateToken } from "../utils/auth.js";
import { validateBody, jellyfinConnectionSchema, pollNowSchema } from "../utils/validation.js";
import { isMaskedValue } from "../utils/configSanitize.js";
import { TIMEOUTS } from "../lib/constants.js";
import { getPollerStatus, triggerManualPoll } from "../bot/jellyfinPoller.js";
import logger from "../utils/logger.js";
import { jellyfinAuthHeaders } from "../api/jellyfin.js";
import { invalidateLibraryMap } from "../jellyfin/libraryResolver.js";

const router = Router();

// ─── Jellyfin Poller status & manual trigger (dashboard UI) ────────────────────

router.get("/jellyfin/poller-status", authenticateToken, (req, res) => {
  try {
    res.json(getPollerStatus());
  } catch (err) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

router.post("/jellyfin/poll-now", authenticateToken, validateBody(pollNowSchema), async (req, res) => {
  try {
    // Round 10: two modes (rescan removed — see jellyfinPoller.js triggerManualPoll docs):
    //   "fast" — top-1000 by DateCreated, sync, same as periodic poll
    //   "full" — exhaustive scan (default), skips seenItems, fire-and-forget. Items outside the
    //            JELLYFIN_RECENT_ADDED_DAYS window are silently filtered out — so the dashboard
    //            "Jetzt prüfen" button is safe to click without spamming old library content.
    //   "rescan" is accepted but silently mapped to "full" for backward compat with old UI builds.
    const reqMode = req.body?.mode;
    const mode = ["fast", "full", "rescan"].includes(reqMode) ? reqMode : "full";
    const reqLimit = parseInt(req.body?.limit, 10);
    const limit = Number.isFinite(reqLimit) && reqLimit > 0 && reqLimit <= 500 ? reqLimit : 50;
    const result = await triggerManualPoll({ mode, limit });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message || String(err) });
  }
});

// Simple in-memory library cache (replaces the one from jellyfinWebhook.js)
const libraryCache = {
  data: null,
  timestamp: null,
  isValid() {
    return this.data && this.timestamp && Date.now() - this.timestamp < 15 * 60 * 1000;
  },
  set(libraries) { this.data = libraries; this.timestamp = Date.now(); },
  get() { return this.isValid() ? this.data : null; },
};

function isAllowedUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch (_) {
    return false;
  }
}

// Fetch Jellyfin libraries given a URL + API key (used by config UI before saving)
router.post("/jellyfin-libraries", authenticateToken, validateBody(jellyfinConnectionSchema), async (req, res) => {
  try {
    const { url } = req.body;
    let { apiKey } = req.body;
    if (isMaskedValue(apiKey)) {
      apiKey = process.env.JELLYFIN_API_KEY;
    }

    if (!url || !apiKey) {
      return res.status(400).json({ success: false, messageKey: "api.url_api_key_required" });
    }
    if (!isAllowedUrl(url)) {
      return res.status(400).json({ success: false, messageKey: "api.invalid_url_protocol" });
    }

    const safeUrl = new URL(url);
    safeUrl.pathname = safeUrl.pathname.replace(/\/$/, "") + "/Library/VirtualFolders";
    const response = await axios.get(safeUrl.href, {
      headers: jellyfinAuthHeaders(apiKey),
      timeout: TIMEOUTS.JELLYFIN_API,
    });

    const items = Array.isArray(response.data) ? response.data : (response.data.Items ?? []);
    invalidateLibraryMap();
    const libraries = items.map((item) => ({
      id: item.ItemId || item.Id,
      name: item.Name,
      type: item.CollectionType || "unknown",
    }));

    if (items.length > 0) {
      libraryCache.set(items);
      logger.info(`[LIBRARY CACHE] Updated cache with ${items.length} libraries`);
    }

    res.json({ success: true, libraries });
  } catch (err) {
    logger.error(`[JELLYFIN LIBRARIES API] Error: ${err.message}`);
    res.status(500).json({ success: false, messageKey: "api.jellyfin_libraries_error", messageParams: { detail: err.message } });
  }
});

// Test Jellyfin connectivity
router.post("/test-jellyfin", authenticateToken, validateBody(jellyfinConnectionSchema), async (req, res) => {
  const { url } = req.body;
  if (!url) {
    return res.status(400).json({ success: false, messageKey: "api.jellyfin_url_required" });
  }
  if (!isAllowedUrl(url)) {
    return res.status(400).json({ success: false, messageKey: "api.invalid_url_protocol" });
  }

  try {
    const safeUrl = new URL(url);
    safeUrl.pathname = safeUrl.pathname.replace(/\/$/, "") + "/System/Info/Public";
    const response = await axios.get(safeUrl.href, { timeout: TIMEOUTS.JELLYFIN_API });

    if (response.data?.ServerName && response.data?.Version) {
      return res.json({
        success: true,
        messageKey: "api.jellyfin_connected",
        messageParams: { serverName: response.data.ServerName, version: response.data.Version },
        serverId: response.data.Id,
      });
    }
    throw new Error("Invalid response from Jellyfin server.");
  } catch (error) {
    logger.error("Jellyfin test failed:", error.message);
    res.status(500).json({ success: false, messageKey: "api.connection_failed_network" });
  }
});

// Fetch libraries from configured Jellyfin instance
router.get("/jellyfin/libraries", authenticateToken, async (req, res) => {
  try {
    const apiKey = process.env.JELLYFIN_API_KEY;
    const baseUrl = process.env.JELLYFIN_BASE_URL;

    if (!apiKey || !baseUrl) {
      return res.status(400).json({
        success: false,
        messageKey: "api.jellyfin_config_missing",
      });
    }

    const { fetchLibraries } = await import("../api/jellyfin.js");
    const libraries = await fetchLibraries(apiKey, baseUrl);
    invalidateLibraryMap();

    res.json({
      success: true,
      libraries: libraries.map((lib) => ({
        id: lib.ItemId,
        collectionId: lib.CollectionId,
        name: lib.Name,
        type: lib.CollectionType,
      })),
    });
  } catch (error) {
    logger.error("Failed to fetch Jellyfin libraries:", error);
    res.status(500).json({
      success: false,
      messageKey: "api.fetch_libraries_failed",
    });
  }
});

export default router;
