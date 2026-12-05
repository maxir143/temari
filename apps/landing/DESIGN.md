---
name: Temari — Landing
description: "Spanish landing for a headless real-estate CRM: the working lead conversation as an editorial working sheet."
world: "hand-drawn-zine-explainer"
colors:
  paper: "#ffffff"
  paper-lift: "#fbfaf7"
  ink: "#171815"
  ink-soft: "#4c504a"
  line: "#d9d4c8"
  brass: "#a4803a"
  green: "#12483f"
  green-wash: "#eef3f0"
  coral: "#a23a2e"
typography:
  display:
    fontFamily: '"Bodoni Moda", "Iowan Old Style", Georgia, serif'
    fontSize: "clamp(2.6rem, 5vw, 4.5rem)"
    fontWeight: 400
    lineHeight: 1.02
    letterSpacing: "-0.03em"
  headline:
    fontFamily: '"Bodoni Moda", "Iowan Old Style", Georgia, serif'
    fontSize: "clamp(2rem, 3.8vw, 3.25rem)"
    fontWeight: 400
    lineHeight: 1.06
    letterSpacing: "-0.02em"
  title:
    fontFamily: '"Bodoni Moda", "Iowan Old Style", Georgia, serif'
    fontSize: "1.5rem"
    fontWeight: 500
    lineHeight: 1.2
  body:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "1.0625rem"
    lineHeight: 1.62
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    letterSpacing: "0.08em"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    padding: "0.6rem 1.1rem"
  button-primary-hover:
    backgroundColor: "{colors.brass}"
    textColor: "{colors.paper}"
    padding: "0.6rem 1.1rem"
  button-ghost:
    textColor: "{colors.ink-soft}"
    padding: "0"
  input-field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    padding: "0.65rem 0.75rem"
  card-panel:
    backgroundColor: "{colors.paper-lift}"
    textColor: "{colors.ink}"
    padding: "clamp(1rem, 2.5vw, 1.6rem)"
  card-core:
    backgroundColor: "{colors.green-wash}"
    textColor: "{colors.ink}"
    padding: "0.9rem 1rem"
  message-bubble:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    padding: "0.6rem 0.8rem"
  chip-badge:
    backgroundColor: "{colors.paper-lift}"
    textColor: "{colors.ink-soft}"
    padding: "0.1rem 0.45rem"
  stamp-status:
    textColor: "{colors.green}"
    padding: "0.2rem 0.6rem"
  nav-strip:
    textColor: "{colors.ink}"
    padding: "1.1rem 0"
  beat-step:
    textColor: "{colors.ink}"
    padding: "0.9rem 0 0"
---

# Design System: Temari — Landing

## Overview

**Creative North Star: "La hoja de trabajo editorial"**

Temari's landing is a brokerage's editorial working sheet, not a property brochure and not a SaaS hero. The mechanism is the hero: a lead is attended, qualified and booked across four beats that feed one stage strip, and the first viewport shows the conversation doing the work. White paper, a high-contrast Bodoni register and one-pixel rules carry the page; brass appears only as a hairline, ink names every structure, and deep green marks states. The page is sober, dense enough to be read once, and entirely code-led.

The catalog world is `hand-drawn-zine-explainer` (seed:8402778eaed42ba2), chosen by the user over the assigned grounded option; the build refined it into a white editorial serif register while keeping the sections and the working conversation. Copy stays business-worded and in Spanish: the tagline is "Cada lead, atendido en 60 segundos."; the motor section says "Tu CRM y Temari, siempre en sintonía.", names WhatsApp, SMS and correo, and describes funnel movement, opportunities and appointments in the user's CRM. Named agent brands are deliberately absent. No rasters ship — only two self-hosted woff2 files — so raster provenance applies to none.

**Key Characteristics:**
- White paper ground with ink rules, a Bodoni Moda display register and brass used strictly as a rule.
- A bounded, non-user-scrollable transcript pinned to its last message, ending on a question that asks for an email.
- Four beats over a stage strip: three green-wash stages run under "Temari", the solid green `Cierre` stage sits under "Vendedor".
- A ruled-notebook to-do list with a brass margin line: every item is checked, and the Temari row is highlighted and tagged `Se integra aquí`; each item is two ruled lines.
- Square corners, flat paper, no imagery.

## Colors

Paper and ink do all the structural work; the three accents are rare and each has exactly one job.

