// After main's job: Sign checks what the job left, reveals the cache signing
// key with its GitHub OIDC token, signs the Turbo artifacts and Nix narinfos
// and pushes them, then signs the job's report into the repository's cache
// manifest, which the volume check trusts. Sign never checks out or runs
// repository code.
import type { Runner } from "@quantile-co/factory-runner/services/runner.ts";
import {
  type Envelope,
  type Manifest,
  manifestMessage,
  parseReport,
  type Report,
} from "../types/manifest.ts";
import { parseNarinfo, referencesFirst, storeHash } from "../types/narinfo.ts";
import type { BinaryCache } from "./binary-cache.ts";
import type { Signer } from "./signer.ts";
import type { TurboRemote } from "./turbo-remote.ts";
import { verifyManifest } from "./verify.ts";
import type { Volume } from "./volume.ts";

export interface SignDeps {
  readonly runner: Runner;
  readonly volume: Volume;
  readonly binaryCache: BinaryCache;
  /**
   * The store path hashes among `hashes` that a substituter already serves,
   * so nobody uploads or signs them again.
   */
  readonly published: (hashes: readonly string[]) => Promise<Set<string>>;
  readonly turboRemote: TurboRemote;
  /** The cache public key; signing without one fails. */
  readonly publicKey: string;
  /** The Vault object that holds the cache signing key. */
  readonly signingVaultObject: string;
  /** The signing key `secret` as a Signer. */
  readonly signer: (secret: string) => Signer;
  /**
   * Main's manifest as stored, or undefined if there is none. Any other
   * failure to fetch it throws, so Sign never drops other workflows'
   * sections because of a network error.
   */
  readonly readManifest: () => string | undefined;
  readonly writeManifest: (text: string) => void;
  /** Where the Nix paths go, for the log, such as `cachix`. */
  readonly destination: string;
  readonly log: (message: string) => void;
}

/**
 * Sign's new manifest: main's latest report replaces the pnpm rows, which
 * every workflow installs from the same lockfile, and this workflow's
 * section. Other workflows' sections stay as their own Sign jobs left them.
 */
export function updateManifest(
  signer: Signer,
  previous: Manifest | undefined,
  repository: string,
  workflow: string,
  report: Report,
): string {
  const manifest: Manifest = {
    pnpm: report.pnpm,
    sections: {
      ...previous?.sections,
      [workflow]: { turbo: report.turbo },
    },
  };
  const list = JSON.stringify(manifest);
  const envelope: Envelope = {
    repository,
    list,
    signature: signer.sign(manifestMessage(repository, signer.digest(list))),
  };
  return `${JSON.stringify(envelope)}\n`;
}

/**
 * Sign what main's job left in `unsigned`, the unpacked unsigned file, which
 * the caller has already checked against the SHA-256 the job passed.
 */
export async function sign(deps: SignDeps, unsigned: string): Promise<void> {
  const { runner, volume, binaryCache, turboRemote, log } = deps;
  const nix = `${unsigned}/nix`;
  const left = referencesFirst(
    volume
      .list(nix)
      .filter((name) => name.endsWith(".narinfo"))
      .map((name) => parseNarinfo(name, volume.read(`${nix}/${name}`) ?? "")),
  );
  // The job leaves out paths the substituters already serve, but any branch
  // can write the unsigned area, so check again.
  const served = await deps.published(left.map(storeHash));
  const infos = left.filter((info) => !served.has(storeHash(info)));
  const turbo = `${unsigned}/turbo`;
  const artifacts = volume.list(turbo).length;
  const report = volume.read(`${unsigned}/report.json`);
  let signer: Signer | undefined;
  if (
    report !== undefined ||
    artifacts > 0 ||
    (binaryCache.signs && infos.length > 0)
  ) {
    if (deps.publicKey === "") throw new Error("Missing the cache public key");
    const login = await runner.login("namespace-nix-signing");
    signer = deps.signer(login.reveal(deps.signingVaultObject));
  }
  const pushed =
    signer === undefined || artifacts === 0
      ? 0
      : await turboRemote.push(turbo, signer);
  if (infos.length > 0) await binaryCache.push(nix, infos, signer);
  log(
    `Pushed ${pushed} Turbo artifacts and ${infos.length} Nix paths to ${deps.destination}.`,
  );
  if (signer === undefined || report === undefined) return;
  // Main's report replaces the pnpm rows and this workflow's section. Sign
  // jobs run one at a time, so none loses another's update.
  const { repository, workflow } = runner.identity;
  const stored = deps.readManifest();
  deps.writeManifest(
    updateManifest(
      signer,
      stored === undefined
        ? undefined
        : verifyManifest(signer, stored, repository),
      repository,
      workflow,
      parseReport(report),
    ),
  );
  log(`Signed the ${workflow} section of the cache manifest.`);
}
