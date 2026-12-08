# Factory repository guide

Factory is the public `quantile-co/factory` shared Nix flake.

**Maintain this file as a lightweight navigation index.** Only add or update
pointers to repository entry points. Do not add policies, preferences, decisions,
runbooks, implementation details or session notes here. Link to the owning
repository guides rather than copying their contents.

## Repository map

- [README.md](README.md): usage and development entry points.
- [flake.nix](flake.nix) and [.envrc](.envrc): pinned shell and direnv entry.
- [apps/](apps/): thin Nix, GitHub, Namespace and repository commands.
- [packages/](packages/): TypeScript support for Nix, GitHub, Namespace and OTel plus [Amp skill selections](packages/skills/package.json).
- [nix/amp/](nix/amp/) and [etc/amp/](etc/amp/): shared Amp orb hooks, copied to `.agents/`.
- [nix/](nix/): reusable Nix modules and executables.
- [nix/hindsight/](nix/hindsight/): Hindsight CLI package and bank option.
- [nix/files/](nix/files/): generic manifest and cold-bootstrap command module.
- [packages/otel/](packages/otel/): shared Collector endpoint configuration and OTLP metadata export.
- [apps/github/](apps/github/) and [runner collector](packages/github/src/runner/): GitHub CLI, runner hooks and Collector lifecycle.
- [nix/flake/](nix/flake/): per-system output module and consumer-bootstrap tests.
- [etc/](etc/): reusable native-format configuration assets.
- [etc/flake/](etc/flake/): native downstream flake starter.
- [etc/pnpm/](etc/pnpm/) and [etc/turbo/](etc/turbo/): repository-owned workspace seeds.
- [tf/infrastructure/](tf/infrastructure/): this repository's deployment root.
- [tf/modules/project/](tf/modules/project/): independent GitHub and GCP modules.
- [.github/workflows/](.github/workflows/): checked-in CI and protected deployment workflows.
- [etc/github/workflows/](etc/github/workflows/): native workflow templates.
- [nix/github/workflows/](nix/github/workflows/): workflow template options and guard tests.
- [package.json](package.json): TypeScript checks and colocated Vitest tests.

## Deployment instructions

- Existing installation: [deploy](packages/skills/skills/deploy/SKILL.md).
- Confirmed new installation: [day-zero-deploy](packages/skills/skills/day-zero-deploy/SKILL.md).
