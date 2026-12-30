import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReview } from "../factory/lib/run-ticket.mjs";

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
