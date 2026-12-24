// Rule: bans postMessage with a wildcard target origin.
import { createRule, propertyName, staticValue } from "../rule-support.js";

// SECURITY: a wildcard targetOrigin sends the message to whatever document now occupies the window.
export const noWildcardTargetOrigin = createRule({
  name: "no-wildcard-target-origin",
  meta: {
    type: "problem",
    docs: { description: "Disallow `postMessage` with a `*` target origin." },
    messages: {
      wildcard: "Send to an exact targetOrigin, never '*' (doc 09).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (calleeName(context, node.callee) !== "postMessage") return;
        const target = node.arguments[1];
        if (target && isWildcard(context, target)) {
          context.report({ node: target, messageId: "wildcard" });
        }
      },
    };
  },
});

function calleeName(context, callee) {
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" ? propertyName(context, callee) : null;
}

function isWildcard(context, node) {
  if (node.type === "SpreadElement") return false;
  if (node.type === "ObjectExpression") {
    return node.properties.some(
      (property) =>
        property.type === "Property" &&
        propertyName(context, property) === "targetOrigin" &&
        staticValue(context, property.value) === "*",
    );
  }
  const value = staticValue(context, node);
  if (value === "*") return true;
  return (
    typeof value === "object" &&
    value !== null &&
    "targetOrigin" in value &&
    value.targetOrigin === "*"
  );
}
