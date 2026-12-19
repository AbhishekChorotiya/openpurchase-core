// Registers the custom OpenPurchase ESLint rules and the "recommended" config.
import { messageListenerRequiresHelper } from "./rules/message-listener-requires-helper.js";
import { navigationOnlyInLoader } from "./rules/navigation-only-in-loader.js";
import { noBrandOutsideModule } from "./rules/no-brand-outside-module.js";
import { noDoubleAssertion } from "./rules/no-double-assertion.js";
import { noEslintDirectives } from "./rules/no-eslint-directives.js";
import { noFixtureImport } from "./rules/no-fixture-import.js";
import { noHtmlSinks } from "./rules/no-html-sinks.js";
import { noRelativeIndexImport } from "./rules/no-relative-index-import.js";
import { noTypeAssertion } from "./rules/no-type-assertion.js";
import { noWildcardTargetOrigin } from "./rules/no-wildcard-target-origin.js";
import { workaroundRequiresDocs } from "./rules/workaround-requires-docs.js";

export const rules = {
  "no-wildcard-target-origin": noWildcardTargetOrigin,
  "no-html-sinks": noHtmlSinks,
  "message-listener-requires-helper": messageListenerRequiresHelper,
  "workaround-requires-docs": workaroundRequiresDocs,
  "navigation-only-in-loader": navigationOnlyInLoader,
  "no-relative-index-import": noRelativeIndexImport,
  "no-eslint-directives": noEslintDirectives,
  "no-fixture-import": noFixtureImport,
  "no-double-assertion": noDoubleAssertion,
  "no-type-assertion": noTypeAssertion,
  "no-brand-outside-module": noBrandOutsideModule,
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
      "openpurchase/no-eslint-directives": "error",
      "openpurchase/no-fixture-import": "error",
      "openpurchase/no-double-assertion": "error",
      "openpurchase/no-type-assertion": "error",
      "openpurchase/no-brand-outside-module": "error",
    },
  },
};

plugin.configs = configs;
