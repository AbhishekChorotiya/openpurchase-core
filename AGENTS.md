# AGENTS.md

Conventions for contributors and AI assistants. This repo is used as a git submodule (`core/`) by the web and React Native SDKs; nothing is published to npm. The design lives in
[`openpurchase-web/docs`](https://github.com/AbhishekChorotiya/openpurchase-web/tree/main/docs); read the doc for the area you touch before changing it.

AI assistants: load the `pragmatic-implementation` skill before any coding work.

## Commands

| Command                | What it does                                                      |
| ---------------------- | ----------------------------------------------------------------- |
| `pnpm install`         | Install (Node 26, pnpm 12; both pinned in `package.json`)         |
| `pnpm check`           | What CI runs: format, folders, lint, types, tests, knip, contract |
| `pnpm check:structure` | The folder rules and folder cycles alone (web repo doc 03 §1)     |
| `pnpm format`          | Prettier                                                          |
| `pnpm contract`        | Regenerate `packages/wire/src/generated/contract-manifest.json`   |

There is no build: core is TypeScript source that each SDK compiles (doc 29 §3.2).

## Rules

- **No exceptions** (ADR-043, doc 30): never add eslint-disable, ts-ignore/expect-error in source, lint policies or per-file overrides, `as unknown as`, tool ignores, or special-case logic to get past a check. When a check blocks you, fix the structure (doc 30 playbook, in the web repo's `docs/`); if you can't, stop and ask.
- **Core is platform-neutral** (doc 17 §3). No DOM, no Node built-ins, no `fetch`, timers, `Date.now()` or `Math.random()`. Use the ports in `src/ports`. Lint and `lib: ["es2022"]` enforce this.
- **Expected failures are values** (`Result`, `OpError`); integration mistakes throw `IntegrationError` (doc 14).
- **Imports:** another top-level folder of `src` through the module that defines the symbol (`../lib/result.js`), never through an `index.ts`; `index.ts` exists only as a package entry (`package.json` `exports`) and code never imports its own package's entry (ADR-042). Lint enforces it (doc 03 §5).
- **Names** follow doc 04: kebab-case files, named exports only, no enums (string-literal unions), `is/has/can…` booleans, `camelCase` in the SDK and `snake_case` only in wire types.
- **Folders** (`pnpm check:structure`): every folder under a `src/` has a line in `folders.txt`; no `utils`/`helpers`/`common`/`misc` folders or `types.ts`/`constants.ts`/`utils.ts`/`helpers.ts` files; at most 20 shipped files per folder and 5 levels; sibling folders import each other in no cycle. After a change to `folders.txt`, regenerate the block in the web repo's doc 03.
- **Tests** sit beside their module and take its name, or their folder's. No `skip`, `only`, `todo`, `fixme`, `skipIf`, `runIf` or `fails` (lint).
- **Normal flow first.** Browser, connector or backend quirks go in a `with<Workaround>` wrapper in a `workarounds/` folder, with a JSDoc that says when to remove it (doc 04 §10).
- **Backend fields** are hand-written in `api/wire` (only what the SDK uses). A field the pinned spec does not have yet is optional and listed in the type's `…NotInSpec` list; `pnpm check` tells you when to add or remove entries (doc 28 §3.1).
- **Security** (doc 09): no card data, secrets or PII in logs, errors or storage. Mark security reasoning with `// SECURITY:`.
- **Dependencies:** add versions to the catalog in `pnpm-workspace.yaml` and use `catalog:` in `package.json`. New versions must be at least 3 days old.
- Every public export has TSDoc. Comments explain _why_, not _what_.

## Layout

```
packages/core/src/            a layer imports only the layers listed (lint: packages/core/eslint.config.js)
  errors/   OpError, IntegrationError, codes, English messages; imports nothing
  lib/      pure helpers, imports errors only: result, narrow (guards), brand (Sensitive, SafeString, SecureFieldRef, AppleMerchantSession, `checked`: the one brand module, the one place where types are claimed), url-policy, base64
  ports/    platform interfaces: http, clock, random, device, telemetry transport, next-action host and presenter, secure input
  runtime/  what runs on a port: async (sleep, timeout, retry), ids, machine (transition tables: holder, timers, until)
  domain/   payment summary, status classification, consent rules, card rules (card/: brands, detection, validation, masks, CardBrand)
  public/   merchant-facing types (re-exported by @openpurchase/js); imports errors and domain
  forms/    form builder, provider-neutral: FieldSpec and FieldConfigProvider, plan, patch, validate, regex and write-path guards
  field-config/ pluggable field-config providers; superposition/ holds CAC, decode, merge (the only code that knows E2)
  api/      HTTP client, wire types (wire/), readers, request builder (requests/confirm), method registries (methods/), gateway, contract
  telemetry/ catalog, redaction, logger
  session/  engine/, state/ (session table, snapshot store: both on runtime/machine.ts), gateway/, confirm/, form-bridge/ (forms-engine, form-api), next-action/ (below confirm/, which holds handle-next-action), wallets/ (apple-pay/, google-pay/, paypal/, sheet/, flow/, adapters/)
packages/assets/              design tokens, locales (+ catalog tests), subdivisions, dial codes, banks, icons; scripts/build-tokens.js
packages/wire/                private: checks api/wire against the pinned backend spec (doc 28 §3.1); src/generated/ holds generated files
  scripts/                    generate.js (spec types), contract-manifest.js (`pnpm contract`)
packages/core/scripts/        trim-sdk-config-fixture.js: trims a recorded E2 capture (you pass its path) into a `*.fixtures.json` file
tooling/                      shared tsconfig, ESLint (config and plugin) and Vite presets and the structure check; the web repo uses them too
folders.txt                   every folder under each src/, one line each
```

Entries (`package.json` `exports`, each an `index.ts`): `@openpurchase/core/{public,domain,ports,lib,runtime,api,session,forms,telemetry}`, plus `@openpurchase/core/api/wire/*` for `@openpurchase/hyperswitch-wire`. Each symbol is exported from one entry only (`public` re-exports `domain` types).

Test data lives in files named `*.fixtures.*` (`sdk-config.fixtures.ts`, `session-tokens.fixtures.json`). Only `*.test.*`, `*.stories.*` and other `*.fixtures.*` files may import them; lint enforces it (`openpurchase/no-fixture-import`). A test that covers two modules is `<module>.<feature>.test.ts`.
