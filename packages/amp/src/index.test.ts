import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  collectorScript,
  connect,
  identity,
  orbPeers,
  pinHostKeys,
  resume,
  resumeCollector,
  resumeScript,
  setupScript,
} from "./index.ts";

const thread = "T-12345678-1234-1234-1234-123456789abc";
it("keys machines by thread, starts labels with org/repo and rejects unsafe input", () => {
  const orb = {
    thread,
    repository: "quantile-co/factory",
    issue: 123,
    title: "Fix cache",
  };
  expect(identity(orb)).toEqual({
    thread,
    hostname: "amp-12345678-1234-1234-1234-123456789abc",
    label: "quantile-co/factory · #123 Fix cache · T-56789abc",
  });
  expect(
    identity({ ...orb, thread: `https://ampcode.com/threads/${thread}` }),
  ).toEqual(identity(orb));
  expect(identity({ thread, project: "Scratch" }).label).toMatch(
    /^Scratch · T-/,
  );
  expect(
    identity({ ...orb, thread: thread.replace("12345678-", "abcdefab-") })
      .hostname,
  ).not.toBe(identity(orb).hostname);
  for (const invalid of [
    { ...orb, thread: "T-$(touch nope)" },
    { ...orb, repository: "just-a-repo" },
    { ...orb, issue: -1 },
    { ...orb, title: "line\nbreak" },
    { ...orb, title: "x".repeat(129) },
    { thread, issue: 123 },
  ])
    expect(() => identity(invalid)).toThrow();
  expect(
    orbPeers({
      Peer: {
        one: { HostName: "orb", Tags: ["tag:amp-orb"], Online: false },
        two: { HostName: "laptop", Online: true },
      },
    }),
  ).toEqual([{ HostName: "orb", Tags: ["tag:amp-orb"], Online: false }]);
});

