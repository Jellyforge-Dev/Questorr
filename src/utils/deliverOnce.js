import crypto from "crypto";
import { wasRecentlyNotified, markNotified } from "./notifyDedup.js";

const running = new Map();
// How often a message with a short dedup time was delivered. Such a message may be
// wanted again within minutes and then needs another nonce.
const deliveries = new Map();

/** Run tasks with the same name one after the other, also after a failure. */
export async function exclusive(name, task) {
  while (running.has(name)) await running.get(name).catch(() => {});
  const run = (async () => task())();
  running.set(name, run);
  try {
    return await run;
  } finally {
    running.delete(name);
  }
}

/**
 * @typedef {{type: string, id: string|number, number?: number|string, ttlMs?: number}} DeliveryKey
 *   what is delivered to whom. The type "movie"/"tv" is shared with the
 *   Jellyfin poller. ttlMs overrides the default of 48 hours.
 */

/** @param {DeliveryKey|null} key */
export function isDelivered(key) {
  return !!key && wasRecentlyNotified(key.type, key.id, key.number);
}

/**
 * Send one message to one target, unless that already happened. Only a successful
 * delivery is remembered (also across restarts), so a failed one can be tried
 * again. Simultaneous calls wait for each other.
 *
 * @param {DeliveryKey|null} key null: always send
 * @param {(options: object) => Promise<*>} send has to pass `options` on to
 *   Discord. Returning false means that nothing was sent.
 * @returns {Promise<{sent: boolean, duplicate?: boolean, result?: *}>}
 */
export async function deliverOnce(key, send) {
  if (!key) {
    const result = await send({});
    return { sent: result !== false, result };
  }
  const name = [key.type, key.id, key.number ?? ""].join("|");
  return exclusive(`send|${name}`, async () => {
    if (isDelivered(key)) return { sent: false, duplicate: true };
    const result = await send(nonceFor(`${name}|${deliveries.get(name) ?? 0}`));
    if (result === false) return { sent: false };
    markNotified(key.type, key.id, key.number, key.ttlMs);
    if (key.ttlMs) deliveries.set(name, (deliveries.get(name) ?? 0) + 1);
    return { sent: true, result };
  });
}

/**
 * Discord ignores a second message with the same nonce for a few minutes. This
 * covers a message that arrived although its request timed out.
 */
export function nonceFor(name) {
  return { nonce: crypto.createHash("sha256").update(name).digest("hex").slice(0, 25), enforceNonce: true };
}
