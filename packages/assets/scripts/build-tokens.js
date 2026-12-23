#!/usr/bin/env node
// Builds tokens/ into CSS custom properties (dist/tokens.css) and the public allowlist (dist/tokens.json) with Style Dictionary, and derives the per-locale error maps from locales/.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import StyleDictionary from "style-dictionary";

// Tier 1 primitives are SDK-internal: aliases resolve to values, so they need no variable and are not public.
const isPublic = (token) => token.path[0] !== "ref";

StyleDictionary.registerFormat({
  name: "op/tokens-json",
  format: ({ dictionary }) => {
    const entries = {};
    for (const token of dictionary.allTokens) {
      // Dotted path is the key merchants write; the object is the single allowlist for the sanitizer.
      entries[token.path.join(".")] = {
        type: token.$type,
        cssVar: `--op-${token.path.join("-")}`,
        default: String(token.$value),
      };
    }
    return `${JSON.stringify(entries, null, 2)}\n`;
  },
});

const dictionary = new StyleDictionary({
  source: ["tokens/**/*.tokens.json"],
  usesDtcg: true,
  // A token collision, a missing file or a lossy transform fails the build.
  log: { warnings: "error" },
  platforms: {
    css: {
      transformGroup: "css",
      prefix: "op",
      buildPath: "dist/",
      files: [
        { destination: "tokens.css", format: "css/variables", filter: isPublic },
        { destination: "tokens.json", format: "op/tokens-json", filter: isPublic },
      ],
    },
  },
});

await dictionary.buildAllPlatforms();

// The controller bundles no ICU runtime, so it gets one flat plain-string map per locale (error.<code> -> text).
const ERROR_PREFIX = "error.";
await mkdir("dist/locales", { recursive: true });
for (const file of await readdir("locales")) {
  if (!file.endsWith(".json")) continue;
  const catalog = JSON.parse(await readFile(`locales/${file}`, "utf8"));
  const errors = {};
  for (const [key, text] of Object.entries(catalog)) {
    if (key.startsWith(ERROR_PREFIX)) errors[key.slice(ERROR_PREFIX.length)] = text;
  }
  const locale = file.slice(0, -".json".length);
  await writeFile(`dist/locales/${locale}.errors.json`, `${JSON.stringify(errors, null, 2)}\n`);
}
