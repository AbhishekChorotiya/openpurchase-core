// Registers the custom OpenPurchase ESLint rules and the "recommended" config.
import { messageListenerRequiresHelper } from "./rules/message-listener-requires-helper.js";
import { navigationOnlyInLoader } from "./rules/navigation-only-in-loader.js";
import { noHtmlSinks } from "./rules/no-html-sinks.js";
import { noRelativeIndexImport } from "./rules/no-relative-index-import.js";
import { noWildcardTargetOrigin } from "./rules/no-wildcard-target-origin.js";
import { workaroundRequiresDocs } from "./rules/workaround-requires-docs.js";

export const rules = {
  "no-wildcard-target-origin": noWildcardTargetOrigin,
  "no-html-sinks": noHtmlSinks,
  "message-listener-requires-helper": messageListenerRequiresHelper,
  "workaround-requires-docs": workaroundRequiresDocs,
  "navigation-only-in-loader": navigationOnlyInLoader,
  "no-relative-index-import": noRelativeIndexImport,
};

export const plugin = {
  meta: { name: "@repo/eslint-plugin" },
  rules,
};

// `recommended` enables every rule except `navigation-only-in-loader` (browser-frame only).
// `message-listener-requires-helper` allows no file by default; set `allowedFiles` per package.
export const configs = {
  recommended: {
    name: "openpurchase/recommended",
    plugins: { openpurchase: plugin },
    rules: {
      "openpurchase/no-wildcard-target-origin": "error",
      "openpurchase/no-html-sinks": "error",
      "openpurchase/message-listener-requires-helper": "error",
      "openpurchase/workaround-requires-docs": "error",
      "openpurchase/no-relative-index-import": "error",
    },
  },
};

plugin.configs = configs;
