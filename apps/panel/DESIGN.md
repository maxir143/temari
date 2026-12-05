---
name: Temari — Panel
description: "Spanish operator panel for a headless real-estate CRM: the landing's editorial working sheet in a dense Operate register."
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
  halo: "#e8e0cf"
typography:
  display:
    fontFamily: '"Bodoni Moda", "Iowan Old Style", Georgia, serif'
    fontSize: "1.5rem"
    fontWeight: 400
  title:
    fontFamily: '"Bodoni Moda", "Iowan Old Style", Georgia, serif'
    fontSize: "2.25rem"
    fontWeight: 400
    letterSpacing: "0.02em"
  body:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.6875rem"
    letterSpacing: "0.06em"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    borderColor: "{colors.ink}"
    height: "2rem"
  button-destructive:
    backgroundColor: "{colors.coral}"
    textColor: "{colors.paper}"
    borderColor: "{colors.coral}"
  button-outline:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    borderColor: "{colors.ink}"
  button-secondary:
    backgroundColor: "{colors.paper-lift}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line}"
  badge-default:
    backgroundColor: "{colors.green-wash}"
    textColor: "{colors.green}"
    borderColor: "{colors.green}"
  input-field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    borderColor: "{colors.ink}"
    height: "2rem"
  card-panel:
    backgroundColor: "{colors.paper-lift}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line}"
  message-bubble-assistant:
    backgroundColor: "{colors.green-wash}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line}"
  tab-active:
    textColor: "{colors.ink}"
    borderBottomColor: "{colors.brass}"
---

# Design System: Temari — Panel

## Overview

**North Star: "La hoja de trabajo, en operación"**

The panel is the landing's editorial working sheet in an Operate register: dense, square and flat. The palette and the catalog world are inherited unchanged; the register changes only in scale and purpose. Paper and one-pixel rules carry the structure, Bodoni Moda marks the few statements (wordmark, page titles, lead name, login heading), ink-soft carries the facts, and mono records states, timestamps and keys. Brass is a hairline, green is state, coral is error. Nothing decorates.

`apps/landing/DESIGN.md` is the parent world. This file records the panel register only — same palette and rule system, smaller type, tighter spacing, no entrance choreography.

## Colors

Roles are unchanged from the landing; the Tailwind names below are the tokens declared in `apps/panel/src/index.css`.

| Role | Hex | Tailwind tokens |
| --- | --- | --- |
| Paper | `#ffffff` | `background`, `popover`, `primary-foreground`, `secondary-foreground` |
| Paper-lift | `#fbfaf7` | `card`, `secondary`, `muted` |
| Ink | `#171815` | `foreground`, `primary`, `input`, `ring`, `card-foreground`, `secondary-foreground` |
| Ink-soft | `#4c504a` | `muted-foreground` |
| Line | `#d9d4c8` | `border` |
| Brass | `#a4803a` | `brass` |
| Green | `#12483f` | `green`, `accent-foreground` |
| Green-wash | `#eef3f0` | `green-wash`, `accent` |
| Coral | `#a23a2e` | `destructive` |
| Halo | `#e8e0cf` | `halo` (focus outline and selection only) |

**The Brass-Rule-Only Rule.** Brass draws rules and underlines: the active settings tab underline, link underlines. It never colors text and never fills a surface.

**The One-Job Accent Rule.** Green means state and confirmation (assistant, appointment, saved, active webhook, checked switch), green-wash is the assistant/selected-row tint, coral marks errors, opt-outs and destructive actions. No accent is decorative.

## Typography

Bodoni Moda is self-hosted from `public/fonts/bodoni-moda-latin.woff2` and `public/fonts/bodoni-moda-italic-latin.woff2` (`@font-face`, weights 400–500, `font-display: swap`), with Iowan Old Style / Georgia / serif fallback. System sans is the 14px body; mono is the record font.

- **Display** (Bodoni 400, `1.5rem`): header wordmark "Temari", page h1 (`Bandeja`, `Ajustes`), lead name in `LeadHeader`. Page h1s and the lead name have no tracking; `0.02em` is on the header wordmark and, see Title, the login heading.
- **Title** (Bodoni 400, `2.25rem`, `0.02em`): login wordmark heading "Temari".
- **Italic note** (Bodoni italic, `1.125rem`): empty states only — no leads, no messages, no lead selected.
- **Body** (system sans, `0.875rem`): fields, rows, descriptions. Sans emphasis stops at 600.
- **Label** (mono, `11px`, uppercase, `0.06em`): badges and message meta/status. The lead-row timestamp is mono `11px` without uppercase or tracking; `time` and `[data-numeric]` use `tabular-nums`.
- **Mono data** (`font-mono`, `text-xs` = 12px, no uppercase or tracking): keys, URLs, secret inputs and inline `<code>`. The login OTP field is mono with `tracking-[0.3em]`.

