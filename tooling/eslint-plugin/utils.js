// Shared AST helpers for the OpenPurchase ESLint rules.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

import { ASTUtils, ESLintUtils } from "@typescript-eslint/utils";

const DOCS_URL =
  "https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/20-developer-experience.md#2-tooling";

export const createRule = ESLintUtils.RuleCreator(() => DOCS_URL);

export const allowedFilesSchema = {
  type: "object",
  properties: {
    allowedFiles: {
      type: "array",
      items: { type: "string" },
      description: "Globs of files where the pattern is allowed.",
    },
  },
  additionalProperties: false,
};

// A relative glob matches the end of the path, so the result doesn't depend on the run directory.
export function isFileAllowed(filename, globs) {
  const file = filename.replaceAll("\\", "/");
  return globs.some((glob) =>
    posix.matchesGlob(file, glob.startsWith("/") || glob.startsWith("**/") ? glob : `**/${glob}`),
  );
}

export function isGlobalReference(context, node) {
  const variable = ASTUtils.findVariable(context.sourceCode.getScope(node), node);
  return variable === null || variable.defs.length === 0;
}

const WINDOW_NAMES = new Set(["window", "self", "globalThis"]);

export function isWindow(context, node) {
  return (
    node.type === "Identifier" && WINDOW_NAMES.has(node.name) && isGlobalReference(context, node)
  );
}

export function propertyName(context, node) {
  return ASTUtils.getPropertyName(node, context.sourceCode.getScope(node));
}

// `node` may be an argument the call does not have.
export function staticValue(context, node) {
  return node && ASTUtils.getStaticValue(node, context.sourceCode.getScope(node))?.value;
}

// `import(`x`)` names a module as `import("x")` does, when the template has nothing to fill in.
function moduleName(node) {
  if (node?.type === "TemplateLiteral") {
    return node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;
  }
  return typeof node?.value === "string" ? node.value : undefined;
}

/** Visitors for every place that names a module: import, re-export, `import()` and the type `import("…")`. */
export function moduleSourceVisitors(check) {
  const visit = (node) => {
    const source = node.source ?? node.argument?.literal;
    const name = moduleName(source);
    if (name !== undefined) check(source, name);
  };
  return {
    ImportDeclaration: visit,
    ExportAllDeclaration: visit,
    ExportNamedDeclaration: visit,
    ImportExpression: visit,
    TSImportType: visit,
  };
}

/** The `name` in the `package.json` nearest to `filename`. */
export function packageName(filename) {
  for (let dir = dirname(filename); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, "utf8")).name;
  }
  return undefined;
}
