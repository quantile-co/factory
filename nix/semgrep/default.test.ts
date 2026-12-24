import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("tests selected Semgrep fixtures and scans source without modifying it", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-semgrep-consumer-"));
  try {
    expect(spawnSync("git", ["init", "-q"], { cwd: work }).status).toBe(0);
    cpSync(
      fileURLToPath(new URL("../../etc/semgrep/rules", import.meta.url)),
      join(work, ".semgrep"),
      { recursive: true },
    );
    copyFileSync(
      fileURLToPath(
        new URL("../../etc/semgrep/.semgrepignore", import.meta.url),
      ),
      join(work, ".semgrepignore"),
    );
    // factory reads .semgrep and .semgrep/tests from the repository root.
    cpSync(
      fileURLToPath(new URL("./fixtures", import.meta.url)),
      join(work, ".semgrep/tests"),
      { recursive: true },
    );
    const repo = fileURLToPath(
      new URL("../../apps/cli/src/index.ts", import.meta.url),
    );
    const tsx = import.meta.resolve("tsx");
    const tsconfig = fileURLToPath(
      new URL("../../apps/cli/tsconfig.json", import.meta.url),
    );
    const run = (task: string, args: string[] = []) => {
      const result = spawnSync(
        process.execPath,
        ["--import", tsx, repo, "check", "--only", task, ...args],
        {
          cwd: work,
          encoding: "utf8",
          env: { ...process.env, TSX_TSCONFIG_PATH: tsconfig },
          timeout: 120_000,
        },
      );
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const test = "semgrep-tests";
    const check = "semgrep";
    const tested = run(test);
    expect(tested.status, tested.output).toBe(0);
    expect(tested.output).toContain("Semgrep rule tests passed");
    const ruleFixture = join(work, ".semgrep/tests/go/error-wrap-wording.go");
    const annotated = readFileSync(ruleFixture, "utf8");
    writeFileSync(ruleFixture, annotated.replace("// ruleid:", "// ok:"));
    const failingTests = run(test);
    expect(failingTests.status).not.toBe(0);
    expect(failingTests.output).toContain("Semgrep rule tests failed");
    writeFileSync(ruleFixture, annotated);
    const source = join(work, "bad.go");
    const original =
      'package bad\n\nimport "fmt"\n\nfunc wrap(err error) error {\n\treturn fmt.Errorf("Failed opening file: %w", err)\n}\n';
    writeFileSync(source, original);
    const checked = run(check);
    expect(checked.status).not.toBe(0);
    expect(checked.output).toContain("go-error-wrap-wording");
    expect(checked.output).toContain("bad.go");
    expect(readFileSync(source, "utf8")).toBe(original);
    writeFileSync(
      source,
      original.replace("Failed opening file", "opening file"),
    );
    const clean = run(check);
    expect(clean.status, clean.output).toBe(0);
    // Native policy excludes generated trees without relying on a Gitignore file.
    for (const generated of ["result", "result-cache", "nested/result-build"]) {
      const output = join(work, generated);
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, "ignored.go"), original);
    }
    const ignoredBuildOutputs = run(check);
    expect(ignoredBuildOutputs.status, ignoredBuildOutputs.output).toBe(0);
    for (const skill of [".agents/skills/native"]) {
      const ownedSkill = join(work, skill);
      mkdirSync(ownedSkill, { recursive: true });
      writeFileSync(join(ownedSkill, "source.go"), original);
      expect(run(check).status).not.toBe(0);
      rmSync(ownedSkill, { recursive: true });
    }
    mkdirSync(join(work, "selected"));
    writeFileSync(join(work, "selected/good.go"), readFileSync(source));
    writeFileSync(source, original);
    const scoped = run(check, ["selected"]);
    expect(scoped.status, scoped.output).toBe(0);
    const goRoot = join(work, "selected-go");
    mkdirSync(join(goRoot, "mocks"), { recursive: true });
    const goFixture = readFileSync(
      join(work, ".semgrep/tests/go/error-wrap-wording.go"),
      "utf8",
    );
    const goSource = join(goRoot, "source.go");
    writeFileSync(goSource, goFixture);
    const goFinding = run(check, ["selected-go"]);
    expect(goFinding.status).not.toBe(0);
    expect(goFinding.output).toContain("go-error-wrap-wording");
    expect(goFinding.output).toContain("source.go");
    rmSync(goSource);
    for (const generated of [
      "mocks/mock.go",
      "generated.pb.go",
      "generated.sql.go",
      "view_templ.go",
      "value_gen.go",
    ]) {
      writeFileSync(join(goRoot, generated), goFixture);
    }
    const ignoredGo = run(check, ["selected-go"]);
    expect(ignoredGo.status, ignoredGo.output).toBe(0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 150_000);

// Repositories run semgrep scan --config .semgrep, as factory check does.
const scan = (cwd: string, rules: string, files: string[]) => {
  const result = spawnSync(
    "semgrep",
    [
      "scan",
      "--config",
      rules,
      "--metrics",
      "off",
      "--error",
      "--quiet",
      ...files,
    ],
    {
      cwd,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, SEMGREP_SEND_METRICS: "off" },
    },
  );
  if (result.error) throw result.error;
  return result;
};

