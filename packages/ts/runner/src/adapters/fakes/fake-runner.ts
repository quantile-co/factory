// A Runner for tests: it records what a job ran and answers commands with
// the results the test gave it.
import type { Runner } from "../../services/runner.ts";
import { CommandFailure } from "../../types/command-failure.ts";
import type { Execute } from "../../types/execution.ts";
import type { Hook } from "../../types/hook.ts";
import type { Identity } from "../../types/identity.ts";
import type { Login } from "../../types/login.ts";

const fakeIdentity: Identity = {
  repository: "quantile-co/factory",
  owner: "quantile-co",
  run: "1",
  commit: "a".repeat(40),
  workflow: "check",
  workspace: "/workspace",
  token: async (audience) => `token for ${audience ?? "the default audience"}`,
};

export interface FakeRunnerOptions {
  readonly identity?: Identity;
  readonly work?: string;
  /** What a command prints, by `program arguments`; any other command prints nothing. */
  readonly results?: Readonly<Record<string, string>>;
  /** The exit code a script fails with, by name; any other script passes. */
  readonly failures?: Readonly<Record<string, number>>;
  /** What a login reveals, by Vault object. */
  readonly secrets?: Readonly<Record<string, string>>;
}

export class FakeRunner implements Runner {
  readonly identity: Identity;
  readonly work: string;
  /** Each command run, as `program arguments`. */
  readonly commands: string[] = [];
  /** Each script run, with the environment it ran in. */
  readonly scripts: { name: string; env: NodeJS.ProcessEnv }[] = [];
  readonly logins: string[] = [];
  readonly outputs: Record<string, string> = {};
  readonly summaries: string[] = [];
  readonly masked: string[] = [];
  readonly #options: FakeRunnerOptions;

  constructor(options: FakeRunnerOptions = {}) {
    this.#options = options;
    this.identity = options.identity ?? fakeIdentity;
    this.work = options.work ?? "/work";
  }

  readonly execute: Execute = async (program, args) => {
    const command = [program, ...args].join(" ");
    this.commands.push(command);
    return this.#options.results?.[command] ?? "";
  };

  async run<T>(
    hooks: readonly Hook[],
    job: (env: NodeJS.ProcessEnv) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const env: NodeJS.ProcessEnv = {};
    const teardowns: (() => Promise<void>)[] = [];
    try {
      for (const hook of hooks) {
        const set = await hook.setup(env, signal);
        Object.assign(env, set.env);
        if (set.teardown !== undefined) teardowns.push(set.teardown);
      }
      return await job(env);
    } finally {
      for (const teardown of teardowns.reverse()) await teardown();
    }
  }

  async script(name: string, env: Readonly<NodeJS.ProcessEnv>): Promise<void> {
    this.scripts.push({ name, env: { ...env } });
    const code = this.#options.failures?.[name];
    if (code !== undefined) throw new CommandFailure(code, `${name} failed`);
  }

  readonly login = async (audience: string): Promise<Login> => {
    this.logins.push(audience);
    return {
      keychain: audience,
      reveal: (object) => {
        const secret = this.#options.secrets?.[object];
        if (secret === undefined)
          throw new Error(`Vault object ${object} is empty`);
        return secret;
      },
    };
  };

  readonly output = (name: string, value: string): void => {
    this.outputs[name] = value;
  };

  readonly summary = (markdown: string): void => {
    this.summaries.push(markdown);
  };

  readonly mask = (secret: string): void => {
    this.masked.push(secret);
  };
}
