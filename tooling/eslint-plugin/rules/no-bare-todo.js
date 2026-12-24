// Rule: a comment that leaves work for later names its issue (doc 04 §11).
import { createRule } from "../rule-support.js";

// Whole upper-case words only, so `IR_XXX` and prose about a hack are not markers.
const BARE_MARKER = /\b(?:TODO(?!\(#\d+\):)|FIXME|XXX|HACK)\b/;

export const noBareTodo = createRule({
  name: "no-bare-todo",
  meta: {
    type: "problem",
    docs: { description: "Disallow to-do comments without an issue number." },
    messages: {
      marker: "Open an issue and write `TODO(#123): …`, or remove the marker (doc 04 §11).",
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (BARE_MARKER.test(comment.value))
            context.report({ loc: comment.loc, messageId: "marker" });
        }
      },
    };
  },
});
