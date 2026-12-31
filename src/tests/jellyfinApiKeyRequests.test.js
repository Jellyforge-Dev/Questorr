import { describe, it, expect, vi, beforeEach } from "vitest";

const axiosGet = vi.fn();
vi.mock("axios", () => ({ default: { get: axiosGet } }));
vi.mock("../utils/logger.js", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const {
  fetchItemsByIds, fetchItemPath, fetchItemsAddedSince, JellyfinUnavailableError, fetchLatestAdditions,
  scanAllItemsForUnseen, seedAllItemIds, seasonHasEpisodes,
} = await import("../api/jellyfin.js");

beforeEach(() => { axiosGet.mockReset(); });

// Jellyfin answers GET /Items/{id} with an error for API keys, because that
// endpoint needs a user. Only the /Items list endpoint works without one.
function fakeJellyfin(items) {
  axiosGet.mockImplementation(async (url, { params }) => {
    if (url !== "http://jf/Items") throw new Error("Request failed with status code 400");
    return { data: { Items: items.filter((i) => i.Id === params.Ids) } };
  });
}

describe("single item lookups with an API key", () => {
  it("fetches item details", async () => {
    fakeJellyfin([{ Id: "a", Name: "Show" }]);
    expect(await fetchItemsByIds(["a"], "key", "http://jf/")).toEqual([{ Id: "a", Name: "Show" }]);
    expect(await fetchItemsByIds(["gone"], "key", "http://jf")).toEqual([]);
  });

  it("fetches the item path", async () => {
    fakeJellyfin([{ Id: "a", Path: "/tv/Show" }]);
    expect(await fetchItemPath("a", "key", "http://jf")).toBe("/tv/Show");
  });
});

describe("missing (virtual) items", () => {
  it.each([
    ["fetchItemsAddedSince", () => fetchItemsAddedSince("key", "http://jf")],
    ["fetchLatestAdditions", () => fetchLatestAdditions("key", "http://jf")],
    ["scanAllItemsForUnseen", () => scanAllItemsForUnseen("key", "http://jf", new Set())],
    ["seedAllItemIds", () => seedAllItemIds("key", "http://jf", () => {})],
  ])("%s excludes them", async (_name, run) => {
    axiosGet.mockResolvedValue({ data: { Items: [] } });
    await run();
    expect(axiosGet.mock.calls[0][1].params.ExcludeLocationTypes).toBe("Virtual");
  });
});

describe("seasonHasEpisodes", () => {
  const season = { Id: "s3", SeriesId: "show", IndexNumber: 3 };

  it("only counts episodes that have a file", async () => {
    axiosGet.mockResolvedValue({ data: { Items: [] } });
    expect(await seasonHasEpisodes(season, "key", "http://jf")).toBe(false);
    expect(axiosGet.mock.calls[0][1].params).toMatchObject({
      ParentId: "show", ParentIndexNumber: 3, IncludeItemTypes: "Episode", Recursive: true, ExcludeLocationTypes: "Virtual",
    });
    axiosGet.mockResolvedValue({ data: { Items: [{ Id: "e" }] } });
    expect(await seasonHasEpisodes(season, "key", "http://jf")).toBe(true);
  });

  it("does not hold a season back when it cannot be checked", async () => {
    axiosGet.mockRejectedValue(Object.assign(new Error("bad request"), { response: { status: 400 } }));
    expect(await seasonHasEpisodes(season, "key", "http://jf")).toBe(true);
    expect(await seasonHasEpisodes({ Id: "x" }, "key", "http://jf")).toBe(true);
  });

  it("reports an outage instead of guessing", async () => {
    axiosGet.mockRejectedValue(Object.assign(new Error("busy"), { response: { status: 429, headers: { "retry-after": "90" } } }));
    const err = await seasonHasEpisodes(season, "key", "http://jf").catch((e) => e);
    expect(err).toBeInstanceOf(JellyfinUnavailableError);
    expect(err.retryAfterMs).toBe(90_000);
  });
});
