// Rule: a type is named for what it is, not what kind it is (doc 04 §1). Type parameters are free.
import { createRule } from "../rule-support.js";

export const typeNaming = createRule({
  name: "type-naming",
  meta: {
    type: "problem",
    docs: { description: "Disallow `I`-prefixed interfaces and `T`-prefixed type aliases." },
    messages: {
      prefix: "Drop the `{{prefix}}` prefix of `{{name}}` (doc 04 §1).",
    },
    schema: [],
  },
  create(context) {
    const ban =
      (prefix) =>
      ({ id }) => {
        // `Iban` and `Token` are words; `IToken` and `TToken` carry a prefix.
        if (id.name.startsWith(prefix) && /^[A-Z]/.test(id.name.slice(1))) {
          context.report({ node: id, messageId: "prefix", data: { prefix, name: id.name } });
        }
      };
    return { TSInterfaceDeclaration: ban("I"), TSTypeAliasDeclaration: ban("T") };
  },
});
