// Every check `factory check` knows, in the order it runs the listed ones.
import type { RepositoryCheck } from "../services/run.ts";
import { actionlint } from "./checks/actionlint.ts";
import { attw } from "./checks/attw.ts";
import { buildConfig } from "./checks/build-config.ts";
import { caseConflicts } from "./checks/case-conflicts.ts";
import { clangFormat } from "./checks/clang-format.ts";
import { clangTidy } from "./checks/clang-tidy.ts";
import { commitizen } from "./checks/commitizen.ts";
import { conftest } from "./checks/conftest.ts";
import { deadnix } from "./checks/deadnix.ts";
import { dependencyCruiser } from "./checks/dependency-cruiser.ts";
import { deptry } from "./checks/deptry.ts";
import { editorconfig } from "./checks/editorconfig.ts";
import { files } from "./checks/files.ts";
import { flake } from "./checks/flake.ts";
import { gitleaks } from "./checks/gitleaks.ts";
import { gofumpt } from "./checks/gofumpt.ts";
import { goimports } from "./checks/goimports.ts";
import { golangciLint } from "./checks/golangci-lint.ts";
import { importLinter } from "./checks/import-linter.ts";
import { json } from "./checks/json.ts";
import { keepSorted } from "./checks/keep-sorted.ts";
import { knip } from "./checks/knip.ts";
import { largeFiles } from "./checks/large-files.ts";
import { markdown } from "./checks/markdown.ts";
import { mergeConflicts } from "./checks/merge-conflicts.ts";
import { mypy } from "./checks/mypy.ts";
import { nixfmt } from "./checks/nixfmt.ts";
import { opa } from "./checks/opa.ts";
import { oxfmt } from "./checks/oxfmt.ts";
import { oxlint } from "./checks/oxlint.ts";
import { permalinks } from "./checks/permalinks.ts";
import { prettier } from "./checks/prettier.ts";
import { publint } from "./checks/publint.ts";
import { pylint } from "./checks/pylint.ts";
import { pythonTests } from "./checks/python-tests.ts";
import { qltySmells } from "./checks/qlty-smells.ts";
import { ruffFormat } from "./checks/ruff-format.ts";
import { ruff } from "./checks/ruff.ts";
import { semgrepTests } from "./checks/semgrep-tests.ts";
import { semgrep } from "./checks/semgrep.ts";
import { shebangs } from "./checks/shebangs.ts";
import { shellcheck } from "./checks/shellcheck.ts";
import { shfmt } from "./checks/shfmt.ts";
import { snapshots } from "./checks/snapshots.ts";
import { statix } from "./checks/statix.ts";
import { symlinks } from "./checks/symlinks.ts";
import { taploFormat } from "./checks/taplo-format.ts";
import { taplo } from "./checks/taplo.ts";
import { trivy } from "./checks/trivy.ts";
import { typescript } from "./checks/typescript.ts";
import { typos } from "./checks/typos.ts";
import { vale } from "./checks/vale.ts";
import { vulture } from "./checks/vulture.ts";
import { wabt } from "./checks/wabt.ts";
import { wasmTools } from "./checks/wasm-tools.ts";
import { yamllint } from "./checks/yamllint.ts";
import { zizmor } from "./checks/zizmor.ts";

export const checkCatalog: readonly RepositoryCheck[] = [
  gitleaks,
  permalinks,
  json,
  largeFiles,
  mergeConflicts,
  caseConflicts,
  symlinks,
  shebangs,
  snapshots,
  commitizen,
  files,
  buildConfig,
  flake,
  nixfmt,
  deadnix,
  statix,
  editorconfig,
  shellcheck,
  shfmt,
  markdown,
  actionlint,
  zizmor,
  semgrepTests,
  semgrep,
  trivy,
  typos,
  vale,
  yamllint,
  taplo,
  taploFormat,
  typescript,
  oxlint,
  oxfmt,
  dependencyCruiser,
  knip,
  publint,
  attw,
  prettier,
  keepSorted,
  ruff,
  ruffFormat,
  mypy,
  pylint,
  importLinter,
  vulture,
  deptry,
  pythonTests,
  gofumpt,
  goimports,
  golangciLint,
  clangFormat,
  clangTidy,
  wabt,
  wasmTools,
  opa,
  conftest,
  qltySmells,
];

/** Every check's name, in the order the checks run. */
export const checkNames: readonly string[] = checkCatalog.map(
  ({ name }) => name,
);
