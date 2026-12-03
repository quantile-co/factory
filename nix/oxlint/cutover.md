# Factory JavaScript and TypeScript toolchain cutover

Factory and the starter manage `.oxlintrc.json`, `.oxlint/policy.mjs`, and
`.oxfmtrc.json` as copies with drift checks. Package manifests, task scripts,
and the starter's `tsconfig.json` remain repository-owned seeds. Importing the
modules alone doesn't install configs or run checks.

## Update a downstream pin

Old pins still work independently. When moving to the new pin, replace the old
managed entries and files, update your manifest and lockfile, and migrate the
selected tasks and renderers together. Don't add lint to a project that didn't
select it.

Use `nixModules.oxlint` and `nixModules.oxfmt` or `nixModules.default`. The
`oxfmt.formatFile name source` option returns a formatted store file. The
TypeScript, Firebase, and pnpm renderers only need the formatter module. You
can override the config paths or formatter function.

## Coverage and local results

Oxlint uses the correctness category and explicit TypeScript rules. The
presets differ. The Factory plugin rejects enums and object or array literal
assertions but allows const assertions. Tests and specs retain their
exemptions for literal assertions and unsafe returns. `tsc --noEmit` is a
separate check.

Oxlint has no direct equivalent for misleading return annotations. Its
readonly rule focuses on private members, and its redundant type annotation
rule covers different cases. Oxfmt sorts imports and formats JSON and JSON
with comments, but formatting doesn't replace JSON lint for duplicate keys.
See [#108](https://github.com/quantile-co/factory/issues/108) for rule mappings
and [#135](https://github.com/quantile-co/factory/issues/135) for validation.

On a warm local Linux run, type-aware lint reported no findings in about
1.2 seconds and Oxfmt checked 155 files in about 0.1 seconds. These aren't CI
measurements.
