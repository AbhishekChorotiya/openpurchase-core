# AGENTS.md

Conventions for contributors and AI assistants. This repo is used as a git submodule (`core/`) by the web and React Native SDKs; nothing is published to npm. The design lives in
[`openpurchase-web/docs`](https://github.com/AbhishekChorotiya/openpurchase-web/tree/main/docs); read the doc for the area you touch before changing it.

AI assistants: load the `pragmatic-implementation` skill before any coding work.

## Commands

| Command         | What it does                                              |
| --------------- | --------------------------------------------------------- |
| `pnpm install`  | Install (Node 26, pnpm 12; both pinned in `package.json`) |
| `pnpm check`    | Typecheck, lint, tests and the backend spec check         |
| `pnpm format`   | Prettier                                                  |
| `pnpm contract` | Regenerate `packages/wire/contract-manifest.json`         |

There is no build: core is TypeScript source that each SDK compiles (doc 29 §3.2).

## Rules

- **No exceptions** (ADR-043, doc 30): never add eslint-disable, ts-ignore/expect-error in source, lint policies or per-file overrides, `as unknown as`, tool ignores, or special-case logic to get past a check. When a check blocks you, fix the structure (doc 30 playbook, in the web repo's `docs/`); if you can't, stop and ask.
- **Core is platform-neutral** (doc 17 §3). No DOM, no Node built-ins, no `fetch`, timers, `Date.now()` or `Math.random()`. Use the ports in `src/ports`. Lint and `lib: ["es2022"]` enforce this.
- **Expected failures are values** (`Result`, `OpError`); integration mistakes throw `IntegrationError` (doc 14).
- **Imports:** another top-level folder of `src` through the module that defines the symbol (`../lib/result.js`), never through an `index.ts`; `index.ts` exists only as a package entry (`package.json` `exports`) and code never imports its own package's entry (ADR-042). Lint enforces it (doc 03 §5).
- **Names** follow doc 04: kebab-case files, named exports only, no enums (string-literal unions), `is/has/can…` booleans, `camelCase` in the SDK and `snake_case` only in wire types.
- **Normal flow first.** Browser, connector or backend quirks go in a `with<Workaround>` wrapper in a `workarounds/` folder, with a JSDoc that says when to remove it (doc 04 §10).
- **Backend fields** are hand-written in `api/wire` (only what the SDK uses). A field the pinned spec does not have yet is optional and listed in the type's `…NotInSpec` list; `pnpm check` tells you when to add or remove entries (doc 28 §3.1).
- **Security** (doc 09): no card data, secrets or PII in logs, errors or storage. Mark security reasoning with `// SECURITY:`.
- **Dependencies:** add versions to the catalog in `pnpm-workspace.yaml` and use `catalog:` in `package.json`. New versions must be at least 3 days old.
- Every public export has TSDoc. Comments explain _why_, not _what_.

## Layout

```
packages/core/src/
  public/   merchant-facing types (re-exported by @openpurchase/js)
  errors/   OpError, IntegrationError, codes
  ports/    platform interfaces (http, clock, random, device, telemetry transport)
  domain/   payment summary, payment methods, status classification
  lib/      result, async (sleep, timeout, retry), ids
  forms/    form builder, provider-neutral: FieldSpec and FieldConfigProvider, plan, patch, validate, regex and write-path guards
  field-config/ pluggable field-config providers; superposition/ holds CAC, decode, merge (the only code that knows E2)
  api/      HTTP client, wire types, readers, gateway, contract
  session/  session machine (XState), snapshot store (Zustand), engine
  telemetry/ catalog, redaction, logger
packages/wire/ private: checks api/wire against the pinned backend spec (doc 28 §3.1)
scripts/    contract-manifest.js
tooling/    shared tsconfig, ESLint and Vite presets
```
