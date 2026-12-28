// Namespace's artifact store, through nsc. The runner's own Namespace
// identity reads and writes both areas; a login acts with its keychain.
import type { Command } from "@quantile-co/factory-runner/types/execution.ts";
import type { Login } from "@quantile-co/factory-runner/types/login.ts";
import type { ArtifactStore } from "../services/artifact-store.ts";
import type { Area } from "../types/artifact-key.ts";

export class NamespaceArtifactStore implements ArtifactStore {
  readonly #nsc: Command;
  readonly #keychain: string | undefined;

  constructor(nsc: Command, keychain?: string) {
    this.#nsc = nsc;
    this.#keychain = keychain;
  }

  download(area: Area, key: string, file: string): boolean {
    try {
      this.#nsc(
        ["artifact", "download", key, file, "--namespace", area],
        this.#keychain,
      );
      return true;
    } catch (error) {
      // execFileSync's errors carry the child's output.
      const { stdout, stderr } = error as {
        stdout?: string;
        stderr?: string;
      };
      if (`${stdout}${stderr}`.includes("not found in namespace")) return false;
      throw new Error(`Could not download ${key} from ${area}`);
    }
  }

  upload(area: Area, key: string, file: string, expires?: string): void {
    this.#nsc(
      [
        "artifact",
        "upload",
        file,
        key,
        "--namespace",
        area,
        ...(expires === undefined ? [] : ["--expires_in", expires]),
      ],
      this.#keychain,
    );
  }

  as(login: Login): ArtifactStore {
    return new NamespaceArtifactStore(this.#nsc, login.keychain);
  }
}
