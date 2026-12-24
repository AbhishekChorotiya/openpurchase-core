// Rule: top-level navigation and popups are allowed only in the loader.
import {
  allowedFilesSchema,
  createRule,
  isFileAllowed,
  isGlobalReference,
  isWindow,
  propertyName,
} from "../rule-support.js";

const NAVIGATING_METHODS = new Set(["assign", "replace"]);
const WINDOW_IDENTIFIERS = new Set(["window", "self", "globalThis", "top", "parent", "document"]);
const WINDOW_PROPERTIES = new Set([
  "top",
  "parent",
  "opener",
  "contentWindow",
  "document",
  "contentDocument",
]);

export const navigationOnlyInLoader = createRule({
  name: "navigation-only-in-loader",
  meta: {
    type: "problem",
    docs: { description: "Allow navigation and popups only in the loader and overlay popups." },
    messages: {
      navigation:
        "Navigate only from the loader navigation module, after the URL policy (doc 09 §7).",
      popup:
        "Open popups only from the loader navigation module or overlay popup views (doc 09 §7).",
    },
    schema: [allowedFilesSchema],
    defaultOptions: [{ allowedFiles: [] }],
  },
  create(context, [{ allowedFiles = [] }]) {
    if (isFileAllowed(context.filename, allowedFiles)) return {};
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "Identifier") {
          if (callee.name === "open" && isGlobalReference(context, callee)) {
            context.report({ node, messageId: "popup" });
          }
          return;
        }
        if (callee.type !== "MemberExpression") return;
        const name = propertyName(context, callee);
        if (name === "open" && isWindow(context, callee.object)) {
          context.report({ node, messageId: "popup" });
        } else if (
          name !== null &&
          NAVIGATING_METHODS.has(name) &&
          isLocation(context, callee.object)
        ) {
          context.report({ node, messageId: "navigation" });
        }
      },
      AssignmentExpression(node) {
        const { left } = node;
        const isNavigation =
          isLocation(context, left) ||
          (left.type === "MemberExpression" &&
            propertyName(context, left) === "href" &&
            isLocation(context, left.object));
        if (isNavigation) context.report({ node: left, messageId: "navigation" });
      },
    };
  },
});

// Any other `x.location` is left alone, as it is usually a data field.
function isLocation(context, node) {
  if (node.type === "Identifier") {
    return node.name === "location" && isGlobalReference(context, node);
  }
  if (node.type !== "MemberExpression" || propertyName(context, node) !== "location") return false;
  const owner = node.object;
  if (owner.type === "Identifier") return WINDOW_IDENTIFIERS.has(owner.name);
  if (owner.type !== "MemberExpression") return false;
  const name = propertyName(context, owner);
  return name !== null && WINDOW_PROPERTIES.has(name);
}
