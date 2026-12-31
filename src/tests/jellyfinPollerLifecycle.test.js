import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

// The config directory is derived from process.cwd() on import. Point it to a
// temporary folder so the tests never touch a real config.
const dir = vi.hoisted(() => {
  const temp = process.getBuiltinModule("fs").mkdtempSync(process.getBuiltinModule("path").join(process.getBuiltinModule("os").tmpdir(), "questorr-poller-"));
  const realCwd = process.cwd;
  process.cwd = () => temp;
  return { path: path_(temp), restore: () => { process.cwd = realCwd; } };
  function path_(p) { return process.getBuiltinModule("path").join(p, "config"); }
});

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../utils/logger.js", () => ({ default: log }));
vi.mock("../utils/notificationDispatcher.js", () => ({ markPosted: vi.fn(), shouldPost: () => ({ post: true }) }));
vi.mock("../routes/botRoutes.js", () => ({ invalidateLibraryCache: vi.fn() }));
vi.mock("../../seerrWebhook.js", () => ({ getEventButtons: () => ({}) }));

// Fake Jellyfin at the HTTP client level, so every request is seen.
const requests = [];
let handler;
const send = (method) => vi.fn(async (url, a, b) => {
  const config = method === "GET" ? a : b;
  requests.push({ method, path: new URL(url).pathname, params: config?.params || {} });
  return handler(new URL(url).pathname, config?.params || {});
});
vi.mock("axios", () => ({
  default: { get: send("GET"), post: send("POST"), put: send("PUT"), patch: send("PATCH"), delete: send("DELETE") },
}));

const { startJellyfinPoller, stopJellyfinPoller, triggerManualPoll, getPollerStatus, _pendingMetadataForTests } =
  await import("../bot/jellyfinPoller.js");
const { deduplicator } = await import("../jellyfin/libraryResolver.js");
const { loadConfigToEnv, CONFIG_PATH } = await import("../utils/configFile.js");
dir.restore();
if (path.dirname(CONFIG_PATH) !== dir.path) throw new Error("refusing to run against a real config");
fs.mkdirSync(dir.path, { recursive: true });

const INTERVAL = 120_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const API_KEY = "REPLACE_ME";
let library;
let posted;
let client;

const movie = (id, ageDays = 0) => ({
  Id: id, Type: "Movie", Name: id, ProviderIds: {}, DateCreated: new Date(Date.now() - ageDays * DAY).toISOString(),
});
const fail = (status, headers = {}) => Object.assign(new Error(`status ${status}`), { response: { status, headers } });

function serveLibrary(pathname, params) {
  if (pathname !== "/Items") return { data: [] };
  let items = [...library].sort((a, b) => b.DateCreated.localeCompare(a.DateCreated));
  if (params.Ids) items = items.filter((i) => params.Ids.split(",").includes(i.Id));
  const start = params.StartIndex || 0;
  return { data: { Items: items.slice(start, start + (params.Limit || 1000)), TotalRecordCount: items.length } };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const polls = (n) => vi.advanceTimersByTimeAsync(n * INTERVAL);
async function startSeeded() {
  startJellyfinPoller(client);
  await flush();
  requests.length = 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const f of fs.readdirSync(dir.path)) fs.rmSync(path.join(dir.path, f), { force: true });
  deduplicator.seenItems.clear();
  _pendingMetadataForTests().clear();
  requests.length = 0;
  posted = [];
  library = Array.from({ length: 1200 }, (_, i) => movie(`old-${i}`, 30 + i));
  handler = serveLibrary;
  client = {
    isReady: () => true,
    channels: { fetch: async () => ({ send: async (m) => { posted.push(m.embeds[0].data.title); return { id: "m" }; } }) },
  };
  Object.assign(process.env, {
    JELLYFIN_BASE_URL: "http://jf", JELLYFIN_API_KEY: API_KEY, JELLYFIN_CHANNEL_ID: "chan",
    JELLYFIN_POLL_INTERVAL_SECONDS: "120", JELLYFIN_NOTIFY_MOVIES: "true",
  });
  for (const key of ["TMDB_API_KEY", "SEERR_URL", "SEERR_API_KEY", "JELLYFIN_NOTIFICATION_LIBRARIES", "JELLYFIN_RECENT_ADDED_DAYS", "JELLYFIN_AUTO_REFRESH"]) delete process.env[key];
});
afterEach(async () => {
  stopJellyfinPoller();
  await vi.advanceTimersByTimeAsync(30 * MINUTE); // let slow requests of a test finish
  vi.useRealTimers();
});

