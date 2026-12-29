# Working in this repository

Factory is the public `quantile-co/factory` repository: a Nix flake, the `factory` command, the GitHub workflows and the configuration seeds that Quantile's repositories share. It follows its own structure: one package per domain, tiers between packages, rings inside them. This is the only `AGENTS.md` that governs code; don't add one in a subfolder.

## Repository map

Keep this list to pointers: one line for each entry point, and no rule that a section below already states.

- [README.md](README.md): how to install, check and test. Design text lives on the [design record](https://github.com/quantile-co/factory/issues/181), not in the README.
- [flake.nix](flake.nix) and [.envrc](.envrc): pinned shell and direnv entry. `files.entries` in the flake lists every managed file.
- [apps/ts/](apps/ts/): Factory's distributed apps: Amp (the plugin), CLI (`factory`), Web (the factory app) and Worker. Each only mounts entry points.
- [packages/ts/](packages/ts/): one package for each domain, published as `@quantile-co/factory-*`.
- [packages/py/](packages/py/): `factory-build` and `factory-check`, and `factory-python`, the one dev dependency that installs them with every Python tool.
- [.dependency-cruiser.ts](.dependency-cruiser.ts): the tier and ring rules, with the `HORIZONTAL`, `KINDS` and `PLACES` lists.
- [pyproject.toml](pyproject.toml): the same rules for Python, and the gates `factory test` holds Python to.
- [factory.json](factory.json): the checks `factory check` runs, in order, and the paths Check squared protects.
- [nix/](nix/): one module for each tool, with its package and the options that name its seed. A `default.test.ts` beside a module tests it.
- [etc/](etc/): the seeds, in each tool's own format. Every hand-written config in the root has one, except `vercel.ts` and `.github/CODEOWNERS`.
- [etc/flake/](etc/flake/): the starter flake a new repository begins from.
- [nix/cli/](nix/cli/): the released factory CLI and the managed-file manifest it writes.
- [nix/amp/](nix/amp/) and [etc/amp/](etc/amp/): the Amp orb hooks, copied to `.agents/`.
- [etc/agents/AGENTS.md](etc/agents/AGENTS.md): the seed of this file for other repositories.
- [apps/ts/worker/](apps/ts/worker/): routes `factory-worker` arguments to the jobs behind Check, Test, Build, Renovate and Audit.
- [packages/ts/check/](packages/ts/check/): the checks, Check squared and the factory app's routes.
- [packages/ts/brand/](packages/ts/brand/): the brand assets with their skill.
- [.github/workflows/](.github/workflows/): the workflows, copied from [etc/github/workflows/](etc/github/workflows/); [nix/github/workflows/](nix/github/workflows/) has their options and guard tests.
- [package.json](package.json): the tasks.
- [.cz.toml](.cz.toml): the one version every package shares, moved by `pnpm run bump`.

## Factory's own commands and rules

- In a task, `factory` is this checkout's build of the CLI, which is why `pnpm run check` builds first. On the shell's `PATH` it is the last release. To run the source: `pnpm run dev:cli <command>`.
- `pnpm run test:nix`: the tests of the Nix modules, part of `pnpm test`. One module: `pnpm exec vitest run --root nix --maxWorkers=2 <name>`. They evaluate the flake from Git, so stage a new file before you run them.
- A root config and its seed in `etc/` change together. Where the root is a copy, change the seed and reopen the development shell. Where both are hand-written, they differ only in what is Factory's own: its package names, its horizontal list, and gates that hold today's measured number.
- Provision here, use downstream. A tool that Quantile's repositories need has its Nix package or module, seed, task and gate in Factory, tested on a throwaway repository, even when Factory's own code has no use for it.
- Worker runs in workflows with no package manager and holds the workflow's OIDC token, so no third-party package may reach it, directly or through a domain it mounts. Zod stays in files Worker never loads.
- From "Commands" on, this file is the seed [etc/agents/AGENTS.md](etc/agents/AGENTS.md) word for word, and the test in [nix/agents/](nix/agents/) fails when they differ. Change both.

## Commands

- Commands run in the Nix development shell that direnv loads. Where no shell hook runs, such as a command an agent starts, put `direnv exec .` in front.
- `pnpm run check`: types for every TypeScript package, then `factory check`, which runs the checks `factory.json` lists, in order, and stops at the first failure. To rerun one after a fix: `factory check --only <check> [paths]`. The pre-push hook runs the whole of it; never bypass the hook.
- `pnpm test`: the check, then unit, integration and system tests, each against its coverage gate. One kind: `pnpm run test:unit`, `test:integration`, `test:system`. One file: `pnpm exec vitest run <path>`, with `--config vitest.integration.config.ts` or `vitest.system.config.ts` for those kinds.
- `pnpm run test:coverage` and `pnpm run test:mutation` judge the tests, in both languages, and each kind has its own variant (`test:integration:coverage`, `test:unit:mutation`). A gate is the guideline's number, or today's number where the code does not reach the guideline yet: raise it toward the guideline when you add tests, never lower one, and never set one above the guideline.
- A mutation run changes the code under test, and integration and system tests run code that deletes and writes files. So `factory test <kind> --mutation` runs every kind but unit in a Bubblewrap sandbox, on Linux only. Never start Stryker on those config files yourself.
- `pnpm run build:config`: after adding, renaming or removing a package. It writes the lists the tools need: the path aliases in `tsconfig.paths.json` and the Python package names in the root `pyproject.toml` and `ruff.toml`. Never edit those lists by hand; the `build-config` check fails when they are out of date.
- `pnpm run build:codecharta`: one CodeCharta map of the repository in `.codecharta/`, with numbers from Dependency Cruiser, Qlty, the type checkers and syntax-tree counts.
- `pnpm run release:check`: builds every package and does a dry-run publish. Run it after changing `exports`, a `package.json`, or what an entry point returns.
- After changing a `package.json`: `pnpm install`. After changing a `pyproject.toml`: `uv lock`.
- `pnpm run clean` removes build output and caches, and keeps `.env` and the installed dependencies.
- Everything generated for the whole repository goes in `out/`, in folders named after the task that writes them (`out/test/unit/coverage/`). Never add a new output folder to the root.
- A file that `flake.nix` lists under `files.entries` as a copy is rewritten from its source each time the development shell opens, and the `files` check fails when it differs. Change the source, never the copy. A seed is written once and is then the repository's own.

## Commits

- Every commit follows Conventional Commits; the `commitizen` check refuses one that doesn't. `fix:` is a patch, `feat:` a minor version, `feat!:` or `fix!:` a breaking change; `chore:`, `docs:`, `refactor:` and `test:` cause no release.
- `pnpm run bump` works out the next version from those messages, writes it to every package and to `CHANGELOG.md`, and makes the release commit. A release is that commit: there are no Git tags. Never edit a version number or `CHANGELOG.md` by hand, and run the bump only when asked.

## The model

**Tiers**, between packages: apps → vertical domains → horizontal domains.

- `apps/ts/*`, `apps/py/*`: start things. No logic. From a vertical domain they import entry points only.
- Vertical domains: one slice of the product each, named after what it is about.
- Horizontal domains: tools, with no business words. The list is `HORIZONTAL` in `.dependency-cruiser.ts` and, for Python, `[tool.factory] horizontal` in the root `pyproject.toml`. Every other package is vertical.

**Rings**, by folder inside `packages/ts/<domain>/src/`. A file imports only from its own ring or a lower one, in its own package or another.

1. `types/`, `utils/`: data shapes, Zod schemas, pure functions.
2. `services/`: what the domain does, and the interfaces it needs.
3. `adapters/` (the outside world; `adapters/fakes/` for tests) and `components/`, `hooks/`, `stores/`, `providers/` (React).
4. `pages/`, `layouts/`, `routes/`, `routers/`, `jobs/`, `scripts/`, `cli/`, `amp/`, `test/`: entry points. They create adapters and pass them to services.
    - A `cli/` file exports a Commander `Command` that the command-line app mounts. It runs on someone else's computer, so nothing it loads may need our servers' settings.
    - An `amp/` file is an Amp plugin entry that the Amp app mounts.
    - A script is run by a person through a task in `package.json`; nothing imports it, and it is not exported or published.
    - A `test/` folder holds what tests share. It is exported and not published, and only tests, their setup files and scripts may import it.

## Rules

- A package's `package.json` decides two things: `dependencies` is who it may use, `exports` is what others may import. Change them on purpose, never to make an error go away. There is one `exports` list; `.pnpmfile.mjs` points it at `dist` when packing.
- A vertical domain exports only `types`, `services` and entry points. Never `adapters` or React folders.
- An exported function must not return a type from a library the caller doesn't have. Return our own type.
- Vertical domains don't depend on each other unless one is built on the other. Before adding such a line, ask whether they are one domain. If they are independent, let an app join them.
- A horizontal domain never depends on a vertical one. Packages never form a circle.
- `types`, `utils` and `services` import no adapter, no Node built-in and no library that does I/O, and read no `process`, `fetch` or other global. Declare an interface in `services` and take it as an argument.
- Only entry points create adapters and pass them to services. To run another domain's service, the caller supplies the adapter: its own or a horizontal one.
- Services throw the errors in the `utils` domain's `errors.ts`, each with a kind such as `invalid` or `not-found`. Entry points turn the kind into an HTTP status or an exit code.
- Every job must be safe to run twice.
- Code that works on the repository's own code goes in one of three domains, each named after the tasks that run it: `build` (a generator for a tool's list, a number for the map), `check` (a check no tool has) and `test` (running the tests and holding them to their gates).
- A function has four limits, the same in both languages: 15 paths through it, 4 levels of nesting, 5 arguments, and 100 lines (TypeScript; test files are exempt from this one) or 50 statements (Python). Split the function; don't raise a limit. The same goes for a Qlty smell: split the function or the file, because a `qlty-ignore` comment does not silence a smell.
- Don't turn off a lint or import rule to make a check pass. Read its comment and move the code.

