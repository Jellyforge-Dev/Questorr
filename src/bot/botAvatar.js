import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import axios from "axios";
import { CONFIG_PATH } from "../utils/configFile.js";
import { describeError } from "../utils/describeError.js";
import logger from "../utils/logger.js";

const AVATAR_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "discord-avatar.png");

/** Change this when assets/discord-avatar.png gets a new design. Every bot then receives it once. */
export const AVATAR_VERSION = "2026-12";

// Discord allows only a few avatar changes per hour.
const RETRY_AFTER_MS = 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

const configDir = () => path.dirname(CONFIG_PATH);
const statePath = () => path.join(configDir(), "avatar-state.json");
let running = false;

/**
 * Give the bot the current Questorr logo, once per design version. An avatar that
 * is changed in Discord afterwards is kept. The avatar used before is saved in the
 * config folder first; without a backup nothing is replaced.
 *
 * Never throws: the avatar must not stop the bot. A failed attempt is repeated at
 * a later start.
 */
export async function updateBotAvatar(client) {
  if (running) return;
  running = true;
  try {
    await updateAvatar(client.user);
  } catch (err) {
    logger.warn(`[Avatar] The bot avatar was not updated, trying again at a later start: ${describeError(err)}`);
  } finally {
    running = false;
  }
}

async function updateAvatar(user) {
  const state = readState();
  const previous = state[user.id];
  if (previous?.version === AVATAR_VERSION) {
    if (previous.done) return;
    if ((user.avatar ?? null) !== previous.replaces) {
      // The upload arrived although it seemed to fail, or somebody has chosen another avatar.
      saveState({ ...state, [user.id]: { ...previous, done: true } });
      return;
    }
    if (Date.now() - previous.attemptedAt < RETRY_AFTER_MS) return;
  }

  const backup = user.avatar ? await backUpAvatar(user) : null;
  const attempt = { version: AVATAR_VERSION, replaces: user.avatar ?? null, backup, attemptedAt: Date.now(), done: false };
  // Saved before the upload: if this fails, the avatar would be uploaded at every start.
  saveState({ ...state, [user.id]: attempt });

  await user.setAvatar(AVATAR_PATH);
  saveState({ ...state, [user.id]: { ...attempt, done: true } });
  logger.info(`[Avatar] ✅ The bot has the current Questorr logo now${backup ? `. The previous avatar is saved as config/${backup}` : ""}`);
}

/** @returns {Promise<string>} name of the file. The avatar hash makes it unique, so no backup is ever replaced. */
async function backUpAvatar(user) {
  const extension = user.avatar.startsWith("a_") ? "gif" : "png";
  const name = `avatar-backup-${user.id}-${user.avatar}.${extension}`;
  const file = path.join(configDir(), name);
  if (fs.existsSync(file)) return name;

  const { data } = await axios.get(user.avatarURL({ extension, size: 4096 }), {
    responseType: "arraybuffer", timeout: DOWNLOAD_TIMEOUT_MS, maxContentLength: MAX_DOWNLOAD_BYTES,
  });
  const image = Buffer.from(data);
  if (!isImage(image)) throw new Error("The previous avatar could not be saved: Discord did not return an image");
  writeAtomically(file, image);
  return name;
}

function isImage(buffer) {
  return buffer.subarray(1, 4).toString("latin1") === "PNG" || buffer.subarray(0, 3).toString("latin1") === "GIF";
}

/** Throws when the file exists but is damaged: guessing could replace a chosen avatar. */
function readState() {
  if (!fs.existsSync(statePath())) return {};
  const state = JSON.parse(fs.readFileSync(statePath(), "utf-8"));
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("avatar-state.json is damaged");
  return state;
}

function saveState(state) {
  writeAtomically(statePath(), JSON.stringify(state, null, 2));
}

function writeAtomically(file, content) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o600 });
  fs.renameSync(temporary, file);
}
