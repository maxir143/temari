# Knowledge

Terms are defined in [glossary](../glossary.md).

## Terms

- Knowledge note, knowledge search.

## Purpose

Give an account one place for plain-text answers (zones, buying process, FAQ) that the assistant and every host can search.

## Rules

- **A knowledge note is account-written plain text: a title and a body** — the account controls its own answers without a file pipeline.
- **Search is plain text, not embeddings or RAG** — Spanish full-text with case and accents folded, any word may match and results rank by relevance then recency, top 5; revisit only if misses or latency show up.
- **The assistant calls `knowledge_search` first before answering, asking back, saying it does not know or handing off on any question that is not a listing fact, and writes `text` with Spanish keywords, 2 to 4 synonyms and the lead's own words even when the lead writes in another language** — the index language is Spanish, and any word may match, so extra words bridge the language gap without hurting; the contract caps `text` at 200 characters.
- **Every note belongs to one account and is invisible to others** — tenant isolation covers list, search, update and delete.
- **A title is 1–120 characters and a body 1–4000, trimmed** — empty or overlong text is a validation error.
- **An account holds at most 500 notes** — a shortcut limit, raise when an account hits it.
- **List is newest-updated first with a cursor; search returns at most 5 notes** — hosts page their own list and the assistant gets a small answer set.
- **A missing note is `not_found` on update or delete** — an edit never creates a note silently.
- **A note has a topic: `general`, `complaint` or `legal`, default `general`** — complaint and legal answers must come from the account's own words, so topic separates the notes those questions draw on.
- **Creating without a topic stores `general`; an update without a topic keeps the stored one** — editing text never reclassifies a note by accident.
- **`knowledge.search` and `knowledge.list` accept an optional topic filter and return each note's topic; `knowledge_search` takes the same optional topic only for a complaint or a legal question and leaves it out otherwise** — the assistant finds only the complaint or legal notes a question calls for, and ordinary questions search every note.
- **The assistant reads notes through `knowledge_search`, the same `knowledge.search` query hosts use** — one read path shared with hosts; notes do not emit events.
- **No file upload, embeddings, per-lead or per-property notes, versioning or webhook events** — out of scope until a metric shows the need.

## Decisions

### Problem: leads ask about zones, process and maintenance; the assistant says it does not know

- **Choice:** accounts write short plain-text notes and the assistant searches them with Spanish full-text search before saying it does not know.
- **Keep aligned:** no embeddings or RAG until plain-text misses or latency show up; every write goes through `knowledge.upsert` or `knowledge.delete`; notes emit no events.

## Where to look

- [commands](../../packages/contracts/src/commands/knowledge.ts), [queries](../../packages/contracts/src/queries/knowledge.ts), [handlers](../../packages/core/src/commands/knowledge.ts), [query handlers](../../packages/core/src/queries/knowledge.ts), [schema](../../packages/core/src/db/schema.ts).
