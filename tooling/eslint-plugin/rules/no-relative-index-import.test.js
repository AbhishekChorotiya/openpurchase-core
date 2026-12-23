import { join } from "node:path";

import { ruleTester } from "../rule-tester.fixtures.js";
import { noRelativeIndexImport } from "./no-relative-index-import.js";

const barrel = [{ messageId: "barrel" }];
const ownName = [{ messageId: "ownName" }];
// A file of this package, so its own name is `@repo/eslint-plugin`.
const filename = join(import.meta.dirname, "module.ts");
const options = [{ allowOwnName: true }];

ruleTester.run("no-relative-index-import", noRelativeIndexImport, {
  valid: [
    'import { a } from "./a.js";',
    'import { a } from "@openpurchase/core/lib";',
    'import { a } from "./index-of.js";',
    'import { a } from "../indexer.js";',
    "const load = (path) => import(path);",
    "export const a = 1;",
    { code: 'import { a } from "@repo/eslint-config";', filename },
    { code: 'import { a } from "@repo/eslint-plugin-extra";', filename },
    { code: 'import { a } from "@repo/eslint-plugin";', filename, options },
  ],
  invalid: [
    { code: 'import { a } from ".";', errors: barrel },
    { code: 'import { a } from "..";', errors: barrel },
    { code: 'import { a } from "./index";', errors: barrel },
    { code: 'import { a } from "./index.js";', errors: barrel },
    { code: 'import { a } from "../lib/index.js";', errors: barrel },
    { code: 'export * from "./index.js";', errors: barrel },
    { code: 'export { a } from "..";', errors: barrel },
    { code: 'import("./index.js");', errors: barrel },
    { code: 'type A = import("./index.js").A;', errors: barrel },
    { code: 'import { a } from "@repo/eslint-plugin";', filename, errors: ownName },
    { code: 'import { a } from "@repo/eslint-plugin/rules";', filename, errors: ownName },
    { code: 'export * from "@repo/eslint-plugin";', filename, errors: ownName },
    { code: 'export { a } from "@repo/eslint-plugin";', filename, errors: ownName },
    { code: 'import("@repo/eslint-plugin");', filename, errors: ownName },
    { code: 'type A = import("@repo/eslint-plugin").A;', filename, errors: ownName },
    // The option allows the package's own name only.
    { code: 'import { a } from "./index.js";', filename, options, errors: barrel },
  ],
});
