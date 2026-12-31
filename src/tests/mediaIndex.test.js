import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeJellyfin } from "./helpers/fakeJellyfin.js";

let jf;
vi.mock("axios", () => ({ default: { get: (...args) => jf.axios.get(...args), post: (...args) => jf.axios.post(...args) } }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { findJellyfinItemIds, findJellyfinItemByTmdbId, getSeasonNumbers, resetMediaIndex } = await import("../jellyfin/mediaIndex.js");

const MINUTE = 60_000;
const details = { name: "Dark Matter", original_name: "Dark Matter", first_air_date: "2024-05-07" };
const find = (id, type = "tv", d = details) => findJellyfinItemIds(id, type, "key", "http://jf", async () => d);
const series = (id, name, year, ids, extra) => jf.addSeries(id, name, year, ids, [], extra);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z") });
  jf = createFakeJellyfin();
  resetMediaIndex();
  series("first", "Aaa", 2001, { Tmdb: "39340" }); // what an ignored filter would return
  vi.advanceTimersByTime(60 * MINUTE);
});
afterEach(() => vi.useRealTimers());

describe("exact TMDB id", () => {
  it("finds the item, whatever its title and year are", async () => {
    series("right", "Völlig anders", 1999, { Tmdb: "255661" });
    expect(await find("255661")).toEqual(["right"]);
    expect(await find(255661)).toEqual(["right"]);
  });

  it("keeps movies and series with the same id or title apart", async () => {
    jf.add({ Id: "movie", Type: "Movie", Name: "Dark Matter", ProductionYear: 2024, ProviderIds: { Tmdb: "5" } });
    jf.add({ Id: "movie-without-id", Type: "Movie", Name: "Dark Matter", ProductionYear: 2024 });
    expect(await find("5", "tv")).toEqual([]);
    expect(await find("5", "movie")).toEqual(["movie"]);
  });

  it("wins over an item with the same title and no id", async () => {
    series("no-id", "Dark Matter", 2024, {});
    series("right", "Dark Matter", 2024, { Tmdb: "1" });
    expect(await find("1")).toEqual(["right"]);
  });

  it("returns the newest first when a title exists in several libraries", async () => {
    series("old", "Dark Matter", 2024, { Tmdb: "1" });
    vi.advanceTimersByTime(MINUTE);
    series("new", "Dark Matter", 2024, { Tmdb: "1" });
    expect(await find("1")).toEqual(["new", "old"]);
  });
});

describe("items without a matching TMDB id", () => {
  it.each([
    ["another TMDB id, same title and year", "Dark Matter", 2024, { Tmdb: "999" }],
    ["another TMDB id but the same IMDb id", "Dark Matter", 2024, { Tmdb: "999", Imdb: "tt1" }],
    ["a similar title in the same year", "Dark Matter Kids", 2024, {}],
    ["the title inside another word", "Darker Matters", 2024, {}],
    ["another year", "Dark Matter", 2015, {}],
    ["no year", "Dark Matter", undefined, {}],
    ["another IMDb id", "Dark Matter", 2024, { Imdb: "tt2" }],
    ["another TVDB id", "Dark Matter", 2024, { Tvdb: "888" }],
  ])("never matches %s", async (_label, name, year, ids) => {
    series("wrong", name, year, ids);
    expect(await find("1", "tv", { ...details, external_ids: { imdb_id: "tt1", tvdb_id: 777 } })).toEqual([]);
  });

  it("matches identical title, year and type if there is exactly one", async () => {
    series("right", "dark  matter", 2024, {});
    expect(await find("1")).toEqual(["right"]);
    series("second", "Dark Matter", 2024, {});
    vi.advanceTimersByTime(MINUTE);
    expect(await find("1")).toEqual([]);
  });

  it("is ambiguous when another item with the same title and year has a different id", async () => {
    series("no-id", "Dark Matter", 2024, {});
    series("other", "Dark Matter", 2024, { Tmdb: "999" });
    expect(await find("1")).toEqual([]);
  });

  it("matches by IMDb or TVDB id even if the title differs", async () => {
    series("right", "Dunkle Materie", 2023, { Tvdb: "777" });
    expect(await find("1", "tv", { ...details, external_ids: { tvdb_id: 777 } })).toEqual(["right"]);
  });

  it.each([
    ["localized title", "Die Bärenbrüder", undefined],
    ["decomposed Unicode", "Die Ba\u0308renbru\u0308der", undefined],
    ["original title", "葬送のフリーレン", undefined],
    ["original title stored in Jellyfin", "Something else", "葬送のフリーレン"],
    ["translation in a third language", "Frieren: Beyond Journey's End", undefined],
  ])("accepts the %s", async (_label, name, originalTitle) => {
    series("right", name, 2023, {}, { OriginalTitle: originalTitle });
    const multilingual = {
      name: "Die Bärenbrüder", original_name: "葬送のフリーレン", first_air_date: "2023-09-29",
      translations: { translations: [{ iso_639_1: "en", data: { name: "Frieren: Beyond Journey's End" } }, { iso_639_1: "fr", data: { name: "" } }] },
    };
    expect(await find("1", "tv", multilingual)).toEqual(["right"]);
  });

  it("does not match other scripts that share only the year", async () => {
    series("wrong", "進撃の巨人", 2023, {});
    expect(await find("1", "tv", { name: "葬送のフリーレン", first_air_date: "2023-09-29" })).toEqual([]);
  });
});

describe("keeping the index up to date", () => {
  it("loads the library once and then only asks for changes", async () => {
    for (let i = 0; i < 2500; i++) jf.add({ Id: `m${i}`, Type: "Movie", Name: `Movie ${i}`, ProductionYear: 2000, ProviderIds: { Tmdb: `${10_000 + i}` } });
    vi.advanceTimersByTime(60 * MINUTE);
    expect(await find("12499", "movie")).toEqual(["m2499"]);
    expect(jf.requests).toHaveLength(4); // 3 pages + check of the match

    jf.requests.length = 0;
    expect(await find("10000", "movie")).toEqual(["m0"]);
    expect(jf.requests).toHaveLength(1);

    jf.requests.length = 0;
    vi.advanceTimersByTime(MINUTE);
    expect(await find("77", "movie")).toEqual([]);
    expect(jf.requests).toHaveLength(1);
    expect(jf.fullLoads()).toHaveLength(0);
  });

  it("finds items that were added or identified later", async () => {
    expect(await find("1")).toEqual([]);
    vi.advanceTimersByTime(30 * MINUTE);
    series("late", "file.name.2024", undefined, {});
    expect(await find("1")).toEqual([]);
    vi.advanceTimersByTime(30 * MINUTE);
    jf.update("late", { ProviderIds: { Tmdb: "1" } });
    expect(await find("1")).toEqual(["late"]);
    expect(jf.fullLoads()).toHaveLength(1);
  });

  it("never returns an item that was deleted or got another id", async () => {
    series("a", "A", 2020, { Tmdb: "1" });
    series("b", "B", 2020, { Tmdb: "2" });
    expect(await find("1")).toEqual(["a"]);
    jf.remove("a");
    jf.update("b", { ProviderIds: { Tmdb: "3" } });
    expect(await find("1")).toEqual([]);
    expect(await find("2")).toEqual([]);
    expect(await find("3")).toEqual(["b"]);
  });

  it("shares requests between simultaneous lookups", async () => {
    for (let i = 1; i <= 20; i++) series(`s${i}`, `S${i}`, 2020, { Tmdb: `${i}` });
    const ids = await Promise.all(Array.from({ length: 40 }, (_, i) => findJellyfinItemByTmdbId(i + 1, "tv", "key", "http://jf")));
    expect(ids.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `s${i + 1}`));
    expect(ids.slice(20).every((id) => id === null)).toBe(true);
    expect(jf.requests.length).toBeLessThanOrEqual(3);
  });

  it("starts over when another server is configured", async () => {
    await find("1");
    await findJellyfinItemIds("1", "tv", "key", "http://other", async () => null);
    expect(jf.fullLoads()).toHaveLength(2);
  });

  it("only reads from Jellyfin", async () => {
    series("a", "A", 2020, { Tmdb: "1" });
    await find("1");
    await find("2");
    await getSeasonNumbers("1", "key", "http://jf");
    expect(jf.requests.every((r) => r.method === "GET" && !r.path.includes("Refresh"))).toBe(true);
  });
});

describe("when Jellyfin is not available", () => {
  it.each([
    ["HTTP 503", 60_000, () => jf.httpError(503)],
    ["HTTP 429 with Retry-After", 600_000, () => jf.httpError(429, { "retry-after": "600" })],
    ["a network error", 60_000, () => Object.assign(new Error("refused"), { code: "ECONNREFUSED" })],
  ])("reports %s instead of 'missing' and pauses before asking again", async (_label, pause, error) => {
    series("right", "Dark Matter", 2024, { Tmdb: "1" });
    jf.failure = error;
    await expect(find("1")).rejects.toThrow();
    for (let i = 0; i < 20; i++) expect(await findJellyfinItemByTmdbId("1", "tv", "key", "http://jf")).toBeNull();
    expect(jf.requests).toHaveLength(1);

    jf.failure = null;
    vi.advanceTimersByTime(pause - 1);
    await expect(find("1")).rejects.toThrow();
    vi.advanceTimersByTime(1);
    expect(await find("1")).toEqual(["right"]);
  });

  it("does not mistake an empty library for missing items", async () => {
    jf.items = [];
    await expect(find("1")).rejects.toThrow(/no movies or series/);
  });
});

describe("getSeasonNumbers", () => {
  it("returns seasons with episodes, without specials and empty seasons", async () => {
    jf.addSeries("s", "Show", 2020, { Tmdb: "1" }, [0, 1, 3]);
    jf.addSeason("s", 4, { episodes: 0 });
    jf.addSeries("other", "Other", 2020, { Tmdb: "2" }, [9]);
    expect(await getSeasonNumbers(1, "key", "http://jf")).toEqual([1, 3]);
  });

  it("combines the seasons of a series that exists in two libraries", async () => {
    jf.addSeries("a", "Show", 2020, { Tmdb: "1" }, [1, 2]);
    jf.addSeries("b", "Show", 2020, { Tmdb: "1" }, [2, 3]);
    expect(await getSeasonNumbers(1, "key", "http://jf")).toEqual([1, 2, 3]);
  });

  it("returns null for a missing series and throws during an outage", async () => {
    expect(await getSeasonNumbers(1, "key", "http://jf")).toBeNull();
    jf.failure = () => jf.httpError(503);
    vi.advanceTimersByTime(MINUTE);
    await expect(getSeasonNumbers(1, "key", "http://jf")).rejects.toThrow("HTTP 503");
  });
});