it("Factory's checked-in rules cover TypeScript and GitHub Actions", () => {
  const rules = fileURLToPath(new URL("../../.semgrep", import.meta.url));
  const work = mkdtempSync(join(tmpdir(), "factory-development-rules-"));
  try {
    const files = ["sample.ts", "workflow.yaml"];
    writeFileSync(join(work, "sample.ts"), "eval(location.hash);\n");
    writeFileSync(
      join(work, "workflow.yaml"),
      `jobs:\n  sample:\n    steps:\n      - run: echo "\${{ github.event.issue.title }}"\n`,
    );
    const bad = scan(work, rules, files);
    expect(bad.status, bad.stdout + bad.stderr).toBe(1);
    expect(bad.stdout).toContain("detect-eval-with-expression");
    expect(bad.stdout).toContain("run-shell-injection");
    writeFileSync(join(work, "sample.ts"), "console.log(location.hash);\n");
    writeFileSync(
      join(work, "workflow.yaml"),
      `jobs:\n  sample:\n    steps:\n      - env:\n          TITLE: \${{ github.event.issue.title }}\n        run: echo "$TITLE"\n`,
    );
    const good = scan(work, rules, files);
    expect(good.status, good.stdout + good.stderr).toBe(0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 180_000);

it("scans with pinned packs and local rules together", () => {
  const root = new URL("../../", import.meta.url);
  const work = mkdtempSync(join(tmpdir(), "factory-semgrep-packs-"));
  try {
    const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      packs = (pkgs.lib.evalModules {
        specialArgs = { inherit pkgs; rulesSource = f.inputs.semgrep-rules; };
        modules = [ f.nixModules.semgrep ];
      }).config.quantile-co.factory.semgrep.packs;
    in pkgs.linkFarm "semgrep-packs" [
      { name = "python.yaml"; path = packs.python; }
    ]`;
    const built = spawnSync(
      "nix",
      ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (built.error) throw built.error;
    expect(built.status, built.stderr).toBe(0);
    // A repository copies its packs beside its own rules under .semgrep.
    cpSync(
      fileURLToPath(new URL("etc/semgrep/rules", root)),
      join(work, ".semgrep"),
      {
        recursive: true,
      },
    );
    mkdirSync(join(work, ".semgrep/packs"));
    copyFileSync(
      join(built.stdout.trim(), "python.yaml"),
      join(work, ".semgrep/packs/python.yaml"),
    );
    const files = ["sample.py", "sample.go"];
    writeFileSync(
      join(work, "sample.py"),
      "import yaml\nvalue = yaml.unsafe_load(raw)\n",
    );
    writeFileSync(
      join(work, "sample.go"),
      'package sample\n\nimport "fmt"\n\nfunc wrap(err error) error {\n\treturn fmt.Errorf("Failed opening file: %w", err)\n}\n',
    );
    const bad = scan(work, ".semgrep", files);
    expect(bad.status, bad.stdout + bad.stderr).toBe(1);
    expect(bad.stdout).toContain("avoid-pyyaml-load");
    expect(bad.stdout).toContain("go-error-wrap-wording");
    writeFileSync(
      join(work, "sample.py"),
      "import yaml\nvalue = yaml.safe_load(raw)\n",
    );
    writeFileSync(
      join(work, "sample.go"),
      'package sample\n\nimport "fmt"\n\nfunc wrap(err error) error {\n\treturn fmt.Errorf("opening file: %w", err)\n}\n',
    );
    const good = scan(work, ".semgrep", files);
    expect(good.status, good.stdout + good.stderr).toBe(0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 150_000);
