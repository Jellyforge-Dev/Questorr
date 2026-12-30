/**
 * Secret redaction for log output.
 *
 * Logs are written to disk and surfaced via the dashboard (/api/logs). axios
 * errors, request dumps and config echoes can carry API keys, bearer tokens and
 * passwords. This scrubs the common secret-bearing patterns from a log string
 * before it is persisted or shown. Pattern-based and best-effort — it reduces
 * accidental leakage, it is not a guarantee against every possible format.
 */

const REDACTED = "<redacted>";

const SECRET_KEY = String.raw`(?:x-api-key|x-api-user|api[_-]?key|apikey|access[_-]?token|token|secret|password|passwd|client[_-]?secret|webhook[_-]?secret)`;

// Each entry: [pattern, replacement]. The capture group ($1) keeps the
// key/prefix so the log stays readable; the secret value is replaced.
const PATTERNS = [
  // user:password@host inside a URL
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#"'<>]+@/gi, `$1${REDACTED}@`],
  // Discord webhook and interaction URLs carry a token after the id
  [/(\/(?:webhooks|interactions)\/\d+\/)[^\s/?"']+/gi, `$1${REDACTED}`],
  // Authorization header with any scheme, or with the bare secret
  [/((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?)(?:(?:Bearer|Basic|Bot|Digest)\s+)?(?!MediaBrowser\b)[^\s"',}\\]{4,}/gi, `$1${REDACTED}`],
  // key: "value" — a quoted value may contain any other character
  [new RegExp(String.raw`(${SECRET_KEY}\\?["']?\s*[:=]\s*)"[^"\\]+(?=\\?")`, "gi"), `$1"${REDACTED}`],
  // key: value  /  key='value'  /  key=value
  [new RegExp(String.raw`(${SECRET_KEY}\\?["']?\s*[:=]\s*\\?["']?)([^\s"',}&\\]{4,})`, "gi"), `$1${REDACTED}`],
  // Bearer tokens
  [/(Bearer\s+)([A-Za-z0-9._~+/-]{8,}=*)/gi, `$1${REDACTED}`],
  // Discord bot tokens and JWTs
  [/\b[\w-]{17,}\.[\w-]{6,}\.[\w-]{27,}/g, REDACTED],
  // URL query params: ?api_key=... or &token=...
  [/([?&](?:api_key|apikey|token|secret|key)=)([^&\s"']+)/gi, `$1${REDACTED}`],
];

// The configured credentials are removed wherever they appear.
const CREDENTIAL_SETTINGS = [
  "DISCORD_TOKEN", "SEERR_API_KEY", "JELLYFIN_API_KEY", "TMDB_API_KEY", "OMDB_API_KEY", "WEBHOOK_SECRET", "JWT_SECRET",
];
const MIN_CREDENTIAL_LENGTH = 8; // shorter values could be ordinary words

function redactConfigured(text) {
  for (const name of CREDENTIAL_SETTINGS) {
    const value = process.env[name]?.trim();
    if (!value || value.length < MIN_CREDENTIAL_LENGTH) continue;
    text = text.replaceAll(value, REDACTED).replaceAll(encodeURIComponent(value), REDACTED);
  }
  return text;
}

/**
 * Redact secrets from a log value. Non-string input is returned unchanged.
 * @param {*} value
 * @returns {*}
 */
export function redactSecrets(value) {
  if (typeof value !== "string") return value;
  let out = redactConfigured(value);
  for (const [pattern, replacement] of PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}