## Stop and ask

- The top-level folders of a domain are fixed, because each one is a ring. Below them, make any folders you need. If nothing fits, stop and ask. Never add to `KINDS`, `PLACES` or `HORIZONTAL` in `.dependency-cruiser.ts`, or to `layers`, `allowed_imports` or `[tool.factory] horizontal` in `pyproject.toml`, by yourself.
- Inside a vertical domain's `src/` (new, renamed or moved files, new subfolders below a kind of folder, a whole new vertical domain) the tools check it: if `pnpm run check` passes, it is fine.
- Ask before you change any of these, and point them out when you review a diff:
  - A rule file: `.dependency-cruiser.ts`, `.oxlintrc.json`, `knip.json`, `.qlty/qlty.toml`, any `tsconfig`, the rule sections of `pyproject.toml`, `ruff.toml`, `pylint.toml` and `mypy.ini`, and a gate in a Vitest, Stryker or `[tool.factory.test]` setting. Never weaken a rule or add an exception to make a check pass.
  - A comment that turns a lint rule off.
  - `exports` in a `package.json`. No tool checks that a vertical domain leaves `adapters` out of it.
  - `dependencies`, when a vertical domain starts using another vertical domain.
  - An underscore taken off a Python folder (`_adapters`, `_scripts`).
