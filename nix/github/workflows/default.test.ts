import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse as parseWorkflow } from "yaml";

const root = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
// Steps run the released Worker binary for a workflow, after fetching its
// npm tarball and checking it against the pinned SHA-256.
function expectStep(fetch: string, run: string, workflow: string, args = "") {
  const match = run
    .trimEnd()
    .match(/^"\$RUNNER_TEMP\/factory-worker" ([a-z]+)(.*)$/);
  expect(match?.slice(1)).toEqual([workflow, args]);
  expect(fetch).toMatch(
    /curl -fsSL --retry 3 https:\/\/registry\.npmjs\.org\/@quantile-co\/factory-worker\/-\/factory-worker-[.0-9]+\.tgz -o "\$worker\.tgz"\necho "[0-9a-f]{64} {2}\$worker\.tgz" \| sha256sum --check --strict\n/,
  );
}
// The value, which the workflow under test must have.
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("The workflow lacks a job or step");
  return value;
}

function workflow(path: string) {
  return parseWorkflow(readFileSync(path, "utf8"));
}

function expectProtected(job: { if: string; environment?: string }) {
  expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(job.if).toContain("github.ref == 'refs/heads/main'");
  // Build runs repository code, so it stays out of every environment.
  expect(job.environment).toBeUndefined();
}

