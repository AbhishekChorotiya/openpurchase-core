// Rule: bans comments that switch a check off (ESLint, Prettier, coverage); fix the structure instead (ADR-043).
import { createRule } from "../utils.js";

// Line comments only support the `-line` forms; block comments support all of them.
const LINE_DIRECTIVE = /^\s*eslint-disable-(?:next-)?line(?:\s|$)/;
const BLOCK_DIRECTIVE =
  /^\s*(?:eslint-disable|eslint-enable|eslint(?=\s)|globals?(?=\s)|exported(?=\s))/;
// Prettier and the coverage providers take both comment forms.
const TOOL_DIRECTIVE = /^\s*(?:prettier-ignore|(?:c8|v8|istanbul)\s+ignore(?:\s|$))/;

export const noEslintDirectives = createRule({
  name: "no-eslint-directives",
  meta: {
    type: "problem",
    docs: { description: "Disallow comments that switch a check off." },
    messages: {
      directive:
        "Do not switch a check off with a comment; change the structure so the code satisfies it (ADR-043).",
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const pattern = comment.type === "Line" ? LINE_DIRECTIVE : BLOCK_DIRECTIVE;
          if (pattern.test(comment.value) || TOOL_DIRECTIVE.test(comment.value))
            context.report({ loc: comment.loc, messageId: "directive" });
        }
      },
    };
  },
});