- When you rename or move an app, a horizontal domain, or one of `apps/`, `packages/`, `ts/`, `py/`, `src/`, update the paths in `.dependency-cruiser.ts` in the same change. A rule whose pattern matches no file fails nothing.
- A push that changes a path on the `protectedPaths` list in `factory.json` makes Check squared report `action_required` until the repository's owner allows it. That is expected: say so, and don't reshape the change to avoid it.

## Names

Files are kebab-case and named after what is inside.

- A domain is usually the noun and its services are the verbs: `caches/services/sign.ts` reads as "caches, sign". Name a domain in the form that reads best for its subject (`memory`, `caches`, `check`), and use that name the same way everywhere.
- Services are imperative verbs: `evaluate.ts`, `clean-traces.ts`. Never `project-service.ts`. Simple create, list and change functions share a file like `manage-projects.ts`.
- Interfaces live in `services/`, are roles, and never name a technology. Use `-er` or `-or` when the role is one action (`signer.ts`, `reporter.ts`), and a plain noun for a store or a remote (`cache.ts`, `trace-repository.ts`).
- Adapters are the technology + the interface: `nix-signer.ts`, `github-reporter.ts`. Only a shared client with no interface is named after the technology alone (`github-client.ts`). Fakes are `adapters/fakes/fake-signer.ts`.
- Types are nouns, like interfaces singular by default: `trace.ts`. Use a plural when the thing itself is a group (`settings.ts`) or the file holds many related types (`errors.ts`).
- Entry points say what they are: `check-command.ts`, `sign-job.ts`, `ingest-route.ts`, `check-plugin.ts`, `traces-page.tsx`.
- Say "horizontal domain" and "vertical domain", not "feature" or "shared".

