const running = new Map();

/**
 * Callers that ask for the same thing at the same time share one request.
 * Nothing is kept afterwards, so a failed request can be repeated at once.
 *
 * @param {string} key - Must contain everything the result depends on
 * @param {() => Promise<*>} load
 */
export function coalesce(key, load) {
  if (!running.has(key)) {
    running.set(key, Promise.resolve().then(load).finally(() => running.delete(key)));
  }
  return running.get(key);
}
