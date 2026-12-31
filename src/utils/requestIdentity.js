/**
 * What tells two Seerr webhooks of the same type and title apart.
 *
 * Seerr sends one webhook per request, with its request_id. Custom templates may
 * leave it out; then the requested seasons and the requester are used, as far as
 * they are included. Nothing is guessed.
 *
 * @returns {{id: string, exact: boolean}} exact: false when two different events
 *   could look the same
 */
export function getRequestIdentity(request, extra, mediaType) {
  const requestId = String(request?.request_id ?? "").trim();
  if (/^\d+$/.test(requestId)) return { id: `r${requestId}`, exact: true };

  const seasons = getRequestedSeasons(extra);
  const requester = [request?.requestedBy_email, request?.requestedBy_username]
    .find((value) => typeof value === "string" && value.trim() && !value.includes("{{"));
  return {
    id: [
      seasons.length > 0 && `s${seasons.join("+")}`,
      requester && `u${requester.trim().toLowerCase()}`,
    ].filter(Boolean).join("|") || "unknown",
    exact: mediaType === "movie" || seasons.length > 0,
  };
}

/** Season numbers from Seerr's "Requested Seasons" entry, sorted. */
export function getRequestedSeasons(extra) {
  if (!Array.isArray(extra)) return [];
  const value = extra.find((entry) => entry?.name === "Requested Seasons")?.value;
  const numbers = String(value ?? "").split(",").map((part) => part.trim()).filter((part) => /^\d+$/.test(part)).map(Number);
  return [...new Set(numbers)].sort((a, b) => a - b);
}
