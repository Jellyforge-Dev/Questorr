import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const markPosted = vi.fn();
const shouldPost = vi.fn(() => ({ post: true }));
const checkMediaStatus = vi.fn();
const axiosGet = vi.fn();

vi.mock("../utils/notificationDispatcher.js", () => ({ markPosted, shouldPost }));
vi.mock("../api/seerr.js", () => ({ checkMediaStatus }));
vi.mock("axios", () => ({ default: { get: axiosGet } }));
// buildButtons dynamically imports seerrWebhook for the button matrix — stub it
// so the heavy module (and its side effects) never load during the test.
vi.mock("../seerrWebhook.js", () => ({
  getEventButtons: () => ({ showWatch: false, showImdb: false, showLetterboxd: false }),
}));
vi.mock("../utils/logger.js", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { doNotify, hasFullMetadata } = await import("../bot/jellyfinPoller.js");

function makeClient(send) {
  return { channels: { fetch: vi.fn(async () => ({ send })) } };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.TMDB_API_KEY; // keep buildEmbed offline (no axios)
  delete process.env.JELLYFIN_EPISODE_CHANNEL_ID;
  delete process.env.JELLYFIN_SEASON_CHANNEL_ID;
  process.env.JELLYFIN_CHANNEL_ID = "chan-1";
});

