// Cachix, the Nix cache for public repositories. Cachix signs uploads with
// its own key, so narinfos go up unsigned; Sign reveals the push token from
// the runner provider's Vault.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./manifest.ts";
import { field, references } from "./nix.ts";
import type { NarInfo, NixCache } from "./types.ts";

/** `cache`'s substituter URL. */
export function cachixUrl(cache: string): string {
  if (!/^[\w-]+$/.test(cache)) throw new Error("Invalid Cachix cache");
  return `https://${cache}.cachix.org`;
}

/** Cachix's `cache`, pushing with the token `token` returns. */
export function cachix(cache: string, token: () => Promise<string>): NixCache {
  cachixUrl(cache);
  return {
    signs: false,
    push: async (directory, infos) =>
      pushCachix(directory, infos, cache, await token()),
  };
}

// This follows the multipart upload that `cachix push` uses.
async function pushCachix(
  directory: string,
  infos: readonly NarInfo[],
  cache: string,
  token: string,
): Promise<void> {
  const api = `https://app.cachix.org/api/v1/cache/${cache}`;
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${api}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `Cachix ${path.split("?")[0]} failed (${response.status})`,
      );
    const text = await response.text();
    return text === "" ? undefined : JSON.parse(text);
  };
  const chunk = 32 * 1024 * 1024;
  for (const info of infos) {
    const nar = field(info, "URL");
    const compression = field(info, "Compression");
    if (compression !== "xz") throw new Error(`${nar} is not xz`);
    const body = readFileSync(join(directory, nar));
    // Cachix's multipart API documents these response fields.
    const { narId, uploadId } = (await call(
      "multipart-nar?compression=xz",
    )) as { narId: string; uploadId: string };
    const query = `uploadId=${encodeURIComponent(uploadId)}`;
    const parts: { partNumber: number; eTag: string }[] = [];
    for (let offset = 0, partNumber = 1; offset < body.length; partNumber++) {
      const part = body.subarray(offset, offset + chunk);
      offset += part.length;
      const contentMD5 = createHash("md5").update(part).digest("base64");
      // Cachix's multipart API documents this response field.
      const { uploadUrl } = (await call(
        `multipart-nar/${narId}?${query}&partNumber=${partNumber}`,
        { contentMD5 },
      )) as { uploadUrl: string };
      const response = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-MD5": contentMD5,
        },
        body: new Uint8Array(part),
      });
      const eTag = response.headers.get("etag");
      if (!response.ok || eTag === null)
        throw new Error(`Cachix part upload failed (${response.status})`);
      parts.push({ partNumber, eTag });
    }
    const storePath = field(info, "StorePath").slice("/nix/store/".length);
    const deriver = info.fields.get("Deriver");
    await call(`multipart-nar/${narId}/complete?${query}`, {
      parts,
      narInfoCreate: {
        cStoreHash: storePath.slice(0, 32),
        cStoreSuffix: storePath.slice(33),
        cNarHash: field(info, "NarHash"),
        cNarSize: Number(field(info, "NarSize")),
        cFileHash: sha256(body),
        cFileSize: statSync(join(directory, nar)).size,
        cReferences: references(info),
        cDeriver: deriver ?? "unknown-deriver",
        cSig: null,
        cCa: info.fields.get("CA") ?? null,
      },
    });
  }
}
