import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";

let paths: {
  config: string;
  settings: string;
  hook: string;
  derivations: string[];
};
beforeAll(() => {
  const root = new URL("../../", import.meta.url);
  const result = execFileSync(
    "nix",
    [
      "--extra-experimental-features",
      "nix-command flakes",
      "eval",
      "--json",
      "--impure",
      "--expr",
      `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      cfg = (pkgs.lib.evalModules {
        modules = [ f.nixModules.pi f.nixModules.hindsight
          { quantile-co.factory.hindsight.bankId = "example--fixture";
            quantile-co.factory.pi.settingsFile = pkgs.writeText "consumer-settings.json" (builtins.toJSON {
              packages = []; extensions = []; defaultModel = "consumer-selected";
            });
          } ];
        specialArgs = { inherit pkgs; llmAgents = f.inputs.llm-agents; };
      }).config.quantile-co.factory.hindsight;
    in { config = cfg.configFile; settings = cfg.piSettingsFile; hook = cfg.shellHook;
      derivations = [ cfg.configFile.drvPath cfg.piSettingsFile.drvPath ]; }`,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  paths = JSON.parse(result);
  // Realise derivations with normal trusted caches; cold CI may lack build dependencies.
  execFileSync("nix-store", ["--realise", ...paths.derivations], {
    timeout: 120_000,
  });
}, 180_000);

it("renders the consumer bank and preserves caller-selected Pi settings without embedding credentials", () => {
  const config = JSON.parse(readFileSync(paths.config, "utf8"));
  const settings = JSON.parse(readFileSync(paths.settings, "utf8"));
  expect(config.bankId).toBe("example--fixture");
  expect(config.recallOptions).toMatchObject({
    types: ["world", "experience", "observation"],
    prefer_observations: true,
    max_tokens: 2000,
  });
  expect(config.observationScopes).toBe("shared");
  expect(config).not.toHaveProperty("apiToken");
  expect(settings.defaultModel).toBe("consumer-selected");
  expect(paths.hook).toContain("HINDSIGHT_CONFIG");
  expect(paths.hook).not.toContain("HINDSIGHT_API_TOKEN");
}, 180_000);

it.each(["fresh", "resumed"])(
  "loads upstream directly through Pi settings with a %s session",
  (scenario) => {
    const root = mkdtempSync(join(tmpdir(), "hindsight-native-"));
    try {
      execFileSync("git", ["init", "-q", root]);
      const upstream = "@vectorize-io/hindsight-coding-agents";
      const npmRoot = join(root, ".pi", "npm");
      const packageRoot = dirname(
        dirname(
          fileURLToPath(
            import.meta.resolve(
              "@vectorize-io/hindsight-coding-agents/dist/pi.js",
            ),
          ),
        ),
      );
      mkdirSync(join(npmRoot, "node_modules", "@vectorize-io"), {
        recursive: true,
      });
      // Reuse the exact pinned dev fixture: package resolution must not run an installer.
      symlinkSync(packageRoot, join(npmRoot, "node_modules", upstream));
      const version = JSON.parse(
        readFileSync(join(packageRoot, "package.json"), "utf8"),
      ).version;
      const settings = JSON.parse(readFileSync(paths.settings, "utf8"));
      expect(settings.packages).toContain(`npm:${upstream}@${version}`);
      writeFileSync(
        join(npmRoot, "package.json"),
        JSON.stringify({ dependencies: { [upstream]: version } }),
      );
      copyFileSync(paths.settings, join(root, ".pi", "settings.json"));
      mkdirSync(join(root, "home", ".pi", "agent", "sessions"), {
        recursive: true,
      });
      mkdirSync(join(root, "tmp"));
      writeFileSync(
        join(root, "home", ".pi", "agent", "sessions", "archive.jsonl"),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: "ARCHIVE_NOT_APPROVED" },
        }),
      );
      const configPath = join(root, ".pi", "hindsight.json");
      copyFileSync(paths.config, configPath);
      const script = `
      import childProcess from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      const spawned = [];
      childProcess.spawn = (...args) => { spawned.push(args[0]); throw new Error("Installers/background processes prohibited"); };
      syncBuiltinESMExports();
      const requests = [];
      globalThis.fetch = async (url, init = {}) => {
        const parsed = new URL(url);
        const method = init.method ?? "GET";
        requests.push({ method, path: parsed.pathname, body: init.body ? JSON.parse(init.body) : undefined });
        if (parsed.origin !== "https://api.hindsight.vectorize.io") throw new Error("Unexpected server");
        if (new Headers(init.headers).get("Authorization") !== "Bearer fixture-not-a-credential") throw new Error("Missing runtime authentication");
        const response = (value) => Response.json(value);
        if (parsed.pathname.endsWith("/pages/tree") && method === "GET") return response({ roots: [{ id: "kf-existing", kind: "folder", name: "Initiatives", children: [{ id: "kp-existing", kind: "page", name: "Existing initiative", trigger: { refresh_cron: "0 3 * * *" }, children: [] }] }] });
        if (parsed.pathname.endsWith("/memories/recall") && method === "POST") return response({ results: [{ text: "Previously verified decision." }] });
        if (parsed.pathname.endsWith("/memories") && method === "POST") return response({});
        if (parsed.pathname.endsWith("/version") && method === "GET") return response({ version: "0.4.20" });
        throw new Error("Unexpected API operation");
      };
      const { DefaultResourceLoader, SettingsManager } = await import(${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))});
      const agentDir = process.env.HOME + "/.pi/agent";
      const settings = SettingsManager.create(process.cwd(), agentDir);
      settings.setProjectTrusted(true);
      const loader = new DefaultResourceLoader({
        cwd: process.cwd(), agentDir, settingsManager: settings,
        noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
      });
      await loader.reload();
      const loaded = loader.getExtensions();
      if (loaded.errors.length) throw new Error(JSON.stringify(loaded.errors));
      const extension = loaded.extensions.find((e) => e.path.endsWith("/dist/pi.js"));
      if (!extension) throw new Error("Native entrypoint was not loaded");
      const run = async (name, event, ctx) => {
        let result;
        for (const handler of extension.handlers.get(name) ?? []) result = await handler(event, ctx);
        return result;
      };
      const branch = [
        { type: "message", timestamp: ${JSON.stringify(scenario === "resumed" ? "2020-01-01T00:00:00.000Z" : new Date().toISOString())}, message: { role: "user", content: "ACTIVE_BRANCH_HISTORY" } },
        { type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "The fixture decision is verified." }] } },
      ];
      const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "fixture-session", getBranch: () => branch } };
      await run("session_start", {}, ctx);
      const injection = await run("before_agent_start", { prompt: "What was decided?" }, ctx);
      await run("agent_end", { messages: [] }, ctx);
      await run("session_shutdown", {}, ctx);
      console.log(JSON.stringify({ tools: [...extension.tools.keys()], requests, injection, spawned }));
    `;
      const output = execFileSync(
        process.execPath,
        ["--input-type=module", "--eval", script],
        {
          cwd: root,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([key]) =>
                  !key.startsWith("HINDSIGHT_") && !key.startsWith("PI_"),
              ),
            ),
            HOME: join(root, "home"),
            TMPDIR: join(root, "tmp"),
            PI_OFFLINE: "1",
            HINDSIGHT_CONFIG: configPath,
            HINDSIGHT_OPT_IN_PATHS: root,
            HINDSIGHT_API_TOKEN: "fixture-not-a-credential",
          },
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      const result = JSON.parse(output.trim().split("\n").at(-1) ?? "");
      expect(result.spawned).toEqual([]);
      expect(result.tools).toContain("hindsight_reflect");
      expect(JSON.stringify(result.injection)).toContain(
        "For Terraform-managed pages, change definitions and schedules in Terraform",
      );
      expect(result.injection.message.content).toContain(
        "Previously verified decision",
      );
      const recalls = result.requests.filter((r: { path: string }) =>
        r.path.endsWith("/memories/recall"),
      );
      expect(recalls).toHaveLength(1);
      expect(recalls[0].body.max_tokens).toBe(2000);
      expect(recalls[0].body.prefer_observations).toBe(true);
      expect(recalls[0].body.types).toEqual([
        "world",
        "experience",
        "observation",
      ]);
      const retains = result.requests.filter((r: { path: string }) =>
        r.path.endsWith("/memories"),
      );
      expect(retains).toHaveLength(1);
      expect(retains[0].body.items).toHaveLength(1);
      expect(retains[0].body.items[0].tags.length).toBeGreaterThan(0);
      expect(retains[0].body.items[0].observation_scopes).toBe("shared");
      // Document upstream behavior honestly: resume uploads the full active branch,
      // including old messages. Disabling autoSeed prevents archive scans, not this.
      const transcript = retains[0].body.items[0].content;
      expect(transcript).toContain("ACTIVE_BRANCH_HISTORY");
      expect(transcript).toContain("The fixture decision is verified.");
      expect(JSON.stringify(result.requests)).not.toContain(
        "ARCHIVE_NOT_APPROVED",
      );
      expect(
        result.requests.every(
          (r: { method: string; path: string }) =>
            r.method === "GET" ||
            [
              "/v1/default/banks/example--fixture/memories",
              "/v1/default/banks/example--fixture/memories/recall",
            ].includes(r.path),
        ),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  45_000,
);
