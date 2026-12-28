import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { checkNix } from "./nix-cache.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+w", root]);
    rmSync(root, { recursive: true });
  }
});
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), "factory-caches-"));
  roots.push(root);
  return root;
}
function sha(algorithm: string, data: string | Buffer): string {
  return createHash(algorithm).update(data).digest("hex");
}

// A branch can plant anything on the volume's /nix. The check must keep only
// what a trusted key signed or what matches its content address, and drop
// the rest with everything that refers to it.
it("deletes unsigned and tampered Nix paths from the cache volume", () => {
  const volume = temporary();
  const nixBin = execFileSync("bash", ["-c", "command -v nix"], {
    encoding: "utf8",
  }).trim();
  const nix = (...args: string[]) =>
    execFileSync(nixBin, ["--store", `local?root=${volume}`, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        ...process.env,
        NIX_CONFIG:
          "experimental-features = nix-command\nbuild-users-group =\nsandbox = false\nsubstituters =",
      },
    }).trim();
  // Building in a diverted store needs kernel namespaces, which Namespace
  // runners lack, so write each path and register it by hand.
  const add = (
    hash: string,
    name: string,
    text: string,
    ...references: string[]
  ) => {
    const path = `/nix/store/${hash}-${name}`;
    mkdirSync(join(volume, "nix/store"), { recursive: true });
    writeFileSync(join(volume, path), text);
    const nar = execFileSync(nixBin, [
      "--extra-experimental-features",
      "nix-command",
      "nar",
      "pack",
      join(volume, path),
    ]);
    execFileSync(
      join(nixBin, "../nix-store"),
      [
        "--store",
        `local?root=${volume}`,
        "--register-validity",
        "--hash-given",
      ],
      {
        input: [
          path,
          `sha256:${sha("sha256", nar)}`,
          nar.length,
          "",
          references.length,
          ...references,
          "",
        ].join("\n"),
        stdio: ["pipe", "ignore", "inherit"],
        env: { ...process.env, NIX_CONFIG: "build-users-group =" },
      },
    );
    return path;
  };
  const key = join(volume, "key");
  writeFileSync(key, nix("key", "generate-secret", "--key-name", "main-1"));
  const publicKey = execFileSync(nixBin, ["key", "convert-secret-to-public"], {
    input: readFileSync(key),
    encoding: "utf8",
  }).trim();
  const signed = add("0".repeat(32), "signed", "kept\n");
  nix("store", "sign", "--key-file", key, signed);
  const planted = add("1".repeat(32), "nix-2.35.6", "planted\n");
  // Signed, but it refers to the unsigned path, so it must go too.
  const dependent = add("2".repeat(32), "uses-it", `${planted}\n`, planted);
  nix("store", "sign", "--key-file", key, dependent);
  writeFileSync(join(volume, "good.txt"), "good\n");
  const content = nix("store", "add-file", join(volume, "good.txt"));
  writeFileSync(join(volume, "bad.txt"), "bad\n");
  const tampered = nix("store", "add-file", join(volume, "bad.txt"));
  chmodSync(join(volume, "nix/store"), 0o755);
  chmodSync(join(volume, tampered), 0o644);
  writeFileSync(join(volume, tampered), "evil\n");
  // Rewrite its database row to match, so only the content-address check
  // can tell: verify accepts an unsigned path that claims a content address.
  const nar = execFileSync(nixBin, ["nar", "pack", join(volume, tampered)]);
  const db = new DatabaseSync(join(volume, "nix/var/nix/db/db.sqlite"));
  db.prepare("update ValidPaths set hash = ?, narSize = ? where path = ?").run(
    `sha256:${sha("sha256", nar)}`,
    nar.length,
    tampered,
  );
  db.close();
  // A copy of nix the database doesn't list, which the installer would
  // adopt, and a profile pointing at it.
  const untracked = "/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-nix-2.35.6";
  mkdirSync(join(volume, untracked, "bin"), { recursive: true });
  const profile = join(volume, "nix/var/nix/profiles/default");
  mkdirSync(join(profile, ".."), { recursive: true });
  symlinkSync(untracked, profile);
  const output = checkNix(volume, nixBin, publicKey, temporary());
  expect(output).toContain(
    `Deleting 2 untrusted paths and every path that refers to them:\n  ${planted}\n  ${tampered}`,
  );
  expect(output).toContain("Nix store on the volume verified: 2 paths kept.");
  for (const path of [signed, content])
    expect(existsSync(join(volume, path)), path).toBe(true);
  for (const path of [planted, dependent, tampered, untracked])
    expect(existsSync(join(volume, path)), path).toBe(false);
  expect(() => lstatSync(profile)).toThrow();
  // A store that still fails, here a listed path whose file is gone, is
  // cleared whole.
  rmSync(join(volume, signed));
  expect(checkNix(volume, nixBin, publicKey, temporary())).toContain(
    "still fails verification; cleared /nix",
  );
  expect(readdirSync(join(volume, "nix"))).toEqual([]);
  // With no database there is nothing to trust.
  mkdirSync(join(volume, "nix/store/x"), { recursive: true });
  expect(checkNix(volume, nixBin, publicKey, temporary())).toBe(
    "No Nix database on the volume; cleared /nix.",
  );
  expect(readdirSync(join(volume, "nix"))).toEqual([]);
});
