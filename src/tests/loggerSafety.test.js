import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { Writable } from "stream";
import winston from "winston";
import { AxiosError } from "axios";

// Only made-up credentials.
const SECRET = "dummy0123456789secret";
const BOT_TOKEN = ["MDAwMDAwMDAwMDAwMDAwMDAw", "AbCdEf", "dummydummydummydummydummydummy12345678"].join(".");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "questorr-logger-"));
const previousDir = process.cwd();
let logger, consoleOut, fileOut;

const sink = (add) => new Writable({ write(chunk, _enc, done) { add(chunk.toString()); done(); } });

beforeAll(async () => {
  process.chdir(dir);
  process.env.LOG_LEVEL = "debug";
  ({ default: logger } = await import("../utils/logger.js"));
  process.chdir(previousDir);
  const [consoleTransport, , fileTransport] = logger.transports;
  const consoleFormat = consoleTransport.format;
  for (const transport of logger.transports) transport.silent = true;
  // The same formats as the real transports, but readable for the test.
  logger.add(new winston.transports.Stream({ stream: sink((s) => { consoleOut += s; }), format: consoleFormat }));
  logger.add(new winston.transports.Stream({ stream: sink((s) => { fileOut += s; }), format: fileTransport.format }));
});
afterAll(() => { delete process.env.LOG_LEVEL; });
beforeEach(() => { consoleOut = ""; fileOut = ""; });

const fileEntry = () => JSON.parse(fileOut.trim().split("\n").at(-1));

function axiosError() {
  const config = {
    url: `http://user:${SECRET}@seerr/api?api_key=${SECRET}`,
    headers: { "X-Api-Key": SECRET, Authorization: `Bearer ${SECRET}` },
    auth: { username: "u", password: SECRET },
    data: JSON.stringify({ password: SECRET }),
  };
  const response = { status: 500, headers: { "set-cookie": SECRET }, data: { token: SECRET }, config };
  return new AxiosError("Request failed with status code 500", "ERR_BAD_RESPONSE", config, { path: SECRET }, response);
}

describe("logger", () => {
  it("shows an error text given as second argument, in the console and in the file", () => {
    logger.warn("Error checking media status:", "timeout of 8000ms exceeded");
    expect(consoleOut).toContain("Error checking media status: timeout of 8000ms exceeded");
    expect(Object.keys(fileEntry()).sort()).toEqual(["level", "message", "timestamp"]);
    expect(fileEntry().message).toBe("Error checking media status: timeout of 8000ms exceeded");
  });

  it("keeps label, text, code, status and stack of an Axios error, but no request data", () => {
    logger.error("[Seerr] Request failed:", axiosError());
    const entry = fileEntry();
    expect(entry.message).toBe("[Seerr] Request failed: Request failed with status code 500 (ERR_BAD_RESPONSE, HTTP 500)");
    expect(entry.stack).toContain("AxiosError");
    expect(Object.keys(entry).sort()).toEqual(["level", "message", "stack", "timestamp"]);
    expect(consoleOut + fileOut).not.toContain(SECRET);
  });

  it("does not repeat the message when only an error is logged", () => {
    logger.error(axiosError());
    expect(fileEntry().message).toBe("Request failed with status code 500 (ERR_BAD_RESPONSE, HTTP 500)");
    expect(consoleOut + fileOut).not.toContain(SECRET);
  });

  it("describes nested errors without their data", () => {
    const cause = axiosError();
    cause.message = `connect to http://seerr/?token=${SECRET} failed`;
    logger.error("Outer:", new Error("lookup failed", { cause }));
    expect(fileEntry().message).toMatch(/^Outer: lookup failed; cause: connect to /);
    expect(consoleOut + fileOut).not.toContain(SECRET);
  });

  it("writes plain objects without credentials", () => {
    logger.info("Settings", { channel: "123", password: SECRET, nested: { "X-Api-Key": SECRET, deeper: { token: SECRET } } });
    expect(fileEntry().message).toContain('"channel":"123"');
    expect(consoleOut + fileOut).not.toContain(SECRET);
  });

  it("accepts null, undefined, numbers, several arguments, circular objects and placeholders", () => {
    const circular = { name: "x" };
    circular.self = circular;
    logger.warn("a", null);
    logger.warn("b", undefined);
    logger.warn("c", 5, "d");
    logger.warn("e", circular);
    logger.warn("check failed for %s: %s", 7, "reason");
    logger.warn('Title "100%d%" failed:', "reason");
    const messages = fileOut.trim().split("\n").map((l) => JSON.parse(l).message);
    expect(messages.slice(0, 3)).toEqual(["a null", "b", "c 5 d"]);
    expect(messages[3]).toMatch(/^e /);
    expect(messages[4]).toBe("check failed for 7: reason");
    expect(messages[5]).toBe('Title "100%d%" failed: reason');
  });

  it.each([
    ["query parameter", `GET http://tmdb/3/tv/1?api_key=${SECRET}&language=de`],
    ["bearer header", `Authorization: Bearer ${SECRET}`],
    ["basic header", `authorization: Basic ${SECRET}`],
    ["plain authorization header", `{"authorization":"${SECRET}"}`],
    ["escaped JSON", `{\\"password\\":\\"${SECRET}\\"}`],
    ["quoted password with special characters", `password: "a,b ${SECRET}"`],
    ["credentials in a URL", `connect http://admin:${SECRET}@jellyfin:8096/ failed`],
    ["Jellyfin header", `MediaBrowser Client="Questorr", Token="${SECRET}"`],
    ["Discord webhook URL", `POST https://discord.com/api/v10/webhooks/123456789012345678/${SECRET}`],
    ["interaction URL", `POST https://discord.com/api/v10/interactions/123456789012345678/${SECRET}/callback`],
  ])("removes a secret: %s", (_label, text) => {
    logger.error(text);
    logger.error("Failed:", text);
    logger.error("Failed:", new Error(text));
    expect(consoleOut).toContain("<redacted>");
    expect(consoleOut + fileOut).not.toContain(SECRET);
  });

  it("removes Discord bot tokens anywhere in a text", () => {
    logger.error("Login failed:", new Error(`An invalid token was provided ${BOT_TOKEN}!`));
    expect(consoleOut + fileOut).not.toContain(BOT_TOKEN);
  });

  it("removes the configured credentials wherever they appear", () => {
    process.env.SEERR_API_KEY = "dummy+configured/key==";
    try {
      logger.warn("odd place <dummy+configured/key==> and", encodeURIComponent(process.env.SEERR_API_KEY));
      expect(consoleOut + fileOut).not.toContain("configured");
    } finally {
      delete process.env.SEERR_API_KEY;
    }
  });

  it("leaves ordinary messages untouched", () => {
    const text = '[Jellyfin Poller] ✅ Sent notification for "Family Guy" → channel 123456789012345678';
    logger.info(text);
    expect(fileEntry().message).toBe(text);
  });
});
