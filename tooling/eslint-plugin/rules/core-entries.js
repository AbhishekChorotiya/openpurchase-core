// Rule: a file imports only the core entries its config lists, so a new entry is banned until someone lists it. A path into
// the `core/` submodule goes around that list, so it is banned too.
import { posix } from "node:path";

import { createRule, moduleSourceVisitors } from "../rule-support.js";

const CORE = "@openpurchase/core";
const CORE_PATH = /^\.\.?\/(?:.*\/)?core\/(?:packages|tooling)\//;

export const coreEntries = createRule({
  name: "core-entries",
  meta: {
    type: "problem",
    docs: {
      description: "Allow only the listed `@openpurchase/core` entries, and no path into `core/`.",
    },
    messages: {
      entry: "Do not import `{{source}}` here: the core entries allowed are {{entries}}.",
      path: "Do not import `{{source}}`: import core by its package name, not by a path into `core/`.",
    },
    schema: [
      {
        type: "object",
        properties: {
          // Subpaths after `@openpurchase/core/`; each may be a glob (`api/wire/*`).
          entries: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ entries: [] }],
  },
  create(context, [{ entries = [] }]) {
    return moduleSourceVisitors((node, source) => {
      if (CORE_PATH.test(source)) context.report({ node, messageId: "path", data: { source } });
      if (source !== CORE && !source.startsWith(`${CORE}/`)) return;
      const entry = source.slice(CORE.length + 1);
      if (!entries.some((allowed) => posix.matchesGlob(entry, allowed))) {
        context.report({
          node,
          messageId: "entry",
          data: { source, entries: entries.join(", ") },
        });
      }
    });
  },
});
