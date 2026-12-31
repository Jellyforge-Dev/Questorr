import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ get: null }));
vi.mock("axios", () => ({ default: { get: (...args) => h.get(...args) } }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { handleAutocomplete } = await import("../bot/autocomplete/index.js");
const { default: cache } = await import("../utils/cache.js");
const { default: logger } = await import("../utils/logger.js");
const { coalesce } = await import("../utils/coalesce.js");

const later = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));
const isSearch = (url) => url.includes("/search/");
const shows = (query) => [1, 2].map((id) => ({ id, media_type: "tv", name: `${query} ${id}`, first_air_date: "2011-01-09" }));
const details = { number_of_seasons: 3, created_by: [{ name: "Loren" }] };
let calls;
let searchMs;
let detailsMs;

function type(value, { user = "u1", command = "subscribe", option = "title", respond = vi.fn(async () => {}) } = {}) {
  const interaction = {
    commandName: command, user: { id: user }, respond,
    options: { getFocused: () => ({ name: option, value }), getSubcommand: () => "series", getString: () => null },
  };
  const startedAt = Date.now();
  let answeredAfter = null;
  interaction.respond = vi.fn((choices) => { answeredAfter ??= Date.now() - startedAt; return respond(choices); });
  return { interaction, done: handleAutocomplete(interaction), answer: () => interaction.respond.mock.calls[0]?.[0], answeredAfter: () => answeredAfter };
}
const names = (input) => input.answer().map((choice) => choice.name);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  cache.clearAll();
  Object.assign(process.env, { TMDB_API_KEY: "tmdb", BOT_LANGUAGE: "en" });
  calls = [];
  searchMs = 100;
  detailsMs = 100;
  h.get = async (url, config) => {
    calls.push(url);
    if (isSearch(url)) return later(searchMs, { data: { results: shows(config.params.query) } });
    return later(detailsMs, { data: details });
  };
});
afterEach(() => vi.useRealTimers());

