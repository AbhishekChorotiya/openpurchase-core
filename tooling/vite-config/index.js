// Vite config factory for library builds (ESM + CJS, dependencies external), and the test options every package shares.
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

/** Vitest's `test` options: a test that runs no assertion fails. */
export const testDefaults = { expect: { requireAssertions: true } };

// Workspace packages listed in `devDependencies` (core) are inlined, not left external.
export function defineLibraryConfig({ entry, define }) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const dependencies = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies });

  return defineConfig({
    define,
    test: testDefaults,
    build: {
      target: "es2022",
      minify: false,
      lib: {
        entry,
        formats: ["es", "cjs"],
        fileName: (format, entryName) => `${entryName}.${format === "es" ? "js" : "cjs"}`,
      },
      rolldownOptions: {
        external: (id) => dependencies.some((name) => id === name || id.startsWith(`${name}/`)),
      },
    },
  });
}
