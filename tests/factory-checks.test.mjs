import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runChecks } from "../factory/lib/checks.mjs";
import { allChecks, loadConfig } from "../factory/lib/config.mjs";

async function check({ checks, retries = {} }) {
  const dir = await mkdtemp(join(tmpdir(), "checks-"));
  const logged = [];
  const result = await runChecks({ checks, retries, cwd: dir, timeoutMs: 10_000, runDir: dir, attempt: 1, log: (line) => logged.push(line), progress: { record: async () => {} }, step: "checks" });

  return { ...result, logged, files: await readdir(dir) };
}

test("a check that passes when its failed tests run again is flaky, not failing", async () => {
  const { failures, flaky, logged, files } = await check({ checks: ["exit 1", "true"], retries: { "exit 1": "true" } });

  assert.deepEqual(failures, []);
  assert.deepEqual(flaky, ["exit 1"]);
  assert.ok(logged.some((line) => line.startsWith("flaky: exit 1")));
  assert.ok(files.includes("checks-1-1.log") && files.includes("checks-1-1-retry.log"));
});

test("a check that fails again reports what both runs printed", async () => {
  const { failures, flaky } = await check({ checks: ["echo first; exit 1"], retries: { "echo first; exit 1": "echo second; exit 1" } });

  assert.deepEqual(flaky, []);
  assert.equal(failures.length, 1);
  assert.match(failures[0].finding, /first[\s\S]*second/);
});

test("a failing check without a retry runs once", async () => {
  const { failures, files } = await check({ checks: ["exit 1"] });

  assert.equal(failures.length, 1);
  assert.deepEqual(files, ["checks-1-1.log"]);
});

test("a check in the config can say how to run its failed tests again", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "config-")), "factory.json");
  await writeFile(path, JSON.stringify({ checks: ["lint"], slowChecks: [{ run: "test", retry: "test --failed" }] }));

  const config = await loadConfig("/repo", path);

  assert.deepEqual(allChecks(config), ["lint", "test"]);
  assert.deepEqual(config.retries, { test: "test --failed" });
});