describe("autocomplete answers", () => {
  it("contain the details when TMDB is fast", async () => {
    const input = type("bob");
    await vi.advanceTimersByTimeAsync(300);
    expect(input.answer()[0]).toEqual({ name: "📺 bob 1 (2011) — created by Loren — 3 seasons", value: "1|tv" });
    expect(input.interaction.respond).toHaveBeenCalledTimes(1);
  });

  it("come in time without details when those are slow, which are cached for the next input", async () => {
    detailsMs = 4000;
    const input = type("bob");
    await vi.advanceTimersByTimeAsync(5000);
    expect(input.answeredAfter()).toBeLessThan(2000);
    expect(names(input)).toEqual(["📺 bob 1 (2011)", "📺 bob 2 (2011)"]);

    calls = [];
    const next = type("bob");
    await vi.advanceTimersByTimeAsync(10);
    expect(names(next)[0]).toContain("Loren");
    expect(calls).toEqual([]);
  });

  it("come in time when the search is slow, once, and without loading details afterwards", async () => {
    searchMs = 4000;
    const input = type("bob");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(input.answeredAfter()).toBe(2000);
    expect(input.interaction.respond.mock.calls).toEqual([[[]]]);
    expect(calls).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no result after 2000 ms"));
  });

  it("are empty and sent once when the search fails", async () => {
    h.get = async () => { throw Object.assign(new Error("x"), { response: { status: 401 } }); };
    const input = type("bob");
    await vi.advanceTimersByTimeAsync(10);
    expect(input.interaction.respond.mock.calls).toEqual([[[]]]);
    expect(logger.error).toHaveBeenCalled();
  });

  it("keep the titles whose details fail", async () => {
    const get = h.get;
    h.get = (url, config) => (url.endsWith("/1") ? Promise.reject(Object.assign(new Error("x"), { response: { status: 404 } })) : get(url, config));
    const input = type("bob");
    await vi.advanceTimersByTimeAsync(300);
    expect(names(input)).toEqual(["📺 bob 1 (2011)", "📺 bob 2 (2011) — created by Loren — 3 seasons"]);
  });

  it.each([[10062, "too late"], [40060, "already has an answer"], [50035, "did not accept"]])(
    "are not repeated after Discord error %i, which is logged", async (code, text) => {
      const input = type("bob", { respond: async () => { throw Object.assign(new Error("Discord"), { code }); } });
      await vi.advanceTimersByTimeAsync(300);
      await expect(input.done).resolves.toBeUndefined();
      expect(input.interaction.respond).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(text));
    });

  it.each(["search", "status", "trending", "cast", "report"])("of /%s come in time when the service hangs", async (command) => {
    Object.assign(process.env, { JELLYFIN_API_KEY: "key", JELLYFIN_BASE_URL: "http://jf" });
    h.get = () => later(60_000, { data: {} });
    const input = type("bob", { command });
    await vi.advanceTimersByTimeAsync(2000);
    expect(input.interaction.respond.mock.calls).toEqual([[[]]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(input.interaction.respond).toHaveBeenCalledTimes(1);
  });

  it.each(["tag", "quality", "server"])("for the option %s come in time when Seerr hangs", async (option) => {
    Object.assign(process.env, { SEERR_URL: "http://seerr", SEERR_API_KEY: "key" });
    h.get = () => later(60_000, { data: [] });
    const input = type("", { command: "request", option });
    await vi.advanceTimersByTimeAsync(2000);
    expect(input.interaction.respond.mock.calls).toEqual([[[]]]);
    await vi.advanceTimersByTimeAsync(300_000);
  });

  it("never exceed the length Discord accepts", async () => {
    h.get = async () => ({ data: { results: [{ id: 1, media_type: "movie", title: "x".repeat(150) }] } });
    const input = type("bob", { command: "status" });
    await vi.advanceTimersByTimeAsync(10);
    expect(input.answer()[0].name.length).toBeLessThanOrEqual(100);
    expect(input.answer()[0].value).toHaveLength(100);
  });
});

describe("fast input", () => {
  it("loads details only for the latest input of a user", async () => {
    const inputs = [];
    for (const text of ["bo", "bob", "bobs"]) {
      inputs.push(type(text));
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.filter(isSearch)).toHaveLength(3);
    expect(calls.filter((url) => !isSearch(url))).toHaveLength(2);
    expect(names(inputs[0])).toEqual(["📺 bo 1 (2011)", "📺 bo 2 (2011)"]);
    expect(names(inputs[2])[0]).toContain("Loren");
    inputs.forEach((input) => expect(input.interaction.respond).toHaveBeenCalledTimes(1));
  });

  it("of several users stays independent, equal lookups are shared", async () => {
    const a = type("bob", { user: "a" });
    const b = type("dune", { user: "b" });
    const c = type("Bob", { user: "c" });
    await vi.advanceTimersByTimeAsync(500);
    expect(names(a)[0]).toBe("📺 bob 1 (2011) — created by Loren — 3 seasons");
    expect(names(b)[0]).toBe("📺 dune 1 (2011) — created by Loren — 3 seasons");
    expect(names(c)[0]).toContain("Loren");
    expect(calls.filter(isSearch)).toHaveLength(2);
    expect(calls.filter((url) => !isSearch(url))).toHaveLength(2);
  });

  it.each([["cast", "title", { results: [{ id: 1, name: "Bob" }] }], ["discover", "genre", { genres: [{ id: 1, name: "Bob" }] }]])(
    "of /%s asks TMDB once for the same list", async (command, option, data) => {
      h.get = vi.fn(async () => ({ data }));
      for (let i = 0; i < 3; i++) {
        const input = type("bob", { command, option });
        await vi.advanceTimersByTimeAsync(10);
        expect(names(input)).toEqual(["Bob"]);
      }
      expect(h.get).toHaveBeenCalledTimes(1);
    });
});

it("a failed shared lookup is not remembered", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue("ok");
  await expect(Promise.allSettled([coalesce("k", load), coalesce("k", load)])).resolves.toMatchObject([{ status: "rejected" }, { status: "rejected" }]);
  await expect(coalesce("k", load)).resolves.toBe("ok");
  expect(load).toHaveBeenCalledTimes(2);
});
