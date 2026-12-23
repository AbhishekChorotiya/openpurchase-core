import { ruleTester } from "../rule-tester.fixtures.js";
import { noFixtureImport } from "./no-fixture-import.js";

const fixture = 'import { config } from "./config.fixtures.js";';
const runtime = [{ messageId: "runtime" }];

ruleTester.run("no-fixture-import", noFixtureImport, {
  valid: [
    { code: fixture, filename: "src/config.test.ts" },
    { code: fixture, filename: "src/config.stories.tsx" },
    { code: fixture, filename: "src/other.fixtures.ts" },
    { code: 'import { config } from "./fixtures.js";', filename: "src/config.ts" },
    { code: "const load = (path) => import(path);", filename: "src/config.ts" },
    { code: "export const config = 1;", filename: "src/config.ts" },
  ],
  invalid: [
    { code: fixture, filename: "src/config.ts", errors: runtime },
    { code: 'export * from "./config.fixtures.js";', filename: "src/config.ts", errors: runtime },
    {
      code: 'export { config } from "../config.fixtures.js";',
      filename: "src/config.ts",
      errors: runtime,
    },
    { code: 'import("./config.fixtures.js");', filename: "src/config.ts", errors: runtime },
    {
      code: 'import data from "./tokens.fixtures.json";',
      filename: "src/config.test-d.ts",
      errors: runtime,
    },
  ],
});
