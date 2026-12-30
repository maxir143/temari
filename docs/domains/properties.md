# Properties

Terms are defined in [glossary](../glossary.md).

## Terms

- Property, development, project, zone, use, subtype, spec, amenity, spec catalog, delivery, financials, property operation, charge, location, place, property card, property brief, tag, effective tags, inventory scope, property change.

## Purpose

Give every other module one narrow way to store and find inventory. Domain rules and side effects stay behind that interface.

## Rules

- **A project groups root properties: developments, buildings, houses and terrains with no parent; it never holds a unit directly** — a project is the commercial umbrella, units belong to their building or development.
- **A property belongs to at most one project; children reach it through their root** — one parent path per tree, no copy to drift.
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
- **A property's media is an ordered list of up to 50 media links, unique by url; upsert omits to keep, sends the full list to replace and `[]` to clear, follows the detail freshness clock and records `media` in the updated event's `fields`** — list order is priority, and an out-of-order detail replay must not rewrite it.
- **Property media never inherits from the parent** — a building photo shown as the unit's photo misleads the lead.
- **`property.get` returns every media link with its metadata, `property.brief` the first 10 without metadata and a search card only `media_count`; `property.list` is unchanged** — one module owns what a lead may hear, and a link's metadata never reaches the assistant.
- **Coordinates are the search key for distance and boundary search and never reach the assistant** — buyers ask by place and proximity; a point can reveal what a private address hides.
- **Place names are state, city and neighborhood stored on the property from the host** — the host already knows the names and the places database was never built.
- **The three place names are one group, separate from coordinates and address: a property with none reads all three from its nearest ancestor that has any, and one with at least one never mixes in its ancestor's others** — a unit with its own address and no names keeps its address and takes the building's names.
- **Place names are public even when the address is private; the search card and the brief return them while street, number and coordinates stay hidden** — a coarse location is safe and a lead needs it.
- **A zone is an account-owned location alias or group of places: a name, aliases and 1–100 members `{ state?, city?, neighborhood? }` where every given key must match** — the host knows the words buyers use for its neighborhoods and the places database was never built.
- **One member is an alias and many are a group; zones do not nest, and supplied aliases and members replace the old lists while an omitted field keeps it** — a zone is one resolution step, not a tree, and a full replacement keeps writes predictable.
- **Zone names and aliases are unique per account after folding, across all zones, and writes are serialized per account** — two spellings of the same zone would split search results, and a concurrent write must not claim one name twice.
- **A neighborhood label is "Neighborhood, City" and a city label is "City, State", dropping the parent when it is null** — the label disambiguates a place repeated across cities and can be sent back as text.
- **`property.search` takes up to five location texts joined with OR and resolves each one in order: exact zone name or alias; exact place name (neighborhood, city, state); exact display label; zone with the same words in any order; place name with the same words in any order (neighborhood, city, state); place name with its own city or state words stripped from the end or start (same words beat starts-with; neighborhoods, then cities); place name starts with the text's words in order (neighborhoods, then cities, never states); unique pg_trgm similarity ≥ 0.6; otherwise `none` with up to three suggestions** — the assistant sends the lead's words, never ids, and an unmatched text is reported instead of silently dropping the filter.
- **Location words split on non-alphanumerics, map `cdmx`, `df`, `d f`, `distrito federal` and `mexico city` to `ciudad de mexico`, map roman i–xii and ordinal/suffixed section numbers to digits, drop articles (`el`, `la`, `los`, `las`, `the`) anywhere, drop generic words (`todo`, `colonia`, `barrio`, `distrito`, `alcaldia`, `delegacion`, `municipio`, `seccion`, `section`, `neighborhood`) plus a single `de`/`of` directly after a dropped word even across an article, and drop `zona de` as a phrase while `zona` alone stays; exact folded strings still win first; an unmatched `zona X` (English: `X area`, `X neighborhood`, `X neighbourhood`, leading `the` dropped) retries as `X` when that matches exactly, by same words, or as a section or several neighborhoods, and an unmatched `X/Y` returns the homes of each part that matches at one level** — "Polanco V" must not widen into all of Polanco, "todo Polanco" and "toda la CDMX" mean Polanco and Ciudad de México, "Zona Rosa" keeps both words, and buyers say "zona X" for X and "X/Y" for either one, so a real name that starts with Zona still wins first.
- **A neighborhood hit by exact, same-word or parent-stripped name also includes same-city neighborhoods whose name words start with it unless the text names a section number; exact display labels are precise and never expand** — buyers say "Polanco" for every Polanco section, but a label they chose is exact.
- **Similarity ≥ 0.6 matches only one best candidate and refuses a candidate whose digit section words differ from the text's or whose words are all in a longer text (a wider place); `none` suggests up to three labels whose best label/plain-name similarity is ≥ 0.3 or whose name contains every text word, never an empty zone** — a fuzzy hit never widens or changes a section, and an unmatched text stays reported.
- **Ciudad de México is both city and state: text whose words are `ciudad de mexico` matches rows by either city or state, reporting `state` with the state name when any row matches only by state** — "CDMX" must find homes stored under either level.
- **`property.search` takes an optional `name` (1–120 chars) ANDed with the other filters: the folded name contains the folded text literally (`exact`, never LIKE), else pg_trgm `strict_word_similarity(query, name) >= 0.5` or a 4+ char word with the same letters as a home word in another order (`robel` / "Roble"), after the strict hits by score (`similar`) — `strict_word_similarity` compares whole words, so a text sharing only the start of a home word (`condesa` vs "Condos") is `none`, never offered, else no items (`none`); `name_match` appears only when `name` was sent and an exact hit hides similar ones** — a lead asking for "Casa Roble" is found, and "Casa Rosa" must not be reported as exact just because it scores high against "Casa Roble".
- **A home name also matches when ordinal marks (º, ª, with an optional dot) and other punctuation become one space each on both sides, except a dot or comma between two digits, and the folded name is at least 4 characters; this runs only after the plain text finds nothing, and the reply check (`homeNameIn`) compares the same whole words** — a lead who writes "4.º Derecha" for "4º Derecha" is talking about the same home, while an amount such as 2,412 must never name the home 412.
- **A text with `none` adds no properties and an all-none search returns no items** — an unresolved filter must never widen the result to the whole inventory.
- **Place and zone comparisons fold text on both sides with one SQL helper: trim, lowercase, fold accents and collapse spaces** — "Polanco", "polancó" and "POLANCO" resolve as one name.
- **`zone.list` is ordered by name and counts active properties per zone over effective places in one query** — an empty zone stays visible to the broker and inherited unit places count once.
- **Location search resolves names, aliases and labels only: no geometry, radius or map search** — add PostGIS when a host needs distance.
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
- **A property has at most 4 operations, 10 charges and 100 specs, and a price or amount of at most 1e9** — the counts bound one upsert's size, and the amount cap is the largest value the price and charge fields accept.
- **A property is deduplicated by account + `ref_source` + `ref_id`; a property may be created without a ref** — a host id names one record, and panel-created inventory needs no invented ref.
- **A property id and a ref that point at different properties are refused** — a feed row must never silently rewrite another property.
- **The last write to a property wins** — an import must not need a reconciliation queue to be correct.
- **Callers send neutral patches and receive ids** — vendor vocabulary and domain rules stay hidden.
- **Only inventory handlers write inventory tables** — one write path (D1).
- **Side effects are outbox events** — fan-out must not run inside a request (D2).
- **Vendor code stays in adapters** — deleting an adapter must not need a data migration (D3).
- **A vendor status maps to active or inactive before upsert: only an offerable status is active** — imported inventory never stores vendor status names.
- **An omitted active flag on an update keeps the stored flag** — a detail-only feed row must not silently unpublish a property.
- **Freshness clocks are typed: `detail_observed_at` and `lifecycle_observed_at`; an upsert with an `observed_at` older than the clock of its `observed_scope` (`detail` default, `lifecycle`) is ignored** — an out-of-order replay must not bring back a sold listing.
- **The assistant reads inventory only through the property card and the property brief, built in core with labels and privacy applied** — one module owns what a lead may hear.
- **Tags are host words: a home's effective tags are its own plus its ancestors'; tags never reach the card or the brief** — the host filters by them, the lead never reads them.
- **An inventory scope limits what a chat's reads return: the agent tags and the chat tags must each overlap the effective tags, and a home-scoped chat sees that home and its units; an empty scope sees everything** — one SQL predicate (`inventoryScopeSql`) serves every read, so a home outside the scope never reaches the model.
- **A scoped read reports a place or project that exists only outside the scope as not found** — a name the lead cannot see must not be suggested.
- **A command that takes a property id refuses a home outside the chat's scope with the same error as an unknown id** — a write must not reach a home the read hid.
- **An empty scope object is the same as no scope, decided by one helper (`inventoryScopeIsEmpty`)** — an empty scope must not drop zones or projects.
- **Each real change of a price, the active flag or delivery writes one `property_changes` row in the upsert's transaction; a value equal to the stored one, a new property and a late update write none** — the chat learns what changed, not a copy of the home.
- **Change reads fold per home, field and operation to the oldest old value and the newest new value, and drop a fold that returned to its start** — a price that went up and back down is not news.

