import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { expect, test, vi } from "vitest";
import * as metadata from "./git.ts";
import { createHerdr } from "./herdr.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}
function repoAt(path: string) {
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "file"), "probe\n");
  git(path, "add", "file");
  git(
    path,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Initial",
  );
}
function worktree(root: string, path: string, branch: string) {
  git(root, "worktree", "add", "-qb", branch, path);
}

interface Sidebar {
  repos: Record<string, string>;
  spaces: Record<
    string,
    {
      id: string;
      workspace: string;
      focused?: boolean;
      paneCount?: number;
      agent?: boolean;
    }
  >;
  openCalls: { workspace: string; path: string }[];
  closeCalls: { workspace: string; path: string }[];
  nextId: number;
  listCalls: number;
  failOpen?: boolean;
}

// Only the Herdr transport is fake. Git metadata and checkout mutations are real.
function sidebar(state: Sidebar) {
  return async (args: string[]) => {
    const action = args.slice(0, 2).join(" ");
    if (action === "workspace list") {
      return {
        workspaces: [
          ...Object.keys(state.repos),
          ...Object.values(state.spaces).map((space) => space.id),
        ].map((workspace_id) => ({ workspace_id })),
      };
    }
    if (action === "workspace get") {
      if (state.repos[args[2]])
        return { workspace: { focused: false, pane_count: 1 } };
      const entry = Object.entries(state.spaces).find(
        ([, space]) => space.id === args[2],
      );
      if (!entry) throw new Error("No workspace");
      const [path, space] = entry;
      return {
        workspace: {
          focused: !!space.focused,
          pane_count: space.paneCount ?? 1,
          worktree: {
            checkout_path: path,
            repo_key: state.repos[space.workspace],
            is_linked_worktree: true,
          },
        },
      };
    }
    if (action === "workspace close") {
      const entry = Object.entries(state.spaces).find(
        ([, space]) => space.id === args[2],
      );
      if (!entry) throw new Error("No workspace");
      const [path] = entry;
      delete state.spaces[path];
      state.closeCalls.push({ workspace: args[2], path });
      return {};
    }
    if (action === "agent list") {
      return {
        agents: Object.values(state.spaces)
          .filter((space) => space.agent)
          .map((space) => ({ workspace_id: space.id })),
      };
    }
    if (action === "worktree list") {
      const id = args[args.indexOf("--workspace") + 1];
      const rootId = state.repos[id]
        ? id
        : Object.values(state.spaces).find((space) => space.id === id)
            ?.workspace;
      const root = rootId && state.repos[rootId];
      if (!root) throw new Error("No repository");
      const records = git(root, "worktree", "list", "--porcelain", "-z")
        .split("\0\0")
        .filter(Boolean)
        .map((record) => record.split("\0"));
      state.listCalls++;
      return {
        source: {
          repo_key: root,
          source_checkout_path: root,
          source_workspace_id: rootId,
        },
        worktrees: records.map((fields, i) => {
          const path = fields[0].slice("worktree ".length);
          return {
            path,
            is_linked_worktree: i > 0,
            is_bare: false,
            is_prunable: fields.some((field) => field.startsWith("prunable ")),
            branch: fields
              .find((field) => field.startsWith("branch "))
              ?.slice("branch ".length),
            open_workspace_id:
              state.spaces[path]?.id ?? (i === 0 ? rootId : null),
          };
        }),
      };
    }
    if (action === "worktree open") {
      assert.ok(args.includes("--no-focus"));
      const path = args[args.indexOf("--path") + 1];
      const workspace = args[args.indexOf("--workspace") + 1];
      if (!state.repos[workspace] || state.failOpen === true)
        throw new Error("Cannot open workspace");
      state.spaces[path] = { id: `child-${++state.nextId}`, workspace };
      state.openCalls.push({ workspace, path });
      return { path };
    }
    throw new Error(`Unexpected Herdr operation: ${args.join(" ")}`);
  };
}

