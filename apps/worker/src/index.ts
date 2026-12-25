// Worker's one entry point, `index.ts <workflow> [arguments]`, run with a
// pinned Bun from the pinned Factory source, or compiled into the
// factory-worker binary. It is the only file that reads the job's
// environment: it builds the identity, the runner and the stores from
// GitHub's and the workflow's variables, then runs the named workflow's
// feature with them.
//   check|test [volume [nix] | sign]
//   build [--npm <directory>]... [--daemon <name>=<installable>]... [--ghcr <name>=<installable>]...
//   build volume [nix] | sign | push npm|vcr|ghcr
//   renovate [volume [nix]]
//   audit code-quality
import { tmpdir } from "node:os";
import { join } from "node:path";
import { namespaceArtifacts } from "@quantile-co/factory-shared/server/artifact/namespace";
import {
  cachix,
  cachixUrl,
} from "@quantile-co/factory-shared/server/cache/cachix";
import {
  namespaceNixCache,
  namespaceTurbo,
  startNixcache,
} from "@quantile-co/factory-shared/server/cache/namespace";
import { locations } from "@quantile-co/factory-shared/server/cache/volume";
import { ghcr } from "@quantile-co/factory-shared/server/registry/ghcr";
import { npm } from "@quantile-co/factory-shared/server/registry/npm";
import { vcr } from "@quantile-co/factory-shared/server/registry/vcr";
import {
  githubHost,
  githubIdentity,
  runEntryPoint,
  withWork,
} from "@quantile-co/factory-shared/server/runner/github";
import {
  namespaceCommand,
  namespaceLogin,
} from "@quantile-co/factory-shared/server/runner/namespace";
import { createRunner } from "@quantile-co/factory-shared/server/runner/runner";
import type { Caches, Context } from "./types.ts";

const features = {
  audit: async () => import("./features/audit/index.ts"),
  build: async () => import("./features/build/index.ts"),
  check: async () => import("./features/check/index.ts"),
  renovate: async () => import("./features/renovate/index.ts"),
  test: async () => import("./features/test/index.ts"),
};

const env = process.env;
const get = (name: string) => env[name] ?? "";
const required = (name: string) => {
  const value = get(name);
  if (value === "") throw new Error(`Missing ${name}`);
  return value;
};

async function context(
  args: readonly string[],
  signal: AbortSignal,
  work: string,
): Promise<Context> {
  // Scripts and the commands Worker runs never learn which cache Sign uses.
  const environment = { ...env };
  delete environment.QUANTILE_FACTORY_NIX_CACHE;
  const identity = githubIdentity(env);
  const nsc = namespaceCommand(get("QUANTILE_FACTORY_NSC") || "nsc", work, env);
  const runner = createRunner({
    identity,
    work,
    environment,
    login: namespaceLogin(
      nsc,
      work,
      get("QUANTILE_FACTORY_NAMESPACE_TENANT"),
      identity,
    ),
    ...githubHost(env),
  });
  const provider = get("QUANTILE_FACTORY_NIX_CACHE");
  if (provider !== "" && provider !== "cachix" && provider !== "namespace")
    throw new Error(`Unknown QUANTILE_FACTORY_NIX_CACHE ${provider}`);
  const cachixCache = get("QUANTILE_FACTORY_CACHIX_CACHE") || identity.owner;
  const nixcache = {
    nixcache: get("QUANTILE_FACTORY_NIXCACHE") || "nixcache",
    persisted: get("NSC_CACHE_PATH"),
    environment: { ...environment, XDG_CONFIG_HOME: work, TMPDIR: work },
  };
  const caches: Caches = {
    provider,
    publicKey: get("QUANTILE_FACTORY_PUBLIC_KEY").trim(),
    trustedKeys: get("QUANTILE_FACTORY_TRUSTED_KEYS"),
    staticNix: join(get("RUNNER_TEMP"), "nix-static"),
    unsigned: get("QUANTILE_FACTORY_UNSIGNED_DIR"),
    unsignedSha256: get("QUANTILE_FACTORY_UNSIGNED_SHA256"),
    signingVaultObject: get("QUANTILE_FACTORY_SIGNING_VAULT_OBJECT"),
    locations: locations(env, identity.workspace),
    substituters: ["https://cache.nixos.org", cachixUrl(cachixCache)],
    turbo: (duration) => namespaceTurbo(nsc, duration),
    startNix: async (stop) =>
      startNixcache({ ...nixcache, directory: join(work, "nixcache") }, stop),
    nix: () =>
      provider === "namespace"
        ? namespaceNixCache({
            ...nixcache,
            directory: join(work, "nixcache-push"),
          })
        : cachix(cachixCache, async () =>
            (await runner.login("namespace-cachix")).reveal(
              required("QUANTILE_FACTORY_CACHIX_VAULT_OBJECT"),
            ),
          ),
  };
  const skopeo = () => ({
    skopeo: required("QUANTILE_FACTORY_SKOPEO"),
    work,
    environment,
  });
  return {
    args,
    signal,
    runner,
    artifacts: namespaceArtifacts(nsc),
    caches,
    github: {
      api: get("GITHUB_API_URL") || "https://api.github.com",
      server: get("GITHUB_SERVER_URL") || "https://github.com",
      token: get("GH_TOKEN"),
    },
    pushHashes: get("QUANTILE_FACTORY_PUSH_HASHES"),
    registry: (kind) =>
      kind === "npm"
        ? npm({
            npm: required("QUANTILE_FACTORY_NPM"),
            // The workflow generator writes this as a JSON list of names.
            packages: JSON.parse(
              required("QUANTILE_FACTORY_NPM_PACKAGES"),
            ) as string[],
            work,
            environment: env,
          })
        : kind === "vcr"
          ? vcr({
              ...skopeo(),
              team: {
                id: required("QUANTILE_FACTORY_VERCEL_TEAM_ID"),
                slug: required("QUANTILE_FACTORY_VERCEL_TEAM_SLUG"),
              },
              project: required("QUANTILE_FACTORY_VERCEL_PROJECT"),
              token: async () => identity.token(),
            })
          : ghcr({
              ...skopeo(),
              owner: identity.owner,
              token: required("GH_TOKEN"),
            }),
    temp: get("RUNNER_TEMP") || tmpdir(),
    environment,
  };
}

const [workflow = "", ...args] = process.argv.slice(2);
await runEntryPoint(async (signal) => {
  if (!Object.hasOwn(features, workflow))
    throw new Error(
      `Usage: index.ts ${Object.keys(features).join("|")} [arguments]`,
    );
  // Object.hasOwn above proved workflow is one of these keys.
  const { main } = await features[workflow as keyof typeof features]();
  await withWork(get("RUNNER_TEMP") || tmpdir(), async (work) =>
    main(await context(args, signal, work)),
  );
});
