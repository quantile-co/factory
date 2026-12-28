import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pythonCommand, pythonRules } from "./python-command.ts";

const home = process.cwd();
let root: string;

// `factory python <args>`.
function python(...args: readonly string[]): void {
  pythonCommand
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .parse(args, { from: "user" });
}

function file(path: string, text = ""): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const read = (path: string): string => readFileSync(join(root, path), "utf8");

const contract = (name: string, keys: string): string =>
  `[[tool.importlinter.contracts]]\nname = "${name}"\n${keys}\n`;

// A workspace with one app, one vertical domain and one horizontal one,
// and the rules written by hand with every list empty.
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "factory-python-command-")));
  execFileSync("git", ["init", "-q", root]);
  file(
    "pyproject.toml",
    [
      '[tool.factory]\nhorizontal = ["acme_config"]\n',
      "[tool.importlinter]\nroot_packages = []\n",
      contract("Tiers", 'type = "layers"\nlayers = []'),
      contract(
        "Rings inside a domain",
        'type = "layers"\ncontainers = []\nlayers = ["(services)", "(types)"]',
      ),
      contract(
        "Apps mount entry points",
        'type = "forbidden"\nsource_modules = []\nforbidden_modules = []',
      ),
      contract("No circles", 'type = "acyclic_siblings"\nancestors = []'),
    ].join("\n"),
  );
  file("ruff.toml", "line-length = 120\n");
  file("apps/py/worker/pyproject.toml", '[project]\nname = "acme-worker"\n');
  file("apps/py/worker/src/acme_worker/main.py");
  file(
    "packages/py/anomalies/pyproject.toml",
    '[project]\nname = "acme-anomalies"\n',
  );
  file("packages/py/anomalies/src/acme_anomalies/types/latency.py");
  file("packages/py/anomalies/src/acme_anomalies/services/detect.py");
  file("packages/py/anomalies/src/acme_anomalies/jobs/detect_job.py");
  file("packages/py/anomalies/src/acme_anomalies/_adapters/fakes/fake.py");
  file(
    "packages/py/config/pyproject.toml",
    '[project]\nname = "acme-config"\n',
  );
  file("packages/py/config/src/acme_config/adapters/env.py");
  mkdirSync(join(root, "packages/py/anomalies/src/acme_anomalies/sub"));
  process.chdir(join(root, "packages/py/anomalies"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  process.chdir(home);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it("writes every list at the repository's root, from any directory in it", () => {
  python("rules");
  expect(read("pyproject.toml")).toBe(`[tool.factory]
horizontal = ["acme_config"]

[tool.importlinter]
root_packages = ["acme_anomalies", "acme_config", "acme_worker"]

[[tool.importlinter.contracts]]
name = "Tiers"
type = "layers"
layers = ["acme_worker", "acme_anomalies", "acme_config"]

[[tool.importlinter.contracts]]
name = "Rings inside a domain"
type = "layers"
containers = ["acme_anomalies", "acme_config"]
layers = ["(services)", "(types)"]

[[tool.importlinter.contracts]]
name = "Apps mount entry points"
type = "forbidden"
source_modules = ["acme_worker"]
forbidden_modules = ["acme_anomalies.types", "acme_anomalies.services"]

[[tool.importlinter.contracts]]
name = "No circles"
type = "acyclic_siblings"
ancestors = ["acme_anomalies", "acme_config", "acme_worker"]
`);
  expect(read("ruff.toml")).toBe(`line-length = 120

[lint]

[lint.flake8-tidy-imports]

[lint.flake8-tidy-imports.banned-api]
"acme_anomalies._adapters.fakes" = { msg = "Fakes are only for tests." }
`);
  expect(console.log).toHaveBeenCalledWith(
    "Wrote pyproject.toml tool.importlinter.root_packages",
  );
});

it("--check writes nothing and fails until the rules are written", () => {
  const before = read("pyproject.toml");
  expect(() => {
    python("rules", "--check");
  }).toThrow(
    "The Python rules are out of date:\n  pyproject.toml tool.importlinter.root_packages",
  );
  expect(read("pyproject.toml")).toBe(before);
  expect(read("ruff.toml")).toBe("line-length = 120\n");

  python("rules");
  python("rules", "--check");
  expect(() => {
    pythonRules(root);
  }).not.toThrow();
});

it("fails the check when a package is added", () => {
  python("rules");
  file(
    "packages/py/queues/pyproject.toml",
    '[project]\nname = "acme-queues"\n',
  );
  expect(() => {
    pythonRules(root);
  }).toThrow("Run: factory python rules");
});

it("does nothing in a repository with no Python", () => {
  rmSync(join(root, "pyproject.toml"));
  rmSync(join(root, "ruff.toml"));
  python("rules");
  python("rules", "--check");
  expect(console.log).not.toHaveBeenCalled();
});

it("refuses a horizontal domain that does not exist", () => {
  file("pyproject.toml", '[tool.factory]\nhorizontal = ["acme_missing"]\n');
  expect(() => {
    python("rules");
  }).toThrow(
    "pyproject.toml lists horizontal domains that don't exist: acme_missing",
  );
});
