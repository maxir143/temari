# CSV import

`csv_file.upload` stores the raw rows and emits `temari.inbound.received.v1` per
row; the worker maps them to `lead.ingest` / `property.upsert` with
`csvSourceMapper`, which reads the already-mapped `values` of the payload.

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
- attributes: the `attributes` headers, keyed by header name;
- `source` is always `csv`.

The `csv_file.*` path maps only the targets its mapping names: a column with no
target is dropped by the engine and never reaches `lead.ingest` or
`property.upsert` (no attributes, no external metadata).

Empty contact cells are skipped. With no phone or email the mapper throws
`sin teléfono ni correo`, so that row ends `blocked` and can be replayed after the
mapping is fixed. Headers named in the mapping must exist in the file; an unknown
one is `invalid_input` on the command itself.

One account has one `csv` connection with no secret. Each row is stored verbatim
as `{ row, mapping }` through `inbound.accept`, deduplicated by the sha256 of the
row JSON. Re-importing the same file therefore creates no new inbound records.
