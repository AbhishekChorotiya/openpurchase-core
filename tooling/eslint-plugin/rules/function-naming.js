// Rule: a local handler is `handle*`, a function that returns a promise is not `get*`, and no function is `*Async` (doc 04 §3).
import { createRule } from "../rule-support.js";

const HANDLER_NAME = /^on[A-Z]/;
const GETTER_NAME = /^get[A-Z]/;
const SUFFIXED_NAME = /Async$/;

const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "TSEmptyBodyFunctionExpression",
  "TSFunctionType",
]);
const PROMISES = new Set(["Promise", "PromiseLike"]);

// `T | Promise<T>` counts: its caller has to await it.
function isPromise(type) {
  if (type?.type === "TSUnionType") return type.types.some(isPromise);
  return type?.type === "TSTypeReference" && PROMISES.has(type.typeName.name);
}

// The function a value or a type declares, if it declares one: `satisfies` and an optional's `| undefined` hide none.
function functionOf(node) {
  let held = node;
  while (held?.type === "TSSatisfiesExpression") held = held.expression;
  if (held?.type === "TSUnionType") held = held.types.find((type) => FUNCTIONS.has(type.type));
  return FUNCTIONS.has(held?.type) ? held : undefined;
}

export const functionNaming = createRule({
  name: "function-naming",
  meta: {
    type: "problem",
    docs: { description: "Disallow local `on*`, promise-returning `get*` and `*Async` functions." },
    messages: {
      handler:
        "Name `{{name}}` `handle…`: `on…` is for callback props and handler parameters (doc 04 §3).",
      getter: "`{{name}}` returns a promise and `get…` is synchronous: `fetch…` it (doc 04 §3).",
      suffix: "Drop the `Async` suffix of `{{name}}` (doc 04 §3).",
    },
    schema: [],
  },
  create(context) {
    const report = (node, messageId) =>
      context.report({ node, messageId, data: { name: node.name } });

    const check = (key, signature) => {
      if (key.type !== "Identifier" && key.type !== "PrivateIdentifier") return;
      const returnsPromise = signature.async || isPromise(signature.returnType?.typeAnnotation);
      if (GETTER_NAME.test(key.name) && returnsPromise) report(key, "getter");
      if (SUFFIXED_NAME.test(key.name)) report(key, "suffix");
    };
    // A function declaration or a variable that holds a function; a prop or a method named `on*` is someone's callback.
    const checkLocal = (id, signature) => {
      if (HANDLER_NAME.test(id.name)) report(id, "handler");
      check(id, signature);
    };
    const checkDeclaration = (node) => {
      if (node.id) checkLocal(node.id, node);
    };
    const checkMember = (node) => {
      const signature = functionOf(node.value) ?? functionOf(node.typeAnnotation?.typeAnnotation);
      if (signature && !node.computed) check(node.key, signature);
    };

    return {
      FunctionDeclaration: checkDeclaration,
      TSDeclareFunction: checkDeclaration,
      VariableDeclarator({ id, init }) {
        const held = functionOf(init);
        if (held && id.type === "Identifier") checkLocal(id, held);
      },
      // A parameter, or a variable whose initialiser is no function, typed as one.
      "Identifier[typeAnnotation]"(node) {
        const signature = functionOf(node.typeAnnotation.typeAnnotation);
        const isChecked =
          node.parent.type === "VariableDeclarator" && functionOf(node.parent.init) !== undefined;
        if (signature && !isChecked) check(node, signature);
      },
      MethodDefinition: checkMember,
      TSAbstractMethodDefinition: checkMember,
      PropertyDefinition: checkMember,
      TSAbstractPropertyDefinition: checkMember,
      Property: checkMember,
      TSPropertySignature: checkMember,
      TSMethodSignature(node) {
        if (!node.computed) check(node.key, node);
      },
    };
  },
});
