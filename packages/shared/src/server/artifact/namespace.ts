// Namespace's artifact store, through nsc. The runner's own Namespace
// identity reads and writes both areas; a login acts with its keychain.
import type { Command } from "../runner/types.ts";
import type { ArtifactStore } from "./types.ts";

export function namespaceArtifacts(
  nsc: Command,
  keychain?: string,
): ArtifactStore {
  return {
    download: (area, key, file) => {
      try {
        nsc(["artifact", "download", key, file, "--namespace", area], keychain);
        return true;
      } catch (error) {
        // execFileSync's errors carry the child's output.
        const { stdout, stderr } = error as {
          stdout?: string;
          stderr?: string;
        };
        if (`${stdout}${stderr}`.includes("not found in namespace"))
          return false;
        throw new Error(`Could not download ${key} from ${area}`);
      }
    },
    upload: (area, key, file, expires) => {
      nsc(
        [
          "artifact",
          "upload",
          file,
          key,
          "--namespace",
          area,
          ...(expires === undefined ? [] : ["--expires_in", expires]),
        ],
        keychain,
      );
    },
    as: (login) => namespaceArtifacts(nsc, login.keychain),
  };
}
