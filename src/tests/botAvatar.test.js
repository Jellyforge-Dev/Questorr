import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const axiosGet = vi.fn();
const warn = vi.fn();
vi.mock("axios", () => ({ default: { get: axiosGet } }));
vi.mock("../utils/logger.js", () => ({ default: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } }));

const HOUR = 60 * 60 * 1000;
const STATE = "config/avatar-state.json";
const OLD_IMAGE = Buffer.from("\x89PNG old image", "latin1");
const NEW_HASH = "newlogo";
let updateBotAvatar, AVATAR_VERSION;

function createBot(id = "1", avatar = "oldhash") {
  const user = {
    id, avatar,
    avatarURL: vi.fn(({ extension }) => `https://cdn/${user.avatar}.${extension}`),
    setAvatar: vi.fn(async () => { user.avatar = NEW_HASH; }),
  };
  return { user };
}
const state = () => JSON.parse(fs.readFileSync(STATE, "utf-8"));
const files = () => fs.readdirSync("config").sort();
async function restart() {
  vi.resetModules();
  ({ updateBotAvatar, AVATAR_VERSION } = await import("../bot/botAvatar.js"));
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-01-10T12:00:00Z"), toFake: ["Date"] });
  for (const file of fs.readdirSync("config")) fs.rmSync(`config/${file}`, { recursive: true });
  axiosGet.mockReset().mockResolvedValue({ data: OLD_IMAGE });
  warn.mockReset();
  await restart();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("bot avatar", () => {
  it("is replaced once, after the old one was saved", async () => {
    const bot = createBot();
    bot.user.setAvatar.mockImplementation(async (file) => {
      expect(fs.readFileSync("config/avatar-backup-1-oldhash.png")).toEqual(OLD_IMAGE);
      expect(state()["1"].done).toBe(false);
      expect(path.basename(file)).toBe("discord-avatar.png");
      bot.user.avatar = NEW_HASH;
    });
    await updateBotAvatar(bot);
    expect(warn).not.toHaveBeenCalled();
    expect(state()["1"]).toMatchObject({ version: AVATAR_VERSION, done: true, backup: "avatar-backup-1-oldhash.png" });
    for (let i = 0; i < 3; i++) {
      await restart();
      await updateBotAvatar(bot);
    }
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
    expect(files()).toEqual(["avatar-backup-1-oldhash.png", "avatar-state.json"]);
  });

  it("is also set for a bot without an avatar, without a backup", async () => {
    const bot = createBot("1", null);
    await updateBotAvatar(bot);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
    expect(axiosGet).not.toHaveBeenCalled();
    expect(files()).toEqual(["avatar-state.json"]);
  });

  it("keeps an avatar that was changed or removed afterwards", async () => {
    const bot = createBot();
    await updateBotAvatar(bot);
    for (const chosen of ["myown", null, "oldhash"]) { // the last one: old image restored
      bot.user.avatar = chosen;
      vi.setSystemTime(Date.now() + 24 * HOUR);
      await restart();
      await updateBotAvatar(bot);
    }
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
  });

  it("is replaced again by a new design, with another backup", async () => {
    const bot = createBot();
    await updateBotAvatar(bot);
    fs.writeFileSync(STATE, JSON.stringify({ 1: { ...state()["1"], version: "older" } }));
    bot.user.avatar = "myown";
    await updateBotAvatar(bot);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(2);
    expect(files()).toEqual(["avatar-backup-1-myown.png", "avatar-backup-1-oldhash.png", "avatar-state.json"]);
  });

  it("is tracked for every bot separately", async () => {
    await updateBotAvatar(createBot("1"));
    const second = createBot("2", "a_animated");
    axiosGet.mockResolvedValue({ data: Buffer.from("GIF89a") });
    await updateBotAvatar(second);
    expect(second.user.setAvatar).toHaveBeenCalledTimes(1);
    expect(Object.keys(state())).toEqual(["1", "2"]);
    expect(files()).toContain("avatar-backup-2-a_animated.gif");
  });

  it("is tried again at a start at least one hour later when Discord refuses it", async () => {
    const bot = createBot();
    bot.user.setAvatar.mockRejectedValueOnce(new Error("You are changing avatars too fast"));
    await updateBotAvatar(bot);
    expect(state()["1"].done).toBe(false);
    await restart();
    await updateBotAvatar(bot);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + HOUR);
    axiosGet.mockResolvedValue({ data: Buffer.from("\x89PNG something else", "latin1") });
    await updateBotAvatar(bot);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(2);
    expect(state()["1"].done).toBe(true);
    expect(fs.readFileSync("config/avatar-backup-1-oldhash.png")).toEqual(OLD_IMAGE);
  });

  it("is not uploaded again when it arrived in spite of an error", async () => {
    const bot = createBot();
    bot.user.setAvatar.mockImplementationOnce(async () => { bot.user.avatar = NEW_HASH; throw new Error("timeout"); });
    await updateBotAvatar(bot);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    await restart();
    await updateBotAvatar(bot);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
    expect(state()["1"].done).toBe(true);
    expect(files()).toEqual(["avatar-backup-1-oldhash.png", "avatar-state.json"]);
  });

  it.each([
    ["the backup fails", () => axiosGet.mockRejectedValue(new Error("offline"))],
    ["the backup is no image", () => axiosGet.mockResolvedValue({ data: Buffer.from("<html>") })],
    ["the state cannot be saved", () => fs.mkdirSync(`${STATE}.tmp`)],
    ["the state is damaged", () => fs.writeFileSync(STATE, "{")],
    ["the state is not an object", () => fs.writeFileSync(STATE, "[]")],
  ])("is left alone when %s, and the bot keeps running", async (_label, prepare) => {
    prepare();
    const bot = createBot();
    await expect(updateBotAvatar(bot)).resolves.toBeUndefined();
    expect(bot.user.setAvatar).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("is uploaded once when the bot is started twice in a row", async () => {
    const bot = createBot();
    await Promise.all([updateBotAvatar(bot), updateBotAvatar(bot)]);
    expect(bot.user.setAvatar).toHaveBeenCalledTimes(1);
  });

  it("has a new version whenever the image changes", () => {
    const image = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../assets/discord-avatar.png"));
    const hash = crypto.createHash("sha256").update(image).digest("hex").slice(0, 12);
    // Changed the image? Change AVATAR_VERSION as well, otherwise no bot receives it.
    expect([AVATAR_VERSION, hash]).toEqual(["2026-12", "44989344913d"]);
  });
});
