export type SaveStatus = "saved" | "saving" | "failed";

export function createAutosave<T>(
  save: (value: T) => Promise<void>,
  onStatus: (status: SaveStatus) => void,
) {
  let pending: { value: T } | undefined;
  let running: Promise<void> | undefined;

  async function drain() {
    onStatus("saving");
    while (pending) {
      const edit = pending;
      try {
        // Assign the running promise before a synchronous failure can clear it.
        await Promise.resolve().then(() => save(edit.value));
      } catch {
        if (pending !== edit) continue; // A newer snapshot supersedes this one.
        running = undefined;
        onStatus("failed");
        return; // Keep the edit available for retry.
      }
      if (pending === edit) pending = undefined;
    }
    running = undefined;
    onStatus("saved");
  }

  function retry() {
    if (pending && !running) running = drain();
    return running ?? Promise.resolve();
  }

  return {
    edit(value: T) {
      pending = { value };
      return retry();
    },
    retry,
    dirty: () => pending !== undefined,
  };
}