test("creates/opens workspaces without focus and uses agent-agnostic start/prompt operations", async () => {
  let occupied = true;
  let panes = [{ pane_id: "child:p1" }];
  const request = vi.fn(async (args) => {
    const action = args.slice(0, 2).join(" ");
    if (action === "worktree list")
      return { source: { source_workspace_id: "parent" } };
    if (action === "worktree create" || action === "worktree open")
      return { workspace: { workspace_id: "child" } };
    if (action === "agent list")
      return {
        agents: occupied
          ? [{ workspace_id: "child", pane_id: "child:p1" }]
          : [],
      };
    if (action === "pane list") return { panes };
    if (action === "pane process-info")
      return {
        process_info: {
          shell_pid: 42,
          foreground_process_group_id: 42,
          foreground_processes: [{ pid: 42 }],
        },
      };
    if (action === "agent start") return {};
    if (action === "agent prompt")
      return { agent: { agent_status: "working" } };
    throw new Error(`Unexpected Herdr operation: ${action}`);
  });
  const herdr = createHerdr({ git: metadata, request });
  const options = {
    primary: "/repo",
    path: "/task",
    branch: "task",
    base: "main",
    existing: false,
  };
  expect(await herdr.openWorktree(options)).toBe("child");
  const command = (verb: string) => {
    const matches = request.mock.calls.filter(
      ([args]) => args.slice(0, 2).join(" ") === verb,
    );
    expect(matches).toHaveLength(1);
    return matches[0][0].slice(2) as string[];
  };
  const worktreeFlags = (verb: string) =>
    parseArgs({
      args: command(verb),
      options: {
        workspace: { type: "string" },
        path: { type: "string" },
        branch: { type: "string" },
        base: { type: "string" },
        "no-focus": { type: "boolean" },
      },
    }).values;
  const target = { workspace: "parent", path: "/task", "no-focus": true };
  expect(worktreeFlags("worktree create")).toEqual({
    ...target,
    branch: "task",
    base: "main",
  });
  await herdr.openWorktree({ ...options, existing: true });
  expect(worktreeFlags("worktree open")).toEqual(target);
  expect(await herdr.inspectWorkspace("child")).toEqual({
    pane: "child:p1",
    occupied: true,
  });
  expect(request.mock.calls.some(([args]) => args[0] === "pane")).toBe(false);
  occupied = false;
  expect(await herdr.inspectWorkspace("child")).toEqual({
    pane: "child:p1",
    occupied: false,
  });
  panes = [...panes, { pane_id: "child:p2" }];
  await expect(herdr.inspectWorkspace("child")).rejects.toThrow(
    /single available shell pane/,
  );
  await herdr.startAgent({
    name: "worker",
    kind: "codex",
    pane: "child:p1",
    args: ["--flag"],
  });
  await herdr.promptAgent("worker", "Do the task");
  const start = command("agent start");
  expect(start.slice(start.indexOf("--"))).toEqual(["--", "--flag"]);
  const started = parseArgs({
    args: start.slice(0, start.indexOf("--")),
    allowPositionals: true,
    options: { kind: { type: "string" }, pane: { type: "string" } },
  });
  expect(started.positionals).toEqual(["worker"]);
  expect(started.values).toEqual({ kind: "codex", pane: "child:p1" });
  const prompt = parseArgs({
    args: command("agent prompt"),
    allowPositionals: true,
    options: {
      wait: { type: "boolean" },
      until: { type: "string", multiple: true },
      timeout: { type: "string" },
    },
  });
  expect(prompt.positionals).toEqual(["worker", "Do the task"]);
  expect(prompt.values.wait).toBe(true);
  expect(prompt.values.until?.sort()).toEqual([
    "blocked",
    "done",
    "idle",
    "working",
  ]);
  expect(Number(prompt.values.timeout)).toBeGreaterThan(0);
});

test("waits for a new pane's foreground shell and refuses a pane occupied while waiting", async () => {
  const info = (pid: number) => ({
    process_info: {
      shell_pid: 42,
      foreground_process_group_id: pid,
      foreground_processes: [{ pid }],
    },
  });
  const pane = { pane_id: "child:p1" };
  const request = vi
    .fn()
    .mockResolvedValueOnce({ agents: [] })
    .mockResolvedValueOnce({ panes: [] })
    .mockResolvedValueOnce({ agents: [] })
    .mockResolvedValueOnce({ panes: [pane] })
    .mockResolvedValueOnce(info(19))
    .mockResolvedValueOnce({ agents: [] })
    .mockResolvedValueOnce({ panes: [pane] })
    .mockResolvedValueOnce(info(42));
  const herdr = createHerdr({ git: metadata, request });
  expect(await herdr.inspectWorkspace("child")).toEqual({
    pane: pane.pane_id,
    occupied: false,
  });
  request
    .mockResolvedValueOnce({ agents: [] })
    .mockResolvedValueOnce({ panes: [pane] })
    .mockResolvedValueOnce(info(19))
    .mockResolvedValueOnce({ agents: [{ ...pane, workspace_id: "child" }] });
  expect(await herdr.inspectWorkspace("child")).toEqual({
    pane: pane.pane_id,
    occupied: true,
  });
  expect(
    request.mock.calls.every(([args]) =>
      ["agent list", "pane list", "pane process-info"].includes(
        args.slice(0, 2).join(" "),
      ),
    ),
  ).toBe(true);
});