## Style

- A service is a module of plain functions over the domain's types. What a function needs comes first: `sign({ signer, cache }, unsigned)`. No `make…` or `create…` wrappers and no `index.ts` in a domain. Use a class only when state has to last between calls; an adapter may be a class.
- Keep together what changes and reads together. Don't make a file for one small function to fit a pattern.
- Inside a package, import with relative paths and the file ending. Across packages, by name: `@scope/domain/types/trace.ts`. Never walk into another package with `../`. No `#` or `@/` shortcuts, no `await import()`.
- Add an interface only when there are two versions. A fake counts.
- `utils` is a last resort. First try the file of the type the function is about, then the one file that uses it, then `services` if it is a rule or a step of the work. A file in `utils` is named after its topic (`dates.ts`) and says in its first comment why it fits nowhere else.
- `get`, `list`, `find` read. `create`, `save`, `set`, `delete` change.
- No `any`, no barrel files.
- Comments say why, in plain words.

## Tests

- Four kinds, each next to what it tests. Unit (`*.test.ts`): `types`, `utils` and `services`, with nothing running. Integration (`*.integration.test.ts`): next to an adapter, against the real thing it talks to; every test in an `adapters` folder is one. System (`*.system.test.ts`): next to a job, route, router, command or plugin, called from code with everything behind it real. E2E: the built product, driven from outside by `factory test e2e`.
- Test services with fakes, not with module mocks.
- Never add a `tests` folder in TypeScript, except `apps/ts/<app>/tests/<tool>/` for E2E runners, their setup and paths across domains. If a test has nowhere to sit, the code it tests is in the wrong place.
- A kind with nothing to run yet passes. Code that exists and has no test fails its kind's coverage gate and mutation score.
- Snapshots: short ones with `toMatchInlineSnapshot()` (Python: `snapshot()`), long ones as a file with `toMatchFileSnapshot("./__snapshots__/name.ext")` (Python: `external_file("__snapshots__/name.ext")`). Never `toMatchSnapshot()`. A failing snapshot means the output changed: do not rewrite it to make the test pass unless the change is the one you were asked to make, and say so when you do.
- Properties: when a rule should hold for every input (a round trip, an answer that must agree with a simpler way to get it, a sequence of calls), write it with Hegel in the same test file: `hegel.test((tc) => ...)` inside `it` (Python: `@hegel.test`). A failing property found a real input: fix the code or the rule, never narrow the generator to make it pass.
- To leave code out of mutation: a comment in the file with the reason when it is about that code (`// Stryker disable next-line all: reason`, `# pragma: no mutate`); a pattern in the tool's settings when it is about a kind of file, such as generated code.
- E2E files of one domain sit next to the page or route they are about: a scripted path is `<name>.playwright.ts`, a rule for Bombadil's random walk is `<name>.bombadil.ts` and must be imported and exported by name in `apps/ts/<app>/tests/bombadil/specification.ts`, or it is not checked. Find elements by role and name, never by CSS class.

