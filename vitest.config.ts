import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));
const packagesDir = join(root, "packages");

/**
 * Map every @sentinelqa/* workspace package to its TypeScript source so that
 * tests never depend on a previous build (ADR-0001).
 */
const alias: Record<string, string> = {};
for (const entry of readdirSync(packagesDir)) {
  const pkgJsonPath = join(packagesDir, entry, "package.json");
  if (!existsSync(pkgJsonPath)) continue;
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { name?: string };
  if (typeof pkg.name === "string" && pkg.name.startsWith("@sentinelqa/")) {
    alias[pkg.name] = join(packagesDir, entry, "src", "index.ts");
  }
}

export default defineConfig({
  resolve: { alias },
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
    ],
    environment: "node",
    testTimeout: 30_000,
  },
});