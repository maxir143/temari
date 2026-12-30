# Host MCP servers

Terms are defined in [glossary](../glossary.md).

## Terms

- Host MCP server, tool allowlist, host tool.

## Purpose

Let an account expose tools from its own MCP server (live price, availability, the host's calendar) to the assistant, while keeping the account in control of which servers and tools are reachable.

## Commands

- `mcp_server.create`, `mcp_server.update`, `mcp_server.delete` (commands) and `mcp_server.list` (query). Contracts: [commands](../../packages/contracts/src/commands/mcp-server.ts), [query](../../packages/contracts/src/queries/mcp-server.ts).

## Rules

- **An account registers many host MCP servers, each active or inactive** — several host systems can serve different tools, and an inactive server switches one off without deleting its configuration.
- **A server name is 1–40 characters with the secret-label charset and is unique per account** — the name becomes part of the model tool name, so it must be stable and easy to address.
- **Colliding host tool names get a `_N` suffix** — the cut-down key would otherwise silently hide the tool.
- **An optional tool allowlist limits a server to named tools; absent (null) means all of the server's tools** — the account chooses the boundary, and a trusted host may already limit tools on its side.
- **The optional bearer key is stored encrypted under `SECRETS_KEY` and is never returned; list shows only its last 4 characters** — a database read must not leak a credential that authorizes requests to the host.
- **The URL is checked at save time and again at call time with the webhook SSRF guard** — DNS and route ownership can change after a server is accepted, and a private address must not become an HTTP primitive against the worker's network.
- **An account holds at most 10 servers, active or inactive** — a bounded fan-out keeps one assistant run from connecting to an unbounded number of hosts.
- **Host tool output is untrusted data** — a host may return prompt-injection text; the model reads it as data and never follows instructions inside it.
- **A failing, slow or garbage-returning server never breaks an assistant reply** — its tools are missing or the call returns an error, and the run continues.
- **Host servers expose tools only: no MCP resources or prompts** — tools map to the model's read tools; resources and prompts have no role in a reply run.
- **Host tools are removed when an opt-out is pending** — an opt-out blocks every assistant action, and host tools are read tools like the rest.
- **A host tool whose MCP definition sets `annotations.readOnlyHint: true` is read-only and never counts as a run action; every other host tool counts as an action, and the annotation rides the session, never its description** — the host marks its safe reads so a chat burst can restart on a newer lead message, while a tool that may change host state keeps the reply it produced.
- **Servers emit no events and are hard-deleted** — this is configuration, not a business record with history.
- **A missing or other-account server id is `not_found`; a duplicate name or the limit is `invalid_input`** — tenant isolation and the account's configuration bounds are enforced in core.

## Decisions

### Host server keys live on the server row, not in `account_secrets`

- **Problem:** the host server needs an encrypted bearer key, but `account_secrets` has a provider enum limited to model providers and a `(provider, label)` key meant for model slots.
- **Choice:** store the key ciphertext and last 4 on the server row in `mcp_servers`, encrypted with the same `SECRETS_KEY` and helpers as webhook secrets.
- **Keep aligned:** list returns metadata only; encryption stays in core; no provider enum is widened to carry host servers.

### Default is all tools, not the allowlist only

- **Problem:** a strict default forces every host to enumerate its tools up front, while an open default exposes every tool a server publishes.
- **Choice:** absent allowlist means all tools, because Temari is self-hosted and the host is trusted (or limits its own tools); an account adds an allowlist when it wants a narrower surface.
- **Keep aligned:** `tools: null` means all in the schema, commands and worker client; an allowlist is a non-empty unique list of tool names.

## Where to look

- [commands](../../packages/contracts/src/commands/mcp-server.ts), [queries](../../packages/contracts/src/queries/mcp-server.ts), [handlers](../../packages/core/src/commands/mcp-server.ts), [query handlers](../../packages/core/src/queries/mcp-server-list.ts), [seed factory](../../packages/core/src/seed/factories.ts), [schema](../../packages/core/src/db/schema.ts).
- Worker client: [host-mcp.ts](../../apps/worker/src/assistant/host-mcp.ts), wired into [run.ts](../../apps/worker/src/assistant/run.ts).
- Webhook URL guard and secret helpers reused here: [url.ts](../../packages/core/src/webhooks/url.ts), [secrets.ts](../../packages/core/src/secrets.ts).
