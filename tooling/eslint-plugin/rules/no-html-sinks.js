// Rule: bans APIs that parse a string as HTML or code.
import { createRule, isGlobalReference, isWindow, propertyName, staticValue } from "../utils.js";

const HTML_PROPERTIES = new Set(["innerHTML", "outerHTML"]);
const DOCUMENT_WRITES = new Set(["write", "writeln"]);
const STRING_TIMERS = new Set(["setTimeout", "setInterval"]);

export const noHtmlSinks = createRule({
  name: "no-html-sinks",
  meta: {
    type: "problem",
    docs: { description: "Disallow APIs that parse strings as HTML or code." },
    messages: {
      htmlProperty: "Do not assign {{name}}; build nodes and set textContent (doc 09).",
      insertAdjacentHtml:
        "Do not use insertAdjacentHTML; build nodes and set textContent (doc 09).",
      documentWrite: "Do not use document.{{name}} (doc 09).",
      dangerouslySetInnerHtml: "Do not use dangerouslySetInnerHTML (doc 09).",
      eval: "Do not use eval (doc 09).",
      functionConstructor: "Do not use the Function constructor (doc 09).",
      stringTimer: "Pass a function to {{name}}, not a string (doc 09).",
    },
    schema: [
      {
        type: "object",
        properties: {
          // Message ids of the sinks a file may use; every other sink stays banned there.
          allowedSinks: { type: "array", items: { enum: ["htmlProperty"] } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ allowedSinks: [] }],
  },
  create(context, [{ allowedSinks = [] }]) {
    return {
      AssignmentExpression(node) {
        if (node.left.type !== "MemberExpression" || allowedSinks.includes("htmlProperty")) return;
        const name = propertyName(context, node.left);
        if (name !== null && HTML_PROPERTIES.has(name)) {
          context.report({ node: node.left, messageId: "htmlProperty", data: { name } });
        }
      },
      CallExpression(node) {
        const callee = unwrapGlobal(context, node.callee);
        if (callee === null) return;
        const { name, object } = callee;

        if (name === "insertAdjacentHTML" && object !== null) {
          context.report({ node, messageId: "insertAdjacentHtml" });
        } else if (DOCUMENT_WRITES.has(name) && object !== null && isDocument(context, object)) {
          context.report({ node, messageId: "documentWrite", data: { name } });
        } else if (object === null && name === "eval") {
          context.report({ node, messageId: "eval" });
        } else if (object === null && name === "Function") {
          context.report({ node, messageId: "functionConstructor" });
        } else if (object === null && STRING_TIMERS.has(name)) {
          const first = node.arguments[0];
          if (first && isStringLike(context, first)) {
            context.report({ node: first, messageId: "stringTimer", data: { name } });
          }
        }
      },
      NewExpression(node) {
        const callee = unwrapGlobal(context, node.callee);
        if (callee?.object === null && callee.name === "Function") {
          context.report({ node, messageId: "functionConstructor" });
        }
      },
      JSXAttribute(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "dangerouslySetInnerHTML") {
          context.report({ node, messageId: "dangerouslySetInnerHtml" });
        }
      },
    };
  },
});

function unwrapGlobal(context, callee) {
  if (callee.type === "Identifier") {
    return isGlobalReference(context, callee) ? { name: callee.name, object: null } : null;
  }
  if (callee.type !== "MemberExpression") return null;
  const name = propertyName(context, callee);
  if (name === null) return null;
  return { name, object: isWindow(context, callee.object) ? null : callee.object };
}

function isDocument(context, node) {
  if (node.type === "Identifier") return node.name === "document";
  if (node.type !== "MemberExpression") return false;
  const name = propertyName(context, node);
  return name === "document" || name === "contentDocument";
}

function isStringLike(context, node) {
  if (node.type === "TemplateLiteral") return true;
  if (node.type === "Literal") return typeof node.value === "string";
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return isStringLike(context, node.left) || isStringLike(context, node.right);
  }
  return typeof staticValue(context, node) === "string";
}
