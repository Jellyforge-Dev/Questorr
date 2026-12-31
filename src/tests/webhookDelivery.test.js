import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";

// Uses the real dedup store and dispatcher; only HTTP and Discord are fake.
const axiosGet = vi.fn();
vi.mock("axios", () => ({ default: { get: axiosGet, post: vi.fn() } }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const ALEX = "111111111111111111";
const SAM = "222222222222222222";
let sent; // successful messages: "channel:id" or "dm:id"
let failing; // targets that reject messages
let delayMs;
let webhook, poller, state;

const deliver = async (target, options) => {
  if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  if (failing.has(target)) throw new Error("Missing Access");
  sent.push(target);
  options_.push({ target, ...options });
  return { id: `m${sent.length}` };
};
let options_;
const client = {
  isReady: () => true,
  channels: { fetch: async (id) => ({ id, send: (options) => deliver(`channel:${id}`, options) }) },
  users: { fetch: async (id) => ({ send: (options) => deliver(`dm:${id}`, options), displayAvatarURL: () => "https://cdn/x.png" }) },
};

/** Load all modules from scratch, like a restart. Files are kept. */
async function restart() {
  vi.resetModules();
  webhook = await import("../../seerrWebhook.js");
  poller = await import("../bot/jellyfinPoller.js");
  state = await import("../bot/botState.js");
}
const receive = ({ type = "MEDIA_AVAILABLE", media = "tv", tmdbId = "1434", id, user = "Alex", seasons, extra } = {}) =>
  webhook.handleSeerrWebhook({ body: {
    notification_type: type, subject: "Family Guy", message: "x",
    media: { media_type: media, tmdbId },
    request: { ...(id && { request_id: String(id) }), ...(user && { requestedBy_username: user }) },
    extra: extra ?? (seasons ? [{ name: "Requested Seasons", value: seasons }] : []),
  } }, null, client);
const take = () => sent.splice(0);
const BOTH = ["channel:main", `dm:${ALEX}`];

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  for (const file of fs.readdirSync("config")) fs.rmSync(`config/${file}`);
  for (const key of ["SEERR_URL", "SEERR_API_KEY", "JELLYFIN_API_KEY", "JELLYFIN_BASE_URL", "TMDB_API_KEY", "APPROVAL_DM_ONLY", "NOTIFY_ON_AVAILABLE", "ADMIN_CHANNEL_ID", "JELLYFIN_NOTIFICATION_LIBRARIES", "SEERR_ROOT_FOLDER_CHANNELS", "CHANNEL_MOVIES", "CHANNEL_SERIES"]) delete process.env[key];
  Object.assign(process.env, {
    SEERR_CHANNEL_ID: "main", JELLYFIN_CHANNEL_ID: "main", JELLYFIN_RETRY_DELAY_SECONDS: "0",
    JELLYFIN_NOTIFY_MOVIES: "true", JELLYFIN_NOTIFY_SEASONS: "true", JELLYFIN_NOTIFY_EPISODES: "true", JELLYFIN_NOTIFY_SERIES: "true",
    USER_MAPPINGS: JSON.stringify([{ discordUserId: ALEX, seerrDisplayName: "Alex" }, { discordUserId: SAM, seerrDisplayName: "Sam" }]),
  });
  axiosGet.mockReset().mockRejectedValue(new Error("offline"));
  sent = []; options_ = []; failing = new Set(); delayMs = 0;
  await restart();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("availability of several seasons", () => {
  it("announces two requests for the same series within 48 hours separately", async () => {
    await receive({ id: 1, seasons: "23" });
    expect(take()).toEqual(BOTH);
    await receive({ id: 2, seasons: "24" });
    expect(take()).toEqual(BOTH);
  });

  it("announces a request for several seasons once", async () => {
    await receive({ id: 1, seasons: "23, 24" });
    await receive({ id: 1, seasons: "23, 24" });
    expect(take()).toEqual(BOTH);
  });

  it("does not repeat a season, also after a restart, until 48 hours have passed", async () => {
    await receive({ id: 1, seasons: "23" });
    take();
    for (const wait of [1000, 31_000, 47 * HOUR - 60_000]) {
      vi.setSystemTime(Date.now() + wait);
      await restart();
      await receive({ id: 1, seasons: "23" });
      expect(take()).toEqual([]);
    }
  });

  it("does not lose a request because of an entry written by an older version", async () => {
    fs.writeFileSync("config/notify-dedup.json", JSON.stringify({ "tv-1434": Date.now() + 40 * HOUR, "movie-7": Date.now() + 40 * HOUR }));
    await restart();
    await receive({ id: 2, seasons: "24" });
    expect(take()).toEqual(BOTH);
    await receive({ id: 3, media: "movie", tmdbId: "7" });
    expect(take()).toEqual([`dm:${ALEX}`]); // the channel already has the movie
  });

  it("is not blocked when the poller announced the series, a season or an episode", async () => {
    const show = { SeriesName: "Family Guy", ParentIndexNumber: 24, IndexNumber: 1 };
    for (const item of [
      { Id: "s", Type: "Series", Name: "Family Guy", ProviderIds: { Tmdb: "1434" } },
      { ...show, Id: "se", Type: "Season", IndexNumber: 24, Name: "Staffel 24", ProviderIds: { Tmdb: "484484" } },
      { ...show, Id: "e", Type: "Episode", Name: "Folge 1", ProviderIds: { Tmdb: "6676747" } },
    ]) await poller.notifyItem(client, item, "key", "http://jf");
    expect(take()).toHaveLength(3);
    await receive({ id: 1, seasons: "24" });
    expect(take()).toEqual(BOTH);
  });
});

describe("requests and recipients", () => {
  it("delivers requests of two users that arrive at the same time", async () => {
    delayMs = 500;
    const done = Promise.all([receive({ id: 1, user: "Alex", seasons: "1" }), receive({ id: 2, user: "Sam", seasons: "2" })]);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(take().sort()).toEqual(["channel:main", "channel:main", `dm:${ALEX}`, `dm:${SAM}`]);
  });

  it("announces a movie once, but tells every requester", async () => {
    await receive({ id: 1, media: "movie", user: "Alex" });
    await receive({ id: 2, media: "movie", user: "Sam" });
    expect(take()).toEqual([...BOTH, `dm:${SAM}`]);
  });

  it.each(["MEDIA_PENDING", "MEDIA_APPROVED", "MEDIA_AUTO_APPROVED", "MEDIA_DECLINED"])("does not drop a second %s request of the same series within 30 seconds", async (type) => {
    process.env.ADMIN_CHANNEL_ID = "main";
    await receive({ type, id: 1 });
    const first = take();
    expect(first).toContain(`dm:${ALEX}`);
    await receive({ type, id: 1 });
    expect(take()).toEqual([]);
    await receive({ type, id: 2 });
    expect(take()).toEqual(first);
  });

  it("never mixes up the event types of one request", async () => {
    process.env.APPROVAL_DM_ONLY = "false";
    for (const type of ["MEDIA_PENDING", "MEDIA_APPROVED", "MEDIA_AVAILABLE", "MEDIA_DECLINED"]) {
      await receive({ type, id: 1, seasons: "1" });
      expect(take(), type).toContain(`dm:${ALEX}`);
    }
  });

  it("reports a repeated approval after 30 seconds", async () => {
    await receive({ type: "MEDIA_APPROVED", id: 1 });
    vi.setSystemTime(Date.now() + 31_000);
    await receive({ type: "MEDIA_APPROVED", id: 1 });
    expect(take()).toEqual([`dm:${ALEX}`, `dm:${ALEX}`]);
    // Discord would silently drop the second message if the nonce was the same.
    expect(options_[0].nonce).not.toBe(options_[1].nonce);
  });

  it("repeats a message with the same nonce when it is unknown whether it arrived", async () => {
    const nonces = [];
    const users = { fetch: async () => ({ send: async ({ nonce }) => { nonces.push(nonce); throw new Error("timeout"); } }) };
    const body = { notification_type: "MEDIA_APPROVED", subject: "x", message: "x", media: { media_type: "tv", tmdbId: "1" }, request: { request_id: "1", requestedBy_username: "Alex" } };
    await webhook.handleSeerrWebhook({ body }, null, { ...client, users });
    await webhook.handleSeerrWebhook({ body }, null, { ...client, users });
    expect(nonces).toHaveLength(2);
    expect(nonces[0]).toBe(nonces[1]);
  });
});

describe("webhooks without a request id", () => {
  it("are told apart by season, order does not matter", async () => {
    await receive({ seasons: "1, 2" });
    await receive({ seasons: "2, 1" });
    expect(take()).toEqual(BOTH);
    await receive({ seasons: "3" });
    expect(take()).toEqual(BOTH);
    vi.setSystemTime(Date.now() + 47 * HOUR);
    await receive({ seasons: "3" });
    expect(take()).toEqual([]);
  });

  it("are told apart by requester when there is no season either", async () => {
    await receive({ user: "Alex" });
    await receive({ user: "Alex" });
    await receive({ user: "Sam" });
    expect(take()).toEqual([...BOTH, "channel:main", `dm:${SAM}`]);
  });

  it("only block the same title for 30 minutes when nothing else is known", async () => {
    await receive({ user: null, extra: [{ name: "Something", value: "5" }] });
    await receive({ user: null });
    expect(take()).toEqual(["channel:main"]);
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    await receive({ user: null });
    expect(take()).toEqual(["channel:main"]);
  });

  it("reach every recipient, even if only the Discord ID differs", async () => {
    const send = (discordId) => webhook.handleSeerrWebhook({ body: {
      notification_type: "MEDIA_AVAILABLE", subject: "Dune", message: "x", media: { media_type: "movie", tmdbId: "7" },
      request: { requestedBy_settings_discordId: discordId },
    } }, null, client);
    await send(ALEX);
    await send(SAM);
    await send(SAM);
    expect(take()).toEqual([...BOTH, `dm:${SAM}`]);
  });

  it("do not treat an unrendered placeholder as an id", async () => {
    await receive({ id: "{{request_id}}", seasons: "1" });
    await receive({ id: "{{request_id}}", seasons: "2" });
    expect(take()).toEqual([...BOTH, ...BOTH]);
  });
});

describe("failed deliveries", () => {
  it.each(["tv", "movie"])("still sends the DM when the channel fails, and later only the channel message (%s)", async (media) => {
    failing.add("channel:main");
    await receive({ id: 1, media });
    expect(take()).toEqual([`dm:${ALEX}`]);
    failing.clear();
    await receive({ id: 1, media }); // right away, not after 30 seconds
    expect(take()).toEqual(["channel:main"]);
    await receive({ id: 1, media });
    expect(take()).toEqual([]);
  });

  it("tries a failed DM again without repeating the channel message, also after a restart", async () => {
    failing.add(`dm:${ALEX}`);
    await receive({ id: 1, seasons: "1" });
    expect(take()).toEqual(["channel:main"]);
    failing.clear();
    await restart();
    await receive({ id: 1, seasons: "1" });
    expect(take()).toEqual([`dm:${ALEX}`]);
  });

  it("sends the DM when no channel is configured", async () => {
    delete process.env.SEERR_CHANNEL_ID;
    delete process.env.JELLYFIN_CHANNEL_ID;
    await receive({ id: 1, seasons: "1" });
    expect(take()).toEqual([`dm:${ALEX}`]);
  });

  it("a failed admin message does not stop the DM and can be repeated", async () => {
    process.env.ADMIN_CHANNEL_ID = "admin";
    failing.add("channel:admin").add("channel:main");
    await receive({ type: "MEDIA_PENDING", id: 1 });
    expect(take()).toEqual([`dm:${ALEX}`]);
    failing.clear();
    await receive({ type: "MEDIA_PENDING", id: 1 });
    expect(take()).toHaveLength(1);
  });

  it("delivers once when identical webhooks arrive in parallel", async () => {
    delayMs = 500;
    const done = Promise.all([1, 2, 3].map(() => receive({ id: 1, seasons: "1" })));
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(take()).toEqual(BOTH);
  });

  it("a parallel webhook takes over when the first one fails", async () => {
    delayMs = 500;
    failing.add("channel:main");
    const done = Promise.all([receive({ id: 1, seasons: "1" }), receive({ id: 1, seasons: "1" })]);
    await vi.advanceTimersByTimeAsync(1200); // the first one has failed in the channel and sent its DM
    failing.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(take()).toEqual([`dm:${ALEX}`, "channel:main"]);
  });

  it("asks Discord to ignore repetitions, separately for every message", async () => {
    await receive({ id: 1, seasons: "1" });
    await receive({ id: 2, seasons: "2" });
    expect(options_.every((o) => o.enforceNonce === true && o.nonce.length <= 25)).toBe(true);
    expect(new Set(options_.map((o) => o.nonce)).size).toBe(4);
  });
});

describe("webhook and Jellyfin poller", () => {
  const movie = { Id: "m1", Type: "Movie", Name: "Dune", ProviderIds: { Tmdb: "1434" } };

  it("announce a movie once and send the DM, no matter who is first", async () => {
    await poller.notifyItem(client, movie, "key", "http://jf");
    await receive({ id: 1, media: "movie" });
    expect(take()).toEqual(BOTH);
    await poller.notifyItem(client, { ...movie, Id: "m2" }, "key", "http://jf");
    expect(take()).toEqual([]);
  });

  it("announce a movie once when both start at the same time", async () => {
    delayMs = 500;
    const done = Promise.all([receive({ id: 1, media: "movie" }), poller.notifyItem(client, movie, "key", "http://jf")]);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(take().sort()).toEqual([...BOTH].sort());
  });

  it("the poller stays quiet about a requested movie, which is released after the announcement", async () => {
    state.pendingRequests.set("1434-movie", new Set([ALEX]));
    await poller.notifyItem(client, movie, "key", "http://jf");
    expect(take()).toEqual([]);
    await receive({ id: 1, media: "movie" });
    expect(take()).toEqual(BOTH);
    expect(state.pendingRequests.size).toBe(0);
  });

  it("sends no DM and asks nobody when availability DMs are switched off", async () => {
    process.env.NOTIFY_ON_AVAILABLE = "false";
    await receive({ id: 1, seasons: "1" });
    await receive({ id: 1, seasons: "1" });
    expect(take()).toEqual(["channel:main"]);
  });
});

it("test notifications are always sent", async () => {
  for (let i = 0; i < 2; i++) {
    await webhook.handleSeerrWebhook({ body: { notification_type: "TEST_NOTIFICATION", subject: "Test", message: "x" } }, null, client);
  }
  expect(take()).toHaveLength(2);
});
