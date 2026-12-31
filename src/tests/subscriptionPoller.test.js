import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createFakeJellyfin } from "./helpers/fakeJellyfin.js";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "questorr-subpoll-"));
const STORE = path.join(TMP_DIR, "subscription-store.json");
let jf;
vi.mock("axios", () => ({ default: { get: (...args) => jf.axios.get(...args), post: (...args) => jf.axios.post(...args) } }));
vi.mock("../utils/configFile.js", () => ({ CONFIG_PATH: path.join(TMP_DIR, "config.json") }));
vi.mock("../utils/botStrings.js", () => ({ t: (k, v) => (v ? `${v.title}: ${v.season ?? v.seasons}` : k) }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../bot/botState.js", () => ({ botState: { discordClient: null } }));

const store = await import("../utils/subscriptionStore.js");
const { botState } = await import("../bot/botState.js");
const { checkNewSeasons, startSubscriptionPoller, stopSubscriptionPoller } = await import("../bot/subscriptionPoller.js");
const { handleSubscribeCommand } = await import("../bot/commands/subscribe.js");
const { default: cache } = await import("../utils/cache.js");
const { resetMediaIndex } = await import("../jellyfin/mediaIndex.js");

const HOUR = 60 * 60_000;
let dms;
let sendDm;
let messages;
const client = { users: { fetch: async (id) => ({ send: (message) => { messages.push(message); return sendDm(id, message.content ?? message.embeds[0].data.description); } }) } };
const check = () => { vi.advanceTimersByTime(HOUR); return checkNewSeasons(client); };
const stored = () => JSON.parse(fs.readFileSync(STORE, "utf-8")).series;
/** Subscriptions as written by v2.4.5 and older. */
function loadOldStore(...subs) {
  fs.writeFileSync(STORE, JSON.stringify({ series: subs.map((s) => ({ discordUserId: "u1", tmdbId: 1, title: "Show", seasonCount: 0, ...s })), weekly: ["u9"] }));
  store.load();
}
const subscribe = (userId = "u1") => handleSubscribeCommand({
  user: { id: userId },
  options: { getSubcommand: () => "series", getString: () => "1|tv|Show" },
  deferReply: async () => {}, editReply: async () => {},
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z") });
  Object.assign(process.env, { JELLYFIN_API_KEY: "key", JELLYFIN_BASE_URL: "http://jf", SUBSCRIPTION_POLL_INTERVAL_MINUTES: "60", TMDB_API_KEY: "tmdb" });
  jf = createFakeJellyfin();
  jf.addSeries("first", "Aaa", 2001, { Tmdb: "39340" }, [1]);
  jf.addSeries("show", "Show", 2020, { Tmdb: "1" }, [1, 2, 3]);
  resetMediaIndex();
  store.clear();
  dms = [];
  messages = [];
  for (const key of ["SEERR_URL", "JELLYFIN_SERVER_ID", "NOTIF_BUTTONS_MEDIA_AVAILABLE_DM"]) delete process.env[key];
  sendDm = async (id, text) => { dms.push(`${id} ${text}`); };
});
afterEach(() => { stopSubscriptionPoller(); vi.useRealTimers(); });
afterAll(() => fs.rmSync(TMP_DIR, { recursive: true, force: true }));

describe("subscriptions from before v2.4.6", () => {
  it("are kept and brought up to date without a DM", async () => {
    loadOldStore({}, { discordUserId: "u2", seasonCount: 2 }, { tmdbId: 39340, title: "Aaa" });
    await check();
    await check();
    expect(dms).toEqual([]);
    expect(stored()).toEqual([
      { discordUserId: "u1", tmdbId: 1, title: "Show", seasonCount: 3, seasons: [1, 2, 3] },
      { discordUserId: "u2", tmdbId: 1, title: "Show", seasonCount: 3, seasons: [1, 2, 3] },
      { discordUserId: "u1", tmdbId: 39340, title: "Aaa", seasonCount: 1, seasons: [1] },
    ]);
    expect(store.getWeeklyUsers()).toEqual(["u9"]);
  });

  it("report the next new season exactly once, also after a restart", async () => {
    loadOldStore({}, { discordUserId: "u2" });
    await check();
    jf.addSeason("show", 4);
    await check();
    store.load();
    resetMediaIndex();
    await check();
    expect(dms).toEqual(["u1 Show: 4", "u2 Show: 4"]);
  });

  it.each([
    ["before anything was read", (r) => r.includeitemtypes === "Movie,Series"],
    ["while reading the seasons", (r) => r.includeitemtypes === "Season"],
    ["while checking the episodes", (r) => r.includeitemtypes === "Episode"],
  ])("stay untouched when Jellyfin fails %s", async (_label, matches) => {
    loadOldStore({});
    const before = fs.readFileSync(STORE, "utf-8");
    const get = jf.axios.get;
    jf.axios.get = async (url, config) => {
      const lower = Object.fromEntries(Object.entries(config.params || {}).map(([k, v]) => [k.toLowerCase(), v]));
      if (matches(lower)) throw jf.httpError(503);
      return get(url, config);
    };
    await check();
    expect(fs.readFileSync(STORE, "utf-8")).toBe(before);
    expect(store.allSeries()[0].seasons).toBeUndefined();

    jf.axios.get = get;
    await check();
    expect(dms).toEqual([]);
    expect(store.allSeries()[0].seasons).toEqual([1, 2, 3]);
  });

  it("are not set to empty when Jellyfin has lost its library", async () => {
    loadOldStore({});
    const items = jf.items;
    jf.items = [];
    await check();
    expect(store.allSeries()[0].seasons).toBeUndefined();
    jf.items = items;
    await check();
    expect(dms).toEqual([]);
  });
});

describe("new seasons", () => {
  it("are reported once, together if several arrive at the same time", async () => {
    await subscribe();
    await check();
    expect(dms).toEqual([]);
    jf.addSeason("show", 5);
    jf.addSeason("show", 4);
    await check();
    await check();
    expect(dms).toEqual(["u1 Show: 4 and 5"]);
  });

  it("are reported only when the first episode is there", async () => {
    await subscribe();
    jf.addSeason("show", 4, { episodes: 0 });
    await check();
    expect(dms).toEqual([]);
    jf.items.find((i) => i.Id === "show-s4e1").LocationType = "FileSystem";
    await check();
    expect(dms).toEqual(["u1 Show: 4"]);
  });

  it("are still noticed after an old season was deleted, which is not reported again", async () => {
    await subscribe();
    jf.items = jf.items.filter((i) => !i.Id.startsWith("show-s1"));
    await check();
    jf.addSeason("show", 4);
    await check();
    jf.addSeason("show", 1);
    await check();
    expect(dms).toEqual(["u1 Show: 4"]);
  });

  it("are reported for a series that was not in Jellyfin when subscribing", async () => {
    jf.remove("show");
    await subscribe();
    await check();
    jf.addSeries("show2", "Show", 2020, { Tmdb: "1" }, [1]);
    await check();
    expect(dms).toEqual(["u1 Show: 1"]);
  });

  it("are not lost during an outage", async () => {
    await subscribe();
    jf.addSeason("show", 4);
    jf.failure = () => jf.httpError(503);
    await check();
    jf.failure = null;
    await check();
    expect(dms).toEqual(["u1 Show: 4"]);
  });

  it("are sent again after a Discord error, but not to users who block DMs", async () => {
    await subscribe();
    await subscribe("blocked");
    jf.addSeason("show", 4);
    const attempts = [];
    sendDm = async (id) => { attempts.push(id); throw Object.assign(new Error("x"), { code: id === "blocked" ? 50007 : 500 }); };
    await check();
    sendDm = async (id) => { attempts.push(id); };
    await check();
    await check();
    expect(attempts).toEqual(["u1", "blocked", "u1"]);
  });
});

describe("buttons", () => {
  const links = (message) => Object.fromEntries((message.components || []).flatMap((row) => row.toJSON().components).map((b) => [b.label, b.url]));
  const newSeason = async (...numbers) => {
    await subscribe();
    numbers.forEach((number) => jf.addSeason("show", number));
    await check();
  };
  let tmdb;
  beforeEach(() => {
    process.env.SEERR_URL = "http://seerr:5055";
    tmdb = vi.fn(async () => ({ data: { id: 1, name: "Show", external_ids: { imdb_id: "tt0182576" } } }));
    const get = jf.axios.get;
    jf.axios.get = (url, config) => (url.includes("api.themoviedb.org") ? tmdb(url) : get(url, config));
    cache.clearAll();
  });

  it("link a single new season directly, with Seerr and IMDb of the series", async () => {
    await newSeason(4);
    expect(messages).toHaveLength(1);
    const found = links(messages[0]);
    expect(found.btn_watch_now).toMatch(/^http:\/\/jf.*id=show-s4(&|$)/);
    expect(found.btn_view_seerr).toBe("http://seerr:5055/tv/1");
    expect(found.btn_imdb).toBe("https://www.imdb.com/title/tt0182576/");
    expect(messages[0].enforceNonce).toBe(true);
    expect(messages[0].embeds[0].data.description).toBe("Show: 4");
  });

  it("link the series when several seasons are new", async () => {
    await newSeason(4, 5);
    expect(links(messages[0]).btn_watch_now).toMatch(/id=show(&|$)/);
  });

  it("follow the button settings of the dashboard", async () => {
    process.env.NOTIF_BUTTONS_MEDIA_AVAILABLE_DM = "watch,-seerr,-imdb";
    await newSeason(4);
    expect(Object.keys(links(messages[0]))).toEqual(["btn_watch_now"]);
    process.env.NOTIF_BUTTONS_MEDIA_AVAILABLE_DM = "-watch,-seerr,-imdb";
    jf.addSeason("show", 5);
    await check();
    expect(messages[1].components).toBeUndefined();
    expect(dms).toEqual(["u1 Show: 4", "u1 Show: 5"]);
  });

  it("do not stop the DM when TMDB fails", async () => {
    tmdb.mockRejectedValue(Object.assign(new Error("x"), { response: { status: 404 } }));
    await newSeason(4);
    expect(dms).toEqual(["u1 Show: 4"]);
    expect(links(messages[0])).not.toHaveProperty("btn_imdb");
    expect(links(messages[0])).toHaveProperty("btn_watch_now");
  });

  it("are left out when Discord rejects them", async () => {
    sendDm = async (id, text) => {
      if (messages.at(-1).components) throw Object.assign(new Error("Invalid Form Body"), { code: 50035 });
      dms.push(`${id} ${text}`);
    };
    await newSeason(4);
    await check();
    expect(dms).toEqual(["u1 Show: 4"]);
    expect(messages).toHaveLength(2);
  });

  it("are not a reason to send twice after a timeout; the repetition has the same nonce", async () => {
    sendDm = async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); };
    await newSeason(4);
    expect(messages).toHaveLength(1);
    await check();
    expect(messages).toHaveLength(2);
    expect(messages[1].nonce).toBe(messages[0].nonce);
  });

  it("need no further requests while there is no new season", async () => {
    await subscribe();
    tmdb.mockClear(); // the command itself loads the title
    cache.clearAll();
    await check();
    expect(tmdb).not.toHaveBeenCalled();
  });
});

