// The folder rules of a repo. Its table (`folders.txt`) has one line for every folder under each source root: the path and
// what the folder holds. A declared folder with no declared folder above it is a root; every `src` folder must be in one.
//
//   node check-structure.js [--root <repo>] [--table <file>] [--doc <markdown>]
//   node check-structure.js [--root <repo>] [--table <file>] --print    the block a doc holds, drawn from the table
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { parseArgs } from "node:util";

import { listFiles } from "./repo-files.js";

const MAX_SHIPPED_FILES = 20;
const MAX_LEVELS = 5;
const BANNED_FOLDERS = new Set(["utils", "helpers", "common", "misc"]);
const BANNED_FILE = /^(types|constants|utils|helpers)(\.d)?\.[cm]?[jt]sx?$/;
const TEST = /\.(test|test-d|spec)\.[cm]?[jt]sx?$/;
const CODE = /\.[cm]?[jt]sx?$/;
// Not shipped: tests, fixtures, stories, and whatever a `__name__` folder holds (golden bodies, snapshots).
const NOT_SHIPPED = /\.(test|test-d|spec|fixtures|stories)\.[^/]+$|(^|\/)__[^/]+__\//;
// Outside a root, these folders obey the name rules only.
const TOOL_FOLDER = /(^|\/)(scripts|tooling)(\/|$)/;

const BLOCK = /<!-- folders: (\S+) -->\n[\s\S]*?<!-- \/folders -->/g;

/** `a/b/c.ts` is in `a` and `a/b`. */
function foldersAbove(path) {
  const parts = path.split("/").slice(0, -1);
  return parts.map((part, index) => parts.slice(0, index + 1).join("/"));
}

export function parseTable(text) {
  const table = new Map();
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const [, folder, holds] = /^(\S+?)\/?\s+(\S.*?)\s*$/.exec(line) ?? [];
    if (folder === undefined || table.has(folder)) {
      throw new Error(
        `folder table, line ${index + 1}: expected "<folder>  <what it holds>", each folder once`,
      );
    }
    table.set(folder, holds);
  }
  return table;
}

/** `shared` is a name for the top level only: directly under a root. */
function isBannedFolder(folder, roots) {
  const name = posix.basename(folder);
  return BANNED_FOLDERS.has(name) || (name === "shared" && !roots.includes(posix.dirname(folder)));
}

/** The test is named after a module beside it, or after its folder when it covers the whole folder. */
function isNamedAfterModule(test, files) {
  const folder = posix.dirname(test);
  const name = posix.basename(test).replace(TEST, "");
  const modules = files
    .filter((file) => posix.dirname(file) === folder && CODE.test(file) && !TEST.test(file))
    .map((file) =>
      posix
        .basename(file)
        .replace(CODE, "")
        .replace(/\.fixtures$/, ""),
    );
  return [posix.basename(folder), ...modules].some(
    (module) => name === module || name.startsWith(`${module}.`) || name.startsWith(`${module}-`),
  );
}

const rootOf = (roots, folder) => roots.find((root) => `${folder}/`.startsWith(`${root}/`));

/** The table and the folders agree, and every folder has an allowed name and depth. */
function checkFolders(folders, table, roots, report) {
  for (const folder of table.keys()) {
    if (!folders.has(folder)) report("missing", folder, "is in the table and not on disk");
  }
  for (const folder of folders) {
    const root = rootOf(roots, folder);
    const isSourceRoot = posix.basename(folder) === "src" && !TOOL_FOLDER.test(folder);
    if (!table.has(folder) && (root !== undefined || isSourceRoot)) {
      report("undeclared", folder, "has no line in the table");
    }
    const isNameChecked = root === undefined ? TOOL_FOLDER.test(folder) : root !== folder;
    if (isNameChecked && isBannedFolder(folder, roots)) {
      report("name", folder, "is a banned folder name: name the folder by its concern");
    }
    if (root !== undefined && folder.slice(root.length).split("/").length - 1 > MAX_LEVELS) {
      report("depth", folder, `is more than ${MAX_LEVELS} levels under ${root}`);
    }
  }
}

