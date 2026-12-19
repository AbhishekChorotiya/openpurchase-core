// Rule: a brand type (`declare const x: unique symbol`) is declared only in the one brand module, `lib/brand.ts` (doc 30, ADR-053).
import { createRule } from "../utils.js";

const BRAND_MODULE = /(?:^|\/)lib\/brand\.ts$/;

export const noBrandOutsideModule = createRule({
  name: "no-brand-outside-module",
  meta: {
    type: "problem",
    docs: { description: "Disallow declaring a brand (`unique symbol`) outside `lib/brand.ts`." },
    messages: {
      outside:
        "Brands are declared and minted only in `lib/brand.ts`. Add the brand and its minting function there.",
    },
    schema: [],
  },
  create(context) {
    if (BRAND_MODULE.test(context.filename.replaceAll("\\", "/"))) return {};
    return {
      "TSTypeOperator[operator='unique']": (node) => context.report({ node, messageId: "outside" }),
    };
  },
});
