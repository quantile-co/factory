// The Namespace Nix cache, for private repositories, reached through a local
// nixcache proxy with the runner's own Namespace identity. Sign pushes
// narinfos signed with the cache signing key; readers require it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BinaryCache } from "../services/binary-cache.ts";
import type { Signer } from "../services/signer.ts";
import { field, fingerprint, type NarInfo } from "../types/narinfo.ts";
import { type NixcacheProcess, startNixcache } from "./nixcache-proxy.ts";

/** The workspace's Nix cache; nixcache stores what it receives there. */
export class NamespaceBinaryCache implements BinaryCache {
  readonly signs = true;
  readonly #process: NixcacheProcess;

  constructor(process: NixcacheProcess) {
    this.#process = process;
  }

  async push(
    directory: string,
    infos: readonly NarInfo[],
    signer?: Signer,
  ): Promise<void> {
    if (signer === undefined)
      throw new Error("The Namespace Nix cache needs signed narinfos");
    const proxy = await startNixcache(this.#process);
    try {
      const put = async (
        path: string,
        body: string | Buffer,
        type: string,
      ): Promise<void> => {
        const response = await fetch(`${proxy.url}/${path}`, {
          method: "PUT",
          headers: { "Content-Type": type },
          body: typeof body === "string" ? body : new Uint8Array(body),
        });
        if (!response.ok)
          throw new Error(
            `Nix cache upload of ${path} failed (${response.status})`,
          );
      };
      for (const info of infos) {
        const nar = field(info, "URL");
        await put(
          nar,
          readFileSync(join(directory, nar)),
          "application/x-nix-nar",
        );
        await put(
          info.file,
          `${info.text.trimEnd()}\nSig: ${signer.sign(fingerprint(info))}\n`,
          "text/x-nix-narinfo",
        );
      }
    } finally {
      await proxy.stop();
    }
  }
}