describe("read-only access to Jellyfin", () => {
  it("sends no writing request in 30 polls, and one request per poll when nothing changed", async () => {
    await startSeeded();
    await polls(29);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    // Old items end the search after the first page, even for the hourly deep poll.
    expect(requests).toHaveLength(29);
    await polls(1);
    expect(getPollerStatus().totalPolls).toBeGreaterThanOrEqual(30);
    expect(requests.some((r) => r.method !== "GET" || r.path.includes("Refresh"))).toBe(false);
  });

  it("ignores JELLYFIN_AUTO_REFRESH=true from an old config and removes it", async () => {
    const file = path.join(dir.path, "config.json");
    fs.writeFileSync(file, JSON.stringify({
      JELLYFIN_AUTO_REFRESH: "true", JELLYFIN_BASE_URL: "http://jf", JELLYFIN_API_KEY: API_KEY, JELLYFIN_POLL_INTERVAL_SECONDS: "120",
    }));
    expect(loadConfigToEnv()).toBe(true);
    process.env.JELLYFIN_AUTO_REFRESH = "true"; // e.g. from docker-compose
    await startSeeded();
    library.push(movie("new"));
    await polls(30);
    await triggerManualPoll({ mode: "full" });
    await polls(1);
    expect(posted).toEqual(["new"]);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf-8"))).not.toHaveProperty("JELLYFIN_AUTO_REFRESH");
  });

  it("has no writing HTTP call outside the Seerr client and the webhook test", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const files = ["app.js", "seerrWebhook.js"];
    for (const f of fs.readdirSync(path.join(root, "src"), { recursive: true })) {
      if (f.endsWith(".js") && !/^(tests|web)/.test(f)) files.push(path.join("src", f));
    }
    const writing = files.filter((f) => /axios(\.(post|put|patch|delete|request)|\()/.test(fs.readFileSync(path.join(root, f), "utf-8")));
    expect(writing.map((f) => f.replace(/\\/g, "/"))).toEqual(["app.js", "src/api/seerr.js"]);
  });
});

