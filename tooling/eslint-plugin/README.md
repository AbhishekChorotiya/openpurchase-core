# @repo/eslint-plugin

Our ESLint rules (`eslint-plugin-openpurchase` in doc 20 §2). `@repo/eslint-config` registers the plugin as `openpurchase` and turns on `configs.recommended` for every package.

| Rule                               | In `recommended` | What it reports                                                                                                                                                                                                                                               |
| ---------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-wildcard-target-origin`        | yes              | `x.postMessage(msg, "*")`, `postMessage(msg, { targetOrigin: "*" })` (also through a `const`)                                                                                                                                                                 |
| `no-html-sinks`                    | yes              | `innerHTML` / `outerHTML` assignment, `insertAdjacentHTML`, `document.write` / `writeln`, `dangerouslySetInnerHTML`, `eval`, `Function` / `new Function`, `setTimeout` / `setInterval` with a string                                                          |
| `message-listener-requires-helper` | yes              | `addEventListener("message", …)` and `onmessage = …` on `window`, `self`, `globalThis` or the global scope, outside `allowedFiles`. `MessagePort` listeners are fine                                                                                          |
| `workaround-requires-docs`         | yes              | In a `workarounds/` folder: an exported `with<Name>` function without a JSDoc block containing `@remarks` (doc 04 §10)                                                                                                                                        |
| `no-relative-index-import`         | yes              | A relative import or re-export of an `index` module (`./index.js`, `../lib/index.js`). `index.ts` files are package entries only; import the package by name in a test whose subject is the entry itself                                                      |
| `no-eslint-directives`             | yes              | Every ESLint directive comment: `eslint-disable`, `-line`, `-next-line`, `eslint-enable`, `/* eslint rule: … */`, `/* global */`, `/* exported */` (ADR-043)                                                                                                  |
| `no-fixture-import`                | yes              | An import or re-export of a `*.fixtures.*` module (`./sdk-config.fixtures.js`, `./x.fixtures.json`) from any file that is not a `*.test.*`, `*.stories.*` or `*.fixtures.*` file                                                                              |
| `no-double-assertion`              | yes              | `x as unknown as T`, also through `any`, `never`, `object`, `{}`, `satisfies`, and `<T><unknown>x` (ADR-043)                                                                                                                                                  |
| `no-type-assertion`                | yes              | Every `x as T` and `<T>x`, in tests, fixtures and stories too. Only `as const` is allowed (`satisfies` is checked, so it is allowed). Parse the value or narrow it with a type guard (ADR-043, ADR-053)                                                       |
| `no-brand-outside-module`          | yes              | A `unique symbol` type (a brand) declared, or an overloaded function whose implementation signature returns `unknown` (overload minting), outside `lib/brand.ts`, the one brand module (doc 30, ADR-053). The rule knows that path; it is recorded in ADR-053 |
| `navigation-only-in-loader`        | no               | `location.assign` / `replace`, `location = …`, `location.href = …`, `window.open` outside `allowedFiles`. Turn it on for code that runs in SDK frames                                                                                                         |

`no-html-sinks` takes `{ allowedSinks: ["htmlProperty"] }`: the listed sink may be used in the matching files and every other sink stays banned (tests assign `innerHTML` to hydrate server output).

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

## Covered elsewhere or later

TODO: the other rules listed in doc 20 §2 are not in this plugin:

- `no-platform-globals-in-core`: covered by `platformNeutral` in `@repo/eslint-config` (`no-restricted-globals` and friends) and by `lib: ["es2022"]` in the core tsconfig.
- `no-sensitive-in-telemetry`: covered by types (`Sensitive`, `NoSensitive`, `safe()` in `@openpurchase/core`).
- `no-server-owned-fields`: add it when the request builders exist.
