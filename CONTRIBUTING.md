# Contributing

1. Install Node 26 and pnpm 12 (or let pnpm download them: both are pinned in `package.json`).
2. `pnpm install`, then `pnpm check`.
3. Follow [AGENTS.md](./AGENTS.md) and the design docs.
4. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (checked by a git hook).

## Merging into main

`main` accepts pull requests only (a repository ruleset). Merge with a merge commit, never squash or rebase: the SDKs that include core pin a commit, which has to stay in history. A change to core and web is merged here first, then in web.

## How core is used

Core is not published. The web and React Native SDKs include this repo as a git submodule at `core/` and build it from source. After every push to `main`, `bump-consumers` opens a PR in each of those repos that moves the submodule to the new commit; their CI tests it.

To change core and web together, work inside the web repo's `core/` folder (a normal checkout of this repo): commit and push core first, then commit the new submodule pointer in web.
