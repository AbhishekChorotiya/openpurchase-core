// Rule: a one-letter name is read at a glance only where its whole scope is, never at module scope (doc 04 §1).
import { createRule, declaredBindings } from "../rule-support.js";

const MAX_SCOPE_LINES = 10;

export const shortNames = createRule({
  name: "short-names",
  meta: {
    type: "problem",
    docs: { description: "Disallow one-letter names at module scope and in long scopes." },
    messages: {
      short: `Name \`{{name}}\` in full: one letter is for a scope of at most ${MAX_SCOPE_LINES} lines inside a module (doc 04 §1).`,
    },
    schema: [],
  },
  create(context) {
    // A type parameter or a mapped key is one letter by convention.
    const isTypeParameter = ({ node }) =>
      node.type === "TSTypeParameter" || node.type === "TSMappedType";
    const isShortScope = ({ block }) =>
      block.type !== "Program" && block.loc.end.line - block.loc.start.line < MAX_SCOPE_LINES;

    return {
      "Program:exit"(program) {
        for (const { scope, definition } of declaredBindings(context, program)) {
          const { name } = definition;
          if (name.name?.length !== 1 || isTypeParameter(definition) || isShortScope(scope)) {
            continue;
          }
          context.report({ node: name, messageId: "short", data: { name: name.name } });
        }
      },
    };
  },
});