Bodoni never appears in buttons, labels, data or badges. Body and label roles do not swap to add personality.

## Layout

Shell: one always-visible `h-14` header, white, with a 1px ink bottom rule — Bodoni wordmark "Temari", the horizontal nav labeled "Navegación principal", then a right-aligned inline account name (`text-muted-foreground`, truncated, `title`), a 1px `line` divider, the humanized user name (`font-semibold`, truncated, `title` = full email) and an outline "Cerrar sesión" button. No sidebar, no mobile header, no avatar, no user dropdown. The shell is an `h-screen` flex column; `main` is `p-6` and scrolls. `humanizeEmail` (`apps/panel/src/lib/humanize-email.ts`) takes the email's local part, drops `+tag`, splits on `. _ - /` and capitalizes each word. `LoadingShell` is a header pulse bar plus content pulse blocks; `ErrorShell` has no skeletons.

Inbox is two panes: a `380px` lead list on `md` with a 1px `line` right rule and a flexible detail pane. The list header is paper-lift with a `line` bottom rule, Bodoni `Bandeja` h1 and the new-lead dialog. The detail pane has an ink bottom-rule header (`LeadHeader`), opt-out banners in coral, a scrollable conversation and a paper-lift composer above a `line` top rule. `SettingsPage` is `max-w-4xl` with a Bodoni h1, the tab strip and the tab content.

## Elevation

Flat. No shadows, no gradients. Depth comes from paper-lift on paper and from rules: 1px ink for the header and structural edges, 1px `line` for dividers and row separators. The login card adds an inset hairline outline at 5px, not a shadow. The only `box-shadow` is the focus halo. Focus-visible is a 2px ink outline at 2px offset plus `0 0 0 4px #e8e0cf`; components drop their own rings. Motion is `transition-colors duration-[120ms] ease-out` plus the existing Radix open/close animations; skeletons pulse, nothing else enters.

## Shapes

Square corners everywhere: `--radius-sm/md/lg/xl` are all `0px`. Badges, buttons, cards, dialogs, popovers, selects, switches and skeleton blocks are square. Structure is a 1px ink edge (inputs, overlays, default and outline buttons, header, login card), a 1px `line` edge (secondary buttons, cards, dividers, row separators, panel borders) or coral (destructive buttons); ghost and link buttons are borderless. Nothing is rounded, tilted or hand-drawn.

## Components

### Buttons and badges
- **Button:** sans 14px semibold, square, `h-8` default (`sm` `h-7`, `xs` `h-6`, `lg` `h-9`, icon `size-8`), `px-3` default. Variants keep their names and behavior: `default` ink fill/white text + ink border, `destructive` coral fill/white text + coral border, `outline` paper fill + ink border, `secondary` paper-lift fill + `line` border, `ghost` borderless with paper-lift hover, `link` borderless ink text with brass underline. Disabled is 55% opacity.
- **Badge:** square, 1px border, mono 11px uppercase, `0.06em` tracking. `default` green-wash/green, `secondary` paper-lift/ink-soft, `destructive` paper/coral, `outline` transparent/ink-soft, `ghost` paper-lift hover, `link` ink text with brass underline. Stage badges: `appointment` default, `trash` destructive, rest secondary. Assistant badges: `opted_out` destructive, `handoff` and `active` default, `paused` outline.

### Fields, cards and overlays
- **Inputs:** `Input` and `SelectTrigger` are `h-8`, paper fill, 1px ink border, 14px; `Textarea` uses the same field with a `min-h-16`; the composer's channel `<select>` is `h-9`. `aria-invalid` turns the border coral; focus is global.
- **Card:** paper-lift fill, 1px `line` border, square, `py-6`, `gap-6`; `CardTitle` is sans 14px semibold. Login card is paper-lift with a 1px ink outer rule and an inset hairline outline.
- **Dialog and overlays:** content is white with a 1px ink border, `p-6`, `max-w-[calc(100%-2rem)]` (`sm:max-w-lg`); overlay is ink at 40%; menu, select and popover surfaces are white with a 1px ink border. Menu items hover/focus to `accent` (green-wash), destructive items to coral text. No shadow.
- **Typed confirmation:** `ConfirmDialog` with `confirmText` adds a mono input labeled `Escribe <name> para confirmar`; confirm stays disabled until the text matches exactly. Key removal uses it; rule in `docs/heuristics.md` under "Panel UI".