describe("jellyfinPoller doNotify → notifyDedup", () => {
  it("marks the TMDB id as notified after posting, so the Seerr webhook skips the duplicate", async () => {
    const send = vi.fn(async () => ({ id: "msg-1" }));
    const item = { Type: "Movie", Name: "Dune", Id: "jf-1", ProviderIds: { Tmdb: "693134" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(send).toHaveBeenCalledTimes(1);
    expect(markPosted).toHaveBeenCalledWith(
      expect.objectContaining({ source: "jellyfin-poller", tmdbId: "693134", mediaType: "movie", title: "Dune" })
    );
  });

  it("uses the tv mediaType for series", async () => {
    const send = vi.fn(async () => ({ id: "msg-2" }));
    const item = { Type: "Series", Name: "Shogun", Id: "jf-2", ProviderIds: { Tmdb: "125988" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(markPosted).toHaveBeenCalledWith(
      expect.objectContaining({ tmdbId: "125988", mediaType: "tv" })
    );
  });

  it("delegates to the dispatcher (tmdbId null) when the item has no TMDB id", async () => {
    const send = vi.fn(async () => ({ id: "msg-3" }));
    const item = { Type: "Movie", Name: "Mystery", Id: "jf-3", ProviderIds: {} };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    // markPosted still runs (audit), but with no tmdbId — dispatcher won't mark dedup.
    expect(markPosted).toHaveBeenCalledWith(expect.objectContaining({ tmdbId: null }));
  });

  it("overrides channel for Episode items when JELLYFIN_EPISODE_CHANNEL_ID is set", async () => {
    process.env.JELLYFIN_EPISODE_CHANNEL_ID = "chan-episodes";
    const send = vi.fn(async () => ({ id: "msg-ep" }));
    const client = makeClient(send);
    const item = { Type: "Episode", Name: "Pilot", Id: "jf-ep", IndexNumber: 1, ParentIndexNumber: 1, ProviderIds: { Tmdb: "125988" } };

    await doNotify(client, item, "key", "http://jf", {}, {}, {});

    expect(client.channels.fetch).toHaveBeenCalledWith("chan-episodes");
    expect(markPosted).toHaveBeenCalledWith(expect.objectContaining({ channelId: "chan-episodes" }));
  });

  it("overrides channel for Season items when JELLYFIN_SEASON_CHANNEL_ID is set", async () => {
    process.env.JELLYFIN_SEASON_CHANNEL_ID = "chan-seasons";
    const send = vi.fn(async () => ({ id: "msg-se" }));
    const client = makeClient(send);
    const item = { Type: "Season", Name: "Season 2", Id: "jf-se", IndexNumber: 2, ProviderIds: { Tmdb: "125988" } };

    await doNotify(client, item, "key", "http://jf", {}, {}, {});

    expect(client.channels.fetch).toHaveBeenCalledWith("chan-seasons");
    expect(markPosted).toHaveBeenCalledWith(expect.objectContaining({ channelId: "chan-seasons" }));
  });
});

describe("hasFullMetadata", () => {
  beforeEach(() => { process.env.TMDB_API_KEY = "tk"; });
  afterEach(() => { delete process.env.TMDB_API_KEY; });

  it("is true when TMDB returns both an image and an overview", async () => {
    axiosGet.mockResolvedValue({ data: { poster_path: "/p.jpg", overview: "A heist goes wrong." } });
    const ready = await hasFullMetadata({ Type: "Movie", ProviderIds: { Tmdb: "10804" } });
    expect(ready).toBe(true);
  });

  it("is false when TMDB has no image or overview", async () => {
    axiosGet.mockResolvedValue({ data: {} });
    const ready = await hasFullMetadata({ Type: "Movie", ProviderIds: { Tmdb: "10804" } });
    expect(ready).toBe(false);
  });

  it("accepts a Jellyfin Overview when TMDB has an image but no overview", async () => {
    axiosGet.mockResolvedValue({ data: { backdrop_path: "/b.jpg", overview: "" } });
    const ready = await hasFullMetadata({ Type: "Movie", Overview: "From Jellyfin.", ProviderIds: { Tmdb: "10804" } });
    expect(ready).toBe(true);
  });

  it("is false without a TMDB id (cannot fetch an image)", async () => {
    const ready = await hasFullMetadata({ Type: "Movie", Overview: "x", ProviderIds: {} });
    expect(ready).toBe(false);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("is false when the TMDB request throws (fail-closed → keep waiting)", async () => {
    axiosGet.mockRejectedValue(new Error("timeout"));
    const ready = await hasFullMetadata({ Type: "Movie", ProviderIds: { Tmdb: "10804" } });
    expect(ready).toBe(false);
  });
});

describe("jellyfinPoller header title", () => {
  afterEach(() => { delete process.env.NOTIF_TITLE_JELLYFIN_NEW; });

  it("uses the default localized header when no override is set", async () => {
    let captured;
    const send = vi.fn(async (opts) => { captured = opts; return { id: "m" }; });
    const item = { Type: "Movie", Name: "Layer Cake", Id: "jf", ProviderIds: { Tmdb: "10804" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(captured.embeds[0].data.author.name).toContain("Added to the Library");
  });

  it("applies the NOTIF_TITLE_JELLYFIN_NEW override to the poller header", async () => {
    process.env.NOTIF_TITLE_JELLYFIN_NEW = "Extern hinzugefügt";
    let captured;
    const send = vi.fn(async (opts) => { captured = opts; return { id: "m" }; });
    const item = { Type: "Movie", Name: "Layer Cake", Id: "jf", ProviderIds: { Tmdb: "10804" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(captured.embeds[0].data.author.name).toContain("Extern hinzugefügt");
  });
});

describe("jellyfinPoller doNotify → Seerr-tracked dedup (#3)", () => {
  beforeEach(() => {
    process.env.SEERR_URL = "http://seerr";
    process.env.SEERR_API_KEY = "k";
  });
  afterEach(() => {
    delete process.env.SEERR_URL;
    delete process.env.SEERR_API_KEY;
  });

  it("skips the poller post when the title is tracked in Seerr (mediaInfo status >= 2)", async () => {
    checkMediaStatus.mockResolvedValue({ exists: true, status: 3 });
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Movie", Name: "Dune", Id: "jf", ProviderIds: { Tmdb: "693134" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(checkMediaStatus).toHaveBeenCalledWith("693134", "movie", [], "http://seerr", "k");
    expect(send).not.toHaveBeenCalled();
    expect(markPosted).not.toHaveBeenCalled();
  });

  it("posts when Seerr does not track the title (no mediaInfo status)", async () => {
    checkMediaStatus.mockResolvedValue({ exists: true, status: undefined });
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Movie", Name: "HomeVideo", Id: "jf", ProviderIds: { Tmdb: "999" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("posts when the title is not in Seerr at all (404 → exists false)", async () => {
    checkMediaStatus.mockResolvedValue({ exists: false, available: false });
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Series", Name: "HomeShow", Id: "jf", ProviderIds: { Tmdb: "888" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("fails open (posts) when the Seerr check throws", async () => {
    checkMediaStatus.mockRejectedValue(new Error("timeout"));
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Movie", Name: "X", Id: "jf", ProviderIds: { Tmdb: "111" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("posts a no-TMDB-id item (basic embed) even when Seerr is configured — deferral is the retry's job, not doNotify's", async () => {
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Movie", Name: "Layer Cake", Id: "jf", ProviderIds: {} };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(send).toHaveBeenCalledTimes(1);
    expect(checkMediaStatus).not.toHaveBeenCalled(); // no tmdbId to query
  });

  it("does not call Seerr when SEERR_URL/API key are unset", async () => {
    delete process.env.SEERR_URL;
    delete process.env.SEERR_API_KEY;
    const send = vi.fn(async () => ({ id: "m" }));
    const item = { Type: "Movie", Name: "NoSeerr", Id: "jf", ProviderIds: { Tmdb: "222" } };

    await doNotify(makeClient(send), item, "key", "http://jf", {}, {}, {});

    expect(checkMediaStatus).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
