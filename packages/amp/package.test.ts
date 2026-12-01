import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";

it("runs both capabilities from the single installed bundle without a source tree", () => {
  const temporary = mkdtempSync(join(tmpdir(), "factory-amp-bundle-"));
  try {
    writeFileSync(join(temporary, "package.json"), '{"type":"module"}');
    const archive = join(temporary, "amp.tgz");
    execFileSync("pnpm", ["pack", "--out", archive], {
      cwd: new URL(".", import.meta.url),
    });
    const installed = join(temporary, "node_modules/@quantile-co/factory-amp");
    mkdirSync(installed, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      archive,
      "--strip-components=1",
      "-C",
      installed,
    ]);
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from 'node:assert/strict';
        import { copyFileSync, accessSync } from 'node:fs';
        accessSync(new URL(import.meta.resolve('@quantile-co/factory-amp')));
        copyFileSync(new URL(import.meta.resolve('@quantile-co/factory-amp/plugin')), './standalone.js');
        const { default: plugin } = await import('./standalone.js');
        const commands = new Map();
        const handlers = new Map();
        let leases = 0;
        plugin({
          logger: { log() {} },
          system: { executor: { kind: 'remote', keepAlive: async () => {
            leases++; return { unsubscribe() {} };
          } } },
          registerCommand: (name, options, action) => commands.set(name, action),
          on: (name, action) => handlers.set(name, action),
        });
        await commands.get('factory-orb-awake-on')({ ui: { notify: async () => {} } });
        assert.equal(leases, 1);
        const event = { thread: { id: 'T-12345678-1234-1234-1234-123456789abc' }, id: 'turn' };
        assert.equal(handlers.get('agent.start')(event), undefined);
        assert.deepEqual(handlers.get('tool.call')({ ...event, toolUseID: 'tool' }), { action: 'allow' });
        assert.equal(handlers.get('tool.result')({ ...event, toolUseID: 'tool' }), undefined);
        assert.equal(await handlers.get('agent.end')(event), undefined);
        `,
      ],
      {
        cwd: temporary,
        env: {
          HOME: temporary,
          PATH: process.env.PATH,
          AMP_ORB: "1",
          QUANTILE_OTLP_ENDPOINT: "https://collector.example",
        },
        timeout: 10_000,
        stdio: "pipe",
      },
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
