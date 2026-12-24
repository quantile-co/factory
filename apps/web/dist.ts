// Lay out the npm package in dist/: Next's standalone server with the
// packages it traced, so installing factory-web installs nothing else.
// Vercel builds without this; it runs only before Push > npm packs Web.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL(".", import.meta.url));
const standalone = join(web, ".next/standalone");
const dist = join(web, "dist");
const server = join(dist, "server");
// The workspace manifest has a name, version, license and engines.
const manifest = JSON.parse(
  readFileSync(join(web, "package.json"), "utf8"),
) as { name: string; version: string; license: string; engines: object };

execFileSync("next", ["build"], {
  cwd: web,
  env: { ...process.env, QUANTILE_FACTORY_WEB_STANDALONE: "1" },
  stdio: "inherit",
});
rmSync(dist, { recursive: true, force: true });
cpSync(join(standalone, "apps/web"), server, {
  recursive: true,
  filter: (source) => !source.endsWith("/apps/web/node_modules"),
});
cpSync(join(web, ".next/static"), join(server, ".next/static"), {
  recursive: true,
});
// pnpm keeps each traced package once under .pnpm/<id>/node_modules; flatten
// them into one node_modules, refusing two versions of the same package.
const modules = join(server, "node_modules");
const store = join(standalone, "node_modules/.pnpm");
for (const id of readdirSync(store)) {
  const within = join(store, id, "node_modules");
  if (!existsSync(within)) continue;
  for (const entry of readdirSync(within, { withFileTypes: true })) {
    const names = entry.name.startsWith("@")
      ? readdirSync(join(within, entry.name), { withFileTypes: true })
          .filter((scoped) => !scoped.isSymbolicLink())
          .map((scoped) => `${entry.name}/${scoped.name}`)
      : entry.isSymbolicLink()
        ? []
        : [entry.name];
    for (const name of names) {
      const target = join(modules, name);
      if (existsSync(target))
        throw new Error(`Next traced two copies of ${name}`);
      mkdirSync(join(target, ".."), { recursive: true });
      cpSync(join(within, name), target, { recursive: true });
    }
  }
}
rmSync(standalone, { recursive: true, force: true });
// Next's server.js has no shebang, so npm's bin starts it through this one.
writeFileSync(
  join(dist, "bin.js"),
  '#!/usr/bin/env node\nimport "./server/server.js";\n',
  { mode: 0o755 },
);
writeFileSync(
  join(dist, "package.json"),
  `${JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      license: manifest.license,
      description:
        "The factory GitHub App as Next's standalone server; run factory-web with PORT set.",
      type: "module",
      bin: { "factory-web": "bin.js" },
      files: ["bin.js", "server"],
      engines: manifest.engines,
      publishConfig: {
        access: "public",
        registry: "https://registry.npmjs.org/",
      },
    },
    null,
    2,
  )}\n`,
);
