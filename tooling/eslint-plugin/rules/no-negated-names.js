// Rule: a boolean or a predicate says what is true, not what is not (doc 04 §2).
import { createRule, declaredBindings } from "../rule-support.js";

// `isNotice` and `hasNode` are words.
const NEGATED_NAME = /^(?:isNot|hasNo)(?![a-z])/;

export const noNegatedNames = createRule({
  name: "no-negated-names",
  meta: {
    type: "problem",
    docs: { description: "Disallow `isNot*` and `hasNo*` names." },
    messages: {
      negated:
        "Name `{{name}}` for what is true, and negate it where it is used: `!isEnabled` (doc 04 §2).",
    },
    schema: [],
  },
  create(context) {
    const check = (node) => {
      if (NEGATED_NAME.test(node.name)) {
        context.report({ node, messageId: "negated", data: { name: node.name } });
      }
    };
    // Members are declared by a type or a class; an object literal's keys follow theirs.
    const checkMember = (node) => {
      if (!node.computed && node.key.type !== "Literal") check(node.key);
    };

    return {
      "Program:exit"(program) {
        for (const { definition } of declaredBindings(context, program)) check(definition.name);
      },
      MethodDefinition: checkMember,
      TSAbstractMethodDefinition: checkMember,
      PropertyDefinition: checkMember,
      TSAbstractPropertyDefinition: checkMember,
      TSPropertySignature: checkMember,
      TSMethodSignature: checkMember,
    };
  },
});
