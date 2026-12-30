import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { setupFiles: ["./src/tests/helpers/isolateFiles.js"] },
});
