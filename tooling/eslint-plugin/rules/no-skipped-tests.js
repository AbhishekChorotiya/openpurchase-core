// Rule: every test runs and must pass. Bans the skip, only, todo and expected-to-fail forms of Vitest, Playwright and
// `node:test`: the member (`it.skip`), the option (`{ only: true }`) and the test context (`({ skip }) => skip()`),
// also through another name for the test function (`import { test as base }`, `const check = it`).
import { ASTUtils } from "@typescript-eslint/utils";

import { createRule, propertyName } from "../rule-support.js";

const TEST_FUNCTIONS = new Set(["bench", "describe", "it", "suite", "test", "testInfo"]);
// `fail` is Playwright's name for Vitest's `fails`.
const MODIFIERS = new Set(["fail", "fails", "fixme", "only", "runIf", "skip", "skipIf", "todo"]);
// Vitest's and `node:test`'s test context, and Playwright's `testInfo` under any name.
const CONTEXT_MODIFIERS = new Set(["fail", "fixme", "skip", "todo"]);
// A default or namespace import of one of these holds the test functions.
const TEST_MODULES = new Set(["@playwright/test", "node:test", "vitest"]);
// The calls whose result is still a test function, or the `testInfo` of the running test.
const DERIVING_CALLS = new Set(["extend", "info"]);

/** `test` of `test.describe.only`, `it.each(rows)` and `test.info().skip`. */
function rootOf(node) {
  let root = node;
  while (root.type !== "Identifier") {
    const inner = root.object ?? root.callee ?? root.tag;
    if (inner === undefined) return undefined;
    root = inner;
  }
  return root;
}

const keyName = (property) =>
  property.type === "Property" && !property.computed
    ? (property.key.name ?? property.key.value)
    : undefined;

export const noSkippedTests = createRule({
  name: "no-skipped-tests",
  meta: {
    type: "problem",
    docs: { description: "Disallow tests that are skipped, focused or expected to fail." },
    messages: {
      modifier:
        "Every test runs and must pass: no `{{name}}`. For a browser-only spec use a tag (doc 30 §5).",
    },
    schema: [],
  },
  create(context) {
    const report = (node, name) => context.report({ node, messageId: "modifier", data: { name } });

    /** Whether a constant made from `value` is a test function too: `it`, `vitest.it`, `test.extend(fixtures)`. */
    function isDerived(value, seen) {
      if (value?.type === "CallExpression") {
        const { callee } = value;
        if (callee.type !== "MemberExpression") return false;
        const isDeriving = DERIVING_CALLS.has(propertyName(context, callee));
        return isDeriving && isTestFunction(rootOf(callee), seen);
      }
      const isAlias = value?.type === "Identifier" || value?.type === "MemberExpression";
      return isAlias && isTestFunction(rootOf(value), seen);
    }

    /**
     * A test function by its own name, by the name it is imported under, or through a constant made from one. `seen` holds the
     * constants already followed, for one made from itself.
     */
    function isTestFunction(identifier, seen = new Set()) {
      if (identifier === undefined) return false;
      if (TEST_FUNCTIONS.has(identifier.name)) return true;
      const scope = context.sourceCode.getScope(identifier);
      const definition = ASTUtils.findVariable(scope, identifier)?.defs[0];
      if (definition?.type === "ImportBinding") {
        const { node, parent } = definition;
        if (node.type === "ImportSpecifier") return TEST_FUNCTIONS.has(node.imported.name);
        return TEST_MODULES.has(parent.source.value);
      }
      if (definition?.type !== "Variable" || seen.has(definition.node)) return false;
      seen.add(definition.node);
      const { id, init } = definition.node;
      return id.type === "Identifier" && isDerived(init, seen);
    }

    /** The banned names an object pattern takes: `({ skip }) => …`, `const { only } = it`. */
    function checkPattern(pattern, banned) {
      for (const property of pattern.properties) {
        const name = keyName(property);
        if (banned.has(name)) report(property, name);
      }
    }

    /** `skip` and the like taken from the context a test function receives, in whichever parameter, destructured or not. */
    function checkContext(callback) {
      const variables = context.sourceCode.getDeclaredVariables(callback);
      for (const parameter of callback.params) {
        if (parameter.type === "ObjectPattern") {
          checkPattern(parameter, CONTEXT_MODIFIERS);
          continue;
        }
        // A parameter with a test function's name (`testInfo`) is reported as a member already.
        if (TEST_FUNCTIONS.has(parameter.name)) continue;
        const received = variables.find((variable) => variable.name === parameter.name);
        for (const { identifier } of received?.references ?? []) {
          const member = identifier.parent;
          if (member.type !== "MemberExpression" || member.object !== identifier) continue;
          const name = propertyName(context, member);
          if (CONTEXT_MODIFIERS.has(name)) report(member, name);
        }
      }
    }

    return {
      ImportDeclaration(node) {
        if (node.source.value !== "node:test") return;
        for (const specifier of node.specifiers) {
          const name = specifier.imported?.name;
          if (MODIFIERS.has(name)) report(specifier, name);
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type === "ObjectPattern" && init && isTestFunction(rootOf(init))) {
          checkPattern(id, MODIFIERS);
        }
      },
      MemberExpression(node) {
        const name = propertyName(context, node);
        if (MODIFIERS.has(name) && isTestFunction(rootOf(node.object))) report(node, name);
      },
      CallExpression(node) {
        if (!isTestFunction(rootOf(node.callee))) return;
        for (const [index, argument] of node.arguments.entries()) {
          if (argument.type.endsWith("FunctionExpression")) checkContext(argument);
          // The first argument is the title or the table of rows: an object there is data, not options.
          if (argument.type !== "ObjectExpression" || index === 0) continue;
          for (const property of argument.properties) {
            const name = keyName(property);
            if (MODIFIERS.has(name)) report(property, name);
          }
        }
      },
    };
  },
});
