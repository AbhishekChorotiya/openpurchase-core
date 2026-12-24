// Rule: workaround wrappers need a JSDoc @remarks saying when to remove them.
import { createRule, isFileAllowed } from "../rule-support.js";

export const workaroundRequiresDocs = createRule({
  name: "workaround-requires-docs",
  meta: {
    type: "suggestion",
    docs: { description: "Require JSDoc with `@remarks` on `with*` workaround wrappers." },
    messages: {
      missingRemarks:
        "Workaround {{name}} needs a JSDoc block with @remarks saying when to remove it (doc 04 §10).",
    },
    schema: [],
  },
  create(context) {
    if (!isFileAllowed(context.filename, ["**/workarounds/**"])) return {};
    const { sourceCode } = context;

    const check = (node, reportNode, name) => {
      if (!/^with[A-Z0-9]/.test(name)) return;
      if (!hasRemarks(sourceCode, node)) {
        context.report({ node: reportNode, messageId: "missingRemarks", data: { name } });
      }
    };

    return {
      ExportNamedDeclaration(node) {
        const { declaration } = node;
        if (declaration?.type === "FunctionDeclaration" && declaration.id) {
          check(node, declaration.id, declaration.id.name);
        } else if (declaration?.type === "VariableDeclaration") {
          for (const declarator of declaration.declarations) {
            if (declarator.id.type === "Identifier") {
              check(node, declarator.id, declarator.id.name);
            }
          }
        } else if (!declaration && !node.source) {
          for (const specifier of node.specifiers) {
            if (specifier.exported.type !== "Identifier") continue;
            const local = specifier.local.type === "Identifier" ? specifier.local.name : null;
            const target = local === null ? undefined : findLocalDeclaration(sourceCode, local);
            check(target ?? node, specifier.exported, specifier.exported.name);
          }
        }
      },
    };
  },
});

function hasRemarks(sourceCode, node) {
  const jsdoc = sourceCode
    .getCommentsBefore(node)
    .findLast((comment) => comment.type === "Block" && comment.value.startsWith("*"));
  return jsdoc !== undefined && /@remarks\b/.test(jsdoc.value);
}

function findLocalDeclaration(sourceCode, name) {
  return sourceCode.ast.body.find(
    (statement) =>
      (statement.type === "FunctionDeclaration" && statement.id?.name === name) ||
      (statement.type === "VariableDeclaration" &&
        statement.declarations.some(
          (declarator) => declarator.id.type === "Identifier" && declarator.id.name === name,
        )),
  );
}
