# Factory repository guide

Factory is the public `quantile-co/factory` shared Nix flake.

**Maintain this file as a lightweight navigation index.** Only add or update
pointers to repository entry points. Do not add policies, preferences, decisions,
runbooks, implementation details or session notes here. Link to the owning
repository guides rather than copying their contents.

## Repository map

- [README.md](README.md): usage and development entry points.
- [flake.nix](flake.nix) and [.envrc](.envrc): pinned shell and direnv entry.
- [apps/](apps/): Factory's distributed apps: Amp (the plugin), CLI (`factory`), Web (the factory app) and Worker.
- [packages/](packages/): Shared, the library every app bundles.
- [nix/amp/](nix/amp/) and [etc/amp/](etc/amp/): shared Amp orb hooks, copied to `.agents/`.
- [nix/](nix/): reusable Nix modules and executables.
- [nix/cli/](nix/cli/): the released factory CLI and the managed-file manifest it writes.
- [apps/worker/](apps/worker/): the code behind Check, Test, Build, Renovate and Audit, released as the `factory-worker` binary that workflows run.
- [packages/shared/](packages/shared/): `@quantile-co/factory-shared`: Check, Check squared, the runner, artifact, cache and registry stores, and the brand assets with their skill.
- [nix/flake/](nix/flake/): per-system output module and consumer-bootstrap tests.
- [etc/](etc/): reusable native-format configuration assets.
- [etc/flake/](etc/flake/): native downstream flake starter.
- [etc/pnpm/](etc/pnpm/) and [etc/turbo/](etc/turbo/): repository-owned workspace seeds.
- [.github/workflows/](.github/workflows/): checked-in CI and protected Build workflows.
- [etc/github/workflows/](etc/github/workflows/): native workflow templates.
- [nix/github/workflows/](nix/github/workflows/): workflow template options and guard tests.
- [package.json](package.json): TypeScript checks and colocated Vitest tests.
