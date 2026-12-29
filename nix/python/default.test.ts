import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const factory = fileURLToPath(new URL("../../", import.meta.url));

const checks = [
  "build-config",
  "ruff-format",
  "ruff",
  "mypy",
  "pylint",
  "import-linter",
  "vulture",
  "deptry",
  "python-tests",
];

// A small workspace: one app, one vertical domain with every ring, and one
// horizontal domain.
const anomalies = "packages/py/anomalies/src/acme_anomalies";
// A package's tests are in tests/<kind>/, in folders that mirror its code.
const unitTests = "packages/py/anomalies/tests/unit";
const unitTest = `${unitTests}/services/test_detect_anomalies.py`;
const sources: Readonly<Record<string, string>> = {
  "packages/py/config/src/acme_config/adapters/env.py": `import os


def threshold() -> float:
    """How slow a trace may be, in milliseconds."""
    return float(os.environ.get("ACME_THRESHOLD", "3.5"))
`,
  [`${anomalies}/types/latency.py`]: `from dataclasses import dataclass


@dataclass(frozen=True)
class Anomaly:
    trace_id: str
    latency_ms: float
`,
  [`${anomalies}/services/anomaly_reporter.py`]: `from typing import Protocol

from acme_anomalies.types.latency import Anomaly


class AnomalyReporter(Protocol):
    def report(self, anomaly: Anomaly) -> None: ...
`,
  [`${anomalies}/services/detect_anomalies.py`]: `from acme_anomalies.services.anomaly_reporter import AnomalyReporter
from acme_anomalies.types.latency import Anomaly


def detect_anomalies(reporter: AnomalyReporter, latencies: dict[str, float], threshold: float) -> list[Anomaly]:
    """Reports each trace slower than the threshold."""
    anomalies = [Anomaly(trace_id=trace, latency_ms=latency) for trace, latency in latencies.items()]
    slow = [anomaly for anomaly in anomalies if anomaly.latency_ms > threshold]
    for anomaly in slow:
        reporter.report(anomaly)
    return slow
`,
  [unitTest]: `from acme_anomalies._adapters.fakes.fake_anomaly_reporter import FakeAnomalyReporter
from acme_anomalies.services.detect_anomalies import detect_anomalies


def test_reports_the_slow_trace() -> None:
    reporter = FakeAnomalyReporter()
    detect_anomalies(reporter, {"a": 1.0, "b": 9.0}, 3.5)
    assert [anomaly.trace_id for anomaly in reporter.reported] == ["b"]
`,
  [`${anomalies}/_adapters/log_anomaly_reporter.py`]: `import logging

from acme_anomalies.services.anomaly_reporter import AnomalyReporter
from acme_anomalies.types.latency import Anomaly

logger = logging.getLogger(__name__)


class LogAnomalyReporter(AnomalyReporter):
    def report(self, anomaly: Anomaly) -> None:
        logger.warning("Trace %s took %s ms", anomaly.trace_id, anomaly.latency_ms)
`,
  [`${anomalies}/_adapters/fakes/fake_anomaly_reporter.py`]: `from acme_anomalies.services.anomaly_reporter import AnomalyReporter
from acme_anomalies.types.latency import Anomaly


class FakeAnomalyReporter(AnomalyReporter):
    def __init__(self) -> None:
        self.reported: list[Anomaly] = []

    def report(self, anomaly: Anomaly) -> None:
        self.reported.append(anomaly)
`,
  [`${anomalies}/jobs/detect_anomalies_job.py`]: `from acme_anomalies._adapters.log_anomaly_reporter import LogAnomalyReporter
from acme_anomalies.services.detect_anomalies import detect_anomalies
from acme_anomalies.types.latency import Anomaly


def detect_anomalies_job(latencies: dict[str, float], threshold: float) -> list[Anomaly]:
    """A job is an entry point: it creates the adapter and gives it to the service."""
    return detect_anomalies(LogAnomalyReporter(), latencies, threshold)
`,
  "apps/py/worker/src/acme_worker/main.py": `from acme_anomalies.jobs.detect_anomalies_job import detect_anomalies_job
from acme_config.adapters.env import threshold

if __name__ == "__main__":
    detect_anomalies_job({"a": 1.0, "b": 9.0}, threshold())
`,
};

const packages: Readonly<Record<string, readonly string[]>> = {
  "packages/py/config": [],
  "packages/py/anomalies": [],
  "apps/py/worker": ["acme-anomalies", "acme-config"],
};

function manifest(folder: string, uses: readonly string[]): string {
  const name = `acme-${folder.split("/").at(-1)}`;
  return `[project]
name = "${name}"
version = "0.0.0"
requires-python = ">=3.12"
dependencies = [${uses.map((use) => `"${use}"`).join(", ")}]

[build-system]
requires = ["uv_build>=0.11,<1"]
build-backend = "uv_build"

[tool.deptry]
known_first_party = ["${name.replace("-", "_")}"]
${uses.length > 0 ? `\n[tool.uv.sources]\n${uses.map((use) => `${use} = { workspace = true }`).join("\n")}\n` : ""}`;
}

