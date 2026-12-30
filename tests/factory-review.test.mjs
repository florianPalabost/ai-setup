import assert from "node:assert/strict";
import { test } from "node:test";
import { labelsAfterError, parseReview } from "../factory/lib/run-ticket.mjs";

const passing = { verdict: "pass", findings: [], report: "fine", axes: { standards: "complete", spec: "complete" } };

test("a review that finished both parts keeps its verdict", () => {
  assert.equal(parseReview(passing, "log").verdict, "pass");
});

test("a pass is rejected when one part of the review didn't finish", () => {
  const review = { ...passing, axes: { standards: "incomplete", spec: "complete" } };

  assert.throws(() => parseReview(review, "log"), { code: "invalid_review", message: /standards part/ });
});

test("a pass is rejected when the review doesn't say what it finished", () => {
  const { axes, ...review } = passing;

  assert.throws(() => parseReview(review, "log"), { code: "invalid_review" });
});

test("a failing base gives the ticket its approval back", () => {
  assert.deepEqual(labelsAfterError({ code: "base_red" }, ["bug", "ready-for-agent"]), ["ready-for-agent"]);
  assert.deepEqual(labelsAfterError({ code: "container_failed" }, ["ready-for-agent"]), ["ready-for-agent"]);
});

test("any other error hands the ticket to a human", () => {
  assert.deepEqual(labelsAfterError({ code: "agent_failed" }, ["ready-for-agent"]), ["ready-for-human"]);
  assert.deepEqual(labelsAfterError(new Error("boom"), ["ready-for-agent"]), ["ready-for-human"]);
});
