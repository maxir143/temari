# CSV import

`lead.import_csv` accepts the file text and a header mapping. Its handler parses
the text with `parseCsv` (`packages/core/src/ingestion/csv-parse.ts`), validates
the mapped headers and emits `temari.inbound.received.v1` for each stored row;
the worker maps those records to `lead.ingest` with `csvMapper`.

`parseCsv` reads the first row as headers and returns one object per data row. It
handles BOM, LF/CRLF, quoted commas, doubled quotes and newlines inside quoted
fields.

`csvMapper({ row, mapping })` runs in the worker and turns a stored inbound payload into `lead.ingest`:
- name: the `name` header, else `first_name` + `last_name`;
- contacts: `phones` and `emails` headers, each labelled with the lowercased header;
- attributes: the `attributes` headers, keyed by header name;
- `source` is always `csv`.

Empty contact cells are skipped. With no phone or email the mapper throws
`no phone or email`, so that row ends `blocked` and can be replayed after the
mapping is fixed. Headers named in the mapping must exist in the file; an unknown
one is `invalid_input` on the command itself.

One account has one `csv` connection with no secret. Each row is stored verbatim
as `{ row, mapping }` through `inbound.accept`, deduplicated by the sha256 of the
row JSON. Re-importing the same file therefore creates no new inbound records.
