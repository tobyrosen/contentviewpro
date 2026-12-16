# ContentViewPro — Agent Protocol

Use this file contract to exchange Markdown drafts and JSON feedback with a human reviewer. The writing agent handles critique, fact-checking, revision and final delivery. ContentViewPro records the reviewer’s decisions.

## Choose the workspace

Use the folder the reviewer selected on first launch in the desktop app. In browser mode, the server uses `CVP_DATA_DIR`, resolved relative to the repository root if it is a relative path. The default is the repository root. All paths below are relative to that workspace.

Use ordinary files and directories. Keep each draft unchanged once opened, and use a fresh filename for each round. Run one review backend per workspace at a time.

## The Review Loop

```text
Agent writes draft
  → Self-critique pass (required)
  → Fact-check pass (required)
  → Drop to drafts/
Human reviews in ContentViewPro
  → Approves or annotates each paragraph
  → Submits review
Agent reads feedback from reviews/
  → Revises flagged paragraphs
  → Drops revised draft (round + 1) to drafts/
Repeat until all paragraphs approved
  → Agent compiles and delivers final Markdown
```

---

## Subagent Writing Rules

The writing agent completes both passes before handing off a draft. ContentViewPro does not run or enforce these checks.

### Pass 1 — Self-Critique

After completing the draft, re-read it with fresh eyes and apply these criteria. Flag any paragraph that fails — rewrite before dropping.

#### Voice and tone

- Does this sound like a human wrote it?
- Is the language direct, or is it hedging, over-explaining, or padding?
- Does the opening line earn attention, or does it start with context the reader doesn't need yet?

#### Structure

- Does each paragraph make one clear point?
- Are transitions natural, or do paragraphs feel pasted together?
- Is the conclusion doing actual work, or is it just restating the intro?

#### Specificity

- Has any claim been left vague when it could be specific?
- Are there statistics, examples, or names that would strengthen a weak assertion?
- Has anything been overpromised ("always," "never," "the best") without evidence?

#### Length and density

- Is every sentence earning its place?
- Are there run-on sentences that should be split?
- Are there two-sentence paragraphs that should be merged with neighbors?

### Pass 2 — Fact-Check

Before dropping, verify any factual claims in the draft. For each claim, the agent must either:

- Confirm it from a known reliable source, OR
- Flag it inline in the draft so the human reviewer can check

#### What to check

- Statistics and numbers: source, recency, accuracy
- Product names, feature names, URLs: spelled correctly, still accurate
- Procedural claims ("to do X, go to Settings > Y"): verify the navigation path
- Named people or organizations: name spelled correctly, role/affiliation accurate
- Legal or regulatory claims: flag for professional review if outside the agent's confidence

**How to handle unverified claims**
Append an inline marker to the same paragraph before saving the draft.

```text
[FACT-CHECK NEEDED: "X statistic" — source unknown. Please verify before publishing.]
```

The marker remains part of the original paragraph text. The notes panel starts empty. The reviewer enters comments and rewrites separately.

---

## Draft Format

Use Markdown with YAML frontmatter. For compatibility across both modes, use only ASCII letters, digits, hyphens and underscores in the filename stem. Give each round a unique stem and a lowercase `.md` extension.

```text
{slug}-r{round}.md
```

For example, use `example-article-r1.md`. Set the integer `round` in frontmatter too. The app defaults to 1 when the field is absent and does not infer it from the filename.

### Frontmatter

```yaml
---
title: "Full article title"
client: "Client name or 'internal'"
type: "content type (e.g. blog-post, short-form, long-form)"
date: "2026-04-27"
round: 1
---
```

### Body

Paragraphs separated by blank lines. No heading hierarchy required — the app treats each double-newline-separated block as one reviewable unit. Short consecutive lines (e.g. a bullet list) should be grouped as a single block by wrapping them together with no internal blank line.

---

## Review Output Format

Review every paragraph by approving it or entering revision notes. Wait for autosave to finish. If it fails, use **Retry save** or keep editing. Submit after all changes are saved. For `drafts/example-article-r1.md`, the feedback file is `reviews/example-article-r1.json`.

