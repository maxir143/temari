# Product

<!-- impeccable:product-schema 1 -->

Scope: Temari's operator panel (`apps/panel`). Shared product truth (market, positioning, legal ground rules) lives in `apps/landing/PRODUCT.md` and `docs/vision.md`; this file adds what is specific to the panel.

## Platform

web

## Users

Developers and internal operators of an independent agency or brokerage (1–30 seats) in Mexico and Spain, working at a desk. The panel is a private dev helper, not a public product: it has no authentication and must never be exposed.

- They work the lead inbox: scan new leads, read the assistant's conversation, take over when a human is needed, and log the outcome.
- They also set up the account: connect a model with API keys, choose a ready-made assistant profile, define availability for bookings and add outbound webhooks.

## Product Purpose

The panel is where humans supervise the autonomous lead assistant. It shows every lead, its stage and assistant state, and the full conversation, and it lets a human step in at any moment. Success is the Phase 0 metric: time to first contact, contact rate, and appointments booked per 100 leads. The panel moves that metric by making hand-offs and takeovers fast, not by adding dashboards.

## Positioning

The assistant does the first contact. The panel is the control room over it, not another CRM to fill in by hand. Temari stays headless: everything the panel does is also reachable through commands and the API (D1).

## Operating Context

Spanish UI (`lang="es"`), private dev helper with no auth: the entry page asks for the account email and sends it as `X-Account`; the Vite dev/preview proxy injects the operator key server-side, so the browser never holds a key. Desktop only; phone layouts are out of scope for now.

Routes: `/cuenta` email entry (creates the account if missing); `/conversaciones` inbox with lead list, filters and new-lead dialog; `/conversaciones/:leadId` lead detail (old `/leads/:leadId` links redirect here) with header, timeline, message bubbles, composer, assistant controls (pause/resume/takeover) and opt-out actions; `/chat` test chat with the agent (Chat de prueba); `/importaciones` CSV import wizard; `/inventario` property tree (project → root → units, with rollups), `/inventario/nueva` and `/inventario/:propertyId` property form, `/inventario/proyectos` and `/inventario/proyectos/:projectId`, `/inventario/zonas` zones table (name, aliases, members, active property count) with create, edit and delete; `/ajustes` with tabs `inicio`, `claves`, `agente` (API y MCP), `asistente`, `disponibilidad`, `webhooks`, `bloqueados`, `cuenta`, `uso`, `conocimiento`; `/ajustes`, `/ajustes/conectar`, `/ajustes/vocabulario` and unknown settings paths redirect to `/ajustes/inicio`.

Terms come from `docs/glossary.md`. Lead stage and assistant state are separate fields (D4) and must stay visibly separate. Calls, appointments and notifications are **activities**, not events.

## Capabilities and Constraints

Every write goes through a `core` command (D1). Side effects run from the outbox, so UI state after a write can lag a moment behind the worker.

Legal constraints visible in the panel: the assistant discloses that it is a virtual assistant; STOP / BAJA opt-outs apply immediately and must be visible on the lead; WhatsApp needs opt-in and approved templates outside the 24h window.

Undecided: mobile support.

## Brand Commitments

Name: Temari. Spanish voice, plain and factual. The panel shares the landing's brand identity (`apps/landing/DESIGN.md`) in a denser operating register — confirmed by the user, 2026-12-05.

## Evidence on Hand

Behavior is covered by `apps/panel/e2e/` (inbox, account entry, settings) and core/API tests. No real customer data, screenshots or usage metrics exist yet. Do not fabricate them in empty states or demos.

## Product Principles

1. Answer first: whatever slows a takeover or hand-off is a defect.
2. The human stays in control: assistant state, opt-outs and disclosure are always visible.
3. Stage is not assistant state: never merge them in UI.
4. Headless first: the panel is one client of the commands, never a special path; it offers ready-made profiles and easy choices, while exact values, versions and expert settings live only in the API and MCP.
5. Gate every feature on the Phase 0 metric.

## Accessibility & Inclusion

Panel e2e runs axe checks (`expectAccessible` in `apps/panel/e2e/lib.ts`). Keep them passing.
