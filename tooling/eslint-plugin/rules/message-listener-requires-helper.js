// Rule: window "message" listeners must go through the protocol helpers.
import {
  allowedFilesSchema,
  createRule,
  isFileAllowed,
  isGlobalReference,
  propertyName,
  staticValue,
} from "../rule-support.js";

const GLOBAL_NAMES = new Set(["self", "globalThis"]);

// MessagePort listeners are not flagged: a port is already a private, authenticated channel.
export const messageListenerRequiresHelper = createRule({
  name: "message-listener-requires-helper",
  meta: {
    type: "problem",
    docs: { description: "Allow window `message` listeners only in the protocol helpers." },
    messages: {
      listener:
        "Listen for window messages through the protocol helpers, which check origin, source and schema (doc 05).",
    },
    schema: [allowedFilesSchema],
    defaultOptions: [{ allowedFiles: [] }],
  },
  create(context, [{ allowedFiles = [] }]) {
    if (isFileAllowed(context.filename, allowedFiles)) return {};
    return {
      CallExpression(node) {
        if (!isWindowListener(context, node.callee, "addEventListener")) return;
        const type = node.arguments[0];
        if (type && staticValue(context, type) === "message") {
          context.report({ node, messageId: "listener" });
        }
      },
      AssignmentExpression(node) {
        if (isWindowListener(context, node.left, "onmessage")) {
          context.report({ node: node.left, messageId: "listener" });
        }
      },
    };
  },
});

function isWindowListener(context, node, name) {
  if (node.type === "Identifier") return node.name === name && isGlobalReference(context, node);
  if (node.type !== "MemberExpression" || propertyName(context, node) !== name) return false;
  const object = node.object;
  if (object.type !== "Identifier") return false;
  if (object.name === "window") return true;
  return GLOBAL_NAMES.has(object.name) && isGlobalReference(context, object);
}
