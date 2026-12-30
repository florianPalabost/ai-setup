import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseBatch, parsePlan, planReport } from "../factory/lib/plan.mjs";

const ticket = (number, files, dependsOn = []) => ({ number, files, dependsOn });

test("a ticket that touches the files of a chosen one waits", () => {
  const plan = chooseBatch({ tickets: [ticket(53, ["app/Hasher.php"]), ticket(51, ["app/Hasher.php"]), ticket(56, ["app/Request.php"])] });

  assert.deepEqual(plan.batch, [51, 56]);
  assert.deepEqual(plan.waiting, [{ number: 53, reason: "touches the same files as #51" }]);
});

test("a ticket that touches the files of an open PR waits", () => {
  const plan = chooseBatch({ tickets: [ticket(56, ["app/Request.php"])], openPrs: [{ number: 346, files: ["app/Request.php"] }] });

  assert.deepEqual(plan.batch, []);
  assert.deepEqual(plan.waiting, [{ number: 56, reason: "touches the same files as PR #346" }]);
});

test("files every ticket adds to don't count as an overlap", () => {
  const tickets = [ticket(1, ["lang/fr.json", "a.php"]), ticket(2, ["lang/fr.json", "b.php"])];

  assert.deepEqual(chooseBatch({ tickets, ignore: ["lang/**"] }).batch, [1, 2]);
});

test("a ticket waits for an open ticket it depends on, not for a closed one", () => {
  const tickets = [ticket(2, ["b.php"], [1]), ticket(4, ["d.php"], [3])];

  const plan = chooseBatch({ tickets, openIssues: [1, 2, 4] });

  assert.deepEqual(plan.batch, [4]);
  assert.deepEqual(plan.waiting, [{ number: 2, reason: "depends on #1" }]);
});

test("a full batch leaves the rest waiting", () => {
  const plan = chooseBatch({ tickets: [ticket(1, ["a"]), ticket(2, ["b"]), ticket(3, ["c"])], max: 2 });

  assert.deepEqual(plan.batch, [1, 2]);
  assert.match(plan.waiting[0].reason, /full/);
});

test("tickets the model left out or gave no files for are never run", () => {
  const { tickets, unplanned } = parsePlan({ tickets: [ticket(1, ["a"]), ticket(2, []), ticket(99, ["z"])] }, [1, 2, 3]);

  assert.deepEqual(tickets.map(({ number }) => number), [1]);
  assert.deepEqual(unplanned, [2, 3]);
});

test("the report names each ticket and why it waits", () => {
  const report = planReport({ batch: [1], waiting: [{ number: 2, reason: "depends on #1" }], titles: new Map([[1, "First"], [2, "Second"]]) });

  assert.match(report, /- #1 First/);
  assert.match(report, /- #2 Second: depends on #1/);
});
