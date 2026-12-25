// Main's Sign job for every workflow whose job runs repository code: it
// fetches that job's unsigned file and checks it against the SHA-256 the job
// passed. It then reveals the cache signing key with the job's GitHub OIDC
// token, signs the Turbo artifacts and Nix narinfos, and pushes them to the
// Turbo cache and to Cachix or the Namespace Nix cache. Finally it signs the
// job's report of the pnpm, Turbo, Go and uv entries it used into the
// repository's cache manifest, which the volume check trusts. It never
// checks out or runs repository code.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { manifestKey } from "@quantile-co/factory-shared/server/artifact/types";
import { readUnsigned } from "@quantile-co/factory-shared/server/artifact/unsigned";
import { keySigner } from "@quantile-co/factory-shared/server/cache/key";
import {
  entries,
  parseReport,
  updateManifest,
} from "@quantile-co/factory-shared/server/cache/manifest";
import {
  field,
  narinfos,
  published,
} from "@quantile-co/factory-shared/server/cache/nix";
import { pushTurbo } from "@quantile-co/factory-shared/server/cache/turbo";
import type {
  NarInfo,
  Signer,
} from "@quantile-co/factory-shared/server/cache/types";
import type { Context } from "../../types.ts";
import { downloadManifest } from "./handleCheckJob.ts";

// The job leaves out paths the substituters already serve, but any branch
// can write the unsigned area, so check again.
async function unpublished(
  context: Context,
  infos: readonly NarInfo[],
): Promise<NarInfo[]> {
  const hash = (info: NarInfo) =>
    field(info, "StorePath").slice("/nix/store/".length, 43);
  const served = await published(infos.map(hash), context.caches.substituters);
  return infos.filter((info) => !served.has(hash(info)));
}

// Main's report replaces the pnpm rows and this workflow's section of the
// signed manifest. Sign jobs run one at a time, so none loses another's update.
function signManifest(
  context: Context,
  unsigned: string,
  signer: Signer,
): void {
  const { artifacts, runner } = context;
  const { repository, workflow } = runner.identity;
  const file = join(runner.work, "cache.json");
  writeFileSync(
    file,
    updateManifest(
      downloadManifest(context),
      repository,
      workflow,
      parseReport(readFileSync(join(unsigned, "report.json"), "utf8")),
      signer,
    ),
  );
  artifacts.upload("signed", manifestKey(repository), file);
  console.log(`Signed the ${workflow} section of the cache manifest.`);
}

/** Sign the caches; returns the unpacked unsigned file's directory. */
export async function handleSignJob(context: Context): Promise<string> {
  const { caches, runner, artifacts } = context;
  const unsigned = join(runner.work, "unpacked");
  const { repository, run } = runner.identity;
  readUnsigned(
    artifacts,
    repository,
    run,
    unsigned,
    caches.unsignedSha256,
    runner.work,
  );
  const nixDirectory = join(unsigned, "nix");
  const infos = await unpublished(context, narinfos(nixDirectory));
  const turbo = join(unsigned, "turbo");
  const report = existsSync(join(unsigned, "report.json"));
  const nix = caches.nix();
  let signer: Signer | undefined;
  if (report || entries(turbo).length > 0 || (nix.signs && infos.length > 0)) {
    if (caches.publicKey === "")
      throw new Error("Missing the cache public key");
    const login = await runner.login("namespace-nix-signing");
    signer = keySigner(
      login.reveal(caches.signingVaultObject),
      caches.publicKey,
    );
  }
  const artifactCount =
    signer === undefined || entries(turbo).length === 0
      ? 0
      : await pushTurbo(turbo, caches.turbo("1h"), signer);
  if (infos.length > 0) await nix.push(nixDirectory, infos, signer);
  console.log(
    `Pushed ${artifactCount} Turbo artifacts and ${infos.length} Nix paths to ${caches.provider}.`,
  );
  if (signer !== undefined && report) signManifest(context, unsigned, signer);
  return unsigned;
}