### Primary
- **Editorial Ink** (`ink`): Headings, brand, structural one-pixel rules, solid buttons and input strokes — the default text and line color.

### Secondary
- **Brass Hairline** (`brass`): The swipe under "60 segundos", link underlines and the speaking-message inset. It is a rule and an underline only, never a text color.
- **State Green** (`green`): Qualification states, confirmation text, the square stamp, the `Cierre` stage and the to-do checks.
- **Green Wash** (`green-wash`): Tint for assistant bubbles and the Temari core block; a tonal lift, not a separate accent.

### Tertiary
- **Error Coral** (`coral`): Reserved exclusively for form errors. Nothing else on the page uses it.

### Neutral
- **White Paper** (`paper`): The page ground; clean, uncoated, matte.
- **Raised Paper** (`paper-lift`): Transcript panel, to-do list; a barely warmer sheet on the same stack.
- **Soft Ink** (`ink-soft`): Lead copy, metadata, footnotes and secondary text.
- **Hairline** (`line`): Inner panel rule, nav dividers, notebook rules, resting message borders.

**The Brass-Rule-Only Rule.** Brass draws lines and underlines. It never colors text — not at 12px, not anywhere.

**The One-Job Accent Rule.** Green means state and confirmation; coral means form error; brass means emphasis by rule. Accents never decorate.

## Typography

**Display Font:** Bodoni Moda, self-hosted normal and italic (variable 400–500), from `/fonts/bodoni-moda-latin.woff2` and `/fonts/bodoni-moda-italic-latin.woff2`, with Iowan Old Style / Georgia / serif fallback
**Body Font:** system sans stack
**Label Font:** system monospace stack

**Character:** Bodoni Moda gives the page an editorial, high-contrast voice; its italic supplies quiet notes. System sans keeps explanatory facts neutral and readable, and mono records events and states. The pairing is formal without being ornate.

### Hierarchy
- **Display** (400, `clamp(2.6rem, 5vw, 4.5rem)`, 1.02, -0.03em): H1 only, max 16ch, balanced; "60 segundos." in italic with the brass swipe.
- **Headline** (400, `clamp(2rem, 3.8vw, 3.25rem)`, 1.06, -0.02em): Section H2s, including the business-worded motor headline.
- **Title** (500, 1.5rem, 1.2): Bodoni H3s inside the step beats.
- **Body** (system sans, 1.0625rem, 1.62): Narrative copy; lead paragraph clamps to 44ch and section text to 62ch.
- **Label** (mono, 0.6875rem–0.8125rem, 0.06em–0.12em uppercase): Message meta, stamp, stage-group labels and the `Se integra aquí` tag; stages use 0.75rem.
- **Italic Note** (Bodoni italic, 1.1rem): Pipeline note, system note and the reset control.

**The Serif-for-Statements Rule.** Bodoni carries statements and italic notes; system sans carries facts; mono carries logged events and labels. Roles do not swap to add personality.

## Layout

A single `.container` caps content at 74rem with inline padding `clamp(1rem, 5vw, 2.5rem)`. The hero is a two-column grid (`1fr` / `1.02fr`, gap `clamp(2rem, 5vw, 4.5rem)`): headline and lead left, working demo panel right. Sections are separated by one-pixel ink rules with `clamp(2.75rem, 6vw, 4.5rem)` vertical padding. The beat grid uses four columns with `clamp(1rem, 3vw, 2.5rem)` gaps on one top rule, with subgrid rows so headings and paragraphs align; the stage strip below reuses the same columns and gap so each stage sits under its beat. The system section pairs a text column (`0.85fr`) with the to-do list (`1.15fr`), whose text sits on 1.75rem rules. The hero padding is `clamp(1.5rem, 3vw, 3rem)` / `clamp(2rem, 4vw, 3.5rem)` so the first viewport stays short on wide screens. The transcript has a fixed 20rem height (14rem on phones), stacks from the bottom, and is not user-scrollable. At 62rem the hero and system grids collapse to one column and beats become two; at 38rem beats and stages stack to one column (stage arrows hide) and the H1 max-width is dropped.

## Elevation & Depth

Flat paper throughout: no cast shadows and no gradients. Depth comes from the near-white lift on a white ground, a one-pixel ink outer rule paired with a hairline inset 4px on the demo panel, and state changes in border and fill. The only shadow in the system is the keyboard focus halo: `0 0 0 6px #e8e0cf` around a 2px ink outline at 4px offset.

