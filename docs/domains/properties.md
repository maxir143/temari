# Properties

Terms are defined in [glossary](../glossary.md).

## Terms

- Property, property operation, property spec, external ref.

## Purpose

Give every other module one narrow way to store and find inventory. Domain rules and side effects stay behind that interface.

## Rules

- **A property is terrain, house, building or unit** — a closed kind vocabulary keeps matching and UI copy stable.
- **A unit may point at a building; a standalone unit has no parent** — one table covers grouped and independent inventory.
- **Only a unit may have a parent, and that parent must be a building** — one table covers grouped and independent inventory.
- **A property has at most 4 operations and 100 specs, and a price of at most 1e9** — why: TODO(owner).
- **A property's kind cannot change after creation** — downstream matching assumes a stable construction type.
- **An external ref is unique per account and source** — two feeds can reuse the same id for different things.
- **Several refs can point to one property only after a user merge** — cross-source identity is an explicit human decision.
- **A property id and a ref that point at different properties are refused** — a feed row must never silently rewrite another property.
- **A property with children cannot be merged** — a closed parent would leave its units with stale inheritance.
- **The last write to a property wins** — an import must not need a merge queue to be correct.
- **A replay older than the ref's observed time is ignored** — out-of-order feed rows must not roll inventory back.
- **Sale and rental each get their own operation row** — one property can be both without duplicate price columns.
- **Only group specs come from the parent building** — unit-scope specs on a building describe the building, not its units.
- **Coordinates are canonical; place names are labels** — map search has not been built yet.
- **Callers send neutral patches and receive ids** — vendor vocabulary and domain rules stay hidden.
- **Only inventory handlers write inventory tables** — one write path (D1).
- **Side effects are outbox events** — fan-out must not run inside a request (D2).
- **Vendor code stays in adapters** — deleting an adapter must not need a data migration (D3).
- **A vendor status maps to a core status before upsert** — imported inventory never stores vendor status names or invents a new core status.
- **An omitted status on an update keeps the stored status** — a detail-only feed row must not silently unpublish a property.
- **Lifecycle updates have their own freshness clock** — an older status replay must not be discarded by a newer detail observation.
- **An import carries the vendor observation time** — a replay older than the observed row is ignored instead of rolling inventory back.

## Decisions

### Problem: warehouse-shaped property models became expensive to maintain

- **Choice:** keep four kinds, open subtype text and scoped key/value specs. No publish projection, web id, dual currency, valuation or release machinery.
- **Keep aligned:** add a construction kind only when a real business cannot be expressed; narrow subtypes later with an account vocabulary, not a code enum.

### Problem: external sources are the primary dedupe signal

- **Choice:** dedupe on account + source + external id. A user merge moves refs and children onto one property; newest child wins on key conflict.
- **Keep aligned:** connectors never dedupe themselves; they map a raw record to the public upsert input and let inventory decide.

### Problem: add-ons must not widen the common interface

- **Choice:** media, legal/public documents and owner/builder/architect parties are separate future commands, not required fields of the upsert input.
- **Keep aligned:** leads, deals, assistant and panel store a property id and use queries; they never import inventory tables or helpers.

## Where to look

- [write surface](../../packages/contracts/src/commands/property.ts), [read surface](../../packages/contracts/src/queries/property.ts), [hidden rules](../../packages/core/src/inventory/property.ts).