```json
{
  "source": "example-article-r1.md",
  "reviewedAt": "2026-04-27T06:00:00Z",
  "round": 1,
  "paragraphs": [
    {
      "index": 0,
      "original": "Paragraph text.",
      "status": "approved",
      "notes": null
    },
    {
      "index": 1,
      "original": "Another paragraph.",
      "status": "revised",
      "notes": "Too vague. Here's a rewrite direction: focus on the cost of not doing this."
    }
  ],
  "order": [0, 1]
}
```

- `status`: `"approved"` or `"revised"`
- `notes`: `null` for approved; reviewer's note, rewrite direction, or full rewrite for revised
- `order`: paragraph index array reflecting any drag-and-drop reordering. Respect this order in the revision.

---

## Reading Feedback and Revising

Use the submitted JSON to prepare the next round.

1. **Approved paragraphs**: carry forward unchanged (preserving reviewer's intended order)
2. **Revised paragraphs**: treat the `notes` field as instruction. If it contains a full rewrite, clean and polish it. If it contains direction only, rewrite the paragraph to satisfy that direction.
3. **Inline fact-check markers** appear in `original`. Resolve them or escalate to the reviewer before delivery.
4. **Order**: assemble the final draft in the sequence defined by `order`, not the original paragraph order
5. **Round increment**: write the revision as `{slug}-r{round+1}.md`

If a note is ambiguous, flag the uncertainty during your next self-critique.

---

## Filesystem Interface

No API calls are required. The desktop dashboard polls for drafts every two seconds. In browser mode, reload the dashboard or return to it to see new files. The server watcher only logs changes.

| Workspace path | Purpose |
| --- | --- |
| `drafts/{id}.md` | The agent places a complete draft here. The ID is the filename stem. |
| `state/{id}.json` | Opening a draft creates state with `pending` paragraphs and null notes. The app owns this file. |
| `reviews/{id}.json` | The app writes feedback as JSON and verifies it before setting `submitted` in state. |

Wait for `submitted: true` in state and a matching review file before consuming feedback. An interruption between the two file replacements can leave feedback on disk while the state is still open. Retry submission in the app. The same path is reused.

### Two-round example

1. Place `example-r1.md` in `drafts/` with `round: 1` and two blocks, `Opening.` and `Claim. [FACT-CHECK NEEDED]`.
2. Approve block 0, add the note `Add a source.` to block 1 and move block 1 first. On submission, `reviews/example-r1.json` contains `order: [1, 0]`. The inline marker is in block 1’s `original`.
3. The agent verifies the claim and writes `drafts/example-r2.md` with `round: 2`, a sourced claim first and `Opening.` second. Both start pending. Round 1 stays intact.
4. After approval and submission of round 2, the agent reads `reviews/example-r2.json` and assembles the final Markdown.

---

## Chunking Large Articles

For articles over ~800 words, use parallel subagents:

- Each subagent receives: outline, voice guide, section assignment, prior sections (for continuity)
- Each subagent completes Pass 1 and Pass 2 before returning output
- Orchestrator assembles sections, runs a final Pass 1 across the full assembled draft, then drops to `drafts/`
- Maximum section size: 600 words

Do not drop partial drafts. The file in `drafts/` should always represent a complete, self-critique-passed article.

---

## Round Conventions

- `round: 1` — first submission
- `round: 2+` — revisions
- Old rounds stay in the workspace until the reviewer or agent manually archives the corresponding draft, state and review files together.
- Never overwrite a previous round file

---

## What This Protocol Does Not Cover

- How the agent generates its initial outline (out of scope — use your own process)
- Voice, tone, or style guides (supply these separately; they don't belong in this protocol)
- Archival, Markdown compilation, distribution and publishing are external steps. ContentViewPro outputs JSON feedback.
- AI-assisted fact-checking tools (the agent is responsible for Pass 2; tooling is the agent's choice)
