# Properties

Terms are defined in [glossary](../glossary.md).

## Terms

- Property, development, project, use, subtype, spec, amenity, spec catalog, placement, delivery, financials, property operation, location, place, external ref.

## Purpose

Give every other module one narrow way to store and find inventory. Domain rules and side effects stay behind that interface.

## Rules

- **A project groups root properties: developments, buildings, houses and terrains with no parent; it never holds a unit directly** — a project is the commercial umbrella, units belong to their building or development.
- **A property belongs to at most one project; children reach it through their root** — one membership per tree, no copy to drift.
- **A project carries only its name, description and developer name** — location, specs, amenities, operations and delivery stay on the properties that own them.
- **A project is created and edited only through project commands; a property joins one through its project id** — one write path per entity (D1).
- **A property kind is terrain, house, building, unit or development** — a closed kind vocabulary keeps matching, feeds and agent words stable.
- **A unit's parent is a building or a development; a house, terrain or building may have a development as parent; a development has no parent** — vertical buildings and horizontal projects (gated houses, lot subdivisions) share one table.
- **A property's kind cannot change after creation** — downstream matching assumes a stable construction type.
- **Use is one of residential, commercial, industrial, mixed, agricultural, tourist** — matching filters on use before anything else.
- **Subtype is a closed list per kind; a subtype outside its kind's list is refused** — fast exact queries and 1:1 feed mapping. Wording no list covers goes in the description.
- **Description is one free text in any language** — the assistant reads any language, so no per-locale copies drift.
- **Coordinates are the canonical location and public data; distance and boundary search resolve from them** — buyers ask by place and proximity, not by address fields.
- **A property stores no place names; country, state, municipality, neighborhood and postal code derive from its coordinates through the places database** — one source of geography, no stale labels.
- **An address is free text the user seeds: a public address anyone may read and a private address (street, number, interior) shared only when the user opts in to reveal it** — Temari hosts no structured private address data.
- **Revealing the private address requires one** — an opt-in with nothing behind it is a broken promise to the lead.
- **A reveal opt-in is written only against the private address it was checked with** — a concurrent replacement rejects the update instead of revealing a different address than the one approved.
- **A CSV import never writes the reveal opt-in: it is not a CSV target** — an unrelated import must not revoke a panel-managed privacy choice; a property created by import keeps the false default.
- **Precision (exact, street level, neighborhood level, approximate) is stated only with coordinates** — it qualifies the point, nothing else.
- **A unit owns its placement: floor and tower** — they locate the unit, not the building, so they never inherit. Coordinates and addresses come from the parent when the unit has none.
- **Delivery (ready, under construction, presale; date; finish) belongs to the unit and falls back to the parent when absent** — a presale unit can still be offered for sale or rent.
- **Every spec key comes from the spec catalog, with one type and one canonical unit; unknown keys are refused** — free units drift (`bathrooms` stored as rooms, baños, bathrooms).
- **A spec is a characteristic of the property itself (unit scope); an amenity is a characteristic shared through the parent (group scope)** — one key may be both: a house's own pool vs a building's shared pool.
- **Only amenities come from the parent; specs never inherit** — a unit's rooms and areas are its own.
- **A value derivable from other values is never stored** — total area, price per m², fraction counts are computed at read; typed copies drift.
- **A container (building, development) reports units total, units available and the lowest available price per operation, computed at read** — rollups are derived, never stored.
- **Recurring costs (maintenance fee, property tax) are specs with a currency per month or year** — they describe the asset, whatever the offer.
- **Sale and rental are operations under financials; rental period, rental includes and sale financing belong to their operation** — they describe the offer, not the asset.
- **One operation per type and rental period** — a property can be rented monthly and nightly at once, never twice monthly.
- **Fractional ownership is not a core feature; it is composed: a development with units of subtype fraction, each with its own sale operation and usage-weeks specs** — a niche business must fit the building blocks, not widen them.
- **A property has at most 4 operations and 100 specs, and a price of at most 1e9** — why: TODO(owner).
- **An external ref is unique per account and source** — two feeds can reuse the same id for different things.
- **Several refs can point to one property only after a user merge** — cross-source identity is an explicit human decision.
- **A property id and a ref that point at different properties are refused** — a feed row must never silently rewrite another property.
- **A property with children cannot be merged** — a closed parent would leave its units with stale inheritance.
- **The last write to a property wins** — an import must not need a merge queue to be correct.
- **A replay older than the ref's observed time is ignored** — out-of-order feed rows must not roll inventory back.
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

- **Choice:** four kinds plus development, closed subtype per kind, catalog-governed specs, vocabulary labels per locale; no publish projection, web id, dual currency, valuation or release machinery.
- **Keep aligned:** a new kind, subtype, spec key or enum value lands in the contracts catalog and every base dictionary in the same change.

### Problem: niche businesses (fractional ownership) pressure the core shape

- **Choice:** compose from development + unit subtype fraction + operation + specs.
- **Keep aligned:** add a spec key, never a fractional column or counter.

### Problem: external sources are the primary dedupe signal

- **Choice:** dedupe on account + source + external id. A user merge moves refs and children onto one property; newest child wins on key conflict.
- **Keep aligned:** connectors never dedupe themselves; they map a raw record to the public upsert input and let inventory decide.

### Problem: grouping developments under one commercial umbrella

- **Choice:** separate project entity with a project id on root properties, not a property kind.
- **Keep aligned:** project never gains property fields; anything shared physically belongs to a development's amenities.

### Problem: location must serve place and proximity queries without hosting private addresses

- **Choice:** coordinates canonical, place names from our own places database (boundaries are a self-maintained product dataset), free-text public and private addresses with reveal opt-in, geocoding by an external provider behind an adapter.
- **Keep aligned:** never store a provider's polygons or labels as our places; a new place field goes to the places database, not the property.

### Problem: add-ons must not widen the common interface

- **Choice:** media, legal/public documents and owner/builder/architect parties are separate future commands, not required fields of the upsert input.
- **Keep aligned:** leads, deals, assistant and panel store a property id and use queries; they never import inventory tables or helpers.

## Where to look

- [write surface](../../packages/contracts/src/commands/property.ts), [read surface](../../packages/contracts/src/queries/property.ts), [project write surface](../../packages/contracts/src/commands/project.ts), [project read surface](../../packages/contracts/src/queries/project.ts), [catalogs](../../packages/contracts/src/property-shape.ts), [vocabulary](vocabulary.md), [hidden rules](../../packages/core/src/inventory/property.ts).
