# Chat page

Terms are defined in [glossary](../glossary.md). This is the manual surface for
talking to the agent in real time: the panel `/chat` page (Chat de prueba).

## Purpose

An operator writes **as the lead** and reads the agent's answers, so the funnel runs
end to end without a vendor account or a transport.

## Rules

- **It writes with `message.receive` and reads with `lead.messages`** — the same public commands the API exposes; there is no panel-only backdoor and no test flag.
- **The operator acts as the lead** — the body is the lead's message on the owned conversation, so the assistant answers through its normal trigger.
- **No simulated connection and no reserved identity** — the session is the owned `chat` channel without a service, so nothing depends on a fake provider row or a special domain.
- **The page runs in the private dev panel with account scoping** — the panel has no auth and is never public; the chosen account email scopes every call through `X-Account`.
- **The page never sends a human reply** — it sends only `message.receive`; the panel has no reply command in code today, so a person's answer goes through the API (`message.reply` or `message.send_email`, see [conversations](conversations.md)) — this page is a lead-side test surface only.
- **It polls, it does not push** — the thread refetches every 5 seconds while the tab is visible; a realtime transport is transport work, not a panel feature.

## Decisions

### Test through the product path, not a test mode

- **Problem:** a simulator that fakes a vendor webhook needs credentials, signatures and a provider payload, and it makes test traffic indistinguishable from real deliveries.
- **Choice:** the page enters core at the same neutral boundary a transport reaches after mapping — one command, one session, one event.
- **Keep aligned:** [page](../../apps/panel/src/pages/ChatPage.tsx), [receive command](../../packages/contracts/src/commands/message.ts), [conversations](conversations.md).