it("subscribing during an outage stores no baseline and sends no DM later", async () => {
  jf.failure = () => jf.httpError(503);
  await subscribe();
  expect(stored()[0]).not.toHaveProperty("seasons");
  jf.failure = null;
  await check();
  expect(dms).toEqual([]);
  expect(stored()[0].seasons).toEqual([1, 2, 3]);
});

it("does not overlap checks, asks once per series and stops an outage check early", async () => {
  loadOldStore({}, { discordUserId: "u2" }, { tmdbId: 2 }, { tmdbId: 3 });
  jf.delayMs = 1000;
  const running = [checkNewSeasons(client), checkNewSeasons(client)];
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all(running);
  expect(jf.requests.filter((r) => r.params.includeitemtypes === "Season")).toHaveLength(1);

  jf.delayMs = 0;
  jf.requests.length = 0;
  jf.failure = () => jf.httpError(503);
  await check();
  expect(jf.requests).toHaveLength(1);
});

it("starts one minute after the bot and leaves no timer behind", async () => {
  loadOldStore({});
  botState.discordClient = client;
  startSubscriptionPoller();
  startSubscriptionPoller();
  expect(vi.getTimerCount()).toBe(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(store.allSeries()[0].seasons).toEqual([1, 2, 3]);
  stopSubscriptionPoller();
  expect(vi.getTimerCount()).toBe(0);
});

it("does nothing without a client", async () => {
  loadOldStore({});
  await checkNewSeasons(null);
  expect(jf.requests).toHaveLength(0);
});
