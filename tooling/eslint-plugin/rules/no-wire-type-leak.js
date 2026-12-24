// Rule: the backend's wire types stay in the code that reads or writes them (doc 28 §2).
import { posix } from "node:path";

import {
  allowedFilesSchema,
  createRule,
  isFileAllowed,
  moduleSourceVisitors,
} from "../rule-support.js";

const WIRE_MODULE = /\/api\/wire(?:\/|$)/;
const WIRE_NAME = /Wire$/;

export const noWireTypeLeak = createRule({
  name: "no-wire-type-leak",
  meta: {
    type: "problem",
    docs: { description: "Disallow wire types outside the code that reads or writes the wire." },
    messages: {
      module:
        "Only the readers, request builders and registries import wire types, and only api/wire exports them; use SDK types (doc 28 §2).",
      name: "`{{name}}` is the backend's shape: only the readers, request builders and registries name it, and only api/wire exports it (doc 28 §2).",
      star: "A star import or re-export takes every name, wire types included: name what you take (doc 28 §2).",
    },
    schema: [
      {
        ...allowedFilesSchema,
        properties: {
          ...allowedFilesSchema.properties,
          wireFiles: {
            type: "array",
            items: { type: "string" },
            description: "Globs of the files that define the wire types, and so may export them.",
          },
        },
      },
    ],
    defaultOptions: [{ allowedFiles: [], wireFiles: [] }],
  },
  create(context, [{ allowedFiles = [], wireFiles = [] }]) {
    if (isFileAllowed(context.filename, wireFiles)) return {};
    const mayImport = isFileAllowed(context.filename, allowedFiles);
    const folder = posix.dirname(context.filename.replaceAll("\\", "/"));
    const isWireModule = (source) =>
      WIRE_MODULE.test(source.startsWith(".") ? posix.join(folder, source) : source);
    const modules = moduleSourceVisitors((node, source) => {
      if (isWireModule(source)) context.report({ node, messageId: "module" });
    });

    // Reports a node once, for the first of its names that is a wire name.
    function checkNames(node, ...names) {
      const name = names.find((candidate) => WIRE_NAME.test(candidate));
      if (name !== undefined) context.report({ node, messageId: "name", data: { name } });
    }
    // A wire module is already reported by its path.
    function checkStar(node, source) {
      const isOwnCode = source.startsWith(".") || source.startsWith("@openpurchase/core");
      if (!mayImport && isOwnCode && !isWireModule(source)) {
        context.report({ node, messageId: "star" });
      }
    }
    const text = (node) => context.sourceCode.getText(node);

    const exports = {
      ExportSpecifier: (node) => checkNames(node, text(node.local), text(node.exported)),
      ExportAllDeclaration(node) {
        modules.ExportAllDeclaration(node);
        checkStar(node, node.source.value);
        if (node.exported) checkNames(node.exported, text(node.exported));
      },
      ExportNamedDeclaration(node) {
        modules.ExportNamedDeclaration(node);
        const { declaration } = node;
        for (const { id } of declaration?.declarations ?? (declaration ? [declaration] : [])) {
          checkNames(id, id.name);
        }
      },
    };
    if (mayImport) return exports;
    return {
      ...modules,
      ...exports,
      ImportSpecifier: (node) => checkNames(node, text(node.imported)),
      ImportNamespaceSpecifier: (node) => checkStar(node, node.parent.source.value),
      TSImportType(node) {
        modules.TSImportType(node);
        if (node.qualifier) checkNames(node.qualifier, text(node.qualifier));
      },
    };
  },
});
