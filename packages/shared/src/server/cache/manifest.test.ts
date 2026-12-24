import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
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
import { checkGo, goReport, goSums } from "./go.ts";
import { keySigner } from "./key.ts";
import { parseReport, updateManifest, verifyManifest } from "./manifest.ts";
import { checkNix } from "./nix.ts";
import { checkPnpm, pnpmReport, rowHash } from "./pnpm.ts";
import { checkTurbo, turboReport } from "./turbo.ts";
import { checkUv, uvReport } from "./uv.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+w", root]);
    rmSync(root, { recursive: true });
  }
});
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), "factory-cache-list-"));
  roots.push(root);
  return root;
}
function sha(algorithm: string, data: string | Buffer): string {
  return createHash(algorithm).update(data).digest("hex");
}
// A Nix-style key pair: name:base64(seed and public key), name:base64(key).
function keys(name: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const d = Buffer.from(
    privateKey.export({ format: "jwk" }).d ?? "",
    "base64url",
  );
  const x = Buffer.from(
    publicKey.export({ format: "jwk" }).x ?? "",
    "base64url",
  );
  return {
    publicKey: `${name}:${x.toString("base64")}`,
    secret: `${name}:${Buffer.concat([d, x]).toString("base64")}`,
  };
}
const main = keys("main-1");
const sign = keySigner(main.secret, main.publicKey);
const repository = "quantile-co/factory";
const report = (pnpm = {}, turbo = {}, go = {}, uv = {}) =>
  parseReport(JSON.stringify({ pnpm, turbo, go, uv }));

it("accepts only a list main signed for this repository", () => {
  const signed = updateManifest(
    undefined,
    repository,
    "check",
    report({}, { ["a".repeat(16)]: "b".repeat(64) }),
    sign,
  );
  expect(verifyManifest(signed, repository, main.publicKey)?.sections).toEqual({
    check: { turbo: { ["a".repeat(16)]: "b".repeat(64) }, go: {}, uv: {} },
  });
  // Another repository's list, another key, or an edited list.
  expect(verifyManifest(signed, "quantile-co/handbook", main.publicKey)).toBe(
    undefined,
  );
  const other = keys("main-1");
  expect(
    verifyManifest(
      updateManifest(
        undefined,
        repository,
        "check",
        report(),
        keySigner(other.secret, other.publicKey),
      ),
      repository,
      main.publicKey,
    ),
  ).toBe(undefined);
  const envelope = JSON.parse(signed);
  envelope.list = envelope.list.replace("b".repeat(64), "c".repeat(64));
  expect(
    verifyManifest(JSON.stringify(envelope), repository, main.publicKey),
  ).toBe(undefined);
  expect(verifyManifest("not json", repository, main.publicKey)).toBe(
    undefined,
  );
});

it("replaces pnpm and only the reporting workflow's section", () => {
  const first = verifyManifest(
    updateManifest(
      undefined,
      repository,
      "check",
      report(
        { "sha512-AA==\told@1.0.0": "1".repeat(64) },
        { ["a".repeat(16)]: "2".repeat(64) },
      ),
      sign,
    ),
    repository,
    main.publicKey,
  );
  const second = verifyManifest(
    updateManifest(
      first,
      repository,
      "test",
      report(
        { "sha512-BB==\tnew@1.0.0": "3".repeat(64) },
        {},
        { ["4".repeat(64)]: "5".repeat(64) },
      ),
      sign,
    ),
    repository,
    main.publicKey,
  );
  expect(second).toEqual({
    pnpm: { "sha512-BB==\tnew@1.0.0": "3".repeat(64) },
    sections: {
      check: { turbo: { ["a".repeat(16)]: "2".repeat(64) }, go: {}, uv: {} },
      test: { turbo: {}, go: { ["4".repeat(64)]: "5".repeat(64) }, uv: {} },
    },
  });
  // A report can't smuggle in malformed entries.
  expect(() => report({ "../x": "1".repeat(64) })).toThrow("Invalid");
  expect(() =>
    report({}, {}, {}, { "wheels-v6/../x": "1".repeat(64) }),
  ).toThrow("Invalid");
});

