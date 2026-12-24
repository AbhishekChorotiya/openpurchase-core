// Rule: bans APIs that parse a string as HTML or code.
import {
  createRule,
  isGlobalReference,
  isWindow,
  propertyName,
  staticValue,
} from "../rule-support.js";

const HTML_PROPERTIES = new Set(["innerHTML", "outerHTML"]);
// Methods that parse their argument as HTML, whatever they are called on.
const HTML_PARSERS = new Set(["createContextualFragment", "setHTMLUnsafe", "parseHTMLUnsafe"]);
// Where `setAttribute` and `setAttributeNS` take the attribute's name.
const ATTRIBUTE_SETTERS = new Map([
  ["setAttribute", 0],
  ["setAttributeNS", 1],
]);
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
      srcdoc: "Do not set srcdoc: it parses a string as a document (doc 09).",
      htmlParser: "Do not use {{name}}: it parses a string as HTML (doc 09).",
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
    // A property that parses what it is given, however it is written: `=`, `Reflect.set` or `Object.assign`.
    function checkProperty(node, name) {
      if (name === "srcdoc") {
        context.report({ node, messageId: "srcdoc" });
      } else if (HTML_PROPERTIES.has(name) && !allowedSinks.includes("htmlProperty")) {
        context.report({ node, messageId: "htmlProperty", data: { name } });
      }
    }

    // A method call (`object` is what it is called on).
    function checkMethodCall(node, name, object) {
      if (name === "insertAdjacentHTML") {
        context.report({ node, messageId: "insertAdjacentHtml" });
      } else if (isHtmlParser(context, name, node.arguments)) {
        context.report({ node, messageId: "htmlParser", data: { name } });
      } else if (isSrcdocAttribute(context, name, node.arguments)) {
        context.report({ node, messageId: "srcdoc" });
      } else if (name === "set" && isBuiltin(context, object, "Reflect")) {
        checkProperty(node, staticValue(context, node.arguments[1]));
      } else if (name === "assign" && isBuiltin(context, object, "Object")) {
        for (const source of node.arguments.slice(1)) {
          for (const property of source.type === "ObjectExpression" ? source.properties : []) {
            if (property.type !== "Property") continue;
            checkProperty(property, propertyName(context, property));
          }
        }
      } else if (DOCUMENT_WRITES.has(name) && isDocument(context, object)) {
        context.report({ node, messageId: "documentWrite", data: { name } });
      }
    }

    // A call of a global by its name, also through `window`.
    function checkGlobalCall(node, name) {
      if (name === "eval") {
        context.report({ node, messageId: "eval" });
      } else if (name === "Function") {
        context.report({ node, messageId: "functionConstructor" });
      } else if (STRING_TIMERS.has(name)) {
        const first = node.arguments[0];
        if (first && isStringLike(context, first)) {
          context.report({ node: first, messageId: "stringTimer", data: { name } });
        }
      }
    }

    return {
      AssignmentExpression(node) {
        if (node.left.type !== "MemberExpression") return;
        checkProperty(node.left, propertyName(context, node.left));
      },
      CallExpression(node) {
        const callee = unwrapGlobal(context, node.callee);
        if (callee === null) return;
        if (callee.object === null) checkGlobalCall(node, callee.name);
        else checkMethodCall(node, callee.name, callee.object);
      },
      NewExpression(node) {
        const callee = unwrapGlobal(context, node.callee);
        if (callee?.object === null && callee.name === "Function") {
          context.report({ node, messageId: "functionConstructor" });
        }
      },
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier") return;
        if (node.name.name === "dangerouslySetInnerHTML") {
          context.report({ node, messageId: "dangerouslySetInnerHtml" });
        } else if (node.name.name.toLowerCase() === "srcdoc") {
          context.report({ node, messageId: "srcdoc" });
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

function isHtmlParser(context, name, args) {
  if (name === "parseFromString") return staticValue(context, args[1]) === "text/html";
  return HTML_PARSERS.has(name);
}

// Attribute names are case-insensitive in HTML.
function isSrcdocAttribute(context, name, args) {
  const position = ATTRIBUTE_SETTERS.get(name);
  if (position === undefined) return false;
  const attribute = staticValue(context, args[position]);
  return typeof attribute === "string" && attribute.toLowerCase() === "srcdoc";
}

function isBuiltin(context, node, name) {
  if (node.type === "Identifier") return node.name === name && isGlobalReference(context, node);
  return (
    node.type === "MemberExpression" &&
    isWindow(context, node.object) &&
    propertyName(context, node) === name
  );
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
