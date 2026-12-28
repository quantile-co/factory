// A nixcache binary for tests: it listens where it is told, answers
// /nix-cache-info and records its arguments and each upload in files next
// to itself. Like the real one, it must never see the job's OIDC request.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const code = `
const fs = require("node:fs");
const path = require("node:path");
if (process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) process.exit(80);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "nixcache-arguments"), args.join(" ") + "\\n");
const [host, port] = args[args.indexOf("-listen") + 1].split(":");
require("node:http").createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    if (request.method === "PUT")
      fs.appendFileSync(
        path.join(__dirname, "nixcache-uploads"),
        JSON.stringify({ path: request.url, type: request.headers["content-type"], body: Buffer.concat(chunks).toString("utf8") }) + "\\n",
      );
    response.end("StoreDir: /nix/store\\n");
  });
}).listen(Number(port), host);
`;

export interface FakeNixcache {
  /** The binary's path. */
  readonly path: string;
  /** The arguments of each start, with the port as `*`. */
  readonly starts: () => string[];
  readonly uploads: () => { path: string; type: string; body: string }[];
}

/** Write the fake into `directory`, an existing directory. */
export function fakeNixcache(directory: string): FakeNixcache {
  const path = join(directory, "nixcache");
  writeFileSync(path, `#!${process.execPath}\n${code}`);
  chmodSync(path, 0o755);
  const lines = (name: string): string[] => {
    const file = join(directory, name);
    return existsSync(file)
      ? readFileSync(file, "utf8").split("\n").filter(Boolean)
      : [];
  };
  return {
    path,
    starts: () =>
      lines("nixcache-arguments").map((line) =>
        line.replace(/127\.0\.0\.1:\d+/, "127.0.0.1:*"),
      ),
    uploads: () =>
      lines("nixcache-uploads").map(
        // The fake wrote each line with these three fields.
        (line) =>
          JSON.parse(line) as { path: string; type: string; body: string },
      ),
  };
}
