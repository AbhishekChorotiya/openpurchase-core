import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { checkDocumentBlocks, checkStructure, parseTable, renderBlock } from "./check-structure.js";

const TABLE = parseTable(`
# a comment
pkg/src          Entry
pkg/src/forms    Forms
pkg/src/shared   Shared by all
`);
const FILES = [
  "README.md",
  "pkg/src/index.ts",
  "pkg/src/forms/plan.ts",
  "pkg/src/shared/narrow.ts",
];
const broken = (extra, table = TABLE) =>
  checkStructure([...FILES, ...extra], table).map(({ rule, path }) => `${rule} ${path}`);
const declaring = (...folders) =>
  new Map([...TABLE, ...folders.map((folder) => [folder, "Something"])]);

describe("the folder table", () => {
  it("reads one folder and its text from each line", () => {
    assert.deepEqual([...parseTable("a/src/   Two words  \n")], [["a/src", "Two words"]]);
  });

  it("rejects a line without text and a folder listed twice", () => {
    assert.throws(() => parseTable("a/src\n"), /line 1/);
    assert.throws(() => parseTable("a/src  One\na/src/  Two\n"), /line 2/);
  });
});

describe("check-structure", () => {
  it("accepts a tree that matches its table", () => {
    assert.deepEqual(broken([]), []);
  });

  it("finds a folder that is not declared, and a source root that is not", () => {
    assert.deepEqual(broken(["pkg/src/forms/new/a.ts", "other/src/a.ts"]), [
      "undeclared other/src",
      "undeclared pkg/src/forms/new",
    ]);
  });

  it("finds a declared folder that is not there", () => {
    assert.deepEqual(broken([], declaring("pkg/src/gone")), ["missing pkg/src/gone"]);
  });

  it("finds banned folder and file names, in source roots, scripts and tooling", () => {
    const table = declaring("pkg/src/forms/utils", "pkg/src/forms/shared");
    assert.deepEqual(
      broken(
        [
          "pkg/src/forms/utils/a.ts",
          "pkg/src/forms/shared/b.ts",
          "pkg/src/forms/types.ts",
          "scripts/helpers/c.js",
          "tooling/plugin/utils.js",
          "docs/common/types.ts",
        ],
        table,
      ),
      [
        "name pkg/src/forms/shared",
        "name pkg/src/forms/types.ts",
        "name pkg/src/forms/utils",
        "name scripts/helpers",
        "name tooling/plugin/utils.js",
      ],
    );
  });

  it("counts shipped files only", () => {
    const shipped = [...Array.from({ length: 19 }).keys()].map((n) => `pkg/src/forms/m${n}.ts`);
    const unshipped = [
      "pkg/src/forms/plan.test.ts",
      "pkg/src/forms/plan.fixtures.ts",
      "pkg/src/forms/plan.stories.tsx",
    ];
    assert.deepEqual(broken([...shipped, ...unshipped]), []);
    assert.deepEqual(broken([...shipped, "pkg/src/forms/last.ts"]), ["size pkg/src/forms"]);
    const golden = [...Array.from({ length: 21 }).keys()].map(
      (n) => `pkg/src/__golden__/${n}.json`,
    );
    assert.deepEqual(broken(golden, declaring("pkg/src/__golden__")), []);
  });

  it("wants a test named after a module beside it or after its folder", () => {
    const named = [
      "pkg/src/forms/plan.test.ts",
      "pkg/src/forms/plan.order.test.ts",
      "pkg/src/forms/plan-order.test.tsx",
      "pkg/src/forms/forms.test-d.ts",
      "pkg/src/forms/fake.fixtures.ts",
      "pkg/src/forms/fake.test.ts",
    ];
    assert.deepEqual(broken(named), []);
    assert.deepEqual(broken(["pkg/src/forms/planner.test.ts", "pkg/src/forms/narrow.test.ts"]), [
      "test-name pkg/src/forms/narrow.test.ts",
      "test-name pkg/src/forms/planner.test.ts",
    ]);
  });

  it("allows five levels under a root", () => {
    const folders = ["a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e", "a/b/c/d/e/f"].map(
      (folder) => `pkg/src/${folder}`,
    );
    assert.deepEqual(broken(["pkg/src/a/b/c/d/e/f/g.ts"], declaring(...folders)), [
      "depth pkg/src/a/b/c/d/e/f",
    ]);
  });
});

describe("the generated doc block", () => {
  const block = renderBlock("folders.txt", declaring("pkg/src/forms/fields", "server"));

  it("draws every root and folder with its text", () => {
    assert.equal(
      block,
      [
        "<!-- folders: folders.txt -->",
        "```text",
        "pkg/src/       Entry",
        "├─ forms/      Forms",
        "│  └─ fields/  Something",
        "└─ shared/     Shared by all",
        "server/        Something",
        "```",
        "<!-- /folders -->",
      ].join("\n"),
    );
  });

  it("is stale when the table says something else, and required", () => {
    const check = (text) => checkDocumentBlocks("doc.md", text, "folders.txt", () => TABLE);
    assert.deepEqual(check(`# Doc\n\n${renderBlock("folders.txt", TABLE)}\n`), []);
    assert.match(check(block)[0].message, /stale/);
    assert.match(check("# Doc\n")[0].message, /no <!-- folders: folders\.txt --> block/);
  });
});

describe("the command", () => {
  it("prints the block of the table it is given", () => {
    const root = mkdtempSync(join(tmpdir(), "structure-"));
    writeFileSync(join(root, "folders.txt"), "a/src  Entry\n");
    const script = join(import.meta.dirname, "check-structure.js");
    const output = execFileSync(process.execPath, [script, "--root", root, "--print"], {
      encoding: "utf8",
    });
    rmSync(root, { recursive: true });
    assert.equal(output, `${renderBlock("folders.txt", new Map([["a/src", "Entry"]]))}\n`);
  });
});
