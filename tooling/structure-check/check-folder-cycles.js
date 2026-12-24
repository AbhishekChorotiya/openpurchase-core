// Sibling folders must not import each other in a cycle, at any level of the repo: type imports and tests included.
// Only relative imports are read: they are the imports that join folders inside a package.
//
//   node check-folder-cycles.js [--root <repo>]
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseArgs } from "node:util";

import ts from "typescript";

import { listFiles } from "./repo-files.js";

const CODE = /\.[cm]?[jt]sx?$/;

/** The text of the module an import, re-export, `import()` or `import("…")` type names. */
function specifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier?.text;
  }
  if (ts.isImportTypeNode(node)) return node.argument.literal?.text;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return node.arguments[0]?.text;
  }
  return undefined;
}

function relativeImports(file, text) {
  const found = [];
  const visit = (node) => {
    const name = specifier(node);
    if (name?.startsWith(".")) found.push(name);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return found;
}

/** The file of `files` that `name`, imported by `file`, is compiled from. */
function importedFile(files, file, name) {
  // A bundler query (`./sheet.css?inline`) is not part of the file name.
  const path = posix.join(posix.dirname(file), name.replace(/\?.*$/, ""));
  const withoutExtension = path.replace(/\.[cm]?jsx?$/, "");
  return [path, `${withoutExtension}.ts`, `${withoutExtension}.tsx`].find((candidate) =>
    files.has(candidate),
  );
}

/** `[parent, from, to]` when the import goes from one folder of `parent` into another. */
function siblingEdge(file, target) {
  const from = file.split("/");
  const to = target.split("/");
  let level = 0;
  while (level < from.length - 1 && level < to.length - 1 && from[level] === to[level]) level++;
  if (level === from.length - 1 || level === to.length - 1) return undefined;
  return [from.slice(0, level).join("/"), from[level], to[level]];
}

function reachableFrom(graph, start) {
  const seen = new Set();
  const queue = [...(graph.get(start) ?? [])];
  for (const folder of queue) {
    if (seen.has(folder)) continue;
    seen.add(folder);
    queue.push(...(graph.get(folder) ?? []));
  }
  return seen;
}

/** The groups of folders that all reach each other. */
function cyclesOf(graph) {
  const reach = new Map([...graph.keys()].map((folder) => [folder, reachableFrom(graph, folder)]));
  const groups = new Map();
  for (const [folder, reached] of reach) {
    const group = [...reached].filter((other) => other === folder || reach.get(other)?.has(folder));
    if (group.length > 1) groups.set(group.toSorted().join(" "), group.toSorted());
  }
  return [...groups.values()];
}

/** Every cycle as `{ parent, folders, imports }`, `imports` being the `[file, imported file]` pairs that close it. */
export function findFolderCycles(files, read) {
  const known = new Set(files);
  const parents = new Map();
  for (const file of files.filter((candidate) => CODE.test(candidate))) {
    for (const name of relativeImports(file, read(file))) {
      const target = importedFile(known, file, name);
      const edge = target && siblingEdge(file, target);
      if (!edge) continue;
      const [parent, from, to] = edge;
      const { graph, imports } = parents.get(parent) ?? { graph: new Map(), imports: [] };
      graph.set(from, (graph.get(from) ?? new Set()).add(to));
      imports.push({ from, to, pair: [file, target] });
      parents.set(parent, { graph, imports });
    }
  }
  return [...parents].toSorted().flatMap(([parent, { graph, imports }]) =>
    cyclesOf(graph).map((folders) => ({
      parent,
      folders,
      imports: imports
        .filter(({ from, to }) => folders.includes(from) && folders.includes(to))
        .map(({ pair }) => pair),
    })),
  );
}

function run() {
  const { values } = parseArgs({ options: { root: { type: "string", default: "." } } });
  const read = (file) => readFileSync(join(values.root, file), "utf8");
  const cycles = findFolderCycles(listFiles(values.root), read);
  for (const { parent, folders, imports } of cycles) {
    console.log(`[cycle] ${parent || "."}: ${folders.join(" <-> ")}`);
    for (const [file, target] of imports) console.log(`    ${file} -> ${target}`);
  }
  console.log(`folder cycles: ${cycles.length}`);
  process.exitCode = cycles.length === 0 ? 0 : 1;
}

if (import.meta.main) run();
