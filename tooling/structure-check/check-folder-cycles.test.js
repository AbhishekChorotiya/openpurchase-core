import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findFolderCycles } from "./check-folder-cycles.js";
import { listFiles } from "./repo-files.js";

const cycles = (sources) =>
  findFolderCycles(Object.keys(sources), (file) => sources[file]).map(
    ({ parent, folders }) => `${parent}: ${folders.join(" ")}`,
  );

describe("check-folder-cycles", () => {
  it("finds a cycle between sibling folders, type imports and tests included", () => {
    assert.deepEqual(
      cycles({
        "src/a/x.ts": 'import type { Y } from "../b/y.js";',
        "src/a/z.ts": "",
        "src/b/y.ts": "",
        "src/b/y.test.tsx": 'const z = await import("../a/z.js");',
      }),
      ["src: a b"],
    );
  });

  it("finds a cycle through re-exports and import types, at the level where the paths part", () => {
    assert.deepEqual(
      cycles({
        "one/deep/x.js": 'export * as y from "../../two/y.js";',
        "two/y.js": "",
        "two/z.ts": 'export type X = import("../three/w.js").W;',
        "three/w.ts": 'export { x } from "../one/deep/x.js";',
      }),
      [": one three two"],
    );
  });

  it("accepts one-way imports, imports up and down the tree, and package names", () => {
    assert.deepEqual(
      cycles({
        "src/a/x.ts": 'import "../b/y.js"; import "../root.js"; import "pkg";',
        "src/b/y.ts": 'import "./inner/z.js";',
        "src/b/inner/z.ts": 'import "../y.js";',
        "src/root.ts": 'import "./b/y.js";',
      }),
      [],
    );
  });

  it("names the imports that close a cycle", () => {
    const sources = {
      "a/x.ts": 'import "../b/y.js";',
      "b/y.ts": 'import data from "../a/data.json";',
      "a/data.json": "",
    };
    const [{ imports }] = findFolderCycles(Object.keys(sources), (file) => sources[file]);
    assert.deepEqual(imports, [
      ["a/x.ts", "b/y.ts"],
      ["b/y.ts", "a/data.json"],
    ]);
  });
});

describe("the repo's files", () => {
  it("are listed relative to the folder asked for", () => {
    assert.ok(listFiles(import.meta.dirname).includes("check-folder-cycles.test.js"));
  });
});
