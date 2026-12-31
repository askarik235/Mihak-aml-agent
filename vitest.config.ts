import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Same "@/..." import alias as tsconfig.json, so tests import like app code.
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    // Core logic (rules, screening, MRZ) is plain TypeScript: no browser needed.
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
