import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const getPendingByMedia = vi.fn();
vi.mock("../utils/requestStore.js", () => ({ getPendingByMedia }));
vi.mock("../utils/logger.js", () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { resolveRequesterAvatar } = await import("../../seerrWebhook.js");

const DISCORD_ID = "123456789012345678";
const data = { request: { requestedBy_username: "Alice", requestedBy_avatar: "/avatarproxy/abc" } };
const makeClient = (fetch) => ({ users: { fetch } });
const found = () => vi.fn(async () => ({ displayAvatarURL: () => "https://cdn.discordapp.com/alice.png" }));

beforeEach(() => {
  getPendingByMedia.mockReset().mockReturnValue(null);
  process.env.SEERR_URL = "http://192.168.1.5:5055/";
  process.env.USER_MAPPINGS = JSON.stringify([{ seerrUserId: 1, seerrUsername: "Alice", seerrDisplayName: "Alice", discordUserId: DISCORD_ID }]);
});
afterEach(() => { delete process.env.SEERR_URL; delete process.env.USER_MAPPINGS; });

describe("resolveRequesterAvatar", () => {
  it("prefers the avatar stored with a Discord request", async () => {
    getPendingByMedia.mockReturnValue({ discordAvatarUrl: "https://cdn.discordapp.com/stored.png" });
    expect(await resolveRequesterAvatar(data, 1, "tv", makeClient(found()))).toBe("https://cdn.discordapp.com/stored.png");
  });

  it("uses the mapped Discord user for requests made in Seerr", async () => {
    const fetch = found();
    expect(await resolveRequesterAvatar(data, 1, "tv", makeClient(fetch))).toBe("https://cdn.discordapp.com/alice.png");
    expect(fetch).toHaveBeenCalledWith(DISCORD_ID);
  });

  it("falls back to the Seerr avatar without a mapping or when Discord fails", async () => {
    const seerr = "http://192.168.1.5:5055/avatarproxy/abc";
    expect(await resolveRequesterAvatar(data, 1, "tv", makeClient(vi.fn(async () => { throw new Error("x"); })))).toBe(seerr);
    process.env.USER_MAPPINGS = "[]";
    expect(await resolveRequesterAvatar(data, 1, "tv", makeClient(found()))).toBe(seerr);
  });
});
