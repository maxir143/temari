# Vocabulary

Terms are defined in [glossary](../glossary.md).

## Terms

- Vocabulary, vocabulary locale, spec catalog, use, subtype, property operation.

## Purpose

Give the assistant and every account one central language: stable keys to reason on, per-locale words to speak to leads and feeds.

## Rules

- **Every catalog key has a stable key; labels never replace keys in storage, queries or tool schemas** — the agent reasons on one central language.
- **Each key has a label, optional plural and aliases per locale: en, en-GB, es-MX, es-ES** — the agent uses the account's regional words.
- **en and es-MX are complete bases; en-GB and es-ES hold only differences and fall back to their base** — regional deltas stay small and cannot go missing.
- **A label is unique within its domain and locale** — a word must map back to exactly one key.
- **A new locale is one delta file plus one locale value** — languages grow without touching keys.
- **Accounts may override labels and aliases, never add, rename or remove keys** — wording is the account's, the type system is ours.
- **Search uses the account's overrides on top of the base dictionary** — an account's own word must map back to its key.
- **An account override replaces one key's label, plural and aliases in one locale; reset restores the base** — overrides are per key, never partial merges.
- **Lookup matches exact normalized words (case and accents ignored) against labels, plurals and aliases** — a near match must never silently pick a key.
- **Prompts and tool descriptions carry keys; labels are rendered in place before the model call** — prompts stay stable while wording changes.
- **A wording search maps free text to keys through labels and aliases** — the assistant turns "3 recámaras" into `spec.bedrooms`.

## Decisions

### Problem: the same thing has different regional words (recámaras / dormitorios, alberca / piscina)

- **Choice:** stable catalog keys everywhere in storage, queries and tool schemas; labels, plurals and aliases per locale in base dictionaries, with account overrides on top.
- **Keep aligned:** base dictionaries are typed against the contracts catalogs, so a missing key fails typecheck; an override never adds, renames or removes a key.

## Where to look

- [base dictionaries](../../packages/contracts/src/vocabulary/), [catalogs](../../packages/contracts/src/property-shape.ts).