## Decisions

### Problem: warehouse-shaped property models became expensive to maintain

- **Choice:** four kinds plus development, closed subtype per kind, catalog-governed specs, vocabulary labels per locale; no publish projection, web id, dual currency, valuation or release machinery.
- **Keep aligned:** a new kind, subtype, spec key or enum value lands in the contracts catalog and every base dictionary in the same change.

### Problem: niche businesses (fractional ownership) pressure the core shape

- **Choice:** compose from unit + sale operation + terms + description.
- **Keep aligned:** never add a fractional subtype, spec key, column or counter.

### Problem: external sources are the primary dedupe signal

- **Choice:** dedupe on account + `ref_source` + `ref_id`; a property may have no ref. A ref that names another property is refused, and inventory decides the upsert instead of the connector.
- **Keep aligned:** connectors never dedupe themselves; they map a raw record to the public upsert input and let inventory decide.

### Problem: grouping developments under one commercial umbrella

- **Choice:** separate project entity with a project id on root properties, not a property kind.
- **Keep aligned:** project never gains property fields; anything shared physically belongs to a development's amenities.

### Problem: location must serve place and proximity queries without hosting private addresses

- **Choice:** coordinates as the proximity search key, state, city and neighborhood place names stored on the property from the host, account-owned zones and place search over effective places, one free-text address with a private flag, geocoding by an external provider behind an adapter.
- **Keep aligned:** never store a provider's polygons or labels; never add a postal code, precision, floor or tower column; a new place field outside state, city and neighborhood goes through a contract decision, not a silent column.

### Problem: add-ons must not widen the common interface

- **Choice:** property media is one ordered `media` jsonb column of media links (max 50, unique urls, full replace on upsert, detail freshness, no inheritance); legal/public documents and owner/builder/architect parties stay separate future commands, not fields of the upsert input.
- **Keep aligned:** leads, deals, assistant and panel store a property id and use queries; they never import inventory tables or helpers.

## Where to look

- [write surface](../../packages/contracts/src/commands/property.ts), [read surface](../../packages/contracts/src/queries/property.ts), [project write surface](../../packages/contracts/src/commands/project.ts), [project read surface](../../packages/contracts/src/queries/project.ts), [zone write surface](../../packages/contracts/src/commands/zone.ts), [zone read surface](../../packages/contracts/src/queries/zone.ts), [catalogs](../../packages/contracts/src/property-shape.ts), [vocabulary](vocabulary.md), [hidden rules](../../packages/core/src/inventory/property.ts), [zone rules](../../packages/core/src/inventory/zone.ts), [text folding](../../packages/core/src/db/fold.ts).
