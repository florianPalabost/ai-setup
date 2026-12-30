import assert from "node:assert/strict";
import { test } from "node:test";
import { prBodyPrompt } from "../factory/lib/prompts.mjs";

const issue = {
  number: 54,
  title: "T",
  body: "B",
  comments: [
    { author: "me", body: "Factory run stopped: origin/main already fails `pest`" },
    { author: "me", body: "Use the second option." },
  ],
};

const prompt = (fields) => prBodyPrompt({ issue, base: "main", implementationReport: "", reviewReport: "", passedChecks: [], ...fields });

test("the agents don't read why an earlier run stopped, only what people wrote", () => {
  assert.doesNotMatch(prompt(), /already fails/);
  assert.match(prompt(), /Use the second option/);
});

test("the PR body is written knowing which checks passed after the implementer's report", () => {
  assert.match(prompt({ passedChecks: ["pest --testsuite=Browser"] }), /passed on the final code[\s\S]*pest --testsuite=Browser/);
  assert.match(prompt(), /No check ran/);
});
