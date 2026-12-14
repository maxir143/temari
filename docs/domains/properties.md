# Properties

Terms are defined in [glossary](../glossary.md).

## Terms

- Property, development, project, use, subtype, spec, amenity, spec catalog, delivery, financials, property operation, charge, location, place, external ref, property card, property brief.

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
- **Subtype names the form, use names the purpose; a subtype never repeats a use value, and a development has no subtype** — two fields saying the same thing drift apart.
- **A unit may be a parking space, a storage room or a room** — feeds list them as their own inventory and must not drop or mislabel them.
- **A property is active or inactive; a new property starts inactive** — nothing reaches a lead before the broker or the feed says so.
- **An inactive property never reaches search, rollups or the assistant; only the panel list and panel detail show it** — a sold, reserved or paused listing must never be offered.
- **Description is one free text in any language** — the assistant reads any language, so no per-locale copies drift.
- **Coordinates are the search key for distance and boundary search and never reach the assistant** — buyers ask by place and proximity; a point can reveal what a private address hides.
- **A property stores no place names; country, state, municipality, neighborhood and postal code derive from its coordinates through the places database** — one source of geography, no stale labels.
- **An address is one free text; tower, floor and interior number are part of it** — the user sets how precise it is by how much they type; Temari hosts no structured address data.
- **An address is private by default; a private address never reaches the assistant** — a street and number shared by mistake cannot be taken back.
- **An omitted private flag on an update keeps the stored flag** — an unrelated import must not publish a panel-managed privacy choice.
- **Coordinates and the address come from the parent when the unit has none; the address inherits together with its private flag** — a private building address must stay private through its units.
- **Delivery (ready, under construction, presale; date; finish) belongs to the unit and falls back to the parent when absent** — a presale unit can still be offered for sale or rent.
- **A delivery date carries its precision: day, month, quarter or year; a month, quarter or year date is the first day of that period** — developers promise "Q3 2027", and a faked day reads as a commitment.
- **"Delivered by X" compares against the end of the date's period** — a "2027" promise is not late until 2028.
- **Every spec key comes from the spec catalog, with one type and one canonical unit; unknown keys are refused** — free units drift (`bathrooms` stored as rooms, baños, bathrooms).
- **A spec is a characteristic of the property itself (unit scope); an amenity is a characteristic shared through the parent (group scope)** — one key may be both: a house's own pool vs a building's shared pool.
- **Only amenities come from the parent; specs never inherit** — a unit's rooms and areas are its own.
- **A value derivable from other values is never stored** — total area, price per m², fraction counts are computed at read; typed copies drift.
- **A container (building, development) reports units total, units available and the lowest available price per operation, computed at read** — rollups are derived, never stored.
- **Costs are charges under financials, never specs: kind, amount, currency and period (once, month, quarter, year)** — a cost has money semantics specs cannot carry.
- **A charge kind is maintenance fee, property tax, deposit or agency fee** — a closed list keeps feeds and the assistant on one word per cost.
- **A charge may be tied to the sale or the rental; an untied charge applies to any offer; a tied charge needs that operation on the property** — a rental deposit must never be quoted to a buyer.
- **One charge per kind and tied operation; charges never inherit** — a building's fee per unit differs by unit.
- **An operation's price may be on request instead of a number; a price filter skips it and a from-price ignores it** — a feed must never invent a price, and a fake one corrupts search.
- **Sale and rental are operations under financials; rental period, rental includes and sale financing belong to their operation** — they describe the offer, not the asset.
- **One operation per type and rental period** — a property can be rented monthly and nightly at once, never twice monthly.
- **Fractional ownership is not a core feature and has no keys: it is a unit with a sale operation, the share in its terms and the usage in its description** — a niche business must fit the building blocks, not widen them.
- **A property has at most 4 operations, 10 charges and 100 specs, and a price or amount of at most 1e9** — why: TODO(owner).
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
- **A vendor status maps to active or inactive before upsert: only an offerable status is active** — imported inventory never stores vendor status names.
- **An omitted active flag on an update keeps the stored flag** — a detail-only feed row must not silently unpublish a property.
- **Property and ref metadata hold vendor trace and freshness clocks only; no search, matching or assistant output reads them** — vendor shape must not leak past the mapper.
- **The assistant reads inventory only through the property card and the property brief, built in core with labels and privacy applied** — one module owns what a lead may hear.
- **Lifecycle updates have their own freshness clock** — an older status replay must not be discarded by a newer detail observation.
- **An import carries the vendor observation time** — a replay older than the observed row is ignored instead of rolling inventory back.

## Decisions

### Problem: warehouse-shaped property models became expensive to maintain

- **Choice:** four kinds plus development, closed subtype per kind, catalog-governed specs, vocabulary labels per locale; no publish projection, web id, dual currency, valuation or release machinery.
- **Keep aligned:** a new kind, subtype, spec key or enum value lands in the contracts catalog and every base dictionary in the same change.

### Problem: niche businesses (fractional ownership) pressure the core shape

- **Choice:** compose from unit + sale operation + terms + description.
- **Keep aligned:** never add a fractional subtype, spec key, column or counter.

### Problem: external sources are the primary dedupe signal

- **Choice:** dedupe on account + source + external id. A user merge moves refs and children onto one property; newest child wins on key conflict — newest means the child whose value was edited last; a merge that moves or copies a row keeps its edit timestamp, so ranking never depends on when a merge happened.
- **Keep aligned:** connectors never dedupe themselves; they map a raw record to the public upsert input and let inventory decide.

### Problem: grouping developments under one commercial umbrella

- **Choice:** separate project entity with a project id on root properties, not a property kind.
- **Keep aligned:** project never gains property fields; anything shared physically belongs to a development's amenities.

### Problem: location must serve place and proximity queries without hosting private addresses

- **Choice:** coordinates as search key, place names from our own places database (boundaries are a self-maintained product dataset), one free-text address with a private flag, geocoding by an external provider behind an adapter.
- **Keep aligned:** never store a provider's polygons or labels as our places; a new place field goes to the places database, not the property; never add precision, floor or tower columns.

### Problem: add-ons must not widen the common interface

- **Choice:** media, legal/public documents and owner/builder/architect parties are separate future commands, not required fields of the upsert input.
- **Keep aligned:** leads, deals, assistant and panel store a property id and use queries; they never import inventory tables or helpers.

## Where to look

- [write surface](../../packages/contracts/src/commands/property.ts), [read surface](../../packages/contracts/src/queries/property.ts), [project write surface](../../packages/contracts/src/commands/project.ts), [project read surface](../../packages/contracts/src/queries/project.ts), [catalogs](../../packages/contracts/src/property-shape.ts), [vocabulary](vocabulary.md), [hidden rules](../../packages/core/src/inventory/property.ts).
