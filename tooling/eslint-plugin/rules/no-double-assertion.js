// Rule: bans double type assertions (`x as unknown as T`, also through `any`, `never`, `object`, `{}` and `satisfies`); give the right layer the type instead (ADR-043).
import { createRule } from "../rule-support.js";

// Intermediates that every type is assertable through: they erase the type instead of narrowing it.
const KEYWORDS = {
  TSUnknownKeyword: "unknown",
  TSAnyKeyword: "any",
  TSNeverKeyword: "never",
  TSObjectKeyword: "object",
};

function erasedName(type) {
  if (type.type === "TSTypeLiteral" && type.members.length === 0) return "{}";
  return KEYWORDS[type.type];
}

export const noDoubleAssertion = createRule({
  name: "no-double-assertion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow asserting through `unknown`, `any`, `never`, `object` or `{}` to get past a type.",
    },
    messages: {
      double:
        "Do not assert through {{type}}; type the value where it is created or use a typed helper (ADR-043).",
    },
    schema: [],
  },
  create(context) {
    function check(node) {
      const inner = node.expression;
      if (
        inner.type !== "TSAsExpression" &&
        inner.type !== "TSTypeAssertion" &&
        inner.type !== "TSSatisfiesExpression"
      ) {
        return;
      }
      const type = erasedName(inner.typeAnnotation);
      if (type !== undefined) context.report({ node, messageId: "double", data: { type } });
    }
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});
