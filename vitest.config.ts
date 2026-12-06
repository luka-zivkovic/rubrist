import { defineConfig } from "vitest/config";

const databaseBacked = Boolean(process.env.PG_SMOKE_DATABASE_URL);

export default defineConfig({
  test: {
    environment: "node",
    include: ["apps/*/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // SQLite tests start worker processes; with every file in parallel they can
    // outlast vitest's 5 s/10 s defaults on a busy machine without being stuck.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: !databaseBacked,
    maxWorkers: databaseBacked ? 1 : undefined
  }
});
