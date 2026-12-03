import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";

it("keeps loopback emulator defaults and deny-all Rules when a site adds hosting", async () => {
  const root = new URL("../../", import.meta.url);
  const expr = `let
    f = builtins.getFlake ${JSON.stringify(`git+${root.href}`)};
    pkgs = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem};
    config = (pkgs.lib.evalModules { modules = [ f.nixModules.firebase f.nixModules.oxfmt ]; specialArgs = { inherit pkgs; }; }).config;
  in pkgs.linkFarm "firebase-consumer-test" [
    { name = "config"; path = config.quantile-co.factory.firebase.withOverrides { hosting.public = "out"; }; }
    { name = "jdk"; path = pkgs.jdk21_headless; }
    { name = "emulator.jar"; path = pkgs.fetchurl {
        url = "https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar";
        hash = "sha256-m2SYt/YnFNZ/SPWbOBiIPNaC281GufWVEd6ByXu1Fmw=";
      };
    }
    { name = "firestore.rules"; path = pkgs.writeText "firestore.rules" (builtins.readFile config.quantile-co.factory.firebase.rulesFile); }
  ]`;
  const result = spawnSync(
    "nix",
    ["build", "--no-link", "--print-out-paths", "--impure", "--expr", expr],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  const bundle = result.stdout.trim();
  const rendered = JSON.parse(readFileSync(join(bundle, "config"), "utf8"));
  expect(rendered).toMatchObject({
    hosting: { public: "out" },
    firestore: { rules: "firestore.rules" },
    emulators: {
      firestore: { host: "127.0.0.1", port: 8080 },
      ui: { enabled: false },
    },
  });
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (address === null || typeof address === "string")
    throw new Error("No local port");
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const child = spawn(
    join(bundle, "jdk/bin/java"),
    [
      "-XX:ActiveProcessorCount=2",
      "-jar",
      join(bundle, "emulator.jar"),
      "--host",
      "127.0.0.1",
      "--port",
      String(address.port),
      "--websocket_port",
      "0",
      "--webchannel_port",
      "0",
      "--project_id",
      "demo-fixture",
      "--rules",
      join(bundle, rendered.firestore.rules),
    ],
    { stdio: "ignore", env: {} },
  );
  const closed = once(child, "close");
  const document = `http://127.0.0.1:${address.port}/v1/projects/demo-fixture/databases/(default)/documents/probe/one`;
  try {
    const deadline = Date.now() + 20000;
    // Seed an existing document with the emulator's admin identity before checking anonymous access.
    let seeded: Response | undefined;
    while (!seeded && Date.now() < deadline && child.exitCode === null) {
      seeded = await fetch(document, {
        method: "PATCH",
        headers: {
          Authorization: "Bearer owner",
          "content-type": "application/json",
        },
        body: '{"fields":{}}',
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined);
      if (!seeded) await delay(100);
    }
    expect(seeded?.status).toBe(200);
    for (const method of ["GET", "PATCH"]) {
      const response = await fetch(document, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "PATCH" ? '{"fields":{}}' : undefined,
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(403);
      expect((await response.json()).error.status).toBe("PERMISSION_DENIED");
    }
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
}, 150_000);
