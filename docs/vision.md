# Vision

Temari is a headless real-estate CRM for brokers and agents in Mexico and Spain. Customers connect their own agents, lead sources and channels. Temari is the orchestration layer: it holds the entities, runs the funnels and emits standard events. Its core feature is an AI lead assistant that works leads without supervision.

## Who it is for

- Independent agents and small brokerages (1–30 seats) in MX and ES. They lose leads because nobody answers in the first 5 minutes.
- Teams that already run their own tools (an n8n/Make flow, a custom GPT, an in-house CRM). They want a system of record with an API, not another closed UI.

## Market read

| Player | What they own | Lesson for temari |
| --- | --- | --- |
| EasyBroker (MX) | Inventory CRM, MLS network between brokers, portal syndication, broker websites | Their moat is the inventory network, and we do not have it on day one. Integrate (import from EasyBroker) instead of competing on listings. |
| Zillow (US) | Portal traffic; sells leads to agents (Premier Agent) | Lead response speed is the product agents pay for. They pay per lead, so they care about conversion. |
| Compass (US) | Agent-centric brokerage with an in-house tech stack (CRM, marketing, AI) | Agents adopt tools that do the work for them, not tools that add data entry. |
| Idealista / Fotocasa (ES), Inmuebles24 / Lamudi / Vivanuncios (MX) | Portal traffic; leads reach the agent mostly by email notification | Email is the universal lead channel; the host parses it and brings leads in through the public API. |

Positioning: **"Your leads answered in 60 seconds, qualified and booked on WhatsApp, on top of whatever you already use."** The assistant offers the customer's own inventory. Temari claims no listings network and no portal of its own. The data network grows as users onboard.

## Phases

The order is fixed. Each phase must prove its metric before the next one starts.

Temari is the brain and the orchestrator. Any host (a CRM, a portal, an omnichannel tool, the user's own apps) plugs in through the API, MCP and signed webhooks; the host owns the channel and delivers on it. Vendor connectors (Twilio, WhatsApp Cloud API, lead ads, portal email, EasyBroker, portal feeds, webchat widget), the lead inbox and conversation UI with takeover, and deals and their owners belong to a later SaaS layer or the host CRM built on top of Temari. The landing page is an open-source, plug-and-play product page: no restricted-access list.

1. **Phase 0 — Lead assistant wedge.** A host brings its leads in through the API, MCP or signed webhooks. The assistant contacts each lead on the owned conversation, qualifies it, books an appointment and hands it to a human; the host delivers on its own channel and reports receipts. Minimal properties come from manual entry or CSV import, so the assistant can answer questions. The panel is a private dev helper, not a product surface; the host connects its own messaging channel.
   - Metric: time to first contact, contact rate, appointments booked per 100 leads.
2. **Phase 1 — CRM core.** Lead funnel, activities (calls, appointments, notifications), properties, locations. Public API, MCP server and webhooks with the standard event envelope. Per-account ingestion mapping. The agent-operability fundamental: a host's own AI agent sets up and operates Temari end-to-end through MCP with an operator-issued `tmr_` key configured in the MCP client; the key secret never enters the LLM session (see D9).
   - Metric: weekly active accounts that use the API or MCP.
3. **Phase 2 — Inventory.** Listing import assistant ("bring my listings from my portal or website"). Feed export to portals ships in the SaaS layer. Matchmaking between leads and properties.
4. **Phase 3 — Network.** Shared inventory between accounts (MLS-like), market data, owner acquisition.

## Non-goals (until a phase needs them)

- A public property marketplace or SEO portal. It needs publish gates, sweeps and listing projections, and none of that serves the lead wedge.
- Visual flow builders, voice agents, a knowledge-base RAG (embeddings), billing credits. Each one pulls effort away from the core before the core converts leads. Plain-text account knowledge notes with Spanish full-text search are in; RAG and embeddings are not.
- iMessage in MX/ES. WhatsApp dominates both markets. iMessage has no open business API: Apple Messages for Business is user-initiated only, and the bridges are unofficial. Revisit only if a paying customer asks for it.
- Scraping third-party portals to cold-contact owners (FSBO). See the legal section.

## Legal ground rules (both markets)

- **The host holds the legal basis (consent) before it calls Temari, because only the host sees where the lead came from.**
  - Spain: GDPR + LSSI. Unsolicited commercial messages need consent.
  - Mexico: LFPDPPP. A privacy notice (aviso de privacidad) is required.
  - The opt-out stays a product feature. A STOP or BAJA message opens an opt-out request at once. From then on the assistant can only opt the lead out or hand it to a person, and its sends are refused. The assistant runs `lead.opt_out` only on a clear confirmation; a person can run it too.
- **AI disclosure.** EU AI Act Art. 50 transparency applies to ES users. The assistant says that it is an assistant. Make this the default in both markets.
- **WhatsApp Business policy.** Opt-in is required. Outside the 24h customer-service window, only approved templates can be sent. Lead Ads opt-in wording must cover WhatsApp contact.
- **Scraping.** Portal terms forbid it, and harvesting personal data of private sellers is a GDPR problem in ES. The "scraping assistant" may only import listings the user owns or is authorized to publish.
- **Data residency.** ES personal data hosted outside the EU is an international transfer. Mexico has no EU adequacy decision. The hosting region is an open decision; see `plan/PLAN.md`.