it("lifecycle scripts parse but refuse execution outside an orb before service commands", async () => {
  for (const script of [
    setupScript,
    resumeScript,
    ...["setup", "resume"].map((hook) =>
      readFileSync(
        new URL(`../../../.agents/${hook}`, import.meta.url),
        "utf8",
      ),
    ),
  ]) {
    expect(spawnSync("bash", ["-n"], { input: script }).status).toBe(0);
    const lint = spawnSync(
      "shellcheck",
      ["--external-sources", "--shell=bash", "-"],
      {
        cwd: new URL("../../../", import.meta.url),
        input: script,
        encoding: "utf8",
      },
    );
    expect(lint.status, lint.stdout + lint.stderr).toBe(0);
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      env: { AMP_ORB: "0" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("only for an Amp orb");
  }
  vi.stubEnv("AMP_ORB", "0");
  try {
    await expect(resume({ thread }, "/")).rejects.toThrow(
      "only for an Amp orb",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

function hookFixture(home: string, name: string) {
  const agents = join(home, ".agents");
  mkdirSync(agents);
  copyFileSync(
    new URL(`../../../.agents/${name}`, import.meta.url),
    join(agents, name),
  );
  return (env: NodeJS.ProcessEnv = {}) =>
    spawnSync("bash", [join(agents, name)], {
      env: {
        HOME: home,
        PATH: `${home}:${process.env.PATH}`,
        AMP_ORB: "1",
        ...env,
      },
      encoding: "utf8",
      timeout: 5000,
    });
}

it.each(["setup", "resume"])(
  "retains early %s output privately, appends and preserves failure",
  (hookName) => {
    const home = mkdtempSync(join(tmpdir(), "factory-amp-logs-"));
    try {
      const run = hookFixture(home, hookName);
      writeFileSync(
        join(home, "direnv"),
        "#!/bin/sh\nprintf 'early stdout\\n'; printf 'early stderr\\n' >&2; exit 17\n",
        { mode: 0o755 },
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = run();
        expect(result.status).toBe(17);
        expect(result.stdout).toBe("early stdout\nearly stderr\n");
      }
      const log = join(
        home,
        ".local/share/factory-amp/logs",
        `${hookName}.log`,
      );
      expect(readFileSync(log, "utf8")).toBe(
        "early stdout\nearly stderr\n".repeat(2),
      );
      expect(statSync(log).mode & 0o777).toBe(0o600);
      expect(existsSync(join(home, ".local/state/factory-amp"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("installs skills before building the orb runtime and stops on provisioning failure", () => {
  for (const failure of ["install", "skills:sync", ""]) {
    const home = mkdtempSync(join(tmpdir(), "factory-orb-provision-"));
    try {
      const run = hookFixture(home, "setup");
      writeFileSync(
        join(home, "direnv"),
        `#!/bin/sh
case "$1" in
  allow) ;;
  # Nix evaluation must never see runtime credentials.
  exec) test -z "\${QUANTILE_OTLP_ENDPOINT+x}" || exit 93; shift 2; exec "$@" ;;
  *) exit 91 ;;
esac\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(home, "pnpm"),
        `#!/bin/sh
set -eu
case "$1 $2" in
  'install --frozen-lockfile') test "$FAIL" != install || exit 17; touch installed ;;
  'run skills:sync') test -f installed; test "$FAIL" != skills:sync || exit 17; touch skills ;;
  'run build') test -f skills; mkdir -p packages/amp/dist; echo unified > packages/amp/dist/plugin.js ;;
  'amp setup') test -f packages/amp/dist/plugin.js; touch provisioned ;;
  *) exit 92 ;;
esac\n`,
        { mode: 0o755 },
      );
      const plugins = join(home, ".config/amp/plugins");
      mkdirSync(plugins, { recursive: true });
      const previous = ["factory-orb-awake.js", "factory-observability.js"];
      for (const name of [...previous, "unrelated.js"])
        writeFileSync(join(plugins, name), "original");
      const result = run({
        FAIL: failure,
        QUANTILE_OTLP_ENDPOINT: "https://example.invalid",
      });
      expect(result.status, result.stdout + result.stderr).toBe(
        failure === "" ? 0 : 17,
      );
      const bundle = join(plugins, "quantile-co-factory-amp.js");
      expect(existsSync(join(home, "provisioned"))).toBe(failure === "");
      expect(existsSync(bundle)).toBe(failure === "");
      for (const name of previous)
        expect(existsSync(join(plugins, name))).toBe(failure !== "");
      expect(readFileSync(join(plugins, "unrelated.js"), "utf8")).toBe(
        "original",
      );
      if (failure === "") {
        expect(readFileSync(bundle, "utf8")).toBe("unified\n");
        expect(statSync(bundle).mode & 0o777).toBe(0o644);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

it.each(["none", "tee", "restart"])(
  "refreshes collector credentials through native stdin, cleans up and fails open (%s failure)",
  (failure) => {
    const directory = mkdtempSync(join(tmpdir(), "factory-orb-otel-"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const record = join(directory, "operations");
      const sudo = join(directory, "sudo");
      const file = join(directory, "otel.env");
      writeFileSync(
        sudo,
        `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(3);
const file = ${JSON.stringify(file)};
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(args) + '\\n');
if (args[0] === 'tee') {
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(file, 'utf8'), '');
}
if (['mkdir', 'install', 'tee', 'rm'].includes(args[0])) {
  // Inherit Node's actual stdin descriptor: reopening /dev/stdin fails on Linux.
  const result = spawnSync(args[0], args.slice(1).map(arg =>
    arg === '/run/factory-amp/otel.env' ? file :
    arg === '/run/factory-amp' ? ${JSON.stringify(join(directory, "run"))} : arg), { stdio: 'inherit' });
  if (result.status !== 0) process.exit(1);
}
if (args.includes('restart')) {
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(file, 'utf8').includes('OTEL_RESOURCE_ATTRIBUTES="service.namespace=example,service.name=repo"'));
  assert.ok(!fs.readFileSync(file, 'utf8').includes('QUANTILE_OTLP_INGEST_TOKEN'));
  assert.ok(fs.readFileSync(file, 'utf8').includes('QUANTILE_OTELCOL_EXTRA_ARGS="--config=' + ${JSON.stringify(join(directory, ".local/share/factory-amp/otel/journald.yaml"))} + '"\\n'));
}
if (args.includes(${JSON.stringify(failure)})) { console.error('PRIVATE_ERROR'); process.exit(1); }
if (args.includes('is-active')) process.exit(3);
`,
      );
      chmodSync(sudo, 0o755);
      vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
      vi.stubEnv("AMP_ORB", "1");
      vi.stubEnv("HOME", directory);
      vi.stubEnv(
        "OTEL_RESOURCE_ATTRIBUTES",
        "service.namespace=example,service.name=repo",
      );
      vi.stubEnv("QUANTILE_OTLP_ENDPOINT", "https://ingest.example.invalid");
      vi.stubEnv("QUANTILE_OTLP_INGEST_TOKEN", "fixture-runtime-key");
      expect(() => resumeCollector()).not.toThrow();
      const operations = readFileSync(record, "utf8");
      const commands = operations
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      const stopped = commands.findIndex(
        (args) =>
          args.includes("stop") && args.includes("factory-amp-otel.service"),
      );
      const write = commands.findIndex((args) => args[0] === "tee");
      expect(stopped).toBeGreaterThanOrEqual(0);
      expect(write).toBeGreaterThan(stopped);
      const restart = commands.findIndex(
        (args) =>
          args.includes("restart") && args.includes("factory-amp-otel.service"),
      );
      if (failure === "tee") expect(restart).toBe(-1);
      else expect(restart).toBeGreaterThan(write);
      expect(operations).not.toMatch(
        /fixture-runtime-key|ingest\.example\.invalid/,
      );
      expect(() => statSync(file)).toThrow(/ENOENT/);
      expect(log.mock.calls).toEqual(
        failure === "none"
          ? []
          : [["OTel orb collector unavailable; resume continues."]],
      );
      expect(JSON.stringify(log.mock.calls)).not.toMatch(
        /fixture-runtime-key|PRIVATE_ERROR/,
      );
      writeFileSync(record, "");
      log.mockClear();
      vi.stubEnv("QUANTILE_OTLP_ENDPOINT", "");
      vi.stubEnv("QUANTILE_OTLP_INGEST_TOKEN", "");
      resumeCollector();
      expect(readFileSync(record, "utf8")).not.toContain('"stop"');
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("renews the private token atomically and retains it on mint failure without leaking diagnostics", () => {
  const directory = mkdtempSync(join(tmpdir(), "factory-amp-identity-"));
  const file = join(directory, "token");
  const counter = join(directory, "attempts");
  try {
    const lint = spawnSync("shellcheck", ["--shell=bash", "-"], {
      input: collectorScript,
      encoding: "utf8",
    });
    expect(lint.status, lint.stdout + lint.stderr).toBe(0);
    const scripts = {
      amp: `const n = Number(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0) + 1;
fs.writeFileSync(counter, String(n));
if (process.argv.slice(2).join(' ') !== 'orb id-token --audience https://ingest.example.invalid --ttl-seconds 600') process.exit(2);
console.log(n < 3 ? 'fixture-token-' + n : 'partial-failed-token');
if (n === 3) { console.error('PRIVATE_PROVIDER_ERROR'); process.exit(1); }`,
      // Advance the two renewals without a five-minute wall-clock wait.
      sleep: `process.exit(Number(fs.readFileSync(counter, 'utf8')) >= 3 ? 1 : 0);`,
      collector: `(async () => {
for (let n = 0; n < 100; n++) {
  if (Number(fs.readFileSync(counter, 'utf8')) === 3 && !fs.existsSync(file + '.next')) {
    require('node:assert/strict').equal(fs.readFileSync(file, 'utf8'), 'fixture-token-2\\n');
    process.exit(0);
  }
  await new Promise(resolve => setTimeout(resolve, 10));
}
process.exit(1);
})();`,
    };
    for (const [name, script] of Object.entries(scripts)) {
      const path = join(directory, name);
      writeFileSync(
        path,
        `#!${process.execPath}\nconst fs = require('node:fs');\nconst file = ${JSON.stringify(file)};\nconst counter = ${JSON.stringify(counter)};\n${script}\n`,
      );
      chmodSync(path, 0o755);
    }
    const result = spawnSync("bash", ["-c", collectorScript], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        FACTORY_AMP_BINARY: join(directory, "amp"),
        QUANTILE_OTLP_ENDPOINT: "https://ingest.example.invalid",
        QUANTILE_OTELCOL_TOKEN_FILE: file,
        QUANTILE_OTELCOL_BINARY: join(directory, "collector"),
        QUANTILE_OTELCOL_CONFIG: join(directory, "config.yaml"),
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("OTel identity renewal unavailable.\n");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["1.104.5", "1.104.1"])(
  "prepares only safe Tailscale SSH snapshots (%s)",
  (version) => {
    const home = mkdtempSync(join(tmpdir(), "factory-amp-setup-"));
    try {
      writeFileSync(join(home, "config.yaml"), "config fixture");
      writeFileSync(join(home, "docker.yaml"), "docker fixture");
      writeFileSync(join(home, "journald.yaml"), "journald fixture");
      const collector = join(home, ".local/share/factory-amp/otel");
      mkdirSync(collector, { recursive: true });
      for (const name of ["config", "docker"]) {
        chmodSync(join(home, `${name}.yaml`), 0o444);
        writeFileSync(join(collector, `${name}.yaml`), "stale config", {
          mode: 0o444,
        });
      }
      // Mock privileged operations; only the temporary HOME is written.
      const result = spawnSync(
        "bash",
        [
          "--noprofile",
          "--norc",
          "-euo",
          "pipefail",
          "-c",
          `
command() {
  if [ "$2" = node ]; then printf '/nix/store/fixture-node/bin/node\\n';
  else printf '/pinned/bin/%s\\n' "$2"; fi
}
tailscale() { printf '%s\\n' "$VERSION"; }
sudo() {
  printf '%s\\n' "$*" >> "$HOME/operations"
  if [ "$1" = tee ]; then
    cat > "$HOME/\${2##*/}"
  fi
  if [ "$1" = systemctl ] && [ "$2" = is-active ]; then return 1; fi
  return 0
}
readlink() { printf '%s\\n' "$2"; }
nix-store() { printf '%s\\n' "$*" >> "$HOME/operations"; }
${setupScript}
`,
        ],
        {
          env: {
            HOME: home,
            AMP_ORB: "1",
            VERSION: version,
            PATH: process.env.PATH,
            QUANTILE_OTLP_INGEST_TOKEN: "fixture-not-for-snapshots",
            QUANTILE_OTELCOL_BINARY:
              "/nix/store/fixture-collector/bin/otelcol-contrib",
            QUANTILE_OTELCOL_CONFIG: join(home, "config.yaml"),
            QUANTILE_OTELCOL_DOCKER_CONFIG: join(home, "docker.yaml"),
            QUANTILE_OTELCOL_JOURNAL_CONFIG: join(home, "journald.yaml"),
          },
          encoding: "utf8",
        },
      );
      if (version === "1.104.1") {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(">= 1.104.4");
        return;
      }
      expect(result.status, result.stdout + result.stderr).toBe(0);
      for (const name of ["config", "docker", "journald"]) {
        const config = join(collector, `${name}.yaml`);
        expect(readFileSync(config, "utf8")).toBe(`${name} fixture`);
        expect(statSync(config).mode & 0o777).toBe(0o644);
      }
      const network = "factory-amp-tailscaled.service";
      const telemetry = "factory-amp-otel.service";
      const networkUnit = readFileSync(join(home, network), "utf8");
      const collectorUnit = readFileSync(join(home, telemetry), "utf8");
      expect(networkUnit).not.toMatch(
        /ExecStart=.*sshd|authorized_keys|fixture-not-for-snapshots/,
      );
      expect(collectorUnit).not.toContain("fixture-not-for-snapshots");
      const launcher = spawnSync("bash", [
        "-n",
        join(collector, "run-collector"),
      ]);
      expect(launcher.status).toBe(0);
      if (process.platform === "linux") {
        const root = new URL("../../../", import.meta.url);
        const built = spawnSync(
          "nix",
          [
            "build",
            "--no-link",
            "--print-out-paths",
            "--impure",
            "--expr",
            `(builtins.getFlake ${JSON.stringify(`git+${root.href}`)}).inputs.nixpkgs.legacyPackages.\${builtins.currentSystem}.systemd.out`,
          ],
          { encoding: "utf8", timeout: 120000 },
        );
        expect(built.status, built.stderr).toBe(0);
        const systemd = built.stdout.trim();
        const effective = (unit: string) => {
          // --test calculates the unit transaction; it never starts a service.
          const dump = spawnSync(
            join(systemd, "lib/systemd/systemd"),
            ["--test", "--system", `--unit=${unit}`],
            {
              encoding: "utf8",
              timeout: 10000,
              maxBuffer: 16 * 1024 * 1024,
              env: {
                HOME: home,
                SYSTEMD_GENERATOR_PATH: "",
                SYSTEMD_UNIT_PATH: `${home}:${systemd}/example/systemd/system`,
                SYSTEMD_LOG_LEVEL: "err",
              },
            },
          );
          if (dump.error) throw dump.error;
          expect(dump.status, dump.stderr).toBe(0);
          const section = dump.stdout
            .split(`→ Unit ${unit}:`)[1]
            ?.split("→ Unit ")[0];
          if (!section) throw new Error(`No resolved unit for ${unit}`);
          return section;
        };
        const ssh = effective(network);
        expect(ssh).toMatch(/^\s*Environment: TS_SSH_DISABLE_FORWARDING=1$/m);
        for (const key of ["rsa", "ecdsa", "ed25519"])
          expect(ssh).toMatch(
            new RegExp(
              `InaccessiblePaths: [^\\n]*-/etc/ssh/ssh_host_${key}_key`,
            ),
          );
        const otel = effective(telemetry);
        expect(otel).toContain(
          `Command Line: /pinned/bin/bash ${collector}/run-collector`,
        );
        expect(otel).toContain("EnvironmentFile: /run/factory-amp/otel.env");
        expect(otel).toContain("RuntimeDirectory: factory-amp-otel");
        expect(otel).toContain("RuntimeDirectoryMode: 0700");
        expect(otel).toContain("UMask: 0077");
      }
      const operations = readFileSync(join(home, "operations"), "utf8");
      expect(operations).not.toContain(
        "--indirect --realise /nix/store/fixture-node",
      );
      expect(operations).toContain(
        "--indirect --realise /nix/store/fixture-collector",
      );
      expect(operations).not.toMatch(/restart|useradd/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  150_000,
);

it("pins authenticated public keys once, handles hashed entries, and rejects rotation or malformed input", () => {
  const home = mkdtempSync(join(tmpdir(), "factory-amp-trust-"));
  try {
    const keyPath = join(home, "fixture");
    expect(
      spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", keyPath])
        .status,
    ).toBe(0);
    const key = readFileSync(`${keyPath}.pub`, "utf8")
      .trim()
      .split(" ")
      .slice(0, 2)
      .join(" ");
    const host = "amp-test.tail.example";
    const file = join(home, ".ssh", "known_hosts");
    expect(() => pinHostKeys(host, [], file)).toThrow("No Tailscale SSH");
    expect(() => pinHostKeys(host, [`${key}\ninjection`], file)).toThrow(
      "Invalid",
    );
    pinHostKeys(host, [key], file);
    const initial = readFileSync(file, "utf8");
    pinHostKeys(host, [key], file);
    expect(readFileSync(file, "utf8")).toBe(initial);
    expect(spawnSync("ssh-keygen", ["-H", "-f", file]).status).toBe(0);
    const hashed = readFileSync(file, "utf8");
    pinHostKeys(host, [key], file);
    expect(readFileSync(file, "utf8")).toBe(hashed);
    const other = join(home, "other");
    expect(
      spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", other])
        .status,
    ).toBe(0);
    const changed = readFileSync(`${other}.pub`, "utf8")
      .trim()
      .split(" ")
      .slice(0, 2)
      .join(" ");
    expect(() => pinHostKeys(host, [changed], file)).toThrow("changed");
    expect(readFileSync(file, "utf8")).toBe(hashed);
    writeFileSync(file, `@revoked ${host} ${key}\n`);
    expect(() => pinHostKeys(host, [key], file)).toThrow("trust marker");
    expect(() => pinHostKeys("-unsafe", [key], file)).toThrow("hostname");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("verifies Tailscale-pinned SSH before native Herdr setup and stops on SSH failure", () => {
  const home = mkdtempSync(join(tmpdir(), "factory-amp-connect-"));
  try {
    const keyPath = join(home, "fixture");
    expect(
      spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", keyPath])
        .status,
    ).toBe(0);
    const key = readFileSync(`${keyPath}.pub`, "utf8")
      .trim()
      .split(" ")
      .slice(0, 2)
      .join(" ");
    const peer = {
      HostName: identity({ thread }).hostname,
      DNSName: "amp-fixture.tail.example.",
      Online: true,
      Tags: ["tag:amp-orb"],
      sshHostKeys: [key],
    };
    const record = join(home, "operations");
    for (const command of ["tailscale", "ssh", "herdr"]) {
      const file = join(home, command);
      writeFileSync(
        file,
        `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify([${JSON.stringify(command)}, ...args]) + "\\n");
if (${JSON.stringify(command)} === "tailscale") console.log(${JSON.stringify(JSON.stringify({ Peer: { orb: peer } }))});
if (${JSON.stringify(command)} === "herdr" && args[1] === "list") console.log("[]");
if (${JSON.stringify(command)} === "ssh" && process.env.FIXTURE_SSH_FAIL) process.exit(1);
`,
      );
      chmodSync(file, 0o755);
    }
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", `${home}:${process.env.PATH}`);
    connect({ thread });
    const calls = readFileSync(record, "utf8");
    expect(calls).toContain("StrictHostKeyChecking=yes");
    expect(calls).toContain("ControlPath=none");
    expect(calls).toContain(
      '["herdr","machine","add","user@amp-fixture.tail.example"',
    );
    expect(calls).toContain('"--remote-session","orb"');
    expect(readFileSync(join(home, ".ssh/known_hosts"), "utf8")).toContain(key);
    writeFileSync(record, "");
    vi.stubEnv("FIXTURE_SSH_FAIL", "1");
    expect(() => connect({ thread })).toThrow();
    expect(readFileSync(record, "utf8")).not.toContain('"herdr"');
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it.each(["legacy", "wrong-thread"])(
  "refuses %s resume before service startup",
  (failure) => {
    const home = mkdtempSync(join(tmpdir(), "factory-amp-guard-"));
    try {
      const state = join(home, ".local/state/factory-amp");
      if (failure === "wrong-thread") {
        mkdirSync(state, { recursive: true });
        writeFileSync(join(state, "thread"), "another-thread");
      }
      expect(spawnSync("git", ["init", "--quiet", home]).status).toBe(0);
      const bin = join(home, "bin");
      mkdirSync(bin);
      for (const name of ["bash", "mkdir", "git"]) {
        const tool = process.env.PATH?.split(":")
          .map((dir) => join(dir, name))
          .find(existsSync);
        if (!tool) throw new Error(`Missing fixture executable: ${name}`);
        symlinkSync(tool, join(bin, name));
      }
      const claims = Buffer.from(
        JSON.stringify({ thread_id: thread }),
      ).toString("base64url");
      writeFileSync(
        join(bin, "amp"),
        `#!/bin/sh\necho fixture.${claims}.fixture\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(bin, "sudo"),
        `#!/bin/sh
case "$*" in
  '-n true') exit 0 ;;
  'test ! -e /etc/systemd/system/factory-amp-sshd.service') [ "$FAILURE" != legacy ]; exit $? ;;
  *) echo "$*" >> "$HOME/service-started"; exit 97 ;;
esac
`,
        { mode: 0o755 },
      );
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { resume } from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
          await resume({}, process.env.HOME);`,
        ],
        {
          env: {
            HOME: home,
            AMP_ORB: "1",
            TAILSCALE_CLIENT_ID: "fixture",
            TAILSCALE_AUDIENCE: "fixture",
            FAILURE: failure,
            PATH: bin,
          },
          encoding: "utf8",
          timeout: 10000,
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        failure === "legacy" ? "Legacy orb" : "another thread",
      );
      expect(existsSync(join(home, "service-started"))).toBe(false);
      if (failure === "wrong-thread")
        expect(readFileSync(join(state, "thread"), "utf8")).toBe(
          "another-thread",
        );
      else expect(existsSync(join(state, "thread"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
