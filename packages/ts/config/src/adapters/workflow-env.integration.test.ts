import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { npmPackages, required, workflowEnv } from "./workflow-env.ts";

it("reads each setting from its variable and leaves an unset one empty", () => {
  const env = workflowEnv({
    QUANTILE_FACTORY_NIX_CACHE: "namespace",
    QUANTILE_FACTORY_PUBLIC_KEY: " cache:public\n",
    QUANTILE_FACTORY_UNSIGNED_DIR: "/tmp/unsigned",
    NSC_CACHE_PATH: "/cache",
    RUNNER_TEMP: "/runner/temp",
    GH_TOKEN: "ghs_job",
    pnpm_config_store_dir: "/cache/pnpm",
  });
  expect(env).toMatchObject({
    nixCache: "namespace",
    publicKey: "cache:public",
    unsignedDir: "/tmp/unsigned",
    cachePath: "/cache",
    temp: "/runner/temp",
    githubToken: "ghs_job",
    pnpmStore: "/cache/pnpm",
    skopeo: "",
    trustedKeys: "",
  });
});

it("falls back to the tools on PATH, github.com and the system's temporary directory", () => {
  expect(workflowEnv({})).toMatchObject({
    nixCache: "",
    nsc: "nsc",
    nixcache: "nixcache",
    temp: tmpdir(),
    githubApi: "https://api.github.com",
    githubServer: "https://github.com",
  });
  expect(
    workflowEnv({
      QUANTILE_FACTORY_NSC: "/nix/store/nsc",
      QUANTILE_FACTORY_NIXCACHE: "/nix/store/nixcache",
      GITHUB_API_URL: "https://ghe.example.test/api/v3",
    }),
  ).toMatchObject({
    nsc: "/nix/store/nsc",
    nixcache: "/nix/store/nixcache",
    githubApi: "https://ghe.example.test/api/v3",
  });
});

it("keeps which cache Sign uses out of the scripts' environment only", () => {
  const environment = {
    QUANTILE_FACTORY_NIX_CACHE: "cachix",
    QUANTILE_FACTORY_PUBLIC_KEY: "cache:public",
    GITHUB_SHA: "c0ffee",
  };
  const env = workflowEnv(environment);
  expect(env.environment).toBe(environment);
  expect(env.scriptEnvironment).toEqual({
    QUANTILE_FACTORY_PUBLIC_KEY: "cache:public",
    GITHUB_SHA: "c0ffee",
  });
});

it("refuses a cache provider it does not know", () => {
  expect(() => workflowEnv({ QUANTILE_FACTORY_NIX_CACHE: "s3" })).toThrow(
    "Unknown QUANTILE_FACTORY_NIX_CACHE s3",
  );
});

it("names the variable a job needs and does not have", () => {
  const env = workflowEnv({ QUANTILE_FACTORY_SKOPEO: "/bin/skopeo" });
  expect(required(env, "skopeo")).toBe("/bin/skopeo");
  expect(() => required(env, "vercelProject")).toThrow(
    "Missing QUANTILE_FACTORY_VERCEL_PROJECT",
  );
});

it("reads the npm packages as a JSON list of names only", () => {
  const packages = (value: string): readonly string[] =>
    npmPackages(workflowEnv({ QUANTILE_FACTORY_NPM_PACKAGES: value }));
  expect(packages('["@quantile-co/factory-check","factory"]')).toEqual([
    "@quantile-co/factory-check",
    "factory",
  ]);
  expect(() => packages('{"name":"factory"}')).toThrow("JSON list");
  expect(() => packages('["factory",1]')).toThrow("JSON list");
  expect(() => npmPackages(workflowEnv({}))).toThrow(
    "Missing QUANTILE_FACTORY_NPM_PACKAGES",
  );
});
