---
name: Temari — Landing
description: "Spanish landing for a headless real-estate CRM: the working lead conversation, in the calico companion world."
world: "calico-companion"
colors:
  ground: "#FFF3DE"
  surface: "#FFFFFF"
  ink: "#201B2D"
  ink-soft: "#30243E"
  line: "#3D314A"
  coral: "#F07F4F"
radii:
  sm: "0.125rem"
  md: "0.25rem"
typography:
  display: { fontFamily: '"Manrope", system-ui, sans-serif', fontSize: "clamp(2.6rem, 5vw, 4.5rem)", fontWeight: 800, lineHeight: 1.02, letterSpacing: "-0.03em" }
  headline: { fontFamily: '"Manrope", system-ui, sans-serif', fontSize: "clamp(2rem, 3.8vw, 3.25rem)", fontWeight: 800, lineHeight: 1.06, letterSpacing: "-0.02em" }
  title: { fontFamily: '"Manrope", system-ui, sans-serif', fontSize: "1.5rem", fontWeight: 800, lineHeight: 1.2 }
  body: { fontFamily: '"Manrope", system-ui, sans-serif', fontSize: "1.0625rem", lineHeight: 1.62 }
  label: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: "0.75rem", letterSpacing: "0.08em" }
  brand: { fontSize: "1.75rem" }
  nav: { fontSize: "0.875rem" }
  lead: { fontSize: "clamp(1.05rem, 2.4vw, 1.25rem)" }
  head-note: { fontSize: "0.8125rem" }
  message: { fontSize: "0.9375rem" }
  meta: { fontSize: "0.6875rem" }
  field: { fontSize: "1rem" }
  form-label: { fontSize: "1.1rem" }
  micro: { fontSize: "0.625rem" }
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    padding: "0.6rem 1.1rem"
  button-primary-hover:
    backgroundColor: "{colors.coral}"
    textColor: "{colors.ink}"
    padding: "0.6rem 1.1rem"
  input-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "0.65rem 0.75rem"
  card-panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "clamp(1rem, 2.5vw, 1.6rem)"
  card-core:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "0.9rem 1rem"
  message-bubble:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "0.6rem 0.8rem"
  chip-badge:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-soft}"
    padding: "0.1rem 0.45rem"
  stamp-status:
    textColor: "{colors.ink}"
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

**Creative North Star: "El gato compañero"**

Temari's landing is a calm, friendly working sheet for a brokerage: a lead is attended, qualified and booked across four beats that feed one stage strip, and the first viewport shows the conversation doing the work. The user supplied a new official identity and chose a full rebrand; the pinned world is cream ground, plum ink, a coral action accent and a friendly calico cat as the assistant's face. The page stays business-worded and in Spanish; the cat is a decorative companion, never a claim.

**Provenance:** `public/brand/identity.png`, `app-icon.svg`, the four `avatar-*.svg` states and the Manrope woff2 files were supplied by the user as the official Temari identity. Rasters in this system are user-supplied official identity art, not generated illustrations.

**Key Characteristics:**
- Cream ground with plum type, one-pixel plum rules and coral action accents.
- Manrope 800 for the wordmark and headings, 400 for body; mono only for labels and logged stages.
- A bounded, non-user-scrollable transcript pinned to its last message, ending on a question that asks for an email.
- Four beats over a stage strip: three plum stages under "Temari", one coral `Cierre` stage under "Vendedor".
- A ruled to-do list with a coral margin line: the Temari row is tinted and tagged `Se integra aquí`.
- 2–4px radius tokens on cards, bubbles and buttons; only cat avatars and the app icon are circular; flat fills, no shadows or gradients.

## Colors

Cream and plum carry all structure; coral is the single action/state accent.