it("fills in the seeded Python rules and the Python checks enforce them", () => {
  const work = mkdtempSync(join(tmpdir(), "factory-python-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  const tsx = import.meta.resolve("tsx");
  const run = (args: readonly string[]) => {
    // The checks read the files Git knows.
    spawnSync("git", ["add", "--all"], { cwd: work });
    const result = spawnSync(
      process.execPath,
      ["--import", tsx, join(factory, "apps/ts/cli/src/index.ts"), ...args],
      {
        cwd: work,
        encoding: "utf8",
        env: {
          ...process.env,
          TSX_TSCONFIG_PATH: join(factory, "apps/ts/cli/tsconfig.json"),
        },
        timeout: 240_000,
      },
    );
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  };
  try {
    expect(spawnSync("git", ["init", "-q"], { cwd: work }).status).toBe(0);
    for (const [seed, name] of [
      ["python/pyproject.toml", "pyproject.toml"],
      ["python/conftest.py", "conftest.py"],
      ["ruff/ruff.toml", "ruff.toml"],
      ["mypy/mypy.ini", "mypy.ini"],
      ["pylint/pylint.toml", "pylint.toml"],
    ] as const)
      copyFileSync(join(factory, "etc", seed), join(work, name));
    // The seed's one dev dependency, at the version the seed pins, from this
    // checkout instead of PyPI.
    write(
      "pyproject.toml",
      `${readFileSync(join(work, "pyproject.toml"), "utf8").replace(
        "horizontal = []",
        'horizontal = ["acme_config"]',
      )}
[tool.uv.sources]
factory-python = { path = ${JSON.stringify(join(factory, "packages/py/python"))} }
`,
    );
    write("factory.json", JSON.stringify({ check: checks }));
    for (const [folder, uses] of Object.entries(packages))
      write(`${folder}/pyproject.toml`, manifest(folder, uses));
    for (const [path, text] of Object.entries(sources)) {
      write(path, text);
      // Every folder from the package down is a Python package. The tests
      // are not one.
      for (
        let folder = dirname(path);
        path.includes("/src/") && !folder.endsWith("/src");
        folder = dirname(folder)
      )
        write(`${folder}/__init__.py`, "");
    }

    // The seed's lists are empty, so the check fails until they are written.
    const stale = run(["check", "--only", "build-config"]);
    expect(stale.status, stale.output).not.toBe(0);
    expect(stale.output).toContain("Run: factory build config");
    const written = run(["build", "config"]);
    expect(written.status, written.output).toBe(0);
    const rules = readFileSync(join(work, "pyproject.toml"), "utf8");
    expect(rules).toMatch(
      /layers += \["acme_worker", "acme_anomalies", "acme_config"\]/u,
    );
    expect(readFileSync(join(work, "ruff.toml"), "utf8")).toMatch(
      /banned-api\."acme_anomalies\._adapters\.fakes"\]\nmsg = "Fakes are only for tests\."/u,
    );
    const clean = run(["check"]);
    expect(clean.status, clean.output).toBe(0);

    // The seeded pytest settings and conftest.py run the unit tests, and
    // only those.
    write(
      "packages/py/anomalies/tests/integration/test_log_anomaly_reporter.py",
      "def test_is_not_a_unit_test() -> None:\n    raise AssertionError\n",
    );
    const tests = spawnSync("uv", ["run", "--all-packages", "pytest"], {
      cwd: work,
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(tests.status, tests.stdout + tests.stderr).toBe(0);
    expect(tests.stdout).toContain("1 passed, 1 deselected");

    // Each broken rule fails the check that owns it.
    const broken = `${anomalies}/services/broken.py`;
    const breaks = (text: string, check: string, message: string) => {
      write(broken, text);
      const result = run(["check", "--only", check]);
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toContain(message);
    };
    breaks(
      `from acme_anomalies._adapters.log_anomaly_reporter import LogAnomalyReporter


def reporter() -> LogAnomalyReporter:
    """A service may not create an adapter."""
    return LogAnomalyReporter()
`,
      "import-linter",
      "Write a Protocol for what you need",
    );
    breaks(
      `from acme_anomalies._adapters.fakes.fake_anomaly_reporter import FakeAnomalyReporter


def reporter() -> FakeAnomalyReporter:
    """Only a test may use a fake."""
    return FakeAnomalyReporter()
`,
      "ruff",
      "Fakes are only for tests.",
    );
    breaks(
      `def double(value):
    """A function says its types."""
    return value * 2
`,
      "mypy",
      "Function is missing a type annotation",
    );
    rmSync(join(work, broken));
    // A unit test may not be about an adapter.
    const misplaced = `${unitTests}/_adapters/test_log_anomaly_reporter.py`;
    write(misplaced, "def test_logs() -> None:\n    pass\n");
    const kind = run(["check", "--only", "python-tests"]);
    expect(kind.status, kind.output).not.toBe(0);
    expect(kind.output).toContain(
      `${misplaced} tests an adapter, so it belongs in tests/integration`,
    );
    rmSync(join(work, misplaced));
    renameSync(
      join(work, anomalies, "services/detect_anomalies.py"),
      join(work, anomalies, "services/anomaly_service.py"),
    );
    const named = run(["check", "--only", "pylint"]);
    expect(named.status, named.output).not.toBe(0);
    expect(named.output).toContain('Module name "anomaly_service"');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 300_000);