## Python

- The same tiers and rings, enforced by Import Linter, Ruff, Pylint, mypy, Vulture and deptry from the root `pyproject.toml`, `ruff.toml`, `pylint.toml` and `mypy.ini`. One package per domain in `packages/py/<name>/`, with its module in `src/`. The same domain name may exist in both languages.
- Pydantic for data, `Protocol` for interfaces, plain functions for services with what they need first. Imports are absolute and at the top of the file. No `True` or `False` as a plain argument (Ruff `FBT`).
- What starts with an underscore (folder, file, function, attribute) can only be used inside its own package. Scripts are always in `_scripts`, and a vertical domain names ring 3 `_adapters`; horizontal domains use plain `adapters`. The entry points are `jobs`, `cli` and `_scripts`.
- Tests are outside the source, in the package's own `tests/` folder: `tests/<kind>/<ring>/test_<name>.py`, with `unit`, `integration` or `system` as the kind. A test's kind is its folder; it needs no marker.
- `factory-python` is the one Python dev dependency a repository adds. It brings Factory's own Python (`factory-build`, `factory-check`) and every tool the checks and tests run. The `factory` command runs that Python through `uv run`; a repository's code never imports it.

## Sources

The rules above are our reading of these books. When a case is not decided here, reason from the book the rule comes from, and say which one you used. Where two of them pull apart, Clean Architecture wins, because a tool can check its rules. [The design record](https://github.com/quantile-co/factory/issues/181) has the reason for each rule and each difference.

- Clean Architecture, Robert C. Martin ([agent rules](https://github.com/ciembor/agent-rules-books/blob/893a88a6fce3a80c565bf39ac65021b43a8b2990/clean-architecture/clean-architecture.md)): the dependency rule gives the rings; use cases are `services`; ports are the interfaces in `services`, owned by the inside; adapters and entry points translate and never decide. We differ on purpose: use cases sit in a folder named `services`, ring 1 may use Zod, and entities are plain data with the rules in services.
- A Philosophy of Software Design, John Ousterhout ([agent rules](https://github.com/ciembor/agent-rules-books/blob/893a88a6fce3a80c565bf39ac65021b43a8b2990/a-philosophy-of-software-design/a-philosophy-of-software-design.mini.md)): comments give reasons, names carry the design, no mode flags, and a type that makes the awkward case impossible beats a guard in every caller. We differ on purpose: it would call a one-method port or a three-line service shallow, and we keep them, because they are where the next rule goes and what lets a service be tested with a fake.
- Domain-Driven Design Distilled, Vaughn Vernon ([agent rules](https://github.com/ciembor/agent-rules-books/blob/893a88a6fce3a80c565bf39ac65021b43a8b2990/domain-driven-design-distilled/domain-driven-design-distilled.mini.md)): a vertical domain is a bounded context with its own words; one word per idea; a domain that reads another's data translates it through its own narrow interface; a public contract has its own schema, apart from the inner type. We differ on purpose: no entity classes or value objects until identity or a rule needs one, and ids are plain text.
- The Pragmatic Programmer, Andrew Hunt and David Thomas ([agent rules](https://github.com/ciembor/agent-rules-books/blob/893a88a6fce3a80c565bf39ac65021b43a8b2990/the-pragmatic-programmer/the-pragmatic-programmer.mini.md)): one owner for each fact, with everything else generated from it and checked (DRY); independent parts (orthogonality); vendors behind interfaces so a choice can be undone; kinds of failure told apart.
- Effective TypeScript, Dan Vanderkam, second edition: the Oxlint plugin in `.oxlint/plugin.ts` enforces the items no built-in rule covers, and the comment above each rule there names its item.
