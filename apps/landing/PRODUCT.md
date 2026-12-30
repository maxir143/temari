# Product

<!-- impeccable:product-schema 1 -->

Scope: Temari's public landing surface (`apps/landing`); product truth is shared with the Temari repository.

## Platform

web

## Users

Independent agents and small brokerages (1–30 seats) in Mexico and Spain who lose leads because nobody answers in the first five minutes. On this surface they understand how Temari works and self-host it: Temari is open source and plug-and-play, with no restricted-access list or sign-up flow on the page.

## Product Purpose

Temari is a headless real-estate CRM whose core is an autonomous AI lead assistant: it contacts, qualifies and books leads on top of the tools customers already use. The landing page explains this mechanism; it does not sell inventory, capture emails or gate access. Success for the product is time to first contact, contact rate and appointments booked per 100 leads (Phase 0 metric).

## Positioning

"Your leads answered in 60 seconds, qualified and booked on WhatsApp, on top of whatever you already use." Temari is the orchestration layer — entities, funnels and standard events — not another closed CRM or a public property marketplace. The assistant offers the customer's own inventory; Temari claims no listings network and no portal of its own (`docs/vision.md`).

## Operating Context

Spanish-language static site (`lang="es"`) with hero, how-it-works, system/connections and privacy link. Leads arrive through the customer's own system (for example Meta Lead Ads, Google Ads lead forms or portal email); the assistant replies by WhatsApp or email, qualifies the lead, books a visit and hands it back to a human. The landing is a public static page: no forms, no signup or login, no link to the panel, no API calls and no public commands. Running it means deploying the API, worker and storage as described in `docs/deploy.md`.

## Capabilities and Constraints

Confirmed: static marketing page only; the landing form and its API call are gone. Open source and plug-and-play: anyone can self-host; there is no approval step. Undecided: hosting region for EU personal data.

Legal constraints that shape copy and behavior in both markets: the assistant must disclose that it is a virtual assistant (EU AI Act Art. 50 in ES, default in both), every conversation honors STOP / BAJA immediately, WhatsApp requires opt-in and approved templates outside the 24h service window, and Mexico requires an aviso de privacidad.

## Brand Commitments

Name: Temari. Spanish voice, plain and factual. The assistant is presented as the brokerage's virtual assistant. No claim of owned inventory, portal traffic or a marketplace network.

## Evidence on Hand

Product truth from `docs/vision.md`, `docs/architecture.md` and the landing copy in `apps/landing/src/pages/index.astro`. No real customers, testimonials, logos, case studies, benchmarks or press are on hand — future work must not fabricate them. `apps/landing/src/pages/privacidad.astro` is still a placeholder ("próximamente").

## Product Principles

1. Answer first: first-contact speed is the wedge, not a dashboard feature.
2. Sit on top of the customer's existing tools, including their own inventory; claim no listings network or portal of our own.
3. Keep the human in control: disclose the assistant, allow takeover, honor opt-out.
4. Stay headless: a system of record reachable through commands, events and an API.
5. Gate expansion on the phase metric; do not add features that do not move it.
