# @repo/eslint-plugin

Our ESLint rules (`eslint-plugin-openpurchase` in doc 20 §2). `@repo/eslint-config` registers the plugin as `openpurchase`, turns on `configs.recommended` for every package and adds `core-entries` with the list of core entries.

| Rule                               | In `recommended` | What it reports                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-wildcard-target-origin`        | yes              | `x.postMessage(msg, "*")`, `postMessage(msg, { targetOrigin: "*" })` (also through a `const`)                                                                                                                                                                                                                                                                                                             |
| `no-html-sinks`                    | yes              | `innerHTML` / `outerHTML` / `srcdoc` assignment (also through `Reflect.set` or `Object.assign`), `setAttribute("srcdoc", …)`, `insertAdjacentHTML`, `createContextualFragment`, `parseFromString(…, "text/html")`, `setHTMLUnsafe`, `parseHTMLUnsafe`, `document.write` / `writeln`, `dangerouslySetInnerHTML`, `srcDoc`, `eval`, `Function` / `new Function`, `setTimeout` / `setInterval` with a string |
| `message-listener-requires-helper` | yes              | `addEventListener("message", …)` and `onmessage = …` on `window`, `self`, `globalThis` or the global scope, outside `allowedFiles`. `MessagePort` listeners are fine                                                                                                                                                                                                                                      |
| `workaround-requires-docs`         | yes              | In a `workarounds/` folder: an exported `with<Name>` function without a JSDoc block containing `@remarks` (doc 04 §10)                                                                                                                                                                                                                                                                                    |
| `no-relative-index-import`         | yes              | A relative import, re-export or `import()` of an `index` module (`./index.js`, `../lib/index.js`), and a package's import of its own name (`@openpurchase/core/lib` inside core). `index.ts` files are package entries only                                                                                                                                                                               |
| `no-eslint-directives`             | yes              | Every comment that switches a check off: `prettier-ignore`, `c8`/`v8`/`istanbul ignore`, `gitleaks:allow` and the ESLint directives `eslint-disable`, `-line`, `-next-line`, `eslint-enable`, `/* eslint rule: … */`, `/* global */`, `/* exported */` (ADR-043)                                                                                                                                          |
| `no-fixture-import`                | yes              | An import or re-export of a `*.fixtures.*` module (`./sdk-config.fixtures.js`, `./x.fixtures.json`) from any file that is not a `*.test.*`, `*.stories.*` or `*.fixtures.*` file                                                                                                                                                                                                                          |
| `no-double-assertion`              | yes              | `x as unknown as T`, also through `any`, `never`, `object`, `{}`, `satisfies`, and `<T><unknown>x` (ADR-043)                                                                                                                                                                                                                                                                                              |
| `no-type-assertion`                | yes              | Every `x as T` and `<T>x`, in tests, fixtures and stories too. Only `as const` is allowed (`satisfies` is checked, so it is allowed). Parse the value or narrow it with a type guard (ADR-043, ADR-053)                                                                                                                                                                                                   |
| `no-brand-outside-module`          | yes              | A `unique symbol` type (a brand) declared, or an overloaded function whose implementation signature returns `unknown` (overload minting), outside `lib/brand.ts`, the one brand module (doc 30, ADR-053). The rule knows that path; it is recorded in ADR-053                                                                                                                                             |
| `no-bare-todo`                     | yes              | A comment with `TODO` that names no issue (`TODO(#123): …`), and `FIXME`, `XXX` or `HACK` (doc 04 §11)                                                                                                                                                                                                                                                                                                    |
| `navigation-only-in-loader`        | no               | `location.assign` / `replace`, `location = …`, `location.href = …`, `window.open` outside `allowedFiles`. Turn it on for code that runs in SDK frames                                                                                                                                                                                                                                                     |
| `core-entries`                     | no               | An import, re-export or `import()` of an `@openpurchase/core/…` subpath that is not in `entries`. It lists what is allowed, so a new core entry is banned until listed. `createConfig` turns it on. Also a relative path into `core/packages/` or `core/tooling/`, which goes around the list                                                                                                             |
| `no-wire-type-leak`                | no               | Outside `allowedFiles`: an import of an `api/wire` module (also a relative one, `./wire/x.js` inside `api`), a `*Wire` name imported, and a star import or re-export of the package's own code. Outside `wireFiles`: a `*Wire` name exported, and a re-export of an `api/wire` module (doc 28 §2). Core's own config turns it on                                                                          |
| `function-naming`                  | yes              | A function declaration, or a variable initialised with a function, named `on*` (props, methods, parameters and spies are free); a function, method or signature (a parameter or variable typed as a function too) named `get*` that returns a promise (`async`, or a `Promise` return type), or named `*Async`                                                                                            |
| `type-naming`                      | yes              | An `I`-prefixed interface and a `T`-prefixed type alias. Type parameters are free                                                                                                                                                                                                                                                                                                                         |
| `short-names`                      | yes              | A one-letter name at module scope or in a scope over 10 lines. Imports (zod's `z`), type parameters and property names are free                                                                                                                                                                                                                                                                           |
| `no-negated-names`                 | yes              | A variable, parameter, function, class member or type member named `isNot*` or `hasNo*`                                                                                                                                                                                                                                                                                                                   |
| `no-skipped-tests`                 | yes              | A test that does not run, runs alone or is expected to fail, in Vitest, Playwright and `node:test`: the member (`it.skip`, `test.only`, `test.fixme`, `.todo`, `.skipIf`, `.runIf`, `.fails`, Playwright's `test.fail`), the option (`{ only: true }`) and the test context (`({ skip }) => skip()`)                                                                                                      |

`no-html-sinks` takes `{ allowedSinks: ["htmlProperty"] }`: the listed sink (`innerHTML` / `outerHTML`, not `srcdoc`) may be used in the matching files and every other sink stays banned (tests assign `innerHTML` to hydrate server output).

`no-relative-index-import` takes `{ allowOwnName: true }`, which `createConfig` sets for test files: a test whose subject is a package entry imports the package by name.

`core-entries` takes `{ entries: string[] }`, the subpaths after `@openpurchase/core/`, each a glob (`api/wire/*`). `createConfig` lists every entry but the wire types; `apps/sdk` narrows it to `lib` and `public` for the loader, the express frame and the wallet pages, and the wire package widens it for the spec check.

`no-wire-type-leak` takes `{ allowedFiles: string[], wireFiles: string[] }`, globs as below: the files that may import wire types, and the files that define and so may export them.

`message-listener-requires-helper` and `navigation-only-in-loader` take `{ allowedFiles: string[] }`. Each entry is a glob; a relative glob matches the end of the file path (`src/shared/protocol/**` means `**/src/shared/protocol/**`). Example from `apps/sdk/eslint.config.js` in the web SDK:

```js
{
  files: ["src/**/*.ts"],
  rules: {
    "openpurchase/message-listener-requires-helper": [
      "error",
      { allowedFiles: ["src/shared/protocol/**"] },
    ],
    "openpurchase/navigation-only-in-loader": [
      "error",
      { allowedFiles: ["src/loader/navigation/**", "src/overlay/**/popup*"] },
    ],
  },
}
```

The rules are syntactic: they match names, not types. A `MessagePort` stored in a variable called `window` would be flagged; rename the variable if that ever happens (no directive comments, ADR-043).

## Tests

Each rule has a `RuleTester` test next to it (`node --test`). Each repo has one config test (`eslint.config.test.js` here, `scripts/eslint-config.test.js` in the web repo) that lints a bad snippet for every restriction of the presets and package configs, with `@repo/eslint-config/linter.fixtures`. A new restriction needs its snippet there.

## Covered elsewhere or later

TODO: the other rules listed in doc 20 §2 are not in this plugin:

- `no-platform-globals-in-core`: covered by `platformNeutral` in `@repo/eslint-config` (`no-restricted-globals` and friends) and by `lib: ["es2022"]` in the core tsconfig.
- `no-sensitive-in-telemetry`: covered by types (`Sensitive`, `NoSensitive`, `safe()` in `@openpurchase/core`).
- `no-server-owned-fields`: add it when the request builders exist.
