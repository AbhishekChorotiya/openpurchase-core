// Rule: bans relative imports of an `index` module, and a package's import of itself; only package entries are barrels.
import { createRule, moduleSourceVisitors, packageName } from "../rule-support.js";

// `.`, `..`, `./index`, `../x/index.js`; package-name imports never match.
const RELATIVE_INDEX = /^\.\.?(?:\/(?:.*\/)?index(?:\.js)?)?$/;

export const noRelativeIndexImport = createRule({
  name: "no-relative-index-import",
  meta: {
    type: "problem",
    docs: {
      description: "Disallow relative imports of an `index` module and a package's own name.",
    },
    messages: {
      barrel:
        "Import the module that defines the symbol, not a barrel: index files are package entries only.",
      ownName:
        "Import the module that defines the symbol: this package's own name goes past its layers.",
    },
    schema: [
      {
        type: "object",
        properties: {
          // For files whose subject may be a package entry itself (tests).
          allowOwnName: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ allowOwnName: false }],
  },
  create(context, [{ allowOwnName = false }]) {
    const own = allowOwnName ? undefined : packageName(context.filename);
    return moduleSourceVisitors((node, source) => {
      if (RELATIVE_INDEX.test(source)) {
        context.report({ node, messageId: "barrel" });
      } else if (own !== undefined && (source === own || source.startsWith(`${own}/`))) {
        context.report({ node, messageId: "ownName" });
      }
    });
  },
});
