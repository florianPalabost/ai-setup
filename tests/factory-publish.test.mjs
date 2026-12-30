import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishPr } from "../factory/lib/github.mjs";
import { workspaceReporter } from "../factory/lib/orca.mjs";

/** A `gh` that records its calls and answers `pr list` with the PRs given. */
async function withFakeGh(existing, work) {
  const dir = await mkdtemp(join(tmpdir(), "gh-"));
  await writeFile(join(dir, "gh"), `#!/bin/sh\necho "$*" >>"${dir}/calls"\ncase "$*" in\n  "pr list"*) echo '${JSON.stringify(existing)}' ;;\n  "pr create"*) echo "https://github.com/o/r/pull/7" ;;\nesac\n`);
  await chmod(join(dir, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    const url = await work({ repoUrl: "https://github.com/o/r", base: "main", branch: "agent/issue-1", title: "T", bodyPath: join(dir, "pr-body.md") });

    return { url, calls: await readFile(join(dir, "calls"), "utf8") };
  } finally {
    process.env.PATH = path;
  }
}

test("a run that passed opens a PR ready for review, with its screenshots", async () => {
  const { url, calls } = await withFakeGh([], (pr) => publishPr({ ...pr, attachments: ["./proof/a.png"], draft: false }));

  assert.equal(url, "https://github.com/o/r/pull/7");
  assert.match(calls, /pr create .*--attach \.\/proof\/a\.png/);
  assert.doesNotMatch(calls, /--draft/);
});

test("a run that needs a human opens a draft", async () => {
  const { calls } = await withFakeGh([], (pr) => publishPr({ ...pr, draft: true }));

  assert.match(calls, /pr create .*--draft/);
});

test("an open draft becomes ready when the new run passes", async () => {
  const { url, calls } = await withFakeGh([{ number: 7, url: "https://github.com/o/r/pull/7", isDraft: true }], (pr) => publishPr({ ...pr, draft: false }));

  assert.equal(url, "https://github.com/o/r/pull/7");
  assert.match(calls, /pr edit https/);
  assert.match(calls, /pr ready https:\S+7\n/);
});

test("a failing Orca never stops a run", async () => {
  const calls = [];
  const report = workspaceReporter({ path: "/w", cli: "orca", execute: async (_, args) => { calls.push(args); throw new Error("closed"); } });

  await report({ issue: 54, comment: "factory: implementing" });

  assert.deepEqual(calls[0], ["worktree", "set", "--worktree", "path:/w", "--issue", "54", "--comment", "factory: implementing"]);
});