### Controls and navigation
- **Switch:** `h-4 w-7`, paper track with 1px ink border; checked becomes green with a green border; the square `size-3` thumb moves 3.5 and turns from ink to paper. Color-only transition at 120ms.
- **Nav item:** ink-soft 14px, `px-3 py-2`, hover paper + ink, active = 1px `line` border + paper fill + 600 ink and `aria-current="page"`. The only nav is the header's horizontal strip.
- **Settings tabs:** bottom `line` rule; active tab has a 2px brass bottom border, ink text and 600 weight; inactive tabs are ink-soft with a transparent border and ink hover. Tabs, in order: Fuentes y canales, Claves y modelos, Disponibilidad, Webhooks, Cuenta. `Cuenta` is read-only: Cards hold `dl` grids for Inmobiliaria (Nombre, País, Zona horaria) and Tu usuario (Correo in mono, Rol); no account update command exists.

### Claves y modelos
- **Sections:** each opens with a 1px ink top rule (`border-t border-foreground`) and a `text-base` semibold `h2`, then a muted description where one exists (`Claves` does, `Modelos por uso` does not); no nested cards. Rows are `py-3` and divided by 1px `line` hairlines; the last key row drops its bottom rule (`last:border-b-0`) because the next section's ink rule follows.
- **One grid:** label `12rem` | field(s) fluid | action rail `12.5rem`, `gap-x-2`. The rail is two equal `grid-cols-2` cells; a lone action spans both. A primary that cannot act renders as `outline` (Guardar with no valid name/key or while pending, Rotar while the value is invalid or pending); a clean, unconfigured model slot renders no button but keeps the rail reserved. The new-key value input, key field and model input all end at the same right edge, just inside the rail.
- **Key row:** label, then a click-to-rotate field: soft blurred bullets (`blur-[2px]`, no provider prefix) followed by the real `last4`, in mono `text-xs`; editing swaps in a mono password input. The muted `text-xs` metadata line sits under the field (`col-start-2`), its direct-child spans separated by a CSS `·` (`before:content-['·']`): provider, version, `Creada`/`Rotada` as date-only with the full date and time in `title`, and metadata entries. A blocked key's "En uso por <links>" note joins that line in foreground color; the brass-underlined model titles focus and scroll to their row.
- **Slots:** only the live chat slot is listed. Imágenes, Audio and Transcripciones sit in a native `<details>` summary "Sin uso todavía: …" with title-only rows; it opens by default only when one of them is configured. Slot membership (chat vs. disclosure) never changes while editing — only the disclosure's open state does. Each row is a title (the live slot also has a muted hint), a key select listing key labels only, a mono model input and one rail action — Guardar when dirty, Quitar when saved and clean, none otherwise.
- **New-key form:** leads the Claves section; name and value start empty. The name input caps at 40 characters and accepts 1–40 letters, numbers, `.`, `_`, `-`, with an inline coral hint when invalid. Mutation and load-failure alerts sit with the intro paragraph in one `space-y-3` group above the sections.

### Inbox surfaces
- **Lead row:** 1px `line` bottom separator; active row is green-wash (`accent`), others hover paper-lift. Truncated 14px semibold title, mono 11px `tabular-nums` time, ink-soft last message, stage and assistant badges below.
- **Message bubbles:** max 85% width, 1px border, 14px. Inbound = paper + `line`; outbound assistant = green-wash + `line`; outbound human = paper-lift + ink border. Mono 11px uppercase meta line carries channel icon, channel, actor and time; status repeats in mono, right-aligned.
- **Composer and controls:** paper-lift strip with a `line` top rule, channel select, textarea, send button and a `text-xs` sans hint; errors are coral. `Tomar control` is primary, `Reactivar asistente` outlined; opt-out banners use coral borders and text.

## Do's and Don'ts

### Do:
- **Do** keep the landing palette, square corners and flat paper; the panel only changes density.
- **Do** reserve Bodoni for the wordmark, page h1, lead name, login heading and italic empty-state notes.
- **Do** use mono for badges, meta, timestamps, keys and URLs, with tabular numbers on time and data.
- **Do** keep stage and assistant state as separate badges (D4), and keep opt-outs visible.
- **Do** keep variant names and accessible names unchanged; e2e selects by role and name.

### Don't:
- **Don't** use brass as text color or fill; it is a rule or underline only.
- **Don't** use green for decoration or coral for anything but errors, opt-outs and destructive actions.
- **Don't** add radii, shadows, gradients, entrance animations or new accent colors.
- **Don't** put Bodoni in buttons, fields, badges or data, or add component-specific focus rings.
- **Don't** invent product copy, metrics or customer claims in empty states.
