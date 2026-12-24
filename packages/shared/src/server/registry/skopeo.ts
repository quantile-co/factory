// skopeo, which vcr.ts and ghcr.ts push image archives with. The archives
// are Sign's checked output, so no signature policy applies.
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SkopeoOptions {
  /** The skopeo binary. */
  readonly skopeo: string;
  readonly work: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

/**
 * Log in to `registry` as `username` with `token`, copy each image archive
 * to its target tag, and return each pushed image by digest.
 */
export function copyImages(
  options: SkopeoOptions,
  registry: string,
  username: string,
  token: string,
  images: ReadonlyArray<{ readonly target: string; readonly file: string }>,
): string[] {
  const { work } = options;
  const run = (args: readonly string[], input?: string): string =>
    execFileSync(options.skopeo, args, {
      encoding: "utf8",
      env: { ...options.environment, XDG_CONFIG_HOME: work, TMPDIR: work },
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
    }).trim();
  const authfile = join(work, "auth.json");
  const policy = join(work, "policy.json");
  writeFileSync(
    policy,
    JSON.stringify({ default: [{ type: "insecureAcceptAnything" }] }),
  );
  run(
    [
      "login",
      "--authfile",
      authfile,
      "--username",
      username,
      "--password-stdin",
      registry,
    ],
    token,
  );
  chmodSync(authfile, 0o600);
  return images.map(({ target, file }, index) => {
    const digestfile = join(work, `${index}.digest`);
    run([
      "--policy",
      policy,
      "copy",
      "--authfile",
      authfile,
      "--digestfile",
      digestfile,
      "--format",
      "oci",
      "--dest-compress-format",
      "zstd",
      `docker-archive:${file}`,
      `docker://${target}`,
    ]);
    const digest = readFileSync(digestfile, "utf8").trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(digest))
      throw new Error("Invalid pushed image digest");
    const repository = target.replace(/:[^:/]+$/, "");
    run([
      "inspect",
      "--authfile",
      authfile,
      "--raw",
      `docker://${repository}@${digest}`,
    ]);
    return `${repository}@${digest}`;
  });
}
