import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeJellyfin } from "./helpers/fakeJellyfin.js";

let jf;
vi.mock("axios", () => ({ default: { get: (...args) => jf.axios.get(...args), post: (...args) => jf.axios.post(...args) } }));
vi.mock("../utils/configFile.js", () => ({ CONFIG_PATH: "/tmp/questorr-available-test/config.json" }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../utils/notificationDispatcher.js", () => ({ shouldPost: () => ({ post: true }), markPosted: vi.fn(), markApprovalDmSent: vi.fn() }));
vi.mock("../bot/botState.js", () => ({ botState: { discordClient: null }, pendingRequests: new Map(), savePendingRequests: vi.fn() }));

const { handleSeerrWebhook, findVerifiedJellyfinItem } = await import("../../seerrWebhook.js");
const { botState } = await import("../bot/botState.js");
const { resetMediaIndex } = await import("../jellyfin/mediaIndex.js");
const { invalidateLibraryMap } = await import("../jellyfin/libraryResolver.js");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
let messages; // everything visible in Discord
let sendError;
let nextTmdbId = 1000; // TMDB details are cached between tests
let tmdbId;

function makeClient() {
  const client = { ready: true, isReady: () => client.ready, user: { id: "bot" }, users: { fetch: async () => null } };
  const channel = (channelId) => ({
    id: channelId,
    send: async ({ components = [] }) => {
      if (sendError?.(channelId)) throw new Error("Missing Access");
      const message = {
        id: `m${messages.length}-${channelId}`, channelId, components,
        edit: async (changes) => Object.assign(message, changes),
        delete: async () => { messages = messages.filter((m) => m !== message); },
      };
      messages.push(message);
      return message;
    },
    messages: {
      fetch: async (id) => messages.find((m) => m.id === id) ?? (() => { throw Object.assign(new Error("Unknown Message"), { code: 10008 }); })(),
    },
  });
  client.channels = { fetch: async (id) => channel(id) };
  return client;
}
const visible = () => messages.map((m) => {
  const urls = m.components.flatMap((row) => row.toJSON().components).map((b) => b.url || "");
  return `${m.channelId}: ${urls.find((u) => u.startsWith("http://jf"))?.match(/id=([^&]+)/)?.[1] ?? "no watch button"}`;
});
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);

let client;
async function mediaAvailable() {
  const done = handleSeerrWebhook({ body: {
    notification_type: "MEDIA_AVAILABLE", subject: "Dark Matter (2024)", message: "x",
    media: { media_type: "tv", tmdbId, status: "AVAILABLE" }, request: {}, extra: [],
  } }, null, client);
  await wait(0);
  await done;
}
const addShow = (extra) => jf.addSeries("right", "Dark Matter", 2024, { Tmdb: String(tmdbId) }, [1], { LibraryId: "lib-shows", ...extra });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z") });
  for (const key of ["SEERR_ROOT_FOLDER_CHANNELS", "CHANNEL_SERIES", "CHANNEL_MOVIES", "SEERR_URL", "JELLYFIN_CHANNEL_ID", "JELLYFIN_RETRY_DELAY_SECONDS"]) delete process.env[key];
  Object.assign(process.env, {
    JELLYFIN_API_KEY: "key", JELLYFIN_BASE_URL: "http://jf", JELLYFIN_SERVER_ID: "srv", TMDB_API_KEY: "tmdb", SEERR_CHANNEL_ID: "default",
    JELLYFIN_NOTIFICATION_LIBRARIES: JSON.stringify({ "lib-shows": "shows", "lib-kids": "kids" }),
  });
  tmdbId = nextTmdbId++;
  jf = createFakeJellyfin();
  jf.tmdb[`tv/${tmdbId}`] = { name: "Dark Matter", original_name: "Dark Matter", first_air_date: "2024-05-07", overview: "x" };
  jf.libraries = [{ ItemId: "lib-shows", Name: "Shows" }, { ItemId: "lib-kids", Name: "Kids" }];
  jf.addSeries("first", "Aaa", 2001, { Tmdb: "39340" }, [], { LibraryId: "lib-kids" });
  // Looks similar, same year, but is another show.
  jf.addSeries("wrong", "Dark Matter Kids", 2024, { Tmdb: "999" }, [], { LibraryId: "lib-kids" });
  resetMediaIndex();
  invalidateLibraryMap();
  messages = [];
  sendError = null;
  client = makeClient();
  botState.discordClient = null;
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("MEDIA_AVAILABLE", () => {
  it("goes to the right channel with the right link when Jellyfin has the item", async () => {
    addShow();
    await mediaAvailable();
    expect(visible()).toEqual(["shows: right"]);
    await wait(60 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not use a similar item while the right one is missing", async () => {
    await mediaAvailable();
    expect(visible()).toEqual(["default: no watch button"]);
    expect(await findVerifiedJellyfinItem(tmdbId, "tv")).toBeNull();
  });

  it.each([[1], [10], [90], [300]])("moves the message once Jellyfin has the item after %i minutes, without a duplicate", async (minutes) => {
    await mediaAvailable();
    await wait(minutes * MINUTE);
    expect(visible()).toEqual(["default: no watch button"]);
    addShow();
    await wait(31 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
    await wait(10 * 60 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("only adds the button when the channel came from the root folder", async () => {
    process.env.SEERR_ROOT_FOLDER_CHANNELS = JSON.stringify({ "/tv": "root" });
    process.env.SEERR_URL = "http://seerr";
    const get = jf.axios.get;
    jf.axios.get = async (url, config) => new URL(url).hostname === "seerr"
      ? { data: { rootFolder: "/tv", media: { tmdbId }, mediaInfo: { requests: [{ rootFolder: "/tv" }] } } }
      : get(url, config);
    process.env.SEERR_API_KEY = "seerr";
    await mediaAvailable();
    delete process.env.SEERR_API_KEY;
    expect(visible()).toEqual(["root: no watch button"]);
    addShow();
    await wait(2 * MINUTE);
    expect(visible()).toEqual(["root: right"]);
  });

  it("adds the button in place when no libraries are mapped", async () => {
    process.env.JELLYFIN_NOTIFICATION_LIBRARIES = "{}";
    await mediaAvailable();
    addShow();
    await wait(2 * MINUTE);
    expect(visible()).toEqual(["default: right"]);
  });

  it("corrects a media-type channel when the library has its own channel", async () => {
    process.env.CHANNEL_SERIES = "series";
    await mediaAvailable();
    expect(visible()).toEqual(["series: no watch button"]);
    addShow();
    await wait(2 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
  });

  it("does not bring back a message that was deleted in Discord", async () => {
    await mediaAvailable();
    messages = [];
    addShow();
    await wait(60 * MINUTE);
    expect(visible()).toEqual([]);
  });

  it("does not post a second message when the old one cannot be deleted", async () => {
    await mediaAvailable();
    messages[0].delete = async () => { throw new Error("Discord error"); };
    addShow();
    await wait(7 * 60 * MINUTE);
    expect(messages).toHaveLength(1);
  });

  it("does not lose the message when the right channel rejects it", async () => {
    await mediaAvailable();
    sendError = (channelId) => channelId === "shows";
    addShow();
    await wait(60 * MINUTE);
    expect(visible()).toEqual(["default: right"]);
  });

  it("continues with the new Discord client after the bot was restarted", async () => {
    await mediaAvailable();
    client.ready = false;
    botState.discordClient = makeClient();
    addShow();
    await wait(2 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
  });

  it("survives a Jellyfin outage without hammering it", async () => {
    jf.failure = () => jf.httpError(503);
    await mediaAvailable();
    await wait(60 * MINUTE);
    expect(jf.requests.length).toBeLessThanOrEqual(8);
    expect(visible()).toEqual(["default: no watch button"]);
    jf.failure = null;
    addShow();
    await wait(31 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
  });

  it("gives up after 6 hours with few, read-only requests and one full load per rebuild", async () => {
    await mediaAvailable();
    await wait(24 * 60 * MINUTE);
    expect(vi.getTimerCount()).toBe(0);
    expect(jf.requests.length).toBeLessThanOrEqual(20);
    expect(jf.fullLoads()).toHaveLength(1);
    expect(jf.requests.every((r) => r.method === "GET")).toBe(true);
    expect(messages).toHaveLength(1);
  });

  it("does not wait for a slow Jellyfin", async () => {
    addShow();
    jf.delayMs = 40 * SECOND;
    const done = mediaAvailable();
    await wait(16 * SECOND);
    await done;
    expect(visible()).toEqual(["default: no watch button"]);
    jf.delayMs = 0;
    await wait(5 * MINUTE);
    expect(visible()).toEqual(["shows: right"]);
  });

  it("can be switched off with a retry delay of 0", async () => {
    process.env.JELLYFIN_RETRY_DELAY_SECONDS = "0";
    await mediaAvailable();
    expect(vi.getTimerCount()).toBe(0);
  });
});