function namespaceWorkflows(
  nixCache: "cachix" | "namespace" = "namespace",
): Record<"check" | "test" | "build" | "audit" | "renovate", string> {
  return JSON.parse(
    execFileSync(
      "nix",
      [
        "eval",
        "--impure",
        "--json",
        "--option",
        "allow-import-from-derivation",
        "false",
        "--expr",
        `let
      flake = builtins.getFlake ${JSON.stringify(`git+file://${root}`)};
      pkgs = import flake.inputs.nixpkgs { system = "x86_64-linux"; config.allowUnfree = true; };
      workflows = (pkgs.lib.evalModules {
        specialArgs = { inherit pkgs; };
        modules = [
          ${root}/nix/github/workflows
          ${root}/nix/nixcache
          { quantile-co.factory.nixcache = {
              publicKey = "fixture-cache:public";
              tenant = "tenant_fixture";
              signingSecret = "sec_fixture";
          }; }
          { quantile-co.factory.github.workflows = {
              nixCache = "${nixCache}";
              build.vcr = { teamId = "team_fixture"; teamSlug = "acme"; project = "site"; };
          }; }
        ];
      }).config.quantile-co.factory.github.workflows;
    in builtins.mapAttrs (name: _: builtins.readFile workflows.\${name}.configFile) {
      check = null; test = null; build = null; audit = null; renovate = null;
    }`,
      ],
      { encoding: "utf8" },
    ),
  );
}

// Every job that runs repository code reads the Namespace Nix cache and leaves its writes to Sign,
// so it gets neither the tenant nor the signing key's Vault object.
function expectCacheScript(step: { env?: Record<string, string> }) {
  expect(
    Object.keys(step.env ?? {}).filter((key) =>
      key.startsWith("QUANTILE_FACTORY_"),
    ),
  ).toEqual([
    "QUANTILE_FACTORY_NIX_CACHE",
    "QUANTILE_FACTORY_PUBLIC_KEY",
    "QUANTILE_FACTORY_UNSIGNED_DIR",
  ]);
  expect(step.env).toMatchObject({
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
    QUANTILE_FACTORY_PUBLIC_KEY: "fixture-cache:public",
  });
}

// A mutation job runs repository code like the job before it, so it reads
// the caches the same way. It builds nothing new, so it names no unsigned
// directory and nothing of its goes to Sign.
function expectMutation(
  job: {
    steps: Array<{ name?: string; run?: string; env?: Record<string, string> }>;
  },
  workflowName: "test" | "audit",
) {
  const script = need(job.steps.at(-1));
  expect(
    Object.keys(script.env ?? {}).filter((key) =>
      key.startsWith("QUANTILE_FACTORY_"),
    ),
  ).toEqual(["QUANTILE_FACTORY_NIX_CACHE", "QUANTILE_FACTORY_PUBLIC_KEY"]);
  expectStep(
    need(job.steps.find((step) => step.name === "Check the cache volume"))
      .run ?? "",
    (script.run ?? "")
      .trimEnd()
      .split("\n")
      .at(-1)
      ?.replace(/^"\$direnv" exec \. /, "") ?? "",
    workflowName,
    " mutation",
  );
}

// Sign mints the only OIDC token besides Build's Push jobs. It runs after the
// job that runs repository code on main, on a raw runner without the cache volume, and runs only
// pinned tools: no checkout, no install and no repository scripts.
function expectSign(
  data: {
    jobs: Record<
      string,
      {
        needs?: string;
        if?: string;
        environment?: unknown;
        concurrency?: unknown;
        outputs?: Record<string, string>;
        "runs-on": string;
        permissions?: Record<string, string>;
        steps: Array<{
          uses?: string;
          run?: string;
          env?: Record<string, string>;
        }>;
      }
    >;
  },
  code = "all",
  workflowName = code === "build" ? "build" : "check",
) {
  const all = need(data.jobs[code]);
  const sign = need(data.jobs.sign);
  // Test's Mutation job comes before Sign and gives it nothing. Only Build
  // adds jobs after Sign: its Push jobs.
  const [first, second, ...rest] = Object.keys(data.jobs).filter(
    (name) => workflowName !== "test" || name !== "mutation",
  );
  expect([first, second]).toEqual([code, "sign"]);
  expect(
    rest.every((name) => code === "build" && name.startsWith("push-")),
  ).toBe(true);
  expect(all.permissions).toBeUndefined();
  expect(sign.needs).toBe(code);
  expect(sign.if).toBe("github.ref == 'refs/heads/main'");
  expect(sign.environment).toEqual({ name: "sign", deployment: false });
  expect(sign["runs-on"]).toBe("nscloud-ubuntu-24.04-amd64-2x4");
  expect(sign.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(sign.steps.some((step) => step.uses !== undefined)).toBe(false);
  expect(sign.steps[0]?.run).toContain("sha256sum --check --strict");
  // Sign runs Worker's entry point for its workflow and never
  // checks out or runs repository tools.
  expect(sign.steps).toHaveLength(2);
  expectStep(
    sign.steps[0]?.run ?? "",
    sign.steps[1]?.run ?? "",
    workflowName,
    " sign",
  );
  // Sign trusts only the unsigned file whose SHA-256 All passed it, and
  // every Sign in the repository runs one at a time.
  expect(sign.steps[1]?.env?.QUANTILE_FACTORY_UNSIGNED_SHA256).toBe(
    `\${{ needs.${code}.outputs.unsigned }}`,
  );
  expect(all.outputs).toEqual({
    unsigned: `\${{ steps.script.outputs.unsigned }}`,
  });
  expect(sign.concurrency).toEqual({
    group: "main",
    "cancel-in-progress": false,
    queue: "max",
  });
}

// Push > VCR mounts no volume, runs only pinned tools and Build's Push in the push
// environment, and pushes only what Sign signed.
function expectPushVcr(job: {
  name?: string;
  needs?: string;
  if?: string;
  environment?: unknown;
  "runs-on"?: string;
  permissions?: Record<string, string>;
  steps: Array<{ uses?: string; run?: string; env?: Record<string, string> }>;
}) {
  expect(job.name).toBe("Push > VCR");
  expect(job.needs).toBe("sign");
  expect(job.if).toBe("github.ref == 'refs/heads/main'");
  expect(job.environment).toEqual({ name: "push", deployment: false });
  expect(job["runs-on"]).toBe("namespace-profile-factory-4x8");
  expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(job.steps.some((step) => step.uses !== undefined)).toBe(false);
  expect(job.steps[0]?.run).toContain("sha256sum --check --strict");
  expect(job.steps[1]?.env).toMatchObject({
    QUANTILE_FACTORY_PUSH_HASHES: `\${{ needs.sign.outputs.push }}`,
    QUANTILE_FACTORY_VERCEL_TEAM_ID: "team_fixture",
    QUANTILE_FACTORY_VERCEL_TEAM_SLUG: "acme",
    QUANTILE_FACTORY_VERCEL_PROJECT: "site",
  });
  expect(job.steps).toHaveLength(2);
  expectStep(
    job.steps[0]?.run ?? "",
    job.steps[1]?.run ?? "",
    "build",
    " push vcr",
  );
}

it("keeps Check and Test free of secrets, with an environment only on Sign, while they use the Nix cache", () => {
  const files = namespaceWorkflows();
  const temporary = mkdtempSync(join(tmpdir(), "factory-public-workflow-"));
  try {
    for (const name of ["check", "test"] as const) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, files[name]);
      const data = workflow(path);
      expect(data.permissions).toEqual({ contents: "read" });
      expect(data.jobs.all.environment).toBeUndefined();
      expectSign(data, "all", name);
      const steps = data.jobs.all.steps;
      expect(steps[0].with["persist-credentials"]).toBe(false);
      expect(files[name]).not.toMatch(/secrets\.|^\s+TURBO_(?!TEAM: main$)/m);
      expect(Object.keys(data.on)).not.toContain("pull_request");
      const script = steps.at(-1);
      expect(script.id).toBe("script");
      expectCacheScript(script);
      expectStep(
        steps.find(
          (step: { name: string }) => step.name === "Check the cache volume",
        ).run,
        script.run
          .trimEnd()
          .split("\n")
          .at(-1)
          .replace(/^(?:"\$direnv"|direnv) exec \. /, ""),
        name,
      );
      if (name === "check") {
        expect(data.name).toBe("Check");
        expect(data.jobs.all.name).toBe("All");
        expect(data.jobs.all.if).toBeUndefined();
        expect(Object.keys(data.on).sort()).toEqual([
          "push",
          "workflow_dispatch",
        ]);
        expect(data.on.push).toBeNull();
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("mounts the repository's volume in every job that runs repository code on every branch, without stored signing secrets", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-namespace-workflow-"));
  try {
    const files = namespaceWorkflows();
    for (const [name, source] of Object.entries(files)) {
      const path = join(temporary, `${name}.yaml`);
      writeFileSync(path, source);
      const data = workflow(path);
      const ordinary = name === "check" || name === "test";
      // Audit mounts no volume; its own test covers it.
      if (name === "audit") continue;
      // Renovate runs dependency code with a token that can write main's
      // branches, so it never gets an environment's tokens.
      if (name === "renovate") {
        expect(source).not.toMatch(/^\s*environment:/m);
        continue;
      }
      for (const [id, job] of Object.entries<{
        environment: string;
        "runs-on": string;
        permissions?: Record<string, string>;
        if: string;
        steps: Array<{
          name: string;
          with?: { path?: string };
          if?: string;
          env?: Record<string, string>;
          run?: string;
        }>;
      }>(data.jobs)) {
        if (id === "sign") {
          expectSign(data, name === "build" ? "build" : "all", name);
          continue;
        }
        if (id === "push-vcr") {
          expectPushVcr(job);
          continue;
        }
        if (id === "mutation") {
          // Unit mutation changes only code that touches nothing outside,
          // so it needs no sandbox and no privileged runner.
          expect(job["runs-on"]).toBe(
            `namespace-profile-factory-4x8;overrides.cache-tag=repo-\${{ github.repository_id }}`,
          );
          expect(job.environment).toBeUndefined();
          expect(job.if).toBe(
            "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
          );
          expectMutation(job, "test");
          continue;
        }
        // Both profiles share one volume per repository.
        expect(job["runs-on"]).toMatch(
          /^namespace-profile-factory-(4x8|8x16);overrides\.cache-tag=repo-\$\{\{ github\.repository_id \}\}$/,
        );
        const paths = job.steps.flatMap(
          (step) => step.with?.path?.split("\n") ?? [],
        );
        expect(paths).toContain("/home/runner/.cache/pnpm-store");
        expect(job.permissions ?? data.permissions).toEqual({
          contents: "read",
        });
        const scripts = job.steps.filter(
          (step) => step.env?.QUANTILE_FACTORY_NIX_CACHE === "namespace",
        );
        expect(job.steps[0]?.name).toBe("Check out repository");
        expect(job.environment).toBeUndefined();
        expect(source).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        expect(scripts).toHaveLength(1);
        expectCacheScript(need(scripts[0]));
        if (ordinary) {
          expect(job.if).toBe(
            name === "check"
              ? undefined
              : "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
          );
          continue;
        }
        expectProtected(job);
        expect(source).toContain("cachix/cachix-action@");
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// A job reads Cachix without a token, and its one cache script publishes to
// the named Nix cache.
function expectNixPublisher(
  job: {
    steps: Array<{
      uses?: string;
      with?: Record<string, string>;
      env?: Record<string, string>;
    }>;
  },
  nixCache: "cachix" | "namespace",
) {
  const cachix = job.steps.find(
    (step) => step.uses?.startsWith("cachix/cachix-action@") === true,
  );
  expect(cachix?.with?.name).toBe(`\${{ github.repository_owner }}`);
  expect(cachix?.with?.authToken).toBeUndefined();
  const scripts = job.steps.filter(
    (step) => step.env?.QUANTILE_FACTORY_NIX_CACHE !== undefined,
  );
  expect(scripts).toHaveLength(1);
  if (nixCache === "namespace") expectCacheScript(need(scripts[0]));
  else
    expect(
      Object.keys(scripts[0]?.env ?? {}).filter((key) =>
        key.startsWith("QUANTILE_FACTORY_"),
      ),
    ).toEqual([
      "QUANTILE_FACTORY_NIX_CACHE",
      "QUANTILE_FACTORY_PUBLIC_KEY",
      "QUANTILE_FACTORY_UNSIGNED_DIR",
    ]);
  expect(scripts[0]?.env?.QUANTILE_FACTORY_UNSIGNED_DIR).toBe(
    `\${{ github.ref == 'refs/heads/main' && format('{0}/unsigned', runner.temp) || '' }}`,
  );
}

// Each Nix output goes to one cache: public repositories push to Cachix,
// private ones push to Namespace and only read Cachix.
it("publishes Nix outputs to Cachix or Namespace, never both", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-nix-publisher-"));
  try {
    for (const nixCache of ["cachix", "namespace"] as const) {
      const files = namespaceWorkflows(nixCache);
      for (const name of ["check", "test", "build"] as const) {
        const path = join(temporary, `${nixCache}-${name}.yaml`);
        writeFileSync(path, files[name]);
        const data = workflow(path);
        expect(data.permissions["id-token"]).toBeUndefined();
        expect(files[name]).not.toMatch(/^\s+TURBO_(?!TEAM: main$)/m);
        expectSign(data, name === "build" ? "build" : "all", name);
        expect(data.jobs.sign.steps[1]?.env).toMatchObject({
          QUANTILE_FACTORY_NIX_CACHE: nixCache,
        });
        delete data.jobs.sign;
        if (name === "build") expectPushVcr(data.jobs["push-vcr"]);
        delete data.jobs["push-vcr"];
        // Test's mutation job publishes nothing.
        delete data.jobs.mutation;
        for (const job of Object.values<{
          steps: Array<{
            uses?: string;
            with?: Record<string, string>;
            env?: Record<string, string>;
          }>;
        }>(data.jobs)) {
          expectNixPublisher(job, nixCache);
        }
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Audit's jobs check out nothing, mount no volume and run only the pinned
// Worker, with permissions on each job.
it("runs Code Quality from the pinned Worker without a checkout", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-audit-workflow-"));
  try {
    const path = join(temporary, "audit.yaml");
    writeFileSync(path, namespaceWorkflows().audit);
    const data = workflow(path);
    expect(data.permissions).toEqual({});
    expect(Object.keys(data.on).sort()).toEqual([
      "schedule",
      "workflow_dispatch",
    ]);
    const job = data.jobs["code-quality"];
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.environment).toBeUndefined();
    expect(job["runs-on"]).toBe("nscloud-ubuntu-24.04-amd64-2x4");
    expect(job.permissions).toEqual({
      contents: "read",
      "code-quality": "read",
      issues: "write",
    });
    expect(job.steps.some((step: { uses?: string }) => step.uses)).toBe(false);
    expect(job.steps).toHaveLength(2);
    expectStep(job.steps[0]?.run, job.steps[1]?.run, "audit", " code-quality");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Audit's Mutation runs repository code on main, so like Check and Test it
// holds no secret and no OIDC token. All but its unit run happen in a
// Bubblewrap sandbox, which needs a privileged runner container.
it("runs every mutation test nightly in a privileged runner without secrets", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-audit-workflow-"));
  try {
    const path = join(temporary, "audit.yaml");
    const source = namespaceWorkflows().audit;
    writeFileSync(path, source);
    const data = workflow(path);
    expect(Object.keys(data.jobs)).toEqual(["code-quality", "mutation"]);
    const job = data.jobs.mutation;
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.environment).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job["runs-on"]).toBe(
      `namespace-profile-factory-8x16;overrides.cache-tag=repo-\${{ github.repository_id }};container.privileged=true`,
    );
    expect(job.permissions).toEqual({ contents: "read" });
    expect(job.steps[0].with["persist-credentials"]).toBe(false);
    expect(source).not.toMatch(/secrets\./);
    const names = job.steps.map((step: { name: string }) => step.name);
    expect(names.indexOf("Check the cache volume")).toBe(
      names.indexOf("Install Nix") - 2,
    );
    expect(names.indexOf("Check the caches")).toBe(
      names.indexOf("Install Nix") - 1,
    );
    expectMutation(job, "audit");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Every job that mounts the volume checks /nix with Worker before
// installing Nix, then checks the other caches.
it("checks the cache volume with Worker before installing Nix", () => {
  const steps = workflow(join(root, ".github/workflows/build.yaml")).jobs.build
    .steps;
  const names = steps.map((step: { name: string }) => step.name);
  expect(names.indexOf("Check the cache volume")).toBe(
    names.indexOf("Install Nix") - 2,
  );
  const caches = steps[names.indexOf("Install Nix") - 1];
  expect(caches.name).toBe("Check the caches");
  expect(caches.uses).toBeUndefined();
  const step = steps[names.indexOf("Check the cache volume")];
  expect(step.env.QUANTILE_FACTORY_TRUSTED_KEYS.split(" ")).toEqual([
    "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=",
    "quantile-co.cachix.org-1:OM+kQzUqP3Ija8QQMUxvQNs97u6PB5/s83ZJe7c9WIQ=",
    "quantile-co-cache-1:BTf3y3kWIqF9UNZxQa4DeLAnYLHqnHDKhTPPeKbo8bg=",
  ]);
  const last = (run: string) => run.trimEnd().split("\n").at(-1) ?? "";
  expectStep(step.run, last(step.run), "build", " volume nix");
  expectStep(step.run, last(caches.run), "build", " volume");
});

it("keeps protected deployment gates and signed Nix substitutions", () => {
  for (const directory of [".github/workflows", "etc/github/workflows"]) {
    for (const name of ["check", "test", "build"] as const) {
      const path = join(root, directory, `${name}.yaml`);
      const data = workflow(path);
      // No job that runs repository code can reveal a writer token.
      expect(data.permissions).toEqual({ contents: "read" });
      if (name === "build") {
        expect(data.concurrency["cancel-in-progress"]).toBe(false);
        expectProtected(data.jobs.build);
      } else {
        // A newer run stops an older one only on the same branch, and never
        // on main, whose run has a group to itself. So does a dispatched
        // Check, which Renovate waits for.
        expect(data.concurrency).toEqual({
          group:
            name === "check"
              ? `check-\${{ github.event_name == 'push' && github.ref != 'refs/heads/main' && github.ref || github.run_id }}`
              : `test-\${{ github.ref != 'refs/heads/main' && github.ref || github.run_id }}`,
          "cancel-in-progress": true,
        });
      }
      const job = data.jobs[name === "build" ? "build" : "all"];
      const installer = job.steps.find((step: { uses?: string }) =>
        step.uses?.startsWith("cachix/install-nix-action@"),
      );
      expect(
        installer.with.extra_nix_config
          .trim()
          .split("\n")
          .map((line: string) => line.trim())
          .filter((line: string) => /^require-sigs\s*=/.test(line)),
      ).toEqual(["require-sigs = true"]);
      const cachix = job.steps.find(
        (step: { name: string }) => step.name === "Set up Cachix",
      );
      expect(cachix.with.authToken).toBeUndefined();
      expect(readFileSync(path, "utf8")).not.toMatch(/secrets\./);
    }
  }
  // The template builds only; the generator adds Sign and the Push jobs.
  expect(
    Object.keys(workflow(join(root, "etc/github/workflows/build.yaml")).jobs),
  ).toEqual(["build"]);
});

// Push jobs run only pinned tools and Build's Push in the push environment, and
// take what they push only from Sign, checked against the hashes Sign passed.
// Every package in the workspace that is not private, by its directory.
const packages = ["apps/ts", "apps/ts/cli/platforms", "packages/ts"]
  .flatMap((place) =>
    readdirSync(join(root, place)).map((name) => `${place}/${name}`),
  )
  .filter((directory) => existsSync(join(root, directory, "package.json")))
  .map((directory) => ({
    directory,
    ...(JSON.parse(
      readFileSync(join(root, directory, "package.json"), "utf8"),
    ) as { name: string; private?: boolean }),
  }))
  .filter((manifest) => manifest.private !== true)
  .sort((a, b) => (a.directory < b.directory ? -1 : 1));

it("pushes Factory's npm packages from Sign's output with OIDC on a GitHub-hosted runner", () => {
  const data = workflow(join(root, ".github/workflows/build.yaml"));
  expect(data.on).toEqual({ workflow_dispatch: null });
  expect(data.concurrency).toEqual({
    group: "build",
    "cancel-in-progress": false,
  });
  expectSign(data, "build");
  const { build, sign } = data.jobs;
  const push = data.jobs["push-npm"];
  // Factory has no daemon images, so it gets no Push > VCR.
  expect(Object.keys(data.jobs)).toEqual([
    "build",
    "sign",
    "push-npm",
    "push-ghcr",
  ]);
  // Build packs every package: the domains, the apps that ship and the
  // factory command's binary for each kind of computer.
  const packed = [...build.steps.at(-1).run.matchAll(/--npm (\S+)/gu)].map(
    ([, directory]: string[]) => directory ?? "",
  );
  expect(packed.sort((a, b) => (a < b ? -1 : 1))).toEqual(
    packages.map(({ directory }) => directory),
  );
  expect(build.steps.at(-1).run).toMatch(
    /"\$RUNNER_TEMP\/factory-worker" build --npm .* --ghcr 'factory-web=\.#web-image'\n$/u,
  );
  expect(sign.outputs).toEqual({ push: `\${{ steps.sign.outputs.push }}` });
  expect(push.name).toBe("Push > npm");
  expect(push.needs).toBe("sign");
  expect(push.if).toBe("github.ref == 'refs/heads/main'");
  expect(push.environment).toEqual({ name: "push", deployment: false });
  // npm trusted publishing accepts only GitHub-hosted runners.
  expect(push["runs-on"]).toBe("ubuntu-24.04");
  expect(push.permissions).toEqual({
    contents: "read",
    checks: "read",
    "id-token": "write",
  });
  expect(push.steps.some((step: { uses?: string }) => step.uses)).toBe(false);
  expect(push.steps[0].run).toContain("sha256sum --check --strict");
  const step = push.steps[1];
  expect(step.env).toMatchObject({
    QUANTILE_FACTORY_PUSH_HASHES: `\${{ needs.sign.outputs.push }}`,
    QUANTILE_FACTORY_NPM_PACKAGES: JSON.stringify(
      packages.map(({ name }) => name).sort(),
    ),
  });
  expect(push.steps).toHaveLength(2);
  expectStep(push.steps[0].run, step.run, "build", " push npm");

  // Push > ghcr holds no OIDC token: only the job token, which may write
  // this repository's packages, and a check read for the signed commit.
  const ghcr = data.jobs["push-ghcr"];
  expect(ghcr.name).toBe("Push > ghcr");
  expect(ghcr.needs).toBe("sign");
  expect(ghcr.if).toBe("github.ref == 'refs/heads/main'");
  expect(ghcr.environment).toEqual({ name: "push", deployment: false });
  expect(ghcr.permissions).toEqual({
    contents: "read",
    checks: "read",
    packages: "write",
  });
  expect(ghcr.steps.some((step: { uses?: string }) => step.uses)).toBe(false);
  expect(ghcr.steps).toHaveLength(2);
  expect(ghcr.steps[1].env).toMatchObject({
    QUANTILE_FACTORY_PUSH_HASHES: `\${{ needs.sign.outputs.push }}`,
    GH_TOKEN: `\${{ github.token }}`,
  });
  expectStep(ghcr.steps[0].run, ghcr.steps[1].run, "build", " push ghcr");
});

it("passes Worker exactly the QUANTILE_FACTORY_ variables the config domain reads for it", () => {
  const names = (text: string) =>
    new Set(text.match(/QUANTILE_FACTORY_[A-Z0-9_]+/g));
  const read = names(
    readFileSync(
      join(root, "packages/ts/config/src/adapters/workflow-env.ts"),
      "utf8",
    ),
  );
  const written = new Set<string>();
  // The fixture sets no npm packages, so Factory's own Build adds Push > npm.
  for (const file of [
    ...Object.values(namespaceWorkflows("cachix")),
    ...Object.values(namespaceWorkflows("namespace")),
    readFileSync(join(root, ".github/workflows/build.yaml"), "utf8"),
  ])
    for (const name of names(file)) written.add(name);
  expect([...written].sort()).toEqual([...read].sort());
});
