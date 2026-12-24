import { ruleTester } from "../rule-tester.fixtures.js";
import { coreEntries } from "./core-entries.js";

const entries = (...allowed) => [{ entries: allowed }];
const banned = (source, allowed) => [
  { messageId: "entry", data: { source: `@openpurchase/core${source}`, entries: allowed } },
];
const narrow = entries("lib", "public");
const byPath = (code, source) => ({
  code,
  options: narrow,
  errors: [{ messageId: "path", data: { source } }],
});

ruleTester.run("core-entries", coreEntries, {
  valid: [
    { code: 'import { a } from "@openpurchase/core/lib";', options: narrow },
    { code: 'import type { A } from "@openpurchase/core/public";', options: narrow },
    { code: 'export { a } from "@openpurchase/core/public";', options: narrow },
    { code: 'import("@openpurchase/core/lib");', options: narrow },
    { code: 'type A = import("@openpurchase/core/public").A;', options: narrow },
    { code: 'import { a } from "@openpurchase/core-react";', options: narrow },
    { code: 'import { a } from "../core/session.js";', options: narrow },
    { code: "const load = (path) => import(path); export const b = 1;", options: narrow },
    { code: `const load = (name) => import(\`@openpurchase/core/\${name}\`);`, options: narrow },
    {
      code: 'import { A } from "@openpurchase/core/api/wire/payments";',
      options: entries("api/wire/*"),
    },
  ],
  invalid: [
    {
      code: 'import { a } from "@openpurchase/core/session";',
      options: narrow,
      errors: banned("/session", "lib, public"),
    },
    {
      code: 'import type { A } from "@openpurchase/core/domain";',
      options: narrow,
      errors: banned("/domain", "lib, public"),
    },
    {
      code: 'export * from "@openpurchase/core/forms";',
      options: narrow,
      errors: banned("/forms", "lib, public"),
    },
    {
      code: 'export { a } from "@openpurchase/core/ports";',
      options: narrow,
      errors: banned("/ports", "lib, public"),
    },
    {
      code: 'import("@openpurchase/core/runtime");',
      options: narrow,
      errors: banned("/runtime", "lib, public"),
    },
    {
      code: "import(`@openpurchase/core/session`);",
      options: narrow,
      errors: banned("/session", "lib, public"),
    },
    {
      code: 'type A = import("@openpurchase/core/telemetry").A;',
      options: narrow,
      errors: banned("/telemetry", "lib, public"),
    },
    // An entry core adds later, the package without a subpath and a path below an entry are banned until listed.
    {
      code: 'import { a } from "@openpurchase/core/next";',
      options: narrow,
      errors: banned("/next", "lib, public"),
    },
    {
      code: 'import { a } from "@openpurchase/core";',
      options: narrow,
      errors: banned("", "lib, public"),
    },
    {
      code: 'import { A } from "@openpurchase/core/api/wire/payments";',
      options: entries("api"),
      errors: banned("/api/wire/payments", "api"),
    },
    byPath(
      'import { a } from "../../../core/packages/core/src/lib/base64.js";',
      "../../../core/packages/core/src/lib/base64.js",
    ),
    byPath(
      'export * from "../core/tooling/vite-config/index.js";',
      "../core/tooling/vite-config/index.js",
    ),
    byPath(
      'type A = import("./core/packages/core/src/public/index.js").A;',
      "./core/packages/core/src/public/index.js",
    ),
  ],
});
