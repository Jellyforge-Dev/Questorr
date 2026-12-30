/**
 * Centralized Winston Logger
 * Provides structured logging with levels, timestamps, and file rotation
 */

import winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";
import path from "path";
import fs from "fs";
import { redactSecrets } from "./redact.js";
import { describeError } from "./describeError.js";

const SPLAT = Symbol.for("splat");
const LEVEL = Symbol.for("level");
const MAX_OBJECT_LENGTH = 1000;

function describe(value) {
  if (value instanceof Error) return describeError(value);
  if (typeof value !== "object" || value === null) return String(value);
  try {
    return JSON.stringify(value, (_key, nested) => (nested instanceof Error ? describeError(nested) : nested)).slice(0, MAX_OBJECT_LENGTH);
  } catch {
    return String(value); // e.g. circular
  }
}

// Turns every log call into a plain { level, message, stack }. Winston only shows
// `logger.warn("text:", "reason")` as "text:", and it would write all fields of
// an Axios error to the log file, including the request headers with the API key.
const plainMessage = winston.format((info) => {
  const args = (info[SPLAT] || []).filter((arg) => arg !== undefined);
  let message;
  if (info instanceof Error) {
    message = describeError(info);
  } else {
    message = String(info.message);
    // Winston has already appended the message of a first object argument.
    const appended = args[0]?.message && ` ${args[0].message}`;
    if (appended && message.endsWith(appended)) message = message.slice(0, -appended.length);
    message = message.replace(/%s/g, (token) => (args.length > 0 ? describe(args.shift()) : token));
    message = [message, ...args.map(describe)].join(" ");
  }
  // The format runs again for each log file, then the stack is already in `info`.
  const stack = (info[SPLAT] || []).find((arg) => arg instanceof Error)?.stack ?? info.stack;
  return { level: info.level, [LEVEL]: info[LEVEL], message, ...(stack && { stack }) };
});

// Scrub secrets (API keys, bearer tokens, passwords) from message + stack before
// anything is written to disk or surfaced via the dashboard /api/logs endpoints.
const redactFormat = winston.format((info) => {
  if (typeof info.message === "string") info.message = redactSecrets(info.message);
  if (typeof info.stack === "string") info.stack = redactSecrets(info.stack);
  return info;
});

// Create logs directory if it doesn't exist
const logsDir = path.join(process.cwd(), "logs");
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// Define log levels
const levels = {
  error: 0,
  warn: 1,
  info: 2,
  http: 3,
  verbose: 4,
  debug: 5,
};

// Define level colors for console output
const colors = {
  error: "red",
  warn: "yellow",
  info: "green",
  http: "magenta",
  verbose: "cyan",
  debug: "blue",
};

winston.addColors(colors);

// Determine log level from environment or default to info
const level = () => {
  const env = process.env.DEBUG || "false";
  if (env === "true") return "debug";
  // LOG_LEVEL env var allows fine-tuning: error | warn | info | verbose | debug
  return process.env.LOG_LEVEL || "info";
};

// Define log format
const format = winston.format.combine(
  plainMessage(),
  redactFormat(),
  winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
  winston.format.json()
);

// Define console format (more readable)
const consoleFormat = winston.format.combine(
  redactFormat(),
  winston.format.colorize({ all: true }),
  winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
  winston.format.printf(
    (info) =>
      `${info.timestamp} ${info.level}: ${info.message}${
        info.stack ? "\n" + info.stack : ""
      }`
  )
);

// Define transports
const transports = [
  // Console output
  new winston.transports.Console({
    format: consoleFormat,
  }),

  // Error log file with daily rotation
  new DailyRotateFile({
    filename: path.join(logsDir, "error-%DATE%.log"),
    datePattern: "YYYY-MM-DD",
    maxSize: "20m",
    maxFiles: "14d",
    level: "error",
    format: format,
    compress: true, // gzip compression for old files
  }),

  // Combined log file with daily rotation
  new DailyRotateFile({
    filename: path.join(logsDir, "combined-%DATE%.log"),
    datePattern: "YYYY-MM-DD",
    maxSize: "20m",
    maxFiles: "14d",
    format: format,
    compress: true, // gzip compression for old files
  }),
];

// Create logger instance
const logger = winston.createLogger({
  level: level(),
  levels,
  format,
  transports,
  exitOnError: false,
});

// Helper methods for common patterns
logger.api = (method, endpoint, status, duration) => {
  logger.http(`${method} ${endpoint} ${status} ${duration}ms`);
};

logger.discord = (event, message) => {
  logger.info(`[Discord] ${event}: ${message}`);
};

logger.tmdb = (action, message) => {
  logger.debug(`[TMDB] ${action}: ${message}`);
};

logger.seerr = (action, message) => {
  logger.info(`[Seerr] ${action}: ${message}`);
};

logger.seerrWebhook = (event, subject, detail = "") => {
  logger.info(`[SEERR WEBHOOK] ${event} | "${subject}"${detail ? " | " + detail : ""}`);
};

logger.jellyfin = (action, message) => {
  logger.debug(`[Jellyfin] ${action}: ${message}`);
};

logger.cache = (action, key, hit = null) => {
  const hitMsg = hit !== null ? (hit ? "HIT" : "MISS") : "";
  logger.debug(`[Cache] ${action}: ${key} ${hitMsg}`.trim());
};

export default logger;