// pnpm 12's index: msgpackr records, keyed by integrity and package.
const row = (checkedAt: number) =>
  Buffer.from([
    // Record 0x40 with keys checkedAt and name.
    0xd4,
    0x72,
    0x40,
    0x92,
    0xa9,
    ...Buffer.from("checkedAt"),
    0xa4,
    ...Buffer.from("name"),
    // checkedAt as a uint32, then name "a".
    0xce,
    0,
    0,
    0,
    checkedAt,
    0xa1,
    0x61,
  ]);
function store(root: string, rows: Record<string, Buffer>) {
  const directory = join(root, "store", "v11");
  mkdirSync(join(directory, "files"), { recursive: true });
  const db = new DatabaseSync(join(directory, "index.db"));
  db.exec(
    "CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID; CREATE TABLE package_index_alias (key TEXT PRIMARY KEY, target TEXT NOT NULL) WITHOUT ROWID",
  );
  for (const [key, data] of Object.entries(rows))
    db.prepare("INSERT INTO package_index VALUES (?, ?)").run(key, data);
  return { store: join(root, "store"), db };
}
function storeFile(storeDir: string, content: string, suffix = ""): string {
  const digest = sha("sha512", content);
  const folder = join(storeDir, "v11", "files", digest.slice(0, 2));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${digest.slice(2)}${suffix}`);
  writeFileSync(path, content);
  return path;
}

it("hashes pnpm rows without checkedAt and keeps only listed rows and honest files", () => {
  expect(rowHash(row(1))).toBe(rowHash(row(2)));
  expect(rowHash(Buffer.from([0xc1]))).toBe(undefined);
  const root = temporary();
  const listedKey = "sha512-AA==\ta@1.0.0";
  const { store: dir, db } = store(root, {
    [listedKey]: row(1),
    "sha512-BB==\tb@1.0.0": row(1),
    "sha512-CC==\tc@1.0.0": row(1),
  });
  // A trigger a branch planted to re-add what the check deletes.
  db.exec(
    "CREATE TRIGGER planted AFTER DELETE ON package_index BEGIN INSERT INTO package_index_alias VALUES (old.key, 'x'); END",
  );
  db.close();
  const listed = pnpmReport(
    dir,
    `packages:\n  a@1.0.0:\n    resolution: {integrity: sha512-AA==}\n`,
  );
  expect(Object.keys(listed)).toEqual([listedKey]);
  const honest = storeFile(dir, "honest", "-exec");
  const forged = storeFile(dir, "forged");
  writeFileSync(forged, "changed");
  writeFileSync(join(dir, "v11", "files", "zz"), "planted");
  // Main later saw row b with a different body, so the volume's b is stale.
  const result = checkPnpm(dir, {
    ...listed,
    "sha512-BB==\tb@1.0.0": "9".repeat(64),
  });
  expect(result).toEqual({ rows: 1, deletedFiles: 2 });
  expect(existsSync(honest)).toBe(true);
  expect(existsSync(forged)).toBe(false);
  const after = new DatabaseSync(join(dir, "v11", "index.db"), {
    readOnly: true,
  });
  expect(after.prepare("select key from package_index").all()).toEqual([
    { key: listedKey },
  ]);
  expect(
    after
      .prepare("select name from sqlite_master where type = 'trigger'")
      .all(),
  ).toEqual([]);
  after.close();
});

it("keeps only listed Turbo bodies and rewrites their metadata", () => {
  const root = temporary();
  const cache = join(root, "cache");
  const runs = join(root, "runs");
  mkdirSync(cache);
  mkdirSync(runs);
  const [kept, stale, unlisted] = ["a", "b", "c"].map((c) => c.repeat(16));
  for (const hash of [kept, stale, unlisted]) {
    writeFileSync(join(cache, `${hash}.tar.zst`), `body ${hash}`);
    writeFileSync(join(cache, `${hash}-meta.json`), "planted");
  }
  writeFileSync(
    join(runs, "run.json"),
    JSON.stringify({
      tasks: [{ hash: kept }, { hash: stale }, { hash: "d".repeat(16) }],
    }),
  );
  const listed = turboReport(cache, runs);
  expect(listed).toEqual({
    [kept]: sha("sha256", `body ${kept}`),
    [stale]: sha("sha256", `body ${stale}`),
  });
  writeFileSync(join(cache, `${stale}.tar.zst`), "replaced by a branch");
  expect(checkTurbo(cache, listed)).toEqual({ kept: 1, deleted: 2 });
  expect(readdirSync(cache).sort()).toEqual([
    `${kept}-meta.json`,
    `${kept}.tar.zst`,
  ]);
  expect(
    JSON.parse(readFileSync(join(cache, `${kept}-meta.json`), "utf8")),
  ).toEqual({
    hash: kept,
    duration: 0,
  });
});

// go.sum's h1 hash of a module directory and of its go.mod.
function h1(files: Record<string, string>): string {
  const summary = Object.keys(files)
    .sort()
    .map((name) => `${sha("sha256", files[name] ?? "")}  ${name}\n`)
    .join("");
  return `h1:${createHash("sha256").update(summary).digest("base64")}`;
}

it("keeps Go actions main listed and modules that match go.sum", () => {
  const root = temporary();
  const gocache = join(root, "go-build");
  const modcache = join(root, "mod");
  const action = (id: string, output: string) => {
    mkdirSync(join(gocache, id.slice(0, 2)), { recursive: true });
    writeFileSync(
      join(gocache, id.slice(0, 2), `${id}-a`),
      `v1 ${id} ${output}                   3  1\n`,
    );
  };
  const output = (content: string) => {
    const id = sha("sha256", content);
    mkdirSync(join(gocache, id.slice(0, 2)), { recursive: true });
    writeFileSync(join(gocache, id.slice(0, 2), `${id}-d`), content);
    return join(gocache, id.slice(0, 2), `${id}-d`);
  };
  const good = output("out");
  const forged = output("forged");
  writeFileSync(forged, "changed");
  const listedAction = "1".repeat(64);
  action(listedAction, sha("sha256", "out"));
  action("2".repeat(64), sha("sha256", "out"));
  writeFileSync(join(gocache, "README"), "readme");
  const listed = goReport(gocache);
  delete listed["2".repeat(64)];
  // A module path with a capital, which Go escapes as !b.
  const source = {
    "go.mod": "module example.com/Bar\n",
    "bar.go": "package bar\n",
  };
  const directory = join(modcache, "example.com", "!bar@v1.0.0");
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(source))
    writeFileSync(join(directory, name), content);
  chmodSync(directory, 0o555);
  const evil = join(modcache, "example.com", "evil@v1.0.0");
  mkdirSync(evil, { recursive: true });
  writeFileSync(join(evil, "evil.go"), "package evil\n");
  const download = join(
    modcache,
    "cache",
    "download",
    "example.com",
    "!bar",
    "@v",
  );
  mkdirSync(download, { recursive: true });
  writeFileSync(join(download, "v1.0.0.mod"), source["go.mod"]);
  writeFileSync(join(download, "v1.0.0.zip"), "zip");
  const sums = goSums([
    `example.com/Bar v1.0.0 ${h1(Object.fromEntries(Object.entries(source).map(([name, content]) => [`example.com/Bar@v1.0.0/${name}`, content])))}\n` +
      `example.com/Bar v1.0.0/go.mod ${h1({ "go.mod": source["go.mod"] })}\n`,
  ]);
  writeFileSync(
    join(download, "v1.0.0.ziphash"),
    sums["example.com/!bar@v1.0.0"] ?? "",
  );
  expect(checkGo(gocache, modcache, listed, sums)).toEqual({ deleted: 4 });
  expect(existsSync(good)).toBe(true);
  expect(existsSync(forged)).toBe(false);
  expect(readdirSync(join(gocache, "11"))).toEqual([`${listedAction}-a`]);
  expect(readdirSync(join(gocache, "22"))).toEqual([]);
  expect(existsSync(join(gocache, "README"))).toBe(true);
  expect(existsSync(directory)).toBe(true);
  expect(existsSync(evil)).toBe(false);
  expect(readdirSync(download).sort()).toEqual([
    "v1.0.0.mod",
    "v1.0.0.ziphash",
  ]);
  // A file added to a verified module makes it fail go.sum.
  chmodSync(directory, 0o755);
  writeFileSync(join(directory, "extra.go"), "package bar\n");
  expect(checkGo(gocache, modcache, listed, sums).deleted).toBe(1);
  expect(existsSync(directory)).toBe(false);
});

// uv's cache as `uv sync` leaves it: an unpacked wheel, the record that
// links to it, a built source distribution, and files uv rebuilds.
it("keeps only uv entries main listed, with the same contents", () => {
  const cache = join(temporary(), "uv");
  const file = (path: string, content: string) => {
    mkdirSync(join(cache, path, ".."), { recursive: true });
    writeFileSync(join(cache, path), content);
  };
  file("archive-v0/good/certifi/__init__.py", "clean\n");
  file("archive-v0/good/certifi-1.0.dist-info/RECORD", "record\n");
  file("archive-v0/other/pkg/__init__.py", "other\n");
  file("wheels-v6/pypi/certifi/1.0-py3-none-any.http", "sha256 of the wheel");
  symlinkSync(
    "../../../archive-v0/good",
    join(cache, "wheels-v6/pypi/certifi/1.0-py3-none-any"),
  );
  file("sdists-v9/pypi/docopt/0.6.2/rev/docopt-0.6.2-py3-none-any.whl", "whl");
  file("sdists-v9/pypi/docopt/0.6.2/rev/src/setup.py", "setup\n");
  file("simple-v24/pypi/certifi.rkyv", "index page");
  file("interpreter-v4/abc/def.msgpack", "interpreter");
  file("builds-v0/env/bin/python", "python");
  file("CACHEDIR.TAG", "tag");
  const listed = uvReport(cache);
  // The report lists each wheel whole and skips what uv rebuilds.
  expect(Object.keys(listed).sort()).toEqual([
    "CACHEDIR.TAG",
    "archive-v0/good",
    "archive-v0/other",
    "sdists-v9/pypi/docopt/0.6.2/rev/docopt-0.6.2-py3-none-any.whl",
    "wheels-v6/pypi/certifi/1.0-py3-none-any",
    "wheels-v6/pypi/certifi/1.0-py3-none-any.http",
  ]);
  delete listed["archive-v0/other"];
  // A branch edits a listed wheel, plants a new one and repoints a link.
  writeFileSync(
    join(cache, "archive-v0/good/certifi/__init__.py"),
    "PLANTED\n",
  );
  file("archive-v0/planted/evil.py", "evil\n");
  expect(checkUv(cache, listed)).toEqual({ kept: 4, deleted: 7 });
  expect(readdirSync(join(cache, "archive-v0"))).toEqual([]);
  expect(readdirSync(cache).sort()).toEqual([
    "CACHEDIR.TAG",
    "archive-v0",
    "sdists-v9",
    "wheels-v6",
  ]);
  expect(readdirSync(join(cache, "sdists-v9/pypi/docopt/0.6.2/rev"))).toEqual([
    "docopt-0.6.2-py3-none-any.whl",
  ]);
  // The same contents under a listed name pass, even after the edit.
  file("archive-v0/good/certifi/__init__.py", "clean\n");
  file("archive-v0/good/certifi-1.0.dist-info/RECORD", "record\n");
  expect(checkUv(cache, listed)).toEqual({ kept: 5, deleted: 0 });
  // A listed link that now points elsewhere is dropped.
  rmSync(join(cache, "wheels-v6/pypi/certifi/1.0-py3-none-any"));
  symlinkSync(
    "../../../archive-v0/planted",
    join(cache, "wheels-v6/pypi/certifi/1.0-py3-none-any"),
  );
  expect(checkUv(cache, listed)).toEqual({ kept: 4, deleted: 1 });
});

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