/** File names, test names and the number of shipped files in a folder. */
function checkFiles(files, roots, report) {
  const shipped = new Map();
  for (const file of files) {
    const folder = posix.dirname(file);
    const root = rootOf(roots, folder);
    if (root === undefined && !TOOL_FOLDER.test(folder)) continue;
    if (BANNED_FILE.test(posix.basename(file))) {
      report("name", file, "is a banned file name: say what the file holds");
    }
    if (root === undefined) continue;
    if (!NOT_SHIPPED.test(file)) shipped.set(folder, (shipped.get(folder) ?? 0) + 1);
    if (TEST.test(file) && !isNamedAfterModule(file, files)) {
      report("test-name", file, "starts with no module beside it, nor with its folder's name");
    }
  }
  for (const [folder, count] of shipped) {
    if (count > MAX_SHIPPED_FILES) {
      report("size", folder, `holds ${count} shipped files, at most ${MAX_SHIPPED_FILES}`);
    }
  }
}

/** Every broken rule as `{ rule, path, message }`. */
export function checkStructure(files, table) {
  const roots = [...table.keys()].filter(
    (folder) => !foldersAbove(folder).some((above) => table.has(above)),
  );
  const found = [];
  const report = (rule, path, message) => found.push({ rule, path, message });
  checkFolders(new Set(files.flatMap(foldersAbove)), table, roots, report);
  checkFiles(files, roots, report);
  return found.toSorted((a, b) => `${a.rule} ${a.path}`.localeCompare(`${b.rule} ${b.path}`));
}

/** The block a doc holds for the table named `tableName`: markers around the folder tree. */
export function renderBlock(tableName, table) {
  const folders = [...table.keys()].toSorted();
  const rows = [];
  const draw = (parent, indent) => {
    const children = folders.filter(
      (folder) => foldersAbove(folder).findLast((above) => table.has(above)) === parent,
    );
    for (const [index, folder] of children.entries()) {
      if (parent === undefined) {
        rows.push([`${folder}/`, table.get(folder)]);
        draw(folder, "");
        continue;
      }
      const isLast = index === children.length - 1;
      const name = folder.slice(parent.length + 1);
      rows.push([`${indent}${isLast ? "└─ " : "├─ "}${name}/`, table.get(folder)]);
      draw(folder, `${indent}${isLast ? "   " : "│  "}`);
    }
  };
  draw(undefined, "");
  const width = Math.max(0, ...rows.map(([label]) => label.length)) + 2;
  const tree = rows.map(([label, holds]) => `${label.padEnd(width)}${holds}\n`).join("");
  return `<!-- folders: ${tableName} -->\n\`\`\`text\n${tree}\`\`\`\n<!-- /folders -->`;
}

/**
 * Every generated block of a doc must be what its table draws now, and the doc must hold the block of `tableName`.
 * `readTable` reads the table a block names.
 */
export function checkDocumentBlocks(path, text, tableName, readTable) {
  const blocks = [...text.matchAll(BLOCK)];
  const found = blocks
    .filter(([block, name]) => block !== renderBlock(name, readTable(name)))
    .map(([, name]) => ({
      rule: "doc",
      path,
      message: `the block of ${name} is stale: replace it with the output of --table ${name} --print`,
    }));
  if (!blocks.some(([, name]) => name === tableName)) {
    found.push({ rule: "doc", path, message: `has no <!-- folders: ${tableName} --> block` });
  }
  return found;
}

function run() {
  const { values } = parseArgs({
    options: {
      root: { type: "string", default: "." },
      table: { type: "string", default: "folders.txt" },
      doc: { type: "string" },
      print: { type: "boolean", default: false },
    },
  });
  const read = (file) => readFileSync(resolve(values.root, file), "utf8");
  const readTable = (file) => parseTable(read(file));
  const table = readTable(values.table);
  if (values.print) {
    console.log(renderBlock(values.table, table));
    return;
  }
  const found = checkStructure(listFiles(values.root), table);
  if (values.doc !== undefined) {
    found.push(...checkDocumentBlocks(values.doc, read(values.doc), values.table, readTable));
  }
  for (const { rule, path, message } of found) console.log(`[${rule}] ${path}: ${message}`);
  console.log(`structure: ${found.length} violations`);
  process.exitCode = found.length === 0 ? 0 : 1;
}

if (import.meta.main) run();
