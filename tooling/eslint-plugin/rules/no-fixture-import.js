// Rule: only tests, stories and other fixture files may import a `*.fixtures.*` module.
import { createRule } from "../rule-support.js";

// `sdk-config.fixtures.ts`, `./x.fixtures.js`, `../y.fixtures.json`: the file name ends in `.fixtures.<ext>`.
const FIXTURE_SOURCE = /\.fixtures\.[^./]+$/;
// Files that may import fixtures: `*.test.*`, `*.stories.*` and `*.fixtures.*` themselves.
const FIXTURE_USER = /\.(?:test|stories|fixtures)\.[^./]+$/;

export const noFixtureImport = createRule({
  name: "no-fixture-import",
  meta: {
    type: "problem",
    docs: { description: "Disallow importing a `*.fixtures.*` module from runtime code." },
    messages: {
      runtime:
        "Fixtures are test data: only `*.test.*`, `*.stories.*` and other `*.fixtures.*` files may import them.",
    },
    schema: [],
  },
  create(context) {
    if (FIXTURE_USER.test(context.filename.replaceAll("\\", "/"))) return {};
    function check(source) {
      if (source?.type === "Literal" && typeof source.value === "string") {
        if (FIXTURE_SOURCE.test(source.value))
          context.report({ node: source, messageId: "runtime" });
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
