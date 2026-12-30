import assert from "node:assert/strict";
import { test } from "node:test";
import { STOP_REASONS, batchReport, nextTimeAt, refusedTickets, runBatch } from "../factory/lib/batch.mjs";

const done = { outcome: "agent-done", prUrl: "https://pr" };
const human = { outcome: "ready-for-human", prUrl: null };
const quiet = () => {};

test("a batch runs its tickets in the order given", async () => {
  const started = [];

  const batch = await runBatch({ issueNumbers: [54, 56], log: quiet, runOne: async (number) => (started.push(number), done) });

  assert.deepEqual(started, [54, 56]);
  assert.deepEqual(batch.notStarted, []);
  assert.equal(batch.stopReason, null);
});

test("two failures in a row stop the batch, whether an error or a hand-over", async () => {
  const outcomes = { 1: async () => human, 2: async () => { throw new Error("boom"); }, 3: async () => done };

  const batch = await runBatch({ issueNumbers: [1, 2, 3], log: quiet, runOne: (number) => outcomes[number]() });

  assert.equal(batch.stopReason, STOP_REASONS.failures);
  assert.deepEqual(batch.notStarted, [3]);
  assert.equal(batch.results[1].error, "boom");
});

test("a success between two failures keeps the batch going", async () => {
  const outcomes = [human, done, human, done];

  const batch = await runBatch({ issueNumbers: [1, 2, 3, 4], log: quiet, runOne: async () => outcomes.shift() });

  assert.equal(batch.results.length, 4);
});

test("no ticket starts once the deadline has passed", async () => {
  const times = [new Date("2026-12-31T04:50"), new Date("2026-12-31T05:10")];

  const batch = await runBatch({ issueNumbers: [1, 2], log: quiet, runOne: async () => done, startBefore: new Date("2026-12-31T05:00"), now: () => times.shift() });

  assert.deepEqual(batch.notStarted, [2]);
  assert.equal(batch.stopReason, STOP_REASONS.late);
  assert.match(batchReport(batch), /Not started: #2/);
});

test("a deadline already past today means tomorrow", () => {
  assert.deepEqual(nextTimeAt("05:00", new Date("2026-12-30T23:00")), new Date("2026-12-31T05:00"));
  assert.deepEqual(nextTimeAt("05:00", new Date("2026-12-31T01:00")), new Date("2026-12-31T05:00"));
});

test("a batch refuses tickets that aren't approved or are blocked", () => {
  const ready = [{ number: 1, openBlockers: 0 }, { number: 2, openBlockers: 1 }];

  assert.deepEqual(refusedTickets([1], ready), []);
  assert.deepEqual(refusedTickets([1, 2, 3], ready), ["#2 has an open blocker", "#3 isn't labelled ready-for-agent"]);
});

test("a problem that isn't the ticket's stops the batch at once and leaves the ticket to run later", async () => {
  const started = [];
  const baseIsRed = Object.assign(new Error("main already fails"), { code: "base_red" });

  const batch = await runBatch({ issueNumbers: [54, 56], log: quiet, runOne: async (number) => { started.push(number); throw baseIsRed; } });

  assert.deepEqual(started, [54]);
  assert.deepEqual(batch.results, []);
  assert.deepEqual(batch.notStarted, [54, 56]);
  assert.match(batchReport(batch), /main already fails/);
});
