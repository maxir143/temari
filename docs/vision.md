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
| Idealista / Fotocasa (ES), Inmuebles24 / Lamudi / Vivanuncios (MX) | Portal traffic; leads reach the agent mostly by email notification | Email lead parsing is the universal ingestion channel. It covers every portal before any API deal exists. |

Positioning: **"Your leads answered in 60 seconds, qualified and booked on WhatsApp, on top of whatever you already use."** Temari makes no inventory claim at launch. The data network grows as users onboard.

## Phases

The order is fixed. Each phase must prove its metric before the next one starts.

1. **Phase 0 — Lead assistant wedge.** Connect Meta Lead Ads, Google Ads lead forms and portal lead emails. The assistant contacts each lead on WhatsApp (email as fallback), qualifies it, books an appointment and hands it to a human. Minimal properties come from a manual entry, CSV or URL import, or the EasyBroker API, so the assistant can answer questions. Panel: lead inbox, conversation view, takeover button. Landing page with a waitlist and signup.
   - Metric: time to first contact, contact rate, appointments booked per 100 leads.
2. **Phase 1 — CRM core.** Lead and deal funnels, activities (calls, appointments, notifications), owners, properties, locations. Public API, MCP server and webhooks with the standard event envelope. Per-account ingestion mapping. Telegram and SMS channels. The agent-operability fundamental: a user's own AI agent sets up and operates Temari end-to-end through MCP with a disposable setup key; the permanent key never transits the agent (see D9).
   - Metric: weekly active accounts that use the API or MCP, and deals created.
3. **Phase 2 — Inventory.** Listing import assistant ("bring my listings from my portal or website"). Feed export to portals (EasyBroker, Idealista and Fotocasa XML feeds). Matchmaking between leads and properties.
4. **Phase 3 — Network.** Shared inventory between accounts (MLS-like), market data, owner acquisition.

## Non-goals (until a phase needs them)

- A public property marketplace or SEO portal. nolab-marketplace already shows the cost: publish gates, sweeps, listing projections.
- Visual flow builders, voice agents, a knowledge-base RAG, billing credits. axia-v2 built all of these, and they diluted the core.
- iMessage in MX/ES. WhatsApp dominates both markets. iMessage has no open business API: Apple Messages for Business is user-initiated only, and the bridges are unofficial. Revisit only if a paying customer asks for it.
- Scraping third-party portals to cold-contact owners (FSBO). See the legal section.

## Legal ground rules (both markets)

- **Consent and the opt-out are product features, not settings.**
  - Spain: GDPR + LSSI. Unsolicited commercial messages need consent.
  - Mexico: LFPDPPP. A privacy notice (aviso de privacidad) is required.
  - Every assistant conversation honors STOP / BAJA immediately.
- **AI disclosure.** EU AI Act Art. 50 transparency applies to ES users. The assistant says that it is an assistant. Make this the default in both markets.
- **WhatsApp Business policy.** Opt-in is required. Outside the 24h customer-service window, only approved templates can be sent. Lead Ads opt-in wording must cover WhatsApp contact.
- **Scraping.** Portal terms forbid it, and harvesting personal data of private sellers is a GDPR problem in ES. The "scraping assistant" may only import listings the user owns or is authorized to publish.
- **Data residency.** ES personal data hosted outside the EU is an international transfer. Mexico has no EU adequacy decision. The hosting region is an open decision; see `plan/PLAN.md`.
