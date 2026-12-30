import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONTAINER_EXIT_CODES, containerArgs, execArgs, killArgv } from "../factory/lib/container.mjs";
import { startRelay } from "../factory/lib/relay.mjs";

async function withRelay(execute, body) {
  const worktreePath = mkdtempSync(join(tmpdir(), "factory-relay-"));
  const relay = await startRelay({ containerName: "none", worktreePath, commands: ["php"], aliases: { "app-node": "node" }, timeoutMs: 5000, execute });
  try {
    await body({ relay, worktreePath });
  } finally {
    await relay.stop();
    rmSync(worktreePath, { recursive: true, force: true });
  }
}

function callPhp(relay, args, cwd, command = "php") {
  return new Promise((resolve) => {
    const child = spawn(join(relay.bin, command), args, { cwd, env: { ...process.env, ...relay.env } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

async function waitFor(path) {
  for (let tries = 0; tries < 100 && !existsSync(path); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a command's arguments, output and exit code cross the relay unchanged", async () => {
  const calls = [];
  const execute = async ({ argv, cwd, outputPath }) => {
    calls.push({ argv, cwd });
    await writeFile(outputPath, "one failure\n");
    return 3;
  };

  await withRelay(execute, async ({ relay, worktreePath }) => {
    const result = await callPhp(relay, ["artisan", "test", "--filter=a b", "line\nbreak", ""], worktreePath);

    assert.deepEqual(result, { code: 3, output: "one failure\n" });
    assert.deepEqual(calls, [{ argv: ["php", "artisan", "test", "--filter=a b", "line\nbreak", ""], cwd: worktreePath }]);
  });
});

test("an alias runs the command it stands for", async () => {
  const calls = [];

  await withRelay(async ({ argv }) => (calls.push(argv), 0), async ({ relay, worktreePath }) => {
    await callPhp(relay, ["proof.mjs"], worktreePath, "app-node");
  });

  assert.deepEqual(calls, [["node", "proof.mjs"]]);
});

test("a command run from outside the worktree is refused", async () => {
  let executed = false;

  await withRelay(async () => (executed = true), async ({ relay }) => {
    const result = await callPhp(relay, ["-v"], tmpdir());

    assert.equal(result.code, CONTAINER_EXIT_CODES.refused);
    assert.equal(executed, false);
  });
});

test("a command that has no stand-in is refused", async () => {
  let executed = false;

  await withRelay(async () => (executed = true), async ({ relay, worktreePath }) => {
    writeFileSync(join(relay.requests, "a1.request"), `${worktreePath}\0bash\0-c\0id\0`);
    await waitFor(join(relay.env.FACTORY_RELAY, "responses", "a1.exit"));

    assert.equal(readFileSync(join(relay.env.FACTORY_RELAY, "responses", "a1.exit"), "utf8").trim(), String(CONTAINER_EXIT_CODES.refused));
    assert.equal(executed, false);
  });
});

test("a symlinked request is refused, not followed", async () => {
  let executed = false;

  await withRelay(async () => (executed = true), async ({ relay, worktreePath }) => {
    const target = join(worktreePath, "target");
    writeFileSync(target, `${worktreePath}\0php\0-v\0`);
    symlinkSync(target, join(relay.requests, "b2.request"));
    await waitFor(join(relay.env.FACTORY_RELAY, "responses", "b2.exit"));

    assert.equal(readFileSync(join(relay.env.FACTORY_RELAY, "responses", "b2.exit"), "utf8").trim(), String(CONTAINER_EXIT_CODES.refused));
    assert.equal(executed, false);
  });
});

test("the container has no network and can't write the git directory", () => {
  const args = containerArgs({ name: "n", image: "i", worktreePath: "/w", gitDir: "/g", memory: "4g", env: { CI: "1" }, mounts: ["/pw:/pw"] });

  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.ok(args.includes("/g:/g:ro"));
  assert.ok(args.includes("/pw:/pw:ro"));
  assert.ok(!args.some((arg) => arg.includes("docker.sock")));
});

test("a failing command keeps its exit code when it runs in its own group", () => {
  const id = `test-${process.pid}`;
  const [shell, ...args] = execArgs({ name: "c", id, cwd: "/", argv: ["sh", "-c", "exit 7"] }).slice(4);

  // detached makes the shell a group leader, as `docker exec` does.
  const child = spawn(shell, args, { detached: true });

  return new Promise((resolve) => child.on("close", resolve)).then((code) => {
    rmSync(`/tmp/factory-${id}.pid`, { force: true });
    assert.equal(code, 7);
  });
});

test("the kill command stops a running command and what it started", async () => {
  const id = `kill-${process.pid}`;
  const [shell, ...args] = execArgs({ name: "c", id, cwd: "/", argv: ["sh", "-c", "sleep 30 & wait"] }).slice(4);
  const child = spawn(shell, args, { detached: true });
  const closed = new Promise((resolve) => child.on("close", () => resolve("stopped")));
  await waitFor(`/tmp/factory-${id}.pid`);

  const [killShell, ...killArgs] = killArgv(id);
  spawn(killShell, killArgs);

  const outcome = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve("still running"), 3000).unref())]);
  rmSync(`/tmp/factory-${id}.pid`, { force: true });
  child.kill("SIGKILL");
  assert.equal(outcome, "stopped");
});