**The Flat Sheet Rule.** Surfaces stay flat at rest; depth is drawn with rules and tonal lifts, never with drop shadows.

## Shapes

Square corners everywhere — no radius tokens. Structure is ruled by one-pixel ink edges (header, section dividers, demo panel, buttons, stamps, fields) and detail by hairline `#d9d4c8` edges (inner panel rule, dividers, message borders, notebook rules). Stage arrows are crisp 1.5px straight strokes in the column gap; the to-do list uses square one-pixel checkboxes with green checks. The brass swipe is a 2px band tucked behind the italic words with `z-index: -1`. The letterpress-style stamp is a square, unrotated one-pixel green box with uppercase mono text.

**The One-Pixel Rule.** One pixel is the structural line; hairlines divide; nothing is rounded, tilted or hand-drawn.

## Components

### Buttons
- **Shape:** Square, one-pixel ink border, 0.6rem 1.1rem padding, sans at 0.9375rem / 650 weight.
- **Primary:** Ink fill, white text; used for "Enviar", the only submit on the page.
- **Hover / Focus:** 120ms ease-out to brass fill with white text; focus-visible gets a 2px ink outline at 4px offset and the 6px `#e8e0cf` halo. Disabled: 0.55 opacity, `cursor: wait`.

### Chips and stamps
- **Style:** Mono uppercase labels. The `Se integra aquí` tag is a one-pixel green box in green text.
- **State:** The square, unrotated stamp uses a one-pixel green border and green text (`Cita confirmada · 00:58`). Automated stages are green-wash boxes (the assistant's fill); the human `Cierre` stage is solid green with paper text.

### Cards and containers
- **Corner Style:** Square.
- **Background:** Raised paper for the demo panel, to-do list; a translucent green band marks the Temari to-do row.
- **Shadow Strategy:** None — see Elevation & Depth.
- **Border:** One-pixel ink on the demo panel; hairline on the to-do list; the demo panel carries a second hairline inset 4px.
- **Internal Padding:** `clamp(1rem, 2.5vw, 1.6rem)` for the demo panel.

### Inputs and fields
- **Style:** One-pixel ink border, white fill, 0.65rem 0.75rem padding, sans at 0.9375rem–1rem.
- **Focus:** Global ink outline plus the pale halo.
- **Error / Disabled:** Error text is coral and 650 weight; success text is green and 650 weight. Submit buttons disable while a request is in flight.

### Navigation
- **Style:** Flex header strip, one-pixel ink bottom rule, 1.1rem vertical padding; Bodoni brand at 1.75rem with 0.02em tracking, links at 0.875rem sans with hairline underlines that turn ink on hover. Secondary links hide on phones. Skip link inverts to ink fill on focus.

### Working chat panel (signature)
- **Style:** The head names the brokerage's virtual assistant. Lead and assistant bubbles carry hairline borders, mono meta lines and green-wash assistant fills.
- **Behavior:** On load the conversation plays once: square typing dots precede each assistant line, bubbles rise in, and the stamp settles from 1.25× scale. It ends on "¿A qué correo enviamos la información y la confirmación?" The email input and "Enviar" post to `waitlist.join`; it is the page's only waitlist entry (`#lista-de-espera`). A 0.8125rem Soft Ink note under it discloses waitlist access and links the aviso de privacidad; success hides the form and the note. Without JS or with reduced motion, the full transcript shows at once.

## Do's and Don'ts

### Do:
- **Do** keep brass to rules and underlines only; the swipe under "60 segundos" is the model.
- **Do** use green for states and confirmation, and coral only for form errors.
- **Do** self-host Bodoni Moda normal and italic as woff2; keep system sans for body and mono for labels and stages.
- **Do** draw structure with one-pixel ink rules and arrows as straight strokes, never rotated.
- **Do** keep the transcript bounded and ending on the final assistant question that asks for an email.

### Don't:
- **Don't** set brass as text color at 12px or any other size; it is a rule, not an ink.
- **Don't** add rasters, mascots, doodles, textures or a marker face; no raster ships, so raster provenance applies to none.
- **Don't** round corners, add gradients or cast shadows except the focus halo.
- **Don't** name an agent brand in copy; the assistant is the brokerage's virtual assistant and the copy stays business-worded.
- **Don't** fabricate logos, testimonials, metrics or customer claims.
