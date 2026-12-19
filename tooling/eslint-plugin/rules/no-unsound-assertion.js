// Rule: bans assertions that skip the checker: to `never` or `any`, and on a value typed `unknown` or `any` (parse it instead, ADR-043).
import { ESLintUtils } from "@typescript-eslint/utils";
import ts from "typescript";

import { createRule } from "../utils.js";

export const noUnsoundAssertion = createRule({
  name: "no-unsound-assertion",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow `as never`, `as any` and assertions on `unknown` or `any` values; parse the value or type it where it is created.",
    },
    messages: {
      target:
        "Do not assert to {{type}}: type the receiving side structurally (a typed closure or mapped type) (ADR-043).",
      source:
        "Do not assert a value typed {{type}}: parse it with a schema or a type guard (ADR-043).",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    function check(node) {
      const annotation = node.typeAnnotation;
      // `as const` is a literal-narrowing marker, not a type.
      if (annotation.type === "TSTypeReference" && annotation.typeName.name === "const") return;
      if (annotation.type === "TSNeverKeyword" || annotation.type === "TSAnyKeyword") {
        context.report({
          node,
          messageId: "target",
          data: { type: annotation.type === "TSNeverKeyword" ? "never" : "any" },
        });
        return;
      }
      // Widening to `unknown` is safe.
      if (annotation.type === "TSUnknownKeyword") return;
      const flags = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(node.expression),
      ).flags;
      if (flags & ts.TypeFlags.Any) {
        context.report({ node, messageId: "source", data: { type: "any" } });
      } else if (flags & ts.TypeFlags.Unknown) {
        context.report({ node, messageId: "source", data: { type: "unknown" } });
      }
    }
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});
