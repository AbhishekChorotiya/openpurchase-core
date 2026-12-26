# OpenPurchase Core

Platform-neutral TypeScript shared by the [OpenPurchase web SDK](https://github.com/AbhishekChorotiya/openpurchase-web) (for the Hyperswitch backend) and the React Native SDK.

> **Status:** early development, not released. v1 payments, forms, wallets and v2 payment-method session tokenization are built (M0 to M3 and M4a in the roadmap); real wallet and most sandbox checks are open. The design lives in the web SDK repo: [`openpurchase-web/docs`](https://github.com/AbhishekChorotiya/openpurchase-web/tree/main/docs).

## How it is used

This repo is a **git submodule** of each SDK (at `core/`). The SDKs build it from source; nothing is published to npm. After every push to `main`, the `bump-consumers` workflow opens a PR in each SDK repo that moves the submodule to the new commit, and that repo's CI tests it.

## Packages

| Package                          | Contents                                                                                                          | Status                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------- |
| `@openpurchase/core`             | Session engine, domain, backend contract layer, form compiler, next-action resolvers, telemetry. No DOM, no React | Built (M0 to M3, M4a) |
| `@openpurchase/hyperswitch-wire` | Checks core's hand-written wire types against the pinned Hyperswitch OpenAPI spec; contract manifest              | Built                 |
| `@openpurchase/core-react`       | React hooks over core, for React DOM and React Native                                                             | Planned               |
| `@openpurchase/assets`           | Design tokens (W3C DTCG), locales (ICU), ISO 3166-2 subdivisions, icons                                           | Built                 |

## Development

```sh
pnpm install
pnpm check
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md).

Key design docs:

- [Shared core and React Native](https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/17-shared-core-and-react-native.md)
- [Headless architecture](https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/25-headless-architecture.md)
- [Form builder](https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/24-form-builder.md)
- [Contract evolution](https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/28-contract-evolution-and-changeability.md)
- [Repository, build and toolchain](https://github.com/AbhishekChorotiya/openpurchase-web/blob/main/docs/29-repository-build-and-toolchain.md)

## License

[Apache-2.0](./LICENSE)
