// Namespace's Turbo cache: a short-lived token nsc issues with the runner's
// own Namespace identity, and the uploads Sign signs.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "@quantile-co/factory-runner/types/execution.ts";
import type { Signer } from "../services/signer.ts";
import type { TurboAccess, TurboRemote } from "../services/turbo-remote.ts";
import { turboMessage } from "../types/manifest.ts";
import { entries, isFile } from "./node-volume.ts";

export class NamespaceTurboRemote implements TurboRemote {
  readonly #nsc: Command;

  constructor(nsc: Command) {
    this.#nsc = nsc;
  }

  access(duration: string): TurboAccess {
    // nsc's JSON output has these fields; the check below rejects missing ones.
    const setup = JSON.parse(
      this.#nsc([
        "cache",
        "turborepo",
        "setup",
        "--team",
        "main",
        "--token_duration",
        duration,
        "-o",
        "json",
      ]),
    ) as Partial<TurboAccess>;
    const { api = "", team = "", token = "" } = setup;
    if (api === "" || team === "" || token === "")
      throw new Error("Namespace returned no Turbo cache token");
    return { api, team, token };
  }

  async push(directory: string, signer: Signer): Promise<number> {
    const hashes = entries(directory).filter((name) =>
      /^[0-9A-Za-z_-]+$/.test(name),
    );
    if (hashes.length === 0) return 0;
    const access = this.access("1h");
    for (const hash of hashes) {
      const body = readFileSync(join(directory, hash));
      const headers: Record<string, string> = {
        Authorization: `Bearer ${access.token}`,
        "Content-Type": "application/octet-stream",
        "x-artifact-tag": signer.sign(
          turboMessage(access.team, hash, signer.digest(body)),
        ),
      };
      const duration = join(directory, `${hash}.duration`);
      if (isFile(duration))
        headers["x-artifact-duration"] = readFileSync(duration, "utf8").trim();
      const url = new URL(
        `${access.api.replace(/\/+$/, "")}/v8/artifacts/${hash}`,
      );
      url.searchParams.set("slug", access.team);
      const response = await fetch(url, {
        method: "PUT",
        headers,
        body: new Uint8Array(body),
      });
      if (!response.ok)
        throw new Error(`Turbo upload of ${hash} failed (${response.status})`);
    }
    return hashes.length;
  }
}
