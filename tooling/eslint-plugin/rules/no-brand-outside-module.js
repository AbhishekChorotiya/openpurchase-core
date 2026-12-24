// Rule: a brand type (`declare const x: unique symbol`) is declared, and a type is claimed by overload minting (an implementation
// signature that returns `unknown`), only in the one brand module, `lib/brand.ts` (doc 30, ADR-053).
import { createRule } from "../rule-support.js";

const BRAND_MODULE = /(?:^|\/)lib\/brand\.ts$/;

/** The statement a function declaration sits in: itself, or its `export` wrapper. */
function statementOf(node) {
  return node.parent.type === "ExportNamedDeclaration" ? node.parent : node;
}

/** True when an overload signature (a `TSDeclareFunction` of the same name) stands directly before the implementation. */
function hasOverload(impl) {
  const statement = statementOf(impl);
  const siblings = statement.parent.body;
  if (!Array.isArray(siblings)) return false;
  const previous = siblings[siblings.indexOf(statement) - 1];
  const signature = previous?.type === "ExportNamedDeclaration" ? previous.declaration : previous;
  return signature?.type === "TSDeclareFunction" && signature.id?.name === impl.id?.name;
}

export const noBrandOutsideModule = createRule({
  name: "no-brand-outside-module",
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow declaring a brand (`unique symbol`) or minting by overload (an overloaded function whose implementation returns `unknown`) outside `lib/brand.ts`.",
    },
    messages: {
      outside:
        "Brands are declared and minted only in `lib/brand.ts`. Add the brand and its minting function there.",
      overload:
        "An overloaded function whose implementation signature returns `unknown` claims a type without proof. Overload minting exists only in `lib/brand.ts`.",
    },
    schema: [],
  },
  create(context) {
    if (BRAND_MODULE.test(context.filename.replaceAll("\\", "/"))) return {};
    return {
      "TSTypeOperator[operator='unique']": (node) => context.report({ node, messageId: "outside" }),
      "FunctionDeclaration[returnType.typeAnnotation.type='TSUnknownKeyword']": (node) => {
        if (hasOverload(node)) context.report({ node, messageId: "overload" });
      },
    };
  },
});