### Primary
- **Plum Ink** (`ink` #201B2D): Headings, wordmark, rules, solid buttons and input strokes — the default text and line color.
- **Cream Ground** (`ground` #FFF3DE): The page ground; warm, flat and uncoated.

### Secondary
- **Plum Soft** (`ink-soft` #30243E): Lead copy, metadata and footnotes.
- **Plum Border** (`line` #3D314A): Inner panel rules, dividers, bubble borders, notebook rules.
- **White Surface** (`surface` #FFFFFF): Panels, bubbles, fields and avatar backplates.

### Accent
- **Coral** (`coral` #F07F4F): Actions, state, confirmation, focus halo and rules. Coral rides on icons, rules and fills; text stays plum, because small coral text on cream fails contrast.

**The Coral-on-Fills Rule.** Coral never colors small text on cream. It appears as a 1px rule, an icon stroke, a fill behind plum text, or a focus halo.

## Typography

**Display Font:** Manrope 800, self-hosted variable (`/fonts/manrope-latin.woff2` + `/fonts/manrope-latin-ext.woff2`), system sans fallback
**Body Font:** Manrope 400, same self-hosted files
**Label Font:** system monospace stack

**Character:** A calm geometric sans carries statements and explanatory facts alike; weight and scale do the emphasis work. Mono records events, stages and labels only.

### Hierarchy
- **Display** (800, `clamp(2.6rem, 5vw, 4.5rem)`, 1.02, -0.03em): H1 only, max 16ch, balanced; "60 segundos." carries the coral swipe.
- **Headline** (800, `clamp(2rem, 3.8vw, 3.25rem)`, 1.06, -0.02em): Section H2s, including the business-worded motor headline.
- **Title** (800, 1.5rem, 1.2): H3s inside the step beats.
- **Body** (Manrope 400, 1.0625rem, 1.62): Narrative copy; lead clamps to 44ch and section text to 62ch.
- **Label** (mono, 0.6875rem–0.8125rem, 0.06em–0.12em uppercase): Message meta, stamp, stage-group labels and the `Se integra aquí` tag.

**The Weight-for-Emphasis Rule.** Heading weight, not a second typeface, carries emphasis; italics are not part of this world.

## Layout

A single `.container` caps content at 74rem with inline padding `clamp(1rem, 5vw, 2.5rem)`. The hero is a two-column grid (`1fr` / `1.02fr`, gap `clamp(2rem, 5vw, 4.5rem)`): headline and lead left, working demo panel right. Sections are separated by one-pixel plum rules with `clamp(2.75rem, 6vw, 4.5rem)` vertical padding. The beat grid uses four columns with subgrid rows so headings and paragraphs align; the stage strip reuses those columns. The system section pairs a text column (`0.85fr`) with the to-do list (`1.15fr`), whose text sits on 1.75rem rules. The transcript is fixed at 20rem (14rem on phones), stacks from the bottom, and is not user-scrollable. At 62rem hero and system grids collapse and beats become two; at 38rem beats and stages stack and the H1 max-width drops.

## Elevation & Depth

Flat surfaces throughout: no cast shadows and no gradients. Depth comes from the cream-to-white ground lift, a one-pixel plum border with a coral hairline inset 4px on the demo panel, and state changes in border and fill. The only halo is the focus state: a 2px plum outline at 4px offset with a 6px coral-tinted halo.

**The Flat Sheet Rule.** Surfaces stay flat at rest; depth is drawn with rules and tonal lifts, never with drop shadows.

## Shapes

Cards, bubbles, fields and buttons use 2–4px radii (`--radius-sm/md`); only the identity cat avatars and app icon stay round. Structure is ruled by one-pixel plum edges (header, section dividers, demo panel, buttons, stamps, fields) with coral marking action and state. Stage arrows are crisp 1.5px strokes in the column gap; the to-do list uses small square checkboxes with coral checks. The coral swipe is a 2px band tucked behind "60 segundos" with `z-index: -1`.

**The Minimal Roundiness Rule.** UI corners are tokens, never ad-hoc values: 2px small, 4px everything else; only identity assets are circles. No hard offset shadows, no gradients.

## Components

### Buttons
- **Shape:** 4px radius (`--radius-md`), one-pixel plum border, 0.6rem 1.1rem padding, Manrope 600 at 0.9375rem.
- **Primary:** Plum fill, cream text; used for "Enviar", the only submit on the page.
- **Hover / Focus:** 120ms ease-out to coral fill with plum text; focus-visible gets a 2px plum outline at 4px offset and the coral-tinted halo. Disabled: 0.55 opacity, `cursor: wait`.

### Chips and stamps
- **Style:** Mono uppercase labels. The `Se integra aquí` tag is a one-pixel coral box with plum text.
- **State:** The 4px stamp uses a coral border and fill with plum text (`Cita confirmada · 00:58`, with the success cat). Automated stages are white boxes; the human `Cierre` stage is coral with plum text.

### Cards and containers
- **Corner Style:** 4px (`--radius-md`) on the demo panel, to-do list, bubbles, fields, stages and chips; 2px on the to-do checkbox.
- **Background:** White surface on cream ground; a translucent coral band marks the Temari to-do row.
- **Shadow Strategy:** None — see Elevation & Depth.
- **Border:** One-pixel plum-border on the demo panel; the demo panel carries a second coral hairline inset 4px.
- **Internal Padding:** `clamp(1rem, 2.5vw, 1.6rem)` for the demo panel.

### Inputs and fields
- **Style:** One-pixel plum-border, white fill, 4px radius, 0.65rem 0.75rem padding.
- **Focus:** Global plum outline plus the coral-tinted halo.
- **Error / Disabled:** Status text is plum; a coral left rule marks error and success. Submit disables while a request is in flight.

### Navigation
- **Style:** Flex header strip, one-pixel plum bottom rule, 1.1rem vertical padding; Manrope-800 wordmark at 1.75rem with the ready cat beside it, links at 0.875rem with plum-border underlines. Secondary links hide on phones. Skip link inverts to plum fill on focus.

### Working chat panel (signature)
- **Style:** The head names the brokerage's virtual assistant beside the ready cat. Lead and assistant bubbles carry plum-border borders, mono meta lines and white fills; assistant bubbles carry the ready cat, the confirmation stamp carries the success cat.
- **Behavior:** On load the conversation plays once: the thinking cat precedes each assistant line, bubbles rise in, and the stamp settles from 1.25× scale. It ends on "¿A qué correo enviamos la información y la confirmación?" The email input and "Enviar" post to `waitlist.join`; it is the page's only waitlist entry (`#lista-de-espera`). A 0.8125rem Soft Ink note under it discloses waitlist access and links the aviso de privacidad; success hides the form and the note. Without JS or with reduced motion, the full transcript shows at once.

## Do's and Don'ts

### Do:
- **Do** keep text plum on cream; coral rides on rules, icons and fills.
- **Do** self-host Manrope weights 400 and 800; keep mono for labels and stages.
- **Do** draw structure with one-pixel plum rules and keep cards, bubbles and buttons at the 2–4px radius tokens.
- **Do** keep the transcript bounded and ending on the final assistant question that asks for an email.
- **Do** keep every cat avatar decorative; accessible names stay exactly as before.

### Don't:
- **Don't** set coral as small text on cream; it is an action and state color, not an ink.
- **Don't** use green, brass or a serif; the world is cream, plum, coral and Manrope.
- **Don't** add gradients or cast shadows except the focus halo.
- **Don't** name an agent brand in copy; the assistant remains the brokerage's virtual assistant.
- **Don't** fabricate logos, testimonials, metrics or customer claims.
