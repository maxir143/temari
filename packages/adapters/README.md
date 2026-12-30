# Adapters

The edge of Temari: code that reads a vendor's or a host's raw data and turns it into a neutral shape. Core never sees vendor field names. Today the only adapter is the CSV mapping.

## Where a raw row goes

```mermaid
flowchart LR
  A["Raw row in the stored record"] --> B["CSV mapper in adapters"]
  B --> C["Neutral lead or property"]
  C --> D["Core command lead.ingest or property.upsert"]
```

The mapper runs in the worker, after the raw row is stored. A bad mapping blocks only its row, and the raw payload stays for a replay.

## In and out

- In: the raw payload of an inbound record and a mapping saved for the account.
- Out: a neutral lead or property shape. Core validates it through the command's zod schema.
- Adapters never write to the database and never dedupe. Deduplication belongs to core.
- A mapper is a pure function of its input: it imports only the contracts and zod, so it can run in a test with no database.

## Files

| Path | Holds |
| --- | --- |
| `src/csv/mapper.ts` | `csvMapper` and `csvSourceMapper`: mapping rules and transforms |
| `src/csv/README.md` | the CSV mapping rules, field sources and the stored payload shapes |
| `src/errors.ts` | `RetryableError`, the error a worker retries with backoff |
| `src/index.ts` | the public exports |

## Test

`pnpm --filter @temari/adapters test` runs the mapper tests. `pnpm --filter @temari/adapters typecheck` checks the types.

## Links

- CSV mapping in full: [csv/README.md](src/csv/README.md).
- Rules: [ingestion](../../docs/domains/ingestion.md), [vocabulary](../../docs/domains/vocabulary.md), [architecture](../../docs/architecture.md).
- Root: [README](../../README.md).
