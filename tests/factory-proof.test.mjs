import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROOF_DIR, PROOF_SKIPPED, collectScreenshots, needsProof, parseProof, proofSection } from "../factory/lib/proof.mjs";

const proof = { paths: ["resources/js/**", "app/Services/**"] };

test("only a change to the configured paths needs a proof", () => {
  assert.equal(needsProof({ proof, changedFiles: ["app/Models/User.php", "resources/js/pages/bourse/index.tsx"] }), true);
  assert.equal(needsProof({ proof, changedFiles: ["app/Models/User.php"] }), false);
  assert.equal(needsProof({ proof: null, changedFiles: ["resources/js/app.tsx"] }), false);
});

test("a proof without a known verdict is rejected", () => {
  assert.throws(() => parseProof({ verdict: "looks fine" }, "log"), { code: "invalid_proof" });
  assert.throws(() => parseProof(null, "log"), { code: "invalid_proof" });
});

test("only PNG files from the proof folder are kept", async () => {
  const root = await mkdtemp(join(tmpdir(), "proof-"));
  const worktreePath = join(root, "worktree");
  await mkdir(join(worktreePath, PROOF_DIR), { recursive: true });
  await writeFile(join(worktreePath, PROOF_DIR, "phone.png"), "png");
  await writeFile(join(worktreePath, ".env"), "SECRET=1");

  const kept = await collectScreenshots({
    worktreePath,
    runDir: root,
    screenshots: [{ file: `${PROOF_DIR}/phone.png`, caption: "On a [phone]" }, { file: "../../.env", caption: "no" }, { file: "missing.png", caption: "no" }],
  });

  assert.equal(kept.length, 1);
  assert.equal(kept[0].caption, "On a  phone ");
  assert.deepEqual(await readdir(join(root, "proof")), [kept[0].path.replace("./proof/", "")]);
});

test("the PR shows the screenshots, and says nothing when no proof was needed", () => {
  const section = proofSection({ verdict: "proven", summary: "It works.", screenshots: [{ path: "./proof/a.png", caption: "After" }] });

  assert.match(section, /running app: proven/);
  assert.match(section, /!\[After\]\(\.\/proof\/a\.png\)/);
  assert.equal(proofSection(PROOF_SKIPPED), "");
});
