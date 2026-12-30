# CSV import

`csv_file.upload` stores the raw rows and emits `temari.inbound.received.v1` per
row; the worker maps them to `lead.ingest` / `property.upsert` with
`csvSourceMapper`, which reads the already-mapped `values` of the payload. The
mapping targets are `CSV_TARGET_FIELDS` (contracts): for a property row that is
`ref_id` (with `ref_source` `csv`), `kind`, `subtype`, `use`, `name`, `description`,
`active`, `location.latitude` / `longitude` / `address` / `address_private`,
`financials.sale.*` / `financials.rental.*` and `specs.*` (bedrooms,
bathrooms, half_bathrooms, parking_spaces, built_area, lot_area, year_built).

Property rows map with the vocabulary, not a hand-rolled table: `kind` resolves
through `vocabularyLookup(value, { domain: 'kind' })` and falls back to a unit
subtype match (so `terreno`, `casa`, `edificio`, `desarrollo` and
`departamento`/`piso` all load); unknown kind wording still refuses the row.
`subtype` and `use` resolve in `subtype.<kind>` / `use`; wording the vocabulary
does not know is never a refusal — it is appended to the description.
A price cell whose text is a price-on-request word (`a consultar`, `consultar`,
`precio a consultar`, `on request`, `poa` — case-insensitive) maps to
`price_on_request: true` with no price, so a feed never invents a number.
Spec numbers become `{ key, scope: 'unit', value }` specs (the unit is implied
by the catalog), operation prices move under `financials.operations`, the
maintenance fee becomes a monthly `maintenance_fee` charge (with its own
currency, else the sale or rental currency of the same row; with neither the
charge is skipped because a charge cannot carry a currency the row does not
state), and
coordinates land under `location` (a lone coordinate is dropped; both or
none). The `active` target maps the vendor status to the flag: active words
(`disponible`, `activo`, `available`, …) set it true, any other non-empty value
false, and an empty cell omits it so an update keeps the stored flag. The
`location.address_private` target only moves on an explicit word: private words
(`privada`, `true`, `sí`, …) set it true, public words (`pública`, `false`, `no`, …)
false, and anything else omits it so a feed never publishes or hides an address
the panel chose.

The old CSV targets are renamed: lead `source_ref` → `ref_id`; property
`external.external_id` → `ref_id` with `ref_source` `csv`.

`csvSourceMapper` still accepts the stored `{ row, mapping }` payload of the
removed `lead.import_csv` command and maps it with `csvMapper`, so inbound
records created before the `csv_file.*` pipeline keep loading.

`parseCsv` (`packages/core/src/ingestion/csv-parse.ts`) reads the first row as
headers and returns one object per data row. It handles BOM, LF/CRLF, quoted
separators, doubled quotes and newlines inside quoted fields, and detects the
delimiter (`,` `;` or tab) from the first non-empty line.

`csvMapper({ row, mapping })` runs in the worker and turns a stored inbound payload into `lead.ingest`:
- name: the `name` header, else `first_name` + `last_name`;
- contacts: `phones` and `emails` headers, each labelled with the lowercased header;
- metadata: the `attributes` headers, keyed by header name;
- `ref_id`: the `source_ref` header, with `ref_source` `csv`;
- `source` is always `csv`.

The `csv_file.*` path maps only the targets its mapping names: a column with no
target is dropped by the engine and never reaches `lead.ingest` or
`property.upsert`; the raw row keeps it.

A field source is `single`, `chain`, `concat` or `constant`: `constant` carries
a `value` and no columns and applies it to every row, covering a target whose
column is missing from the CSV, while a column can use the `default` transform
for empty cells.

Empty contact cells are skipped. With no phone or email the mapper throws
`sin teléfono ni correo`, so that row ends with status `blocked` and load state
`failed`, and can be replayed after the mapping is fixed. Headers named in the mapping must exist in the file; an unknown
one is `invalid_input` on the command itself.

One account has one `csv` connection with no secret. The CSV upload path stores
each row verbatim as an inbound record. Its dedup key is a canonical hash of the
category and the row, unique per connection, so re-importing the same file creates
no new inbound records. A remap keeps the key: the same category and row never load
twice.
