import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const markPosted = vi.fn();
const shouldPost = vi.fn(() => ({ post: true }));
const checkMediaStatus = vi.fn();
const axiosGet = vi.fn();
const wasRecentlyNotified = vi.fn(() => false);
const showSeerr = vi.fn(() => true);

vi.mock("../utils/notificationDispatcher.js", () => ({ markPosted, shouldPost }));
vi.mock("../utils/notifyDedup.js", () => ({ wasRecentlyNotified: (...key) => wasRecentlyNotified(...key), markNotified: vi.fn() }));
vi.mock("../api/seerr.js", () => ({ checkMediaStatus }));
vi.mock("axios", () => ({ default: { get: axiosGet } }));
// buildButtons dynamically imports seerrWebhook for the button matrix — stub it
// so the heavy module (and its side effects) never load during the test.
vi.mock("../../seerrWebhook.js", () => ({
  getEventButtons: () => ({ showSeerr: showSeerr(), showWatch: false, showImdb: false, showLetterboxd: false }),
}));
vi.mock("../utils/logger.js", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { pendingRequests } = await import("../bot/botState.js");
const { doNotify, hasFullMetadata, notifyItem } = await import("../bot/jellyfinPoller.js");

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
});

describe("hasFullMetadata", () => {
  beforeEach(() => { process.env.TMDB_API_KEY = "REPLACE_ME"; });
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
    process.env.SEERR_API_KEY = "REPLACE_ME";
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

    expect(checkMediaStatus).toHaveBeenCalledWith("693134", "movie", [], "http://seerr", "REPLACE_ME");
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

describe("jellyfinPoller episode/season channel overrides", () => {
  const episode = { Type: "Episode", Name: "Pilot", Id: "jf-ep", IndexNumber: 1, ParentIndexNumber: 1, ProviderIds: {} };
  const season = { Type: "Season", Name: "Season 2", Id: "jf-se", IndexNumber: 2, ProviderIds: {} };

  beforeEach(() => {
    process.env.JELLYFIN_EPISODE_CHANNEL_ID = "chan-episodes";
    process.env.JELLYFIN_SEASON_CHANNEL_ID = "chan-seasons";
  });
  afterEach(() => {
    delete process.env.JELLYFIN_EPISODE_CHANNEL_ID;
    delete process.env.JELLYFIN_SEASON_CHANNEL_ID;
  });

  async function channelFor(item) {
    const client = makeClient(vi.fn(async () => ({ id: "m" })));
    await doNotify(client, item, "key", "http://jf", new Map(), new Map(), {});
    return client.channels.fetch.mock.calls[0][0];
  }

  it("routes each type to its own channel", async () => {
    expect(await channelFor(episode)).toBe("chan-episodes");
    expect(await channelFor(season)).toBe("chan-seasons");
  });

  it("leaves movies and series on the default channel", async () => {
    expect(await channelFor({ Type: "Series", Name: "Show", Id: "s", ProviderIds: {} })).toBe("chan-1");
    expect(await channelFor({ Type: "Movie", Name: "Film", Id: "f", ProviderIds: {} })).toBe("chan-1");
  });

  it("uses the default channel when the override is empty", async () => {
    process.env.JELLYFIN_EPISODE_CHANNEL_ID = "";
    expect(await channelFor(episode)).toBe("chan-1");
  });
});

describe("jellyfinPoller season/episode artwork and Seerr link", () => {
  const season = {
    Type: "Season", Name: "Staffel 3", Id: "jf-s3", SeriesId: "jf-show", SeriesName: "110 Hannover",
    IndexNumber: 3, DateCreated: "2026-11-04T10:00:00Z", ProviderIds: { Tmdb: "999001" },
  };
  const show = {
    id: 4242, name: "110 Hannover", poster_path: "/show.jpg", backdrop_path: "/backdrop.jpg",
    overview: "Series overview.", first_air_date: "2024-01-01",
    seasons: [{ season_number: 3, poster_path: "/season3.jpg", overview: "Season overview." }],
  };

  beforeEach(() => {
    process.env.TMDB_API_KEY = "REPLACE_ME";
    process.env.SEERR_URL = "http://seerr";
    axiosGet.mockImplementation(async (url) => {
      if (url === "http://jf/Items") return { data: { Items: [{ Id: "jf-show", ProviderIds: { Tmdb: "4242" } }] } };
      if (url.endsWith("/tv/4242")) return { data: show };
      throw new Error(`unexpected url ${url}`);
    });
  });
  afterEach(() => {
    delete process.env.TMDB_API_KEY;
    delete process.env.SEERR_URL;
    axiosGet.mockReset();
  });

  async function sent(item) {
    const send = vi.fn(async () => ({ id: "m" }));
    await doNotify(makeClient(send), item, "key", "http://jf", new Map(), new Map(), {});
    return send.mock.calls[0][0];
  }

  it("shows season poster, series backdrop and a Seerr link to the series", async () => {
    const msg = await sent(season);
    const embed = msg.embeds[0].data;
    expect(embed.thumbnail.url).toContain("/season3.jpg");
    expect(embed.image.url).toContain("/backdrop.jpg");
    expect(embed.description).toBe("Season overview.");
    expect(msg.components[0].components[0].data.url).toBe("http://seerr/tv/4242");
  });

  it("falls back to the series poster but keeps the episode's own overview", async () => {
    const embed = (await sent({
      ...season, Type: "Episode", Name: "Folge 1", ParentIndexNumber: 9, IndexNumber: 1, Overview: "Episode overview.",
    })).embeds[0].data;
    expect(embed.thumbnail.url).toContain("/show.jpg");
    expect(embed.description).toBe("Episode overview.");
  });

  it("omits the Seerr button when it is disabled", async () => {
    showSeerr.mockReturnValueOnce(false);
    expect((await sent(season)).components).toBeUndefined();
  });

  it("still posts the basic notification when the series lookup fails", async () => {
    axiosGet.mockRejectedValue(Object.assign(new Error("bad request"), { response: { status: 400 } }));
    const msg = await sent(season);
    expect(msg.embeds[0].data.title).toContain("110 Hannover");
    expect(msg.components).toBeUndefined();
  });

  it("keeps the item's own TMDB id for dedup", async () => {
    await sent(season);
    expect(markPosted).toHaveBeenCalledWith(expect.objectContaining({ tmdbId: "999001", seasonNumber: 3 }));
  });
});

describe("titles Seerr knows without a request", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();
  const known = (mediaInfo) => checkMediaStatus.mockResolvedValue({ exists: true, status: mediaInfo.status, data: { mediaInfo } });
  let send;
  const post = async (Type = "Movie") => {
    await doNotify(makeClient(send), { Type, Name: "Dune", Id: "jf", ProviderIds: { Tmdb: "693134" } }, "key", "http://jf", {}, {}, {});
    return send.mock.calls.length;
  };

  beforeEach(() => {
    Object.assign(process.env, { SEERR_URL: "http://seerr", SEERR_API_KEY: "REPLACE_ME" });
    send = vi.fn(async () => ({ id: "m" }));
  });
  afterEach(() => {
    for (const key of ["SEERR_URL", "SEERR_API_KEY", "JELLYFIN_RECENT_ADDED_DAYS"]) delete process.env[key];
  });

  it.each(["Movie", "Series"])("announces a %s that was just added", async (type) => {
    known({ status: 5, requests: [], mediaAddedAt: daysAgo(0) });
    expect(await post(type)).toBe(1);
    expect(checkMediaStatus).toHaveBeenCalledTimes(1);
  });

  it("announces a movie that is only monitored in Radarr, no matter since when", async () => {
    known({ status: 3, requests: [], mediaAddedAt: daysAgo(400) });
    expect(await post()).toBe(1);
  });

  it("announces a movie without a known date", async () => {
    known({ status: 5, requests: [], mediaAddedAt: null });
    expect(await post()).toBe(1);
  });

  it("announces a movie whose only request was declined", async () => {
    known({ status: 5, requests: [{ status: 3 }], mediaAddedAt: daysAgo(0) });
    expect(await post()).toBe(1);
  });

  it.each([1, 2, 4, 5])("leaves a title with a request (status %i) to the webhook", async (status) => {
    known({ status: 5, requests: [{ status: 3 }, { status }], mediaAddedAt: daysAgo(0) });
    expect(await post()).toBe(0);
  });

  it("does not announce a replaced file of an old movie as new", async () => {
    known({ status: 5, requests: [], mediaAddedAt: daysAgo(30) });
    expect(await post()).toBe(0);
    process.env.JELLYFIN_RECENT_ADDED_DAYS = "0"; // the filter for old content is off
    expect(await post()).toBe(1);
  });

  it("does not post when the webhook has announced the movie in the meantime", async () => {
    known({ status: 5, requests: [], mediaAddedAt: daysAgo(0) });
    wasRecentlyNotified.mockReturnValueOnce(true);
    expect(await post()).toBe(0);
    expect(wasRecentlyNotified).toHaveBeenCalledWith("movie", "693134", undefined);
    expect(markPosted).not.toHaveBeenCalled();
  });
});

describe("seasons and episodes have their own TMDB ids", () => {
  const season = { Type: "Season", Name: "Staffel 24", Id: "jf-s24", SeriesName: "Family Guy", IndexNumber: 24, ProviderIds: { Tmdb: "484484" } };
  const episode = (id, number, tmdbId) => ({
    Type: "Episode", Name: `Folge ${number}`, Id: id, SeriesName: "Family Guy", ParentIndexNumber: 24, IndexNumber: number, ProviderIds: { Tmdb: tmdbId },
  });
  let send;
  const notify = (item) => notifyItem(makeClient(send), item, "key", "http://jf");

  beforeEach(() => {
    Object.assign(process.env, { SEERR_URL: "http://seerr", SEERR_API_KEY: "REPLACE_ME", JELLYFIN_NOTIFY_SEASONS: "true", JELLYFIN_NOTIFY_EPISODES: "true", JELLYFIN_NOTIFY_SERIES: "true" });
    // Every id is known to Seerr, as if it belonged to a tracked series.
    checkMediaStatus.mockResolvedValue({ exists: true, status: 5, data: { mediaInfo: { status: 5, requests: [{ status: 5 }] } } });
    send = vi.fn(async () => ({ id: "m" }));
  });
  afterEach(() => {
    for (const key of ["SEERR_URL", "SEERR_API_KEY", "JELLYFIN_NOTIFY_SEASONS", "JELLYFIN_NOTIFY_EPISODES", "JELLYFIN_NOTIFY_SERIES"]) delete process.env[key];
    pendingRequests.clear();
  });

  it("never asks Seerr about them and always announces them", async () => {
    await notify(season);
    await notify(episode("e1", 1, "6676747"));
    await notify(episode("e2", 2, "6676749"));
    expect(checkMediaStatus).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("does not mistake them for a requested series with the same number", async () => {
    pendingRequests.set("484484-tv", new Set(["1"]));
    await notify(season);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("still asks Seerr about a series, with the id of the series", async () => {
    await notify({ Type: "Series", Name: "Family Guy", Id: "jf-show", ProviderIds: { Tmdb: "1434" } });
    expect(checkMediaStatus).toHaveBeenCalledWith("1434", "tv", [], "http://seerr", "REPLACE_ME");
    expect(send).not.toHaveBeenCalled();
  });

  it("gives every episode its own dedup key, even if they carry the id of the series", async () => {
    await notify(episode("e1", 1, "1434"));
    await notify(episode("e2", 2, "1434"));
    await notify({ ...season, ProviderIds: { Tmdb: "1434" } });
    const keys = markPosted.mock.calls.map(([entry]) => `${entry.tmdbId}-${entry.seasonNumber}`);
    expect(keys).toEqual(["1434-24e1", "1434-24e2", "1434-24"]);
    expect(shouldPost.mock.calls.map(([entry]) => `${entry.tmdbId}-${entry.seasonNumber}`)).toEqual(keys);
  });
});
