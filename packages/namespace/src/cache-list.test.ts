import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import {
  checkGo,
  checkPnpm,
  checkTurbo,
  goReport,
  goSums,
  keySigner,
  parseReport,
  pnpmReport,
  rowHash,
  turboReport,
  updateList,
  verifyList,
} from "./cache-list.ts";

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
const report = (pnpm = {}, turbo = {}, go = {}) =>
  parseReport(JSON.stringify({ pnpm, turbo, go }));

it("accepts only a list main signed for this repository", () => {
  const signed = updateList(
    undefined,
    repository,
    "check",
    report({}, { ["a".repeat(16)]: "b".repeat(64) }),
    sign,
  );
  expect(verifyList(signed, repository, main.publicKey)?.sections).toEqual({
    check: { turbo: { ["a".repeat(16)]: "b".repeat(64) }, go: {} },
  });
  // Another repository's list, another key, or an edited list.
  expect(verifyList(signed, "quantile-co/handbook", main.publicKey)).toBe(
    undefined,
  );
  const other = keys("main-1");
  expect(
    verifyList(
      updateList(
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
  expect(verifyList(JSON.stringify(envelope), repository, main.publicKey)).toBe(
    undefined,
  );
  expect(verifyList("not json", repository, main.publicKey)).toBe(undefined);
});

it("replaces pnpm and only the reporting workflow's section", () => {
  const first = verifyList(
    updateList(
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
  const second = verifyList(
    updateList(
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
      check: { turbo: { ["a".repeat(16)]: "2".repeat(64) }, go: {} },
      test: { turbo: {}, go: { ["4".repeat(64)]: "5".repeat(64) } },
    },
  });
  // A report can't smuggle in malformed entries.
  expect(() => report({ "../x": "1".repeat(64) })).toThrow("Invalid");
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
