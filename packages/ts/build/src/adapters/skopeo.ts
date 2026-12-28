// skopeo, which the VCR and ghcr registries push image archives with. The
// archives are Sign's checked output, so no signature policy applies.
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@quantile-co/factory-utils/errors.ts";

export interface SkopeoOptions {
  /** The skopeo binary. */
  readonly skopeo: string;
  readonly work: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}

/** An image archive and the tag it is pushed to. */
export interface ImageCopy {
  readonly target: string;
  readonly file: string;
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
  images: readonly ImageCopy[],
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
    if (!/^sha256:[0-9a-f]{64}$/u.test(digest))
      throw new AppError("upstream", "Invalid pushed image digest");
    const repository = target.replace(/:[^:/]+$/u, "");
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