test("an unavailable shell times out without sending input and respects cancellation", async () => {
  const request = vi.fn(async (args) =>
    args[0] === "agent" ? { agents: [] } : { panes: [] },
  );
  const herdr = createHerdr({ git: metadata, request });
  await expect(
    herdr.inspectWorkspace("child", AbortSignal.abort()),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await expect(herdr.inspectWorkspace("child")).rejects.toThrow(
    /did not become an available shell.*No agent was started/,
  );
  expect(request.mock.calls.every(([args]) => args[1] === "list")).toBe(true);
}, 8000);

test("a missing child is a startup failure, not a replacement agent or a transcript", async () => {
  const request = vi.fn().mockRejectedValue({
    stderr: JSON.stringify({
      error: { code: "agent_not_found", message: "sensitive terminal text" },
    }),
  });
  const herdr = createHerdr({ git: metadata, request });
  await expect(herdr.waitForSession("worker", () => true)).rejects.toThrow(
    /^Child Pi is no longer registered;.*No task prompt was sent\.$/,
  );
  expect(request).toHaveBeenCalledOnce();
});

test("waits past early terminal readiness for Pi's session-start report", async () => {
  const agent = {
    agent: "pi",
    name: "worker",
    agent_status: "idle",
    interactive_ready: true,
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce({ agent })
    .mockResolvedValueOnce({
      agent: {
        ...agent,
        agent_session: {
          agent: "pi",
          source: "herdr:pi",
          kind: "path",
          value: "/sessions/child.jsonl",
        },
      },
    });
  const herdr = createHerdr({ git: metadata, request });
  const signal = new AbortController().signal;
  const confirm = vi.fn(() => true);
  expect(await herdr.waitForSession("worker", confirm, signal)).toBe(
    "/sessions/child.jsonl",
  );
  expect(confirm).toHaveBeenCalledExactlyOnceWith("/sessions/child.jsonl");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledWith(["agent", "get", "worker"], signal);
});

test.each([
  { agent: "pi", name: "worker", agent_status: "blocked" },
  { agent: "pi", name: "worker", agent_status: "working" },
  { agent: "codex", name: "worker", agent_status: "idle" },
  { agent: "pi", name: "replacement", agent_status: "idle" },
])("refuses unsafe readiness: %j", async (agent) => {
  const request = vi.fn(async () => ({ agent }));
  const herdr = createHerdr({ git: metadata, request });
  await expect(herdr.waitForSession("worker", () => true)).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});

test("readiness is bounded and cancellable, never a reason to send anyway", async () => {
  const request = vi.fn(async () => ({
    agent: { agent: "pi", name: "worker", agent_status: "idle" },
  }));
  const herdr = createHerdr({ git: metadata, request });
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(0)
    .mockReturnValue(30000);
  try {
    await expect(herdr.waitForSession("worker", () => false)).rejects.toThrow(
      /No task prompt was sent/,
    );
    expect(request).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
  request.mockClear();
  await expect(
    herdr.waitForSession("worker", () => true, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

test.each(["working", "done", "idle"])(
  "acknowledges a prompt that reaches %s",
  async (agent_status) => {
    const request = vi.fn(async () => ({ agent: { agent_status } }));
    await createHerdr({ git: metadata, request }).promptAgent("worker", "Task");
    expect(request).toHaveBeenCalledOnce();
  },
);

test("propagates stalled submission without retry and rejects blocked acceptance", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("agent_prompt_stalled"))
    .mockResolvedValueOnce({ agent: { agent_status: "blocked" } });
  const herdr = createHerdr({ git: metadata, request });
  await expect(herdr.promptAgent("worker", "Task")).rejects.toThrow(
    "agent_prompt_stalled",
  );
  expect(request).toHaveBeenCalledOnce();
  await expect(herdr.promptAgent("worker", "Different task")).rejects.toThrow(
    /acceptance was not confirmed/,
  );
  expect(request).toHaveBeenCalledTimes(2);
});

test("reconciles sidebar repositories without reopening parked or closing occupied workspaces", async () => {
  const base = mkdtempSync(join(tmpdir(), "factory-herdr-"));
  vi.stubEnv("HERDR_ENV", "1");
  try {
    const first = join(base, "first");
    const second = join(base, "second");
    const other = join(base, "not-in-sidebar");
    for (const path of [first, second, other]) repoAt(path);
    const old = join(base, "old");
    worktree(second, old, "old");
    const state: Sidebar = {
      repos: { w1: first, w2: second },
      spaces: {},
      openCalls: [],
      closeCalls: [],
      nextId: 0,
      listCalls: 0,
    };
    const warnings: string[] = [];
    const ctx = { warn: (message: string) => warnings.push(message) };
    const herdr = createHerdr({ git: metadata, request: sidebar(state) });
    await herdr.inventory(ctx);
    const baseline = state.listCalls;
    await herdr.changed(ctx);
    assert.equal(state.listCalls, baseline);
    expect(state.openCalls).toEqual([]); // Parked checkout stays parked.

    const newSecond = join(base, "second-feature");
    worktree(second, newSecond, "new-second");
    await herdr.changed(ctx);
    assert.deepEqual(state.openCalls, [{ workspace: "w2", path: newSecond }]);
    worktree(other, join(base, "other-feature"), "other-feature");
    await herdr.changed(ctx);
    assert.equal(state.openCalls.length, 1); // No sidebar workspace for this repo.

    const native = join(base, "native");
    worktree(first, native, "native");
    state.spaces[native] = { id: "native-child", workspace: "w1" };
    await herdr.changed(ctx);
    assert.equal(state.openCalls.length, 1); // Native Herdr already opened it.

    state.repos.w3 = other;
    await herdr.inventory(ctx);
    const newOther = join(base, "new-other");
    worktree(other, newOther, "new-other");
    await herdr.changed(ctx);
    assert.deepEqual(state.openCalls.at(-1), {
      workspace: "w3",
      path: newOther,
    });
    assert.deepEqual(warnings, []);

    const retry = join(base, "retry");
    worktree(second, retry, "retry");
    state.failOpen = true;
    await herdr.changed(ctx);
    assert.equal(
      state.openCalls.some((call) => call.path === retry),
      false,
    );
    assert.equal(warnings.length, 1);
    delete state.failOpen;
    await herdr.changed(ctx);
    assert.deepEqual(state.openCalls.at(-1), { workspace: "w2", path: retry });

    const removedId = state.spaces[newSecond].id;
    git(second, "worktree", "remove", newSecond);
    await herdr.changed(ctx);
    assert.deepEqual(state.closeCalls, [
      { workspace: removedId, path: newSecond },
    ]);
    assert.equal(state.spaces[newSecond], undefined);
    assert.match(
      git(second, "worktree", "list", "--porcelain"),
      /worktree .*old/,
    );

    state.spaces[old] = { id: "external-child", workspace: "w2" };
    git(second, "worktree", "remove", old);
    await herdr.changed(ctx);
    assert.deepEqual(
      state.closeCalls.at(-1),
      { workspace: "external-child", path: old },
      JSON.stringify(warnings),
    );

    state.spaces[newOther].agent = true;
    git(other, "worktree", "remove", newOther);
    await herdr.changed(ctx);
    assert.equal(state.closeCalls.length, 2);
    expect(warnings.at(-1)).toMatch(/running agent/);
    state.spaces[retry].paneCount = 2;
    git(second, "worktree", "remove", retry);
    await herdr.changed(ctx);
    assert.equal(state.closeCalls.length, 2);
    expect(warnings.at(-1)).toMatch(/multiple panes/);

    vi.stubEnv("HERDR_ENV", "0");
    const outside = join(base, "outside");
    worktree(second, outside, "outside");
    const count = state.openCalls.length;
    await herdr.changed(ctx);
    assert.equal(state.openCalls.length, count);

    const manualStale = join(base, "manually-removed");
    worktree(first, manualStale, "manually-removed");
    state.spaces[manualStale] = { id: "manual-stale", workspace: "w1" };
    git(first, "worktree", "remove", manualStale);
    vi.stubEnv("HERDR_ENV", "1");
    const reconcile = () => herdr.reconcile(ctx);
    assert.deepEqual(await reconcile(), {
      repos: 3,
      opened: 2,
      closed: 1,
      skipped: 2,
      failed: 0,
    });
    assert.equal(state.openCalls.length, count + 2);
    assert.deepEqual(state.closeCalls.at(-1), {
      workspace: "manual-stale",
      path: manualStale,
    });
    assert.equal(state.spaces[manualStale], undefined);
    assert.ok(state.spaces[newOther]);
    assert.ok(state.spaces[retry]);
    assert.deepEqual(await reconcile(), {
      repos: 3,
      opened: 0,
      closed: 0,
      skipped: 2,
      failed: 0,
    });

    rmSync(outside, { recursive: true, force: true });
    assert.match(git(second, "worktree", "list", "--porcelain"), /prunable /);
    assert.deepEqual(await reconcile(), {
      repos: 3,
      opened: 0,
      closed: 1,
      skipped: 2,
      failed: 0,
    });
    assert.equal(state.closeCalls.at(-1)?.path, outside);
    vi.stubEnv("HERDR_ENV", "0");
    const listCalls = state.listCalls;
    await assert.rejects(reconcile(), /requires Herdr/);
    assert.equal(state.listCalls, listCalls);
    assert.equal(state.closeCalls.length, 4);
  } finally {
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  }
}, 30_000);
