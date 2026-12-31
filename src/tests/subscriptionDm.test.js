import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ subs: [], seasons: [], known: [], details: null, axiosGet: null }));
vi.mock("axios", () => ({ default: { get: (...args) => h.axiosGet(...args) } }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../utils/subscriptionStore.js", () => ({
  allSeries: () => h.subs,
  addKnownSeasons: (...args) => h.known.push(args),
}));
vi.mock("../jellyfin/mediaIndex.js", () => ({ getSeasons: async () => h.seasons, findJellyfinItemIds: vi.fn() }));

const { checkNewSeasons } = await import("../bot/subscriptionPoller.js");
const { default: cache } = await import("../utils/cache.js");

const DETAILS = {
  id: 32726, name: "Bob's Burgers", first_air_date: "2011-01-09",
  poster_path: "/poster.jpg", backdrop_path: "/backdrop.jpg", external_ids: { imdb_id: "tt1561755" },
};
const ENV = ["BOT_LANGUAGE", "EMBED_SHOW_IMAGES", "EMBED_FOOTER_TEXT", "NOTIF_BUTTONS_MEDIA_AVAILABLE_DM", "JELLYFIN_SERVER_ID"];
let sent;
let send;
const client = { users: { fetch: async (id) => ({ send: (message) => send(id, message) }) } };
const subscription = (discordUserId = "u1") => ({ discordUserId, tmdbId: 32726, title: "Bob's Burgers", seasons: [1] });
const newSeasons = async (...numbers) => {
  h.seasons = [1, ...numbers].map((number) => ({ number, id: `season${number}`, seriesId: "series" }));
  await checkNewSeasons(client);
  return sent[0]?.message;
};
const embedOf = (message) => message.embeds[0].toJSON();
const urlsOf = (message) => message.components.flatMap((row) => row.toJSON().components).map((button) => button.url);

beforeEach(() => {
  ENV.forEach((key) => delete process.env[key]);
  Object.assign(process.env, { BOT_LANGUAGE: "de", JELLYFIN_API_KEY: "key", JELLYFIN_BASE_URL: "http://jf", SEERR_URL: "http://seerr", TMDB_API_KEY: "tmdb" });
  cache.clearAll();
  h.subs = [subscription()];
  h.known = [];
  h.axiosGet = vi.fn(async () => ({ data: DETAILS }));
  sent = [];
  send = async (id, message) => { sent.push({ id, message }); };
});
afterEach(() => ENV.forEach((key) => delete process.env[key]));