describe("timer handling", () => {
  it("has one timer after stop/start during initialization and none after stopping", async () => {
    let release;
    handler = (p, params) => new Promise((resolve) => { release = () => resolve(serveLibrary(p, params)); });
    startJellyfinPoller(client);
    const releaseOld = release;
    stopJellyfinPoller();
    startJellyfinPoller(client);
    handler = serveLibrary;
    releaseOld();
    release();
    await flush();
    expect(vi.getTimerCount()).toBe(1);
    expect(getPollerStatus()).toMatchObject({ running: true, initialized: true });

    startJellyfinPoller(client);
    await flush();
    expect(vi.getTimerCount()).toBe(1);

    stopJellyfinPoller();
    expect(vi.getTimerCount()).toBe(0);
    requests.length = 0;
    await polls(5);
    expect(requests).toHaveLength(0);
    expect(getPollerStatus().running).toBe(false);
  });

  it("does not save a seed that was interrupted by a stop", async () => {
    let release;
    handler = (p, params) => params.StartIndex ? new Promise((r) => { release = () => r(serveLibrary(p, params)); }) : serveLibrary(p, params);
    startJellyfinPoller(client);
    await flush();
    stopJellyfinPoller();
    release();
    await flush();
    expect(fs.existsSync(path.join(dir.path, "seen-items.json"))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never overlaps polls or a manual scan when Jellyfin is slow", async () => {
    await startSeeded();
    let active = 0, max = 0;
    handler = async (p, params) => {
      max = Math.max(max, ++active);
      await new Promise((r) => setTimeout(r, 5 * MINUTE));
      active--;
      return serveLibrary(p, params);
    };
    await polls(1);
    await triggerManualPoll({ mode: "full" });
    await triggerManualPoll({ mode: "fast" });
    await polls(10);
    expect(requests.length).toBeGreaterThan(1);
    expect(max).toBe(1);
  });

  it("keeps items for the next start when it is stopped while notifying", async () => {
    await startSeeded();
    library.push(movie("a"), movie("b"), movie("c"));
    const original = client.channels;
    client.channels = { fetch: async () => ({ send: async (m) => { posted.push(m.embeds[0].data.title); stopJellyfinPoller(); return {}; } }) };
    await polls(1);
    expect(posted).toHaveLength(1);

    client.channels = original;
    _pendingMetadataForTests().clear(); // as after a process restart
    await startSeeded();
    await polls(1);
    expect(posted.sort()).toEqual(["a", "b", "c"]);
  });
});

describe("outages", () => {
  it.each([
    ["HTTP 503", () => fail(503)],
    ["HTTP 429", () => fail(429)],
    ["a network error", () => Object.assign(new Error("refused"), { code: "ECONNREFUSED" })],
  ])("backs off on %s without extra requests and recovers", async (_name, error) => {
    await startSeeded();
    handler = () => { throw error(); };
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    // 2 min interval, then waits of 2, 4, 8, 10, 10 … minutes
    expect(requests.length).toBeLessThanOrEqual(8);
    expect(vi.getTimerCount()).toBe(1);

    handler = serveLibrary;
    library.push(movie("after-outage"));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(posted).toEqual(["after-outage"]);
    requests.length = 0;
    await polls(3);
    expect(requests).toHaveLength(3); // back to the normal interval
  });

  it("respects Retry-After", async () => {
    await startSeeded();
    handler = () => { throw fail(429, { "retry-after": "1800" }); };
    await polls(1);
    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    expect(requests).toHaveLength(1);
  });

  it("retries the first seed instead of announcing the whole library later", async () => {
    library = Array.from({ length: 300 }, (_, i) => movie(`existing-${i}`, 1));
    handler = () => { throw fail(503); };
    startJellyfinPoller(client);
    await flush();
    expect(fs.existsSync(path.join(dir.path, "seen-items.json"))).toBe(false);
    handler = serveLibrary;
    await polls(5);
    expect(posted).toEqual([]);
    expect(getPollerStatus().initialized).toBe(true);
  });
});

describe("finding items", () => {
  it("finds media imported with an older date behind the first page", async () => {
    library = Array.from({ length: 700 }, (_, i) => movie(`recent-${i}`, 1 + i / 1000));
    await startSeeded();
    await polls(2);
    library.push(movie("late-import", 5));
    await polls(1);
    expect(posted).toEqual(["late-import"]);
  });

  it("finds it within an hour even if the total count did not change", async () => {
    library = Array.from({ length: 700 }, (_, i) => movie(`recent-${i}`, 1 + i / 1000));
    await startSeeded();
    await polls(2);
    library.shift();
    library.push(movie("late-import", 5));
    await vi.advanceTimersByTimeAsync(62 * MINUTE);
    expect(posted).toEqual(["late-import"]);
  });

  it("announces a bulk import of more than 1000 items completely, each once", async () => {
    await startSeeded();
    for (let i = 0; i < 1500; i++) library.push(movie(`bulk-${i}`));
    await polls(3);
    expect(posted).toHaveLength(1500);
    expect(new Set(posted).size).toBe(1500);
  });

  it("still finds new items with the manual scan", async () => {
    await startSeeded();
    library.push(movie("manual"));
    await triggerManualPoll({ mode: "full" });
    await flush();
    expect(posted).toEqual(["manual"]);
  });

  it("caches the library list", async () => {
    process.env.JELLYFIN_NOTIFICATION_LIBRARIES = JSON.stringify({ lib: "chan" });
    handler = (p, params) => p === "/Library/VirtualFolders" ? { data: [{ ItemId: "lib", Name: "Movies" }] } : serveLibrary(p, params);
    await startSeeded();
    for (const id of ["a", "b", "c"]) { library.push(movie(id)); await polls(1); }
    expect(posted).toEqual(["a", "b", "c"]);
    expect(requests.filter((r) => r.path === "/Library/VirtualFolders")).toHaveLength(1);
  });
});

describe("logging", () => {
  it("logs start, interval, stop and a poll summary, but never the API key", async () => {
    process.env.JELLYFIN_API_KEY = "secret-key-123";
    await startSeeded();
    await polls(1);
    handler = () => { throw fail(503); };
    await polls(1);
    stopJellyfinPoller();
    const lines = Object.values(log).flatMap((fn) => fn.mock.calls.map((c) => c.map((a) => a?.stack || JSON.stringify(a)).join(" ")));
    const text = lines.join("\n");
    expect(text).toMatch(/Starting – polling every 120s/);
    expect(text).toMatch(/Poll finished: 1 API call\(s\), 200 items checked, 0 new/);
    expect(text).toMatch(/next try in 120s/);
    expect(text).toMatch(/Stopped/);
    expect(text).not.toContain("secret-key-123");
  });
});
