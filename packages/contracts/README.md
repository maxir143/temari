# Contracts

The public API of Temari: zod schemas for every command, query and event. Other packages and the apps import their input and output types from here, so a schema change reaches every consumer at once.

## How one schema becomes a route

```mermaid
flowchart LR
  A["Zod schema in a command or query file"] --> B["Catalog"]
  B --> C["API route per command and query"]
  B --> D["OpenAPI document"]
  B --> E["MCP tool"]
```

The catalog keys each entry by its name. The API loops over the catalog and mounts `POST /v1/commands/<name>` and `POST /v1/queries/<name>`. The OpenAPI document and the MCP tools read the same entries, so a new contract reaches all three with no edit in the apps.

## In and out

- In: one zod input schema, one output schema, a description and a scope per entry (`commands/`, `queries/`).
- Out: inferred TypeScript types, the route, the OpenAPI entry and the MCP tool.
- Events (`events/`) are the outbox payloads. Their type is `temari.<name>.v1`; the table below lists the names without that prefix.
- Rule: the contracts hold the only vocabulary the public API speaks (D5). Docs for them are generated, never hand-written.

## Files

| Path | Holds |
| --- | --- |
| `src/catalog.ts` | every command, query and event, by name |
| `src/commands/`, `src/queries/`, `src/events/` | one file per area: schemas and descriptions |
| `src/common.ts`, `src/limits.ts` | shared types (ids, sources, refs) and the size limits |
| `src/property-shape.ts`, `src/vocabulary/` | the property catalogs and the per-locale words |

## Names by area

Commands marked `(worker)` are internal: a worker runs them and no tenant key may. `account.create` is operator only. Access per name is set in `packages/core/src/identity.ts` (`COMMAND_ACCESS`, `QUERY_ACCESS`); see [identity](../../docs/domains/identity.md).

| Area | Commands | Queries | Events |
| --- | --- | --- | --- |
| account | `account.create`, `account.first_contact_set`, `account.human_reply_set`, `account.lead_ref_policy_set`, `account.visit_capacity_set` | `account.me` | `account.created` |
| apikey | `apikey.issue`, `apikey.revoke` | `apikey.list` | - |
| appointment | `appointment.book`, `appointment.cancel`, `appointment.outcome`, `appointment.update` | `appointment.list` | `appointment.booked`, `appointment.cancelled`, `appointment.completed`, `appointment.updated` |
| assistant | `assistant.schedule` (worker) | - | `assistant.due` |
| assistant_config | `assistant_config.create`, `assistant_config.overwrite`, `assistant_config.set_active` | `assistant_config.list` | - |
| availability | `availability.set` | `availability.list` | - |
| calendar | `calendar.delete`, `calendar.set` | `calendar.list` | - |
| call | `call.log` | - | - |
| connection | `connection.create`, `connection.disable` | `connection.list` | - |
| conversation | `conversation.assistant_repin`, `conversation.ensure` (worker), `conversation.listen_set`, `conversation.remember`, `conversation.tag`, `conversation.untag` | - | - |
| csv | `csv.transform_preview` | - | `csv.file_load` |
| csv_file | `csv_file.retag`, `csv_file.retry`, `csv_file.set_strategy`, `csv_file.settle` (worker), `csv_file.start`, `csv_file.test`, `csv_file.upload` | `csv_file.get`, `csv_file.list` | - |
| csv_mapping | `csv_mapping.delete`, `csv_mapping.save` | `csv_mapping.list` | - |
| event | `event.retry` | `event.failed_list`, `event.list` | - |
| import | - | `import.records` | - |
| inbound | `inbound.load` (worker), `inbound.replay`, `inbound.transform` (worker) | - | `inbound.blocked`, `inbound.received`, `inbound.transformed` |
| knowledge | `knowledge.delete`, `knowledge.upsert` | `knowledge.list`, `knowledge.search` | - |
| lane | `lane.resume` | `lane.list` | `lane.closed`, `lane.opened` |
| lead | `lead.assistant_claim` (worker), `lead.assistant_release` (worker), `lead.assistant_resume`, `lead.contact_save`, `lead.discard`, `lead.handoff`, `lead.handoff_check` (worker), `lead.ingest`, `lead.interest_save`, `lead.log`, `lead.merge`, `lead.opt_in`, `lead.opt_out`, `lead.opt_out_resolve`, `lead.purge`, `lead.qualify`, `lead.question_answer`, `lead.question_save`, `lead.reopen`, `lead.trash` | `lead.get`, `lead.list`, `lead.log_list`, `lead.messages` | `lead.assistant_resumed`, `lead.contact_saved`, `lead.handed_off`, `lead.handoff_unanswered`, `lead.ingested`, `lead.merged`, `lead.opt_out_requested`, `lead.opt_out_resolved`, `lead.opted_in`, `lead.opted_out`, `lead.qualified`, `lead.question_answered`, `lead.question_saved`, `lead.reinquired`, `lead.stage_changed` |
| mcp_server | `mcp_server.create`, `mcp_server.delete`, `mcp_server.update` | `mcp_server.list` | - |
| message | `message.delete`, `message.delivery`, `message.edit`, `message.log`, `message.media_describe`, `message.react`, `message.receive`, `message.reply`, `message.send_email`, `message.typing` | - | `message.delivery_requested`, `message.edited`, `message.failed`, `message.received`, `message.sent`, `message.withheld` |
| metadata | `metadata.set` | `metadata.get` | - |
| model_slot | `model_slot.clear`, `model_slot.set` | `model_slot.list` | - |
| project | `project.upsert` | `project.get`, `project.list` | `project.created`, `project.updated` |
| property | `property.upsert` | `property.brief`, `property.get`, `property.list`, `property.search` | `property.ingested`, `property.updated` |
| reference | - | `reference.get` | - |
| secret | `secret.remove`, `secret.rotate`, `secret.set` | `secret.get`, `secret.list` | - |
| setup | - | `setup.status` | - |
| token_usage | `token_usage.record` (worker) | - | - |
| usage | - | `usage.summary` | - |
| vocabulary | `vocabulary.reset`, `vocabulary.set` | `vocabulary.get`, `vocabulary.search` | - |
| webhook | `webhook.create`, `webhook.delete`, `webhook.fanout` (worker) | `webhook.list` | `webhook.delivery_requested` |
| zone | `zone.delete`, `zone.upsert` | `zone.list` | - |

## Test

`pnpm --filter @temari/contracts test` runs the schema tests. `pnpm --filter @temari/contracts typecheck` checks the types.

## Links

- Rules and vocabulary: [model](../../docs/model.md), [glossary](../../docs/glossary.md), [architecture](../../docs/architecture.md).
- Root: [README](../../README.md).
