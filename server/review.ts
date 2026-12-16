import type { Article, ReviewState } from "../src/lib/api.ts";
import { readContained, readOptional, writeContained } from "./security.ts";

type Draft = Pick<Article, "meta" | "paragraphs">;

export class ReviewError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createReviewStore(root: string) {
  // First open, autosave and submit must not race each other for the same draft.
  const writes = new Map<string, Promise<void>>();
  async function serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = writes.get(id) ?? Promise.resolve();
    const result = previous.then(operation);
    const done = result.then(() => {}, () => {});
    writes.set(id, done);
    try {
      return await result;
    } finally {
      if (writes.get(id) === done) writes.delete(id);
    }
  }

  async function get(id: string): Promise<ReviewState | null> {
    const raw = await readOptional(root, `state/${id}.json`, [".json"]);
    if (raw === null) return null;
    const state: ReviewState = JSON.parse(raw);
    // Older versions could set the flag before the review reached disk.
    if (state.submitted && (await readOptional(root, `reviews/${id}.json`, [".json"])) === null) {
      state.submitted = false;
    }
    return state;
  }

  function writeState(id: string, state: ReviewState) {
    return writeContained(root, `state/${id}.json`, JSON.stringify(state, null, 2));
  }

  function open(id: string, paragraphs: Draft["paragraphs"]) {
    return serialize(id, async () => {
      const existing = await get(id);
      if (existing) return existing;
      const state: ReviewState = {
        articleId: id,
        paragraphs: paragraphs.map(({ index, text }) => ({
          index, original: text, status: "pending", notes: null,
        })),
        order: paragraphs.map((p) => p.index),
        submitted: false,
      };
      await writeState(id, state);
      return state;
    });
  }

  function save(id: string, state: ReviewState) {
    return serialize(id, async () => {
      if (state.submitted || (await get(id))?.submitted) {
        throw new ReviewError(409, "Cannot autosave a submitted review");
      }
      await writeState(id, { ...state, articleId: id });
    });
  }

  function submit(id: string, draft: Draft) {
    return serialize(id, async () => {
      const state = await get(id);
      if (!state) throw new ReviewError(404, "No review state found");
      if (state.submitted) return;

      const order = new Set(state.order);
      if (
        !draft.paragraphs.length ||
        state.paragraphs.length !== draft.paragraphs.length ||
        state.order.length !== draft.paragraphs.length ||
        draft.paragraphs.some(({ index, text }) => {
          const p = state.paragraphs[index];
          return (
            !order.has(index) ||
            p?.index !== index ||
            typeof p.original !== "string" ||
            p.original.replace(/\r\n/g, "\n") !== text ||
            (p.status !== "approved" && p.status !== "revised")
          );
        })
      ) {
        throw new ReviewError(409, "Review incomplete");
      }

      const paragraphs = state.paragraphs.map((p) =>
        p.status === "approved" ? { ...p, notes: null } : p,
      );
      const feedback = JSON.stringify({
        source: `${id}.md`,
        reviewedAt: new Date().toISOString(),
        round: draft.meta.round ?? 1,
        paragraphs,
        order: state.order,
      }, null, 2);

      // Each rename is atomic. After an interruption, retry replaces the same
      // feedback file until the submitted flag has also reached disk.
      const path = `reviews/${id}.json`;
      await writeContained(root, path, feedback);
      if ((await readContained(root, path, [".json"])) !== feedback) {
        throw new Error("Feedback verification failed");
      }
      await writeState(id, { ...state, paragraphs, submitted: true });
    });
  }

  return { get, open, save, submit };
}
