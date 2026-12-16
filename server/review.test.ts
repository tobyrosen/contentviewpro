import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createReviewStore } from "./review.ts";
import type { ReviewState } from "../src/lib/api.ts";

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cvp-submit-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const dir of ["state", "reviews"]) await fs.mkdir(path.join(root, dir));
  const store = createReviewStore(root);
  const id = "example-r1";
  const draft = {
    meta: { round: 1 },
    paragraphs: [
      { index: 0, text: "Opening." },
      { index: 1, text: "Claim. [FACT-CHECK NEEDED]" },
    ],
  };
  const state: ReviewState = {
    articleId: id,
    paragraphs: [
      { index: 0, original: draft.paragraphs[0].text, status: "approved", notes: "stale" },
      { index: 1, original: draft.paragraphs[1].text, status: "revised", notes: "Add a source." },
    ],
    order: [1, 0],
    submitted: false,
  };
  return { root, store, id, draft, state, file: path.join(root, "reviews", id + ".json") };
}

test("pending, missing and empty paragraphs cannot create feedback", async (t) => {
  const { store, id, draft, state, file } = await fixture(t);
  await assert.rejects(store.save(id, { ...state, submitted: true }), /submitted/);
  state.paragraphs[1].status = "pending";
  for (const count of [2, 1, 0]) {
    state.paragraphs.length = count;
    state.order = state.paragraphs.map((p) => p.index);
    await store.save(id, state);
    await assert.rejects(store.submit(id, draft), /incomplete/);
    assert.deepEqual(await store.get(id), state);
    await assert.rejects(fs.stat(file), { code: "ENOENT" });
  }
});

test("feedback write failure leaves state intact across restart and retry", async (t) => {
  const { root, store, id, draft, state, file } = await fixture(t);
  await store.save(id, state);
  await fs.mkdir(file);
  await assert.rejects(store.submit(id, draft), /Unsafe output file/);
  const restarted = createReviewStore(root);
  assert.deepEqual(await restarted.get(id), state);
  await fs.rmdir(file);
  await restarted.submit(id, draft);
  const bytes = await fs.readFile(file, "utf8");
  const review = JSON.parse(bytes);
  const saved = await restarted.get(id);
  assert.ok(saved?.submitted);
  assert.equal(review.source, "example-r1.md");
  assert.equal(review.round, 1);
  assert.deepEqual(review.order, [1, 0]);
  assert.equal(review.paragraphs[0].notes, null);
  assert.equal(review.paragraphs[1].notes, "Add a source.");
  assert.deepEqual(review.paragraphs, saved.paragraphs);
  await restarted.submit(id, draft);
  assert.equal(await fs.readFile(file, "utf8"), bytes);
  await assert.rejects(restarted.save(id, state), /submitted/);
  assert.deepEqual(await fs.readdir(path.join(root, "reviews")), [id + ".json"]);

  await fs.unlink(file);
  assert.equal((await restarted.get(id))?.submitted, false);
  await restarted.submit(id, draft);
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).paragraphs, saved.paragraphs);
});

test("two rounds have independent state, original text, notes and review order", async (t) => {
  const { root, store, id, draft, state, file } = await fixture(t);
  const opened = await store.open(id, draft.paragraphs);
  assert.equal(opened.paragraphs[1].original, "Claim. [FACT-CHECK NEEDED]");
  assert.equal(opened.paragraphs[1].notes, null);
  await store.save(id, state);
  await store.submit(id, draft);
  const first = await fs.readFile(file, "utf8");
  const next = {
    meta: { round: 2 },
    paragraphs: [{ index: 0, text: "Sourced claim." }, { index: 1, text: "Opening." }],
  };
  const second = await store.open("example-r2", next.paragraphs);
  assert.ok(second.paragraphs.every((p) => p.status === "pending"));
  for (const p of second.paragraphs) p.status = "approved";
  await store.save("example-r2", second);
  await store.submit("example-r2", next);
  const output = JSON.parse(await fs.readFile(path.join(root, "reviews/example-r2.json"), "utf8"));
  assert.equal(output.round, 2);
  assert.equal(output.source, "example-r2.md");
  assert.deepEqual(output.paragraphs, second.paragraphs);
  assert.equal(await fs.readFile(file, "utf8"), first);
});

test("a read-back mismatch cannot mark the review submitted", async (t) => {
  const { store, id, draft, state, file } = await fixture(t);
  await store.save(id, state);
  const rename = fs.rename;
  const corrupt = t.mock.method(fs, "rename", async (from: string, to: string) => {
    await rename(from, to);
    if (to === (await fs.realpath(file))) await fs.writeFile(to, "{}");
  });
  await assert.rejects(store.submit(id, draft), /verification failed/);
  corrupt.mock.restore();
  assert.deepEqual(await store.get(id), state);
  await store.submit(id, draft);
  assert.equal((await store.get(id))?.submitted, true);
});

test("a state write interruption is retryable and concurrent autosave cannot undo submission", async (t) => {
  const { store, id, draft, state, file } = await fixture(t);
  await store.save(id, state);
  const rename = fs.rename;
  const interrupt = t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (path.basename(path.dirname(to)) === "state") throw new Error("interrupted");
    await rename(from, to);
  });
  await assert.rejects(store.submit(id, draft), /interrupted/);
  interrupt.mock.restore();
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).source, id + ".md");
  assert.deepEqual(await store.get(id), state);
  await Promise.all([
    store.submit(id, draft),
    assert.rejects(store.save(id, state), /submitted/),
  ]);
  assert.equal((await store.get(id))?.submitted, true);
});
