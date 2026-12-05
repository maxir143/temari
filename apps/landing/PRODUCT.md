# Product

<!-- impeccable:product-schema 1 -->

Scope: Temari's public landing surface (`apps/landing`); product truth is shared with the Temari repository.

## Platform

web

## Users

Independent agents and small brokerages (1–30 seats) in Mexico and Spain who lose leads because nobody answers in the first five minutes. On this surface they evaluate Temari and join a restricted-access waitlist. Existing customers have a separate path to the panel login.

## Product Purpose

Temari is a headless real-estate CRM whose core is an autonomous AI lead assistant: it contacts, qualifies and books leads on top of the tools customers already use. The landing page exists to capture waitlist emails and explain this mechanism; it does not sell inventory. Success for the landing is qualified waitlist entries; success for the product is time to first contact, contact rate and appointments booked per 100 leads (Phase 0 metric).

## Positioning

"Your leads answered in 60 seconds, qualified and booked on WhatsApp, on top of whatever you already use." Temari is the orchestration layer — entities, funnels and standard events — not another closed CRM or a public property marketplace. No inventory claim at launch (`docs/vision.md`).

## Operating Context

Spanish-language site (`lang="es"`) with hero, how-it-works, audience, waitlist form and privacy link. The explained workflow connects Meta Lead Ads, Google Ads lead forms and portal email; the assistant replies by WhatsApp or email, qualifies the lead, books a visit and hands it back to a human. The landing posts an email only to `POST /v1/commands/waitlist.join` on `PUBLIC_API_URL`, uncredentialed, and links existing users to `${PUBLIC_PANEL_URL}/login`. Access opens to a reduced group; timing is not promised.

## Capabilities and Constraints

Confirmed: email-only waitlist form; repeated joins store one entry; the waitlist command accepts public CORS without a session cookie; landing has no self-serve signup yet (explicitly deferred, despite the vision's mention of signup). Undecided: waitlist-to-access timing, signup on this surface, hosting region for EU personal data.

Legal constraints that shape copy and behavior in both markets: the assistant must disclose that it is a virtual assistant (EU AI Act Art. 50 in ES, default in both), every conversation honors STOP / BAJA immediately, WhatsApp requires opt-in and approved templates outside the 24h service window, and Mexico requires an aviso de privacidad.

## Brand Commitments

Name: Temari. Spanish voice, plain and factual. The assistant is presented as the brokerage's virtual assistant. No claim of owned inventory, portal traffic or a marketplace network.

## Evidence on Hand

Product truth from `docs/vision.md`, `docs/architecture.md` and the landing copy in `apps/landing/src/pages/index.astro`; behavior covered by `apps/panel/e2e/landing.e2e.test.ts` and `apps/api/src/waitlist.test.ts`. No real customers, testimonials, logos, case studies, benchmarks or press are on hand — future work must not fabricate them. `apps/landing/src/pages/privacidad.astro` is still a placeholder ("próximamente").

## Product Principles

1. Answer first: first-contact speed is the wedge, not a dashboard feature.
2. Sit on top of the customer's existing tools; earn the inventory claim later, in Phase 2.
3. Keep the human in control: disclose the assistant, allow takeover, honor opt-out.
4. Stay headless: a system of record reachable through commands, events and an API.
5. Gate expansion on the phase metric; do not add features that do not move it.
