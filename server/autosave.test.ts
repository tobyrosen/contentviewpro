import assert from "node:assert/strict";
import test from "node:test";
import { createAutosave } from "../src/lib/autosave.ts";

test("failed autosave stays dirty until explicit retry saves the same edit", async () => {
  const writes: string[] = [];
  const statuses: string[] = [];
  const queue = createAutosave(async (edit: string) => {
    writes.push(edit);
    if (writes.length === 1) throw new Error("write failed");
  }, (status) => statuses.push(status));
  const first = queue.edit("unsaved");
  assert.equal(queue.dirty(), true);
  await first;
  assert.equal(queue.dirty(), true);
  await queue.retry();
  assert.equal(queue.dirty(), false);
  assert.deepEqual(writes, ["unsaved", "unsaved"]);
  assert.deepEqual(statuses, ["saving", "failed", "saving", "saved"]);
});

test("a later edit clears a rejected save without reloading", async () => {
  const writes: string[] = [];
  const queue = createAutosave(async (edit: string) => {
    if (edit === "first") throw new Error("write failed");
    writes.push(edit);
  }, () => {});
  await queue.edit("first");
  assert.equal(queue.dirty(), true);
  await queue.edit("latest");
  assert.deepEqual(writes, ["latest"]);
  assert.equal(queue.dirty(), false);
});

test("an in-flight failure cannot overwrite newer edits or briefly allow submission", async () => {
  let reject!: () => void;
  const blocked = new Promise<void>((_, fail) => { reject = () => fail(new Error("offline")); });
  const writes: string[] = [];
  const statuses: string[] = [];
  const queue = createAutosave(async (edit: string) => {
    writes.push(edit);
    if (edit === "first") await blocked;
  }, (status) => statuses.push(status));
  const first = queue.edit("first");
  await Promise.resolve(); // Let the first write start.
  queue.edit("second");
  const latest = queue.edit("latest");
  assert.equal(queue.dirty(), true);
  assert.deepEqual(writes, ["first"]);
  reject();
  await Promise.all([first, latest]);
  assert.deepEqual(writes, ["first", "latest"]);
  assert.deepEqual(statuses, ["saving", "saved"]);
  assert.equal(queue.dirty(), false);
});

test("a synchronous save failure also leaves retry available", async () => {
  let attempts = 0;
  const queue = createAutosave(() => {
    if (++attempts === 1) throw new Error("unable to start");
    return Promise.resolve();
  }, () => {});
  await queue.edit("latest");
  assert.equal(queue.dirty(), true);
  await queue.retry();
  assert.equal(queue.dirty(), false);
});
