import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("renders with the pinned headless browser without host tools or browser caches", () => {
  const root = new URL("../../", import.meta.url);
  const expr = `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    cfg = pkgs.lib.evalModules { modules = [ f.nixModules.playwright ]; specialArgs = { inherit pkgs; }; };
    in cfg.config.quantile-co.factory.playwright.package`;
  const built = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    {
      encoding: "utf8",
      timeout: 180_000,
    },
  );
  expect(built.status, built.stderr).toBe(0);
  const home = mkdtempSync(join(tmpdir(), "factory-playwright-"));
  try {
    const html = join(home, "index.html");
    writeFileSync(
      html,
      '<!doctype html>\n<html lang="en">\n  <head><title>Browser smoke test</title></head>\n  <body>\n    <p>pinned browser</p>\n    <script>document.body.dataset.executed = "yes";</script>\n  </body>\n</html>\n',
    );
    const result = spawnSync(
      join(built.stdout.trim(), "bin/chromium-headless-shell"),
      ["--no-sandbox", "--disable-gpu", "--dump-dom", `file://${html}`],
      {
        env: { HOME: home, PATH: "/no-host-tools", XDG_CACHE_HOME: home },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('data-executed="yes"');
    expect(result.stdout).toContain("pinned browser");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 210_000);

it("checks the selected browser version, including consumer overrides", () => {
  const root = new URL("../../", import.meta.url);
  const evaluate = (version: string) =>
    spawnSync(
      "nix",
      [
        "eval",
        "--impure",
        "--raw",
        "--expr",
        `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      browser = (pkgs.writeShellScriptBin "browser" "exit 0") // { playwrightVersion = "custom"; };
      cfg = pkgs.lib.evalModules {
        modules = [ f.nixModules.playwright { quantile-co.factory.playwright.package = browser; } ];
        specialArgs = { inherit pkgs; };
      };
      selected = cfg.config.quantile-co.factory.playwright.withVersion ${JSON.stringify(version)};
      in if selected.outPath == browser.outPath then "selected" else "wrong package"`,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
  const accepted = evaluate("custom");
  expect(accepted.status, accepted.stderr).toBe(0);
  expect(accepted.stdout).toBe("selected");
  const rejected = evaluate("different");
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toContain("must match Factory's pinned browser");
}, 150_000);

it("refuses the browsers' shell hook to another Playwright version", () => {
  const root = new URL("../../", import.meta.url);
  const evaluate = (version: string) =>
    spawnSync(
      "nix",
      [
        "eval",
        "--impure",
        "--raw",
        "--expr",
        `let f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      cfg = (pkgs.lib.evalModules { modules = [ f.nixModules.playwright ]; specialArgs = { inherit pkgs; }; }).config.quantile-co.factory.playwright;
      in if ${version} == "pinned" then cfg.shellHookWithVersion cfg.browsers.playwrightVersion else cfg.shellHookWithVersion ${version}`,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
  const accepted = evaluate('"pinned"');
  expect(accepted.status, accepted.stderr).toBe(0);
  // Playwright looks for its browsers by build number in this one folder,
  // and Bombadil starts the same Chrome.
  expect(accepted.stdout).toMatch(
    /export PLAYWRIGHT_BROWSERS_PATH="\/nix\/store\/[^"]+-playwright-browsers-[\d.]+"/u,
  );
  expect(accepted.stdout).toContain(
    "export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1",
  );
  expect(accepted.stdout).toMatch(/export CHROME="\/nix\/store\/[^"]+"/u);
  const rejected = evaluate('"1.0.0"');
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toContain("must match Factory's pinned browsers");
}, 150_000);

// A product small enough to read: one page and one public API route, with
// the three E2E tools set up the way a repository sets them up.
const tests = "apps/ts/web/tests";
const startsTheProduct = `import type { TestProject } from "vitest/node";
import { startTestApp } from "../start-test-app.ts";

export default async function setup(project: TestProject) {
  const app = await startTestApp();
  project.provide("appUrl", app.appUrl);
  return app.stop;
}

declare module "vitest" {
  export interface ProvidedContext {
    appUrl: string;
  }
}
`;
const product: Readonly<Record<string, string>> = {
  "apps/ts/web/openapi.json": JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme", version: "1.0.0" },
    paths: {
      "/api/greeting": {
        get: {
          parameters: [
            {
              name: "name",
              in: "query",
              required: true,
              schema: { type: "string", pattern: "^[a-z]{1,20}$" },
            },
          ],
          responses: {
            "200": {
              description: "A greeting",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["greeting"],
                    properties: { greeting: { type: "string" } },
                  },
                },
              },
            },
            "400": { description: "No name, or not a name" },
          },
        },
      },
    },
  }),
  [`${tests}/start-test-app.ts`]: `import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const page = \`<!doctype html>
<html lang="en">
  <head><title>Acme</title></head>
  <body>
    <h1>Acme</h1>
    <button type="button">Greet</button>
    <p role="status"></p>
    <script>
      document.querySelector("button").addEventListener("click", async () => {
        const answer = await fetch("/api/greeting?name=ada");
        document.querySelector("p").textContent = (await answer.json()).greeting;
      });
    </script>
  </body>
</html>
\`;

export async function startTestApp() {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = { "content-type": "application/json" };
    if (url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" }).end(page);
    } else if (url.pathname !== "/api/greeting") {
      response.writeHead(404, json).end("{}");
    } else if (request.method !== "GET") {
      response.writeHead(405, { allow: "GET" }).end();
    } else {
      const names = url.searchParams.getAll("name");
      const [name = ""] = names;
      if (names.length === 1 && /^[a-z]{1,20}$/u.test(name))
        response.writeHead(200, json).end(JSON.stringify({ greeting: "Hello, " + name }));
      else response.writeHead(400, json).end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    appUrl: "http://127.0.0.1:" + port,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
`,
  [`${tests}/playwright/global-setup.ts`]: `import { startTestApp } from "../start-test-app.ts";

export default async function setup() {
  const app = await startTestApp();
  process.env.APP_URL = app.appUrl;
  return app.stop;
}
`,
  [`${tests}/playwright/greeting.playwright.ts`]: `import { expect, test } from "@playwright/test";

test("the button greets", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Greet" }).click();
  await expect(page.getByRole("status")).toHaveText("Hello, ada");
  console.log("browser " + page.context().browser()?.version());
});
`,
  [`${tests}/bombadil/global-setup.ts`]: startsTheProduct,
  [`${tests}/bombadil/specification.ts`]: `import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults";

const heading = extract((state) => state.document.querySelector("h1")?.textContent ?? "");

/** The page always says whose it is. */
export const headingStays = always(() => heading.current === "Acme");
`,
  [`${tests}/bombadil/specification.e2e.test.ts`]: `import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, inject, test } from "vitest";

const asRoot = process.getuid?.() === 0 ? ["--no-sandbox"] : [];

test("a few seconds of random use breaks no rule", { timeout: 120_000 }, () => {
  mkdirSync("out/test/e2e/bombadil", { recursive: true });
  const walk = spawnSync(
    "node_modules/.bin/bombadil",
    [
      "browser",
      "test",
      "--headless",
      "--time-limit",
      "3s",
      "--exit-on-violation",
      "--output-path",
      "out/test/e2e/bombadil/trace",
      "--output-path-overwrite",
      ...asRoot,
      inject("appUrl"),
      "${tests}/bombadil/specification.ts",
    ],
    { stdio: "inherit" },
  );
  expect(walk.status).toBe(0);
});
`,
  [`${tests}/schemathesis/global-setup.ts`]: startsTheProduct,
  [`${tests}/schemathesis/public-api.e2e.test.ts`]: `import { spawnSync } from "node:child_process";
import { expect, inject, test } from "vitest";

test("the public API does what openapi.json says", { timeout: 300_000 }, () => {
  const run = spawnSync(
    "uv",
    ["run", "schemathesis", "run", "apps/ts/web/openapi.json", "--url", inject("appUrl"), "--max-examples", "20"],
    { stdio: "inherit" },
  );
  expect(run.status).toBe(0);
});
`,
};

it("drives a product with the three E2E tools from the seeds, in the pinned Chrome", () => {
  const factory = fileURLToPath(new URL("../../", import.meta.url));
  // The shell hook as a file: building it builds the browsers it names. The
  // hook is the one for the Playwright that Factory itself installs.
  const hook = spawnSync(
    "nix",
    [
      "build",
      "--no-link",
      "--print-out-paths",
      "--impure",
      "--expr",
      `let f = builtins.getFlake ${JSON.stringify(`git+file://${factory}`)};
      pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
      cfg = (pkgs.lib.evalModules { modules = [ f.nixModules.playwright ]; specialArgs = { inherit pkgs; }; }).config.quantile-co.factory.playwright;
      version = (builtins.fromJSON (builtins.readFile ${JSON.stringify(join(factory, "package.json"))})).devDependencies."@playwright/test";
      in pkgs.writeText "playwright-shell-hook" ''
        \${cfg.shellHookWithVersion version}
        export BROWSER_VERSION="\${cfg.browsers.browserVersion}"
      ''`,
    ],
    { encoding: "utf8", timeout: 600_000 },
  );
  expect(hook.status, hook.stderr).toBe(0);
  const work = mkdtempSync(join(tmpdir(), "factory-e2e-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  const tsx = import.meta.resolve("tsx");
  const run = (args: readonly string[]) => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        '. "$0" && echo "pinned Chrome $BROWSER_VERSION" && exec "$@"',
        hook.stdout.trim(),
        process.execPath,
        "--import",
        tsx,
        join(factory, "apps/ts/cli/src/index.ts"),
        ...args,
      ],
      {
        cwd: work,
        encoding: "utf8",
        env: {
          // CI's UV_LOCKED is left out: this repository has no lockfile.
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) => name !== "UV_LOCKED",
            ),
          ),
          TSX_TSCONFIG_PATH: join(factory, "apps/ts/cli/tsconfig.json"),
        },
        timeout: 420_000,
      },
    );
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  };
  try {
    expect(spawnSync("git", ["init", "-q"], { cwd: work }).status).toBe(0);
    for (const [seed, name] of [
      ["playwright/playwright.config.ts", "playwright.config.ts"],
      ["vitest/vitest.e2e.config.ts", "vitest.e2e.config.ts"],
      ["schemathesis/schemathesis.toml", "schemathesis.toml"],
      ["pnpm/pnpm-workspace.yaml", "pnpm-workspace.yaml"],
    ] as const)
      copyFileSync(join(factory, "etc", seed), join(work, name));
    write(
      "package.json",
      JSON.stringify({ name: "acme", private: true, type: "module" }),
    );
    // Factory's own dev dependencies, which are the ones a repository adds.
    // Each is linked by itself, so nothing can change Factory's folder.
    mkdirSync(join(work, "node_modules"));
    for (const name of readdirSync(join(factory, "node_modules")))
      symlinkSync(
        join(factory, "node_modules", name),
        join(work, "node_modules", name),
      );
    // Schemathesis comes with factory-python, from this checkout.
    write(
      "pyproject.toml",
      `[project]
name = "acme"
version = "0.0.0"
requires-python = ">=3.12"

[dependency-groups]
dev = ["factory-python"]

[tool.uv.sources]
factory-python = { path = ${JSON.stringify(join(factory, "packages/py/python"))} }
`,
    );
    for (const [path, text] of Object.entries(product)) write(path, text);

    const all = run(["test", "e2e"]);
    expect(all.status, all.output).toBe(0);
    for (const step of [
      "vitest run --config vitest.e2e.config.ts --project bombadil",
      "vitest run --config vitest.e2e.config.ts --project schemathesis",
      "playwright test",
    ])
      expect(all.output).toContain(`factory test: e2e (${step})`);
    // The browser is the one the module pins.
    const [, version] = /pinned Chrome (\S+)/u.exec(all.output) ?? [];
    expect(all.output).toContain(`browser ${version}`);
    // What each seed says a run leaves behind.
    const out = join(work, "out/test/e2e");
    expect(existsSync(join(out, "bombadil/trace"))).toBe(true);
    expect(readFileSync(join(out, "schemathesis/junit.xml"), "utf8")).toContain(
      "GET /api/greeting",
    );
    expect(existsSync(join(out, "schemathesis/requests.har"))).toBe(true);
    expect(existsSync(join(out, "playwright/report.json"))).toBe(true);
    expect(
      readdirSync(join(out, "playwright/results"), { recursive: true }).map(
        (file) => String(file).replace(/^.*\//u, ""),
      ),
    ).toEqual(expect.arrayContaining(["trace.zip", "video.webm"]));

    // A path the product does not take fails the run.
    write(
      `${tests}/playwright/farewell.playwright.ts`,
      `import { expect, test } from "@playwright/test";

test("the button says goodbye", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Greet" }).click();
  await expect(page.getByRole("status")).toHaveText("Goodbye, ada", { timeout: 1000 });
});
`,
    );
    const broken = run(["test", "e2e", "--tool", "playwright"]);
    expect(broken.status, broken.output).not.toBe(0);
    expect(broken.output).toContain("the button says goodbye");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 900_000);
