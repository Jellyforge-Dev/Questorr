import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const markPosted = vi.fn();
const shouldPost = vi.fn(() => ({ post: true }));
const checkMediaStatus = vi.fn(() => ({ exists: false }));
const fetchItemDetails = vi.fn();
const fetchItemsAddedSince = vi.fn(async () => []);
const seasonHasEpisodes = vi.fn(async () => true);
const tmdbGetDetails = vi.fn();
const fetchLibraryMap = vi.fn(async () => ({ libraries: [], libraryIdMap: new Map() }));

vi.mock("../utils/notificationDispatcher.js", () => ({ markPosted, shouldPost }));
vi.mock("../api/seerr.js", () => ({ checkMediaStatus }));
vi.mock("../../seerrWebhook.js", () => ({ getEventButtons: () => ({ showWatch: false, showImdb: false, showLetterboxd: false }) }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../api/jellyfin.js", () => ({
  findLibraryByAncestors: vi.fn(async () => null),
  fetchLatestAdditions: vi.fn(async () => []),
  fetchItemsAddedSince,
  seasonHasEpisodes,
  scanAllItemsForUnseen: vi.fn(async () => ({ newItems: [], totalScanned: 0 })),
  seedAllItemIds: vi.fn(async () => 0),
  fetchItemDetails,
  fetchLibraryMap,
  getLibraryChannels: () => ({}),
}));

vi.mock("../api/tmdb.js", () => ({ findBestBackdrop: () => null, tmdbGetDetails, tmdbResolveJellyfinItem: vi.fn(async () => null) }));

const { notifyItem, processPendingMetadata, _pendingMetadataForTests, hasFullMetadata } = await import("../bot/jellyfinPoller.js");
const pending = _pendingMetadataForTests();

function makeClient(send) {
  return { channels: { fetch: vi.fn(async () => ({ send })) } };
}

beforeEach(() => {
  vi.clearAllMocks();
  seasonHasEpisodes.mockResolvedValue(true);
  pending.clear();
  process.env.JELLYFIN_CHANNEL_ID = "chan-1";
  process.env.TMDB_API_KEY = "REPLACE_ME";
  delete process.env.SEERR_URL;
  delete process.env.SEERR_API_KEY;
});
afterEach(() => {
  delete process.env.TMDB_API_KEY;
  delete process.env.JELLYFIN_CHANNEL_ID;
});

describe("processPendingMetadata", () => {
  it("posts a basic notification and dequeues an item that has aged out", async () => {
    pending.set("jf-1", 1); // firstSeen far in the past → aged past METADATA_MAX_WAIT_MS
    fetchItemDetails.mockResolvedValue({ Id: "jf-1", Type: "Movie", Name: "Boss Level", ProviderIds: {} });
    const send = vi.fn(async () => ({ id: "m" }));

    await processPendingMetadata(makeClient(send), "key", "http://jf");

    expect(send).toHaveBeenCalledTimes(1);
    expect(pending.has("jf-1")).toBe(false);
  });

  it("keeps an item queued when it is neither ready nor aged out", async () => {
    pending.set("jf-2", Date.now()); // just queued
    fetchItemDetails.mockResolvedValue({ Id: "jf-2", Type: "Movie", Name: "Fresh", ProviderIds: {} }); // no tmdbId → not ready
    const send = vi.fn(async () => ({ id: "m" }));

    await processPendingMetadata(makeClient(send), "key", "http://jf");

    expect(send).not.toHaveBeenCalled();
    expect(pending.has("jf-2")).toBe(true);
  });

  it("drops an aged-out item that no longer exists in Jellyfin", async () => {
    pending.set("jf-3", 1); // aged out
    fetchItemDetails.mockResolvedValue(null); // gone
    const send = vi.fn(async () => ({ id: "m" }));

    await processPendingMetadata(makeClient(send), "key", "http://jf");

    expect(send).not.toHaveBeenCalled();
    expect(pending.has("jf-3")).toBe(false);
  });

  it("does nothing when the queue is empty", async () => {
    const send = vi.fn(async () => ({ id: "m" }));
    await processPendingMetadata(makeClient(send), "key", "http://jf");
    expect(fetchItemDetails).not.toHaveBeenCalled();
  });
});

describe("seasons and episodes wait for metadata", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const show = { poster_path: "/show.jpg", overview: "Series overview.", seasons: [] };
  const episode = { Id: "ep", Type: "Episode", Name: "show.s10e03", SeriesId: "show", SeriesName: "Show", ParentIndexNumber: 10, IndexNumber: 3, ProviderIds: {} };
  const season = { Id: "se", Type: "Season", Name: "Season 3", SeriesId: "show", SeriesName: "Show", IndexNumber: 3, ProviderIds: {} };
  let items;
  let send;

  beforeEach(() => {
    process.env.JELLYFIN_NOTIFY_EPISODES = "true";
    process.env.JELLYFIN_NOTIFY_SEASONS = "true";
    items = { show: { Id: "show", ProviderIds: {} } };
    fetchItemDetails.mockImplementation(async (id) => items[id] ?? null);
    tmdbGetDetails.mockResolvedValue(show);
    send = vi.fn(async () => ({ id: "m" }));
  });
  afterEach(() => {
    delete process.env.JELLYFIN_NOTIFY_EPISODES;
    delete process.env.JELLYFIN_NOTIFY_SEASONS;
  });

  const notify = (item) => notifyItem(makeClient(send), item, "key", "http://jf", new Map(), new Map(), {});
  const runQueue = () => processPendingMetadata(makeClient(send), "key", "http://jf");

  it("queues an episode until its series and the episode itself are identified", async () => {
    await notify(episode);
    items.ep = episode;
    items.show = { Id: "show", ProviderIds: { Tmdb: "42" } };
    await runQueue();
    expect(send).not.toHaveBeenCalled();

    items.ep = { ...episode, Name: "Real title", Overview: "Episode overview." };
    await runQueue();
    expect(send).toHaveBeenCalledTimes(1);
    const embed = send.mock.calls[0][0].embeds[0].data;
    expect(embed.title).toContain("Real title");
    expect(embed.thumbnail.url).toContain("/show.jpg");
    expect(pending.size).toBe(0);
  });

  it("posts at once when everything is already there", async () => {
    items.show = { Id: "show", ProviderIds: { Tmdb: "42" } };
    await notify(season);
    expect(send).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(0);
  });

  it("does not wait without a TMDB key", async () => {
    delete process.env.TMDB_API_KEY;
    await notify(episode);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never announces a season that only has missing episodes", async () => {
    seasonHasEpisodes.mockResolvedValue(false);
    items.show = { Id: "show", ProviderIds: { Tmdb: "42" } };
    items.se = season;
    await notify(season);
    pending.set("se", Date.now() - DAY);
    await runQueue();
    expect(send).not.toHaveBeenCalled();
    expect(pending.has("se")).toBe(true);

    seasonHasEpisodes.mockResolvedValue(true);
    await runQueue();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("drops such a season after a week", async () => {
    seasonHasEpisodes.mockResolvedValue(false);
    items.se = season;
    pending.set("se", Date.now() - 8 * DAY);
    await runQueue();
    expect(send).not.toHaveBeenCalled();
    expect(pending.has("se")).toBe(false);
  });
});
