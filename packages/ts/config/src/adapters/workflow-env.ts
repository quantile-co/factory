// The variables a workflow passes Worker. This file and GitHub's own
// variables, which the runner package reads from `environment`, are all a
// job knows about where it runs. It parses by hand and imports no package:
// Worker loads it in jobs that hold the repository's OIDC token.
import { tmpdir } from "node:os";

// Every name a workflow may set, by the setting it becomes.
const names = {
  nixCache: "QUANTILE_FACTORY_NIX_CACHE",
  nsc: "QUANTILE_FACTORY_NSC",
  namespaceTenant: "QUANTILE_FACTORY_NAMESPACE_TENANT",
  cachixCache: "QUANTILE_FACTORY_CACHIX_CACHE",
  cachixVaultObject: "QUANTILE_FACTORY_CACHIX_VAULT_OBJECT",
  nixcache: "QUANTILE_FACTORY_NIXCACHE",
  publicKey: "QUANTILE_FACTORY_PUBLIC_KEY",
  trustedKeys: "QUANTILE_FACTORY_TRUSTED_KEYS",
  unsignedDir: "QUANTILE_FACTORY_UNSIGNED_DIR",
  unsignedSha256: "QUANTILE_FACTORY_UNSIGNED_SHA256",
  signingVaultObject: "QUANTILE_FACTORY_SIGNING_VAULT_OBJECT",
  skopeo: "QUANTILE_FACTORY_SKOPEO",
  pushHashes: "QUANTILE_FACTORY_PUSH_HASHES",
  npm: "QUANTILE_FACTORY_NPM",
  npmPackages: "QUANTILE_FACTORY_NPM_PACKAGES",
  vercelTeamId: "QUANTILE_FACTORY_VERCEL_TEAM_ID",
  vercelTeamSlug: "QUANTILE_FACTORY_VERCEL_TEAM_SLUG",
  vercelProject: "QUANTILE_FACTORY_VERCEL_PROJECT",
  cachePath: "NSC_CACHE_PATH",
  runnerTemp: "RUNNER_TEMP",
  githubApi: "GITHUB_API_URL",
  githubServer: "GITHUB_SERVER_URL",
  githubToken: "GH_TOKEN",
  pnpmStore: "pnpm_config_store_dir",
} as const;

type Setting = keyof typeof names;

/** Which Nix cache Sign pushes to; empty runs the script without caches. */
type NixCacheProvider = "" | "cachix" | "namespace";

/** A workflow job's settings; a variable that is not set is "". */
export interface WorkflowEnv extends Readonly<Record<Setting, string>> {
  readonly nixCache: NixCacheProvider;
  /** The Namespace CLI; `nsc` unless the workflow names another. */
  readonly nsc: string;
  /** The nixcache proxy; `nixcache` unless the workflow names another. */
  readonly nixcache: string;
  /** The cache public key every reader checks signatures against. */
  readonly publicKey: string;
  /** The runner's temporary directory, or the system's outside a runner. */
  readonly temp: string;
  /** GitHub's REST API origin. */
  readonly githubApi: string;
  /** GitHub's web origin. */
  readonly githubServer: string;
  /** The job's whole environment, with GitHub's own variables. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /**
   * The environment for scripts and the commands Worker runs: everything
   * but which cache Sign uses, which they never learn.
   */
  readonly scriptEnvironment: Readonly<NodeJS.ProcessEnv>;
}

function isProvider(value: string): value is NixCacheProvider {
  return value === "" || value === "cachix" || value === "namespace";
}

/** The job's settings, read from `environment`. */
export function workflowEnv(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): WorkflowEnv {
  const get = (setting: Setting): string => environment[names[setting]] ?? "";
  // Object.entries widens the keys to string; they are `names`' own.
  const settings = Object.fromEntries(
    Object.keys(names).map((setting) => [setting, get(setting as Setting)]),
  ) as Record<Setting, string>;
  const nixCache = get("nixCache");
  if (!isProvider(nixCache))
    throw new Error(`Unknown ${names.nixCache} ${nixCache}`);
  const { [names.nixCache]: _provider, ...scriptEnvironment } = environment;
  return {
    ...settings,
    nixCache,
    nsc: get("nsc") || "nsc",
    nixcache: get("nixcache") || "nixcache",
    publicKey: get("publicKey").trim(),
    temp: get("runnerTemp") || tmpdir(),
    githubApi: get("githubApi") || "https://api.github.com",
    githubServer: get("githubServer") || "https://github.com",
    environment,
    scriptEnvironment,
  };
}

/** `setting`'s value; fails by the variable's name when a job needs it unset. */
export function required(env: WorkflowEnv, setting: Setting): string {
  const value = env[setting];
  if (value === "") throw new Error(`Missing ${names[setting]}`);
  return value;
}

/** The npm packages Build publishes: the workflow writes a JSON list of names. */
export function npmPackages(env: WorkflowEnv): readonly string[] {
  const packages: unknown = JSON.parse(required(env, "npmPackages"));
  if (
    !Array.isArray(packages) ||
    !packages.every((name) => typeof name === "string")
  )
    throw new Error(`${names.npmPackages} is not a JSON list of names`);
  return packages;
}
