import fs from "fs";
import os from "os";
import path from "path";
import { afterAll } from "vitest";

// Config and log files are located relative to the working directory. Tests must
// never read or change the real ones.
const originalDir = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "questorr-test-"));
process.chdir(dir);
fs.mkdirSync("config");

afterAll(() => {
  process.chdir(originalDir);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* a log file may still be open */ }
});
