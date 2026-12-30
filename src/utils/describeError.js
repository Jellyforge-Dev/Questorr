/** Text, code, HTTP status and cause of an error, but never its request data. */
export function describeError(err, depth = 0) {
  const details = [err.code, err.response?.status && `HTTP ${err.response.status}`]
    .filter((detail) => detail && !String(err.message).includes(detail));
  const text = `${err.message || err.name}${details.length ? ` (${details.join(", ")})` : ""}`;
  return err.cause instanceof Error && depth < 3 ? `${text}; cause: ${describeError(err.cause, depth + 1)}` : text;
}
