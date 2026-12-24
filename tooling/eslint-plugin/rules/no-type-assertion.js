// Rule: bans every type assertion (`x as T`, `<T>x`) except `as const`; parse the value, narrow it with a guard, or type it where it is created (ADR-043, ADR-053).
import { createRule } from "../rule-support.js";

export const noTypeAssertion = createRule({
  name: "no-type-assertion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow every type assertion except `as const`: parse the value or narrow it with a type guard.",
    },
    messages: {
      assertion:
        "Do not assert a type: parse the value with a schema, narrow it with a type guard, or type it where it is created (ADR-043). `as const` and `satisfies` are allowed.",
    },
    schema: [],
  },
  create(context) {
    function check(node) {
      const annotation = node.typeAnnotation;
      // `as const` is a literal-narrowing marker, not a type.
      if (annotation.type === "TSTypeReference" && annotation.typeName.name === "const") return;
      context.report({ node, messageId: "assertion" });
    }
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});
