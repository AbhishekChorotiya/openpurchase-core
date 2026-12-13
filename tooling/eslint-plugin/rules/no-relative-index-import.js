// Rule: bans relative imports of an `index` module; only package entries are barrels.
import { createRule } from "../utils.js";

// `.`, `..`, `./index`, `../x/index.js`; package-name imports never match.
const RELATIVE_INDEX = /^\.\.?(?:\/(?:.*\/)?index(?:\.js)?)?$/;

export const noRelativeIndexImport = createRule({
  name: "no-relative-index-import",
  meta: {
    type: "problem",
    docs: { description: "Disallow relative imports of an `index` module." },
    messages: {
      barrel:
        "Import the module that defines the symbol, not a barrel: index files are package entries only.",
    },
    schema: [],
  },
  create(context) {
    function check(source) {
      if (source?.type === "Literal" && typeof source.value === "string") {
        if (RELATIVE_INDEX.test(source.value))
          context.report({ node: source, messageId: "barrel" });
      }
    }
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
});
