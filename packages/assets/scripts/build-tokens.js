#!/usr/bin/env node
// Builds the DTCG tokens in tokens/ into CSS custom properties (dist/tokens.css) with Style Dictionary.
import StyleDictionary from "style-dictionary";

const dictionary = new StyleDictionary({
  source: ["tokens/**/*.tokens.json"],
  usesDtcg: true,
  log: { verbosity: "silent" },
  platforms: {
    css: {
      transformGroup: "css",
      prefix: "op",
      buildPath: "dist/",
      files: [{ destination: "tokens.css", format: "css/variables" }],
    },
  },
});

await dictionary.buildAllPlatforms();