describe("subscription DM", () => {
  it("is an embed with poster, title, year and seasons", async () => {
    process.env.EMBED_FOOTER_TEXT = "My server";
    const message = await newSeasons(16);
    expect(message.content).toBeUndefined();
    expect(embedOf(message)).toMatchObject({
      author: { name: "🆕 Neue Staffel!" },
      title: "Bob's Burgers (2011)",
      description: "Staffel 16 von **Bob's Burgers** ist jetzt auf Jellyfin verfügbar.",
      thumbnail: { url: "https://image.tmdb.org/t/p/w500/poster.jpg" },
      image: { url: "https://image.tmdb.org/t/p/w1280/backdrop.jpg" },
      footer: { text: "My server" },
    });
  });

  it.each([
    ["one season", [16], "id=season16"],
    ["several seasons", [15, 16], "id=series"],
  ])("keeps the three buttons for %s", async (_label, numbers, target) => {
    const urls = urlsOf(await newSeasons(...numbers));
    expect(urls).toHaveLength(3);
    expect(urls.find((url) => url.startsWith("http://jf"))).toContain(target);
    expect(urls).toContain("http://seerr/tv/32726");
    expect(urls).toContain("https://www.imdb.com/title/tt1561755/");
  });

  it("respects the switch for images", async () => {
    process.env.EMBED_SHOW_IMAGES = "false";
    const embed = embedOf(await newSeasons(16));
    expect(embed).not.toHaveProperty("thumbnail");
    expect(embed).not.toHaveProperty("image");
  });

  it.each([
    ["TMDB has no artwork", async () => ({ data: { id: 32726, name: "Bob's Burgers" } }), "Bob's Burgers"],
    ["TMDB fails", async () => { throw Object.assign(new Error("x"), { response: { status: 404 } }); }, "Bob's Burgers"],
    ["TMDB answers nonsense", async () => ({ data: { name: 5, poster_path: {}, first_air_date: 7 } }), null],
  ])("arrives when %s", async (_label, get, title) => {
    h.axiosGet = vi.fn(get);
    const message = await newSeasons(16);
    expect(sent).toHaveLength(1);
    if (title) {
      expect(embedOf(message).title).toBe(title);
      expect(embedOf(message)).not.toHaveProperty("thumbnail");
    }
    expect(h.known).toEqual([["u1", 32726, [16]]]);
  });

  it("falls back to the full text without embed when Discord rejects everything else", async () => {
    const attempts = [];
    send = async (id, message) => {
      attempts.push(message);
      if (message.embeds) throw Object.assign(new Error("Invalid Form Body"), { code: 50035 });
      sent.push({ id, message });
    };
    const message = await newSeasons(15, 16);
    expect(attempts).toHaveLength(3);
    expect(new Set(attempts.map((attempt) => attempt.nonce)).size).toBe(1);
    expect(message.content).toBe("🆕 Neue Staffeln! Die Staffeln 15 und 16 von **Bob's Burgers** sind jetzt auf Jellyfin verfügbar.");
    expect(h.known).toEqual([["u1", 32726, [15, 16]]]);
  });

  it.each([
    ["works", async () => ({ data: DETAILS })],
    ["fails", async () => { throw Object.assign(new Error("x"), { response: { status: 404 } }); }],
  ])("asks TMDB once for all subscribers when it %s", async (_label, get) => {
    h.axiosGet = vi.fn(get);
    h.subs = ["u1", "u2", "u3"].map(subscription);
    await newSeasons(16);
    expect(sent.map((dm) => dm.id)).toEqual(["u1", "u2", "u3"]);
    expect(h.axiosGet).toHaveBeenCalledTimes(1);
  });
});

describe("singular and plural", () => {
  it.each([
    ["de", [16], "🆕 Neue Staffel!", "Staffel 16 von **Bob's Burgers** ist jetzt auf Jellyfin verfügbar."],
    ["de", [15, 16], "🆕 Neue Staffeln!", "Die Staffeln 15 und 16 von **Bob's Burgers** sind jetzt auf Jellyfin verfügbar."],
    ["de", [14, 15, 16], "🆕 Neue Staffeln!", "Die Staffeln 14, 15 und 16 von **Bob's Burgers** sind jetzt auf Jellyfin verfügbar."],
    ["en", [16], "🆕 New season!", "Season 16 of **Bob's Burgers** is now available on Jellyfin."],
    ["en", [15, 16], "🆕 New seasons!", "Seasons 15 and 16 of **Bob's Burgers** are now available on Jellyfin."],
    ["en", [14, 15, 16], "🆕 New seasons!", "Seasons 14, 15 and 16 of **Bob's Burgers** are now available on Jellyfin."],
    ["fr", [14, 15, 16], "🆕 Nouvelles saisons !", "Les saisons 14, 15 et 16 de **Bob's Burgers** sont maintenant disponibles sur Jellyfin."],
    ["es", [14, 15, 16], "🆕 ¡Nuevas temporadas!", "Las temporadas 14, 15 y 16 de **Bob's Burgers** ya están disponibles en Jellyfin."],
    ["pt_br", [14, 15, 16], "🆕 Novas temporadas!", "As temporadas 14, 15 e 16 de **Bob's Burgers** já estão disponíveis no Jellyfin."],
    ["sv", [14, 15, 16], "🆕 Nya säsonger!", "Säsongerna 14, 15 och 16 av **Bob's Burgers** är nu tillgängliga på Jellyfin."],
  ])("%s %j", async (language, numbers, headline, text) => {
    process.env.BOT_LANGUAGE = language;
    expect(embedOf(await newSeasons(...numbers))).toMatchObject({ author: { name: headline }, description: text });
  });
});
