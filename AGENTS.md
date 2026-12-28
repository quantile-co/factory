# Factory repository guide

Factory is the public `quantile-co/factory` shared Nix flake.

**Maintain this file as a lightweight navigation index.** Only add or update
pointers to repository entry points. Do not add policies, preferences, decisions,
runbooks, implementation details or session notes here. Link to the owning
repository guides rather than copying their contents.

## Repository map

- [README.md](README.md): usage and development entry points.
- [flake.nix](flake.nix) and [.envrc](.envrc): pinned shell and direnv entry.
- [apps/ts/](apps/ts/): Factory's distributed apps: Amp (the plugin), CLI (`factory`), Web (the factory app) and Worker. Each only mounts entry points.
- [packages/ts/](packages/ts/): one package for each domain, published as `@quantile-co/factory-*`.
- [.dependency-cruiser.ts](.dependency-cruiser.ts): the tier and ring rules, with the `HORIZONTAL`, `KINDS` and `PLACES` lists.
- [nix/amp/](nix/amp/) and [etc/amp/](etc/amp/): shared Amp orb hooks, copied to `.agents/`.
- [nix/](nix/): reusable Nix modules and executables.
- [nix/cli/](nix/cli/): the released factory CLI and the managed-file manifest it writes.
- [apps/ts/worker/](apps/ts/worker/): routes `factory-worker` arguments to the jobs behind Check, Test, Build, Renovate and Audit.
- [packages/ts/check/](packages/ts/check/): the checks, Check squared and the factory app's routes.
- [packages/ts/brand/](packages/ts/brand/): the brand assets with their skill.
- [nix/flake/](nix/flake/): per-system output module and consumer-bootstrap tests.
- [etc/](etc/): reusable native-format configuration assets.
- [etc/flake/](etc/flake/): native downstream flake starter.
- [etc/pnpm/](etc/pnpm/) and [etc/turbo/](etc/turbo/): repository-owned workspace seeds.
- [.github/workflows/](.github/workflows/): checked-in CI and protected Build workflows.
- [etc/github/workflows/](etc/github/workflows/): native workflow templates.
- [nix/github/workflows/](nix/github/workflows/): workflow template options and guard tests.
- [package.json](package.json): the `check`, `test` and `build` tasks.
- [.cz.toml](.cz.toml): the one version every package shares, moved by `cz bump`.
