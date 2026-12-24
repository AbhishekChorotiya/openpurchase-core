// Registers the custom OpenPurchase ESLint rules and the "recommended" config.
import { coreEntries } from "./rules/core-entries.js";
import { functionNaming } from "./rules/function-naming.js";
import { messageListenerRequiresHelper } from "./rules/message-listener-requires-helper.js";
import { navigationOnlyInLoader } from "./rules/navigation-only-in-loader.js";
import { noBareTodo } from "./rules/no-bare-todo.js";
import { noBrandOutsideModule } from "./rules/no-brand-outside-module.js";
import { noDoubleAssertion } from "./rules/no-double-assertion.js";
import { noEslintDirectives } from "./rules/no-eslint-directives.js";
import { noFixtureImport } from "./rules/no-fixture-import.js";
import { noHtmlSinks } from "./rules/no-html-sinks.js";
import { noNegatedNames } from "./rules/no-negated-names.js";
import { noRelativeIndexImport } from "./rules/no-relative-index-import.js";
import { noSkippedTests } from "./rules/no-skipped-tests.js";
import { noTypeAssertion } from "./rules/no-type-assertion.js";
import { noWildcardTargetOrigin } from "./rules/no-wildcard-target-origin.js";
import { noWireTypeLeak } from "./rules/no-wire-type-leak.js";
import { shortNames } from "./rules/short-names.js";
import { typeNaming } from "./rules/type-naming.js";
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
  "core-entries": coreEntries,
  "no-wire-type-leak": noWireTypeLeak,
  "no-bare-todo": noBareTodo,
  "function-naming": functionNaming,
  "type-naming": typeNaming,
  "short-names": shortNames,
  "no-negated-names": noNegatedNames,
  "no-skipped-tests": noSkippedTests,
};

export const plugin = {
  meta: { name: "@repo/eslint-plugin" },
  rules,
};

// `recommended` enables every rule except `navigation-only-in-loader` (browser-frame only), `core-entries` (`createConfig`
// turns it on with its list) and `no-wire-type-leak` (core's own layer).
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
      "openpurchase/no-bare-todo": "error",
      "openpurchase/function-naming": "error",
      "openpurchase/type-naming": "error",
      "openpurchase/short-names": "error",
      "openpurchase/no-negated-names": "error",
      "openpurchase/no-skipped-tests": "error",
    },
  },
};

plugin.configs = configs;
