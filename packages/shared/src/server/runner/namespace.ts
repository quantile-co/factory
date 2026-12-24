// Namespace, the runner provider: nsc, run with the runner's own Namespace
// identity, and logins that exchange the job's GitHub OIDC token for what a
// trust relationship grants, such as revealing a Vault object. Only Sign and
// Push > npm log in; the trust relationships accept only their environments.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command, Identity, Login } from "./types.ts";

/**
 * nsc as `nsc`, with its keychains and temporary files in `work`, which the
 * job removes when it ends. nsc never sees the job's OIDC request.
 */
export function namespaceCommand(
  nsc: string,
  work: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Command {
  const env: NodeJS.ProcessEnv = {
    ...environment,
    XDG_CONFIG_HOME: work,
    TMPDIR: work,
  };
  delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
  return (args, keychain) =>
    execFileSync(
      nsc,
      keychain === undefined ? args : ["--keychain", keychain, ...args],
      { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
}

/** Log in to `tenant` with `identity`'s OIDC token for each audience. */
export function namespaceLogin(
  nsc: Command,
  work: string,
  tenant: string,
  identity: Identity,
): (audience: string) => Promise<Login> {
  return async (audience) => {
    if (tenant === "") throw new Error("Missing the Namespace tenant");
    nsc([
      "auth",
      "exchange-oidc-token",
      "--keychain",
      audience,
      "--tenant_id",
      tenant,
      "--token",
      await identity.token(audience),
      "--duration",
      "15m",
    ]);
    return {
      keychain: audience,
      reveal: (object) => {
        const envdef = join(work, `${audience}.envdef`);
        writeFileSync(envdef, `VALUE=${object}\n`, { mode: 0o600 });
        const exported = nsc(["vault", "export", "--envdef", envdef], audience)
          .split("\n")
          .at(-1);
        if (exported?.startsWith(work) !== true)
          throw new Error("Unexpected Vault export path");
        const value = /^VALUE=(.+)$/m.exec(readFileSync(exported, "utf8"))?.[1];
        rmSync(exported, { force: true });
        if (value === undefined || value.trim() === "")
          throw new Error(`Vault object ${object} is empty`);
        return value.trim();
      },
    };
  };
}
