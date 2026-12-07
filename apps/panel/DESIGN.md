---
name: Temari — Panel
description: "Spanish operator panel for a headless real-estate CRM: a dense, calm calico-companion workspace."
world: "calico-companion"
colors:
  ground: "#FFF3DE"
  surface: "#FFFFFF"
  lift: "rgba(32,27,45,.04)"
  ink: "#201B2D"
  ink-soft: "#30243E"
  line: "#3D314A"
  line-hairline: "rgba(32,27,45,.18)"
  coral: "#F07F4F"
  focus-halo: "rgba(240,127,79,.30)"
radii:
  sm: "0.125rem"
  md: "0.25rem"
  lg: "0.25rem"
  xl: "0.25rem"
typography:
  display:
    fontFamily: "'Manrope', system-ui, sans-serif"
    fontWeight: 800
    letterSpacing: "-0.02em"
  body:
    fontFamily: "'Manrope', system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.6875rem"
    letterSpacing: "0.06em"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    borderColor: "{colors.ink}"
    borderRadius: "0.75rem"
  button-destructive:
    backgroundColor: "{colors.coral}"
    textColor: "{colors.ink}"
    borderColor: "{colors.coral}"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    borderColor: "{colors.ink}"
  badge-default:
    backgroundColor: "{colors.lift}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line-hairline}"
  input-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    borderColor: "{colors.ink}"
    borderRadius: "0.75rem"
  card-panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line-hairline}"
  message-bubble-assistant:
    backgroundColor: "{colors.lift}"
    textColor: "{colors.ink}"
    borderColor: "{colors.line-hairline}"
---

# Design System: Temari — Panel

## Overview

**North Star: "La bandeja, acompañada"**

The panel is a dense operator workspace in the calico-companion world: a cream ground, plum ink, coral reserved for action and state, calm geometric Manrope, and a friendly cat as the assistant's face. One-pixel rules and soft radii carry structure; nothing shouts. Manrope 800 marks the wordmark and headings, 400 carries body. Mono records states, timestamps, keys and URLs. Stage and assistant state stay separate (D4) and keep their own badges.

**Provenance.** The identity (app icon, four cat states, identity sheet) and the self-hosted variable Manrope files were supplied by the user and live in `apps/panel/public/brand/` and `apps/panel/public/fonts/`. This file records how the panel uses them. Component variant names and accessible names are unchanged because e2e selects by role and name.

## Colors

Roles map to the Tailwind tokens declared in `apps/panel/src/index.css`.

| Role | Hex | Tailwind tokens |
| --- | --- | --- |
| Ground (cream) | `#FFF3DE` | `background`, `primary-foreground` |
| Surface | `#FFFFFF` | `card`, `popover`, `primary-foreground` on dark buttons |
| Lift | `rgba(32,27,45,.04)` | `accent`, `green-wash`, card hover, assistant bubble |
| Ink (plum) | `#201B2D` | `foreground`, `primary`, `input`, `ring`, `card-foreground` |
| Ink-soft | `#30243E` | `muted-foreground` |
| Line | `#3D314A` | `border`, hairlines also `rgba(32,27,45,.18)` |
| Coral | `#F07F4F` | `destructive`, `brass`, `halo` (fills, rules, focus) |

**Coral is never small text.** It rides icons, rules, fills, underlines and focus halos. Error and destructive copy is plum (`text-destructive` is remapped in CSS). There is no green and no brass; legacy token names keep their class names but resolve into the calico palette. No gradients, no shadows other than the focus halo.

## Typography

Manrope is self-hosted as a variable face from `public/fonts/manrope-latin.woff2` and `public/fonts/manrope-latin-ext.woff2` (`@font-face`, weights 200–800, `font-display: swap`), with system sans fallback. Mono is the record font.

- **Display** (Manrope 800, `-0.02em`): header and login wordmarks (`font-display text-*-font-extrabold`), page h1 (`Bandeja`, `Ajustes`, `Simulador de lead`), lead name in `LeadHeader`.
- **Body** (Manrope 400, `0.875rem`): fields, rows, descriptions, buttons (600 for button emphasis).
- **Label** (mono, 11px uppercase, `0.06em`): badges and message meta/status. The lead-row timestamp is mono 11px without uppercase or tracking; `time` and `[data-numeric]` use `tabular-nums`.
- **Mono data** (`font-mono`, `text-xs` = 12px, no uppercase or tracking): keys, URLs, secret inputs and inline `<code>`. The login OTP field is mono with `tracking-[0.3em]`.

Roles never swap to add personality. Empty-state notes keep their existing italic note typography in Manrope.

## Brand surfaces

- **Header wordmark:** ready-cat avatar (`/brand/avatar-ready.svg`, `size-7`, `aria-hidden`) beside "Temari" in Manrope 800.
- **Login wordmark:** same ready-cat avatar at `size-10` beside the `Temari` h1.
- **Favicon:** `/brand/app-icon.svg` from `index.html`.

## Cat avatar

`src/features/inbox/AssistantAvatar.tsx` renders one of four transparent cat states from `public/brand/`. Every instance is decorative (`alt=""`, `aria-hidden`); the adjacent badge or visible label carries the accessible name.

| Mood | Asset | Where it appears |
| --- | --- | --- |
| ready | `avatar-ready.svg` | active assistant wordmarks, badges, controls |
| thinking | `avatar-thinking.svg` | outbound assistant messages with `queued`/`sending` status |
| success | `avatar-success.svg` | outbound assistant messages with `sent`/`delivered`/`read` status |
| resting | `avatar-resting.svg` | paused / handoff / opted_out assistant states and controls |

Assistant states map as `active → ready`, `paused → resting`, `handoff → resting`, `opted_out → resting`. The domain has no "thinking" state; thinking comes only from the existing message status. `AssistantBadge` carries the avatar into `LeadRow`, `LeadHeader` and `SimulatorPage`; `AssistantControls` and `MessageBubble` render it directly. No new state, no new dependency, no change to `StageBadge`.

## Layout

Shell: one always-visible `h-14` header, cream, with a 1px plum bottom rule — ready-cat wordmark, the horizontal nav labeled "Navegación principal", then a right-aligned inline account name (`text-muted-foreground`, truncated, `title`), a 1px `line` divider, the humanized user name (`font-semibold`, truncated, `title` = full email) and an outline "Cerrar sesión" button. No sidebar, no user dropdown. The shell is an `h-screen` flex column; `main` is `p-6` and scrolls. `humanizeEmail` (`apps/panel/src/lib/humanize-email.ts`) takes the email's local part, drops `+tag`, splits on `. _ - /` and capitalizes each word. `LoadingShell` is a header pulse bar plus content pulse blocks; `ErrorShell` has no skeletons.

Inbox is two panes: a `380px` lead list on `md` with a 1px `line` right rule and a flexible detail pane. The list header is surface with a `line` bottom rule, Manrope `Bandeja` h1 and the new-lead dialog. The detail pane has a plum bottom-rule header (`LeadHeader`), opt-out banners in coral, a scrollable conversation and a surface composer above a `line` top rule. `SettingsPage` is `max-w-4xl` with a Manrope h1, the tab strip and tab content.

## Elevation

Flat: no shadows, no gradients. Depth comes from surface on cream, `rgba(32,27,45,.04)` lift and 1px rules — plum for structural edges, hairline plum for dividers and row separators. The login card adds an inset hairline outline at 5px, not a shadow. Focus-visible is a 2px plum outline at 2px offset plus a coral-tinted `0 0 0 4px` halo; components drop their own rings. Motion is `transition-colors duration-[120ms] ease-out` plus existing Radix animations; skeletons pulse, nothing else enters.

## Shapes

Cards, buttons, dialogs, popovers, selects and inputs take the minimum radii via `--radius-sm/md/lg/xl` (2px small, 4px elsewhere). Only the identity cat avatars and app icon stay round. Structure is a 1px plum edge (inputs, overlays, default and outline buttons, header, login card) or a hairline (secondary buttons, cards, dividers, row separators, panel borders); coral marks destructive fills and rules. Nothing is tilted.

**The Minimal Roundiness Rule.** Corners are design tokens, never ad-hoc values; identity assets are the only circles.

## Components

### Buttons and badges
- **Button:** Manrope 14px semibold, `h-8` default (`sm` `h-7`, `xs` `h-6`, `lg` `h-9`, icon `size-8`), `px-3` default, 4px radius (`--radius-md`). Variant names and behavior are unchanged: `default` plum fill/cream text, `destructive` coral fill/plum text, `outline` surface fill/plum border, `secondary` surface fill + hairline border, `ghost` borderless with lift hover, `link` plum text with coral underline. Disabled is 55% opacity.
- **Badge:** 1px border, mono 11px uppercase, `0.06em` tracking, with the assistant cat when it represents the assistant. `default` lift/plum, `secondary` surface/ink-soft, `destructive` ground/plum text with coral border, `outline` transparent/ink-soft, `ghost` lift hover, `link` plum text with coral underline. Stage badges: `appointment` default, `trash` destructive, rest secondary. Assistant badges: `opted_out` destructive, `active` default, `paused` and `handoff` outline.

### Fields, cards and overlays
- **Inputs:** `Input` and `SelectTrigger` are `h-8`, surface fill, 1px plum border, 14px; `Textarea` uses the same field with `min-h-16`; the composer's channel `<select>` is `h-9`. `aria-invalid` turns the border coral; focus is global.
- **Card:** surface fill, 1px hairline border, 4px radius, `py-6`, `gap-6`; `CardTitle` is Manrope 14px semibold. Login card is surface with a 1px plum outer rule and an inset hairline outline.
- **Dialog and overlays:** content is surface with a 1px plum border, `p-6`, `max-w-[calc(100%-2rem)]` (`sm:max-w-lg`); overlay is plum at 40%; menu, select and popover surfaces are surface with a 1px plum border. Menu items hover/focus to lift, destructive items to plum text on coral tint. No shadow.
- **Typed confirmation:** `ConfirmDialog` with `confirmText` adds a mono input labeled `Escribe <name> para confirmar`; confirm stays disabled until the text matches exactly. Key removal uses it; rule in `docs/heuristics.md` under "Panel UI".

### Controls and navigation
- **Switch:** `h-4 w-7`, surface track with 1px plum border; checked becomes plum-filled with a plum border; the `size-3` thumb moves 3.5 and turns from plum to surface. Color-only transition at 120ms.
- **Nav item:** ink-soft 14px, `px-3 py-2`, hover surface + ink, active = 1px hairline border + surface fill + 600 ink and `aria-current="page"`. The only nav is the header's horizontal strip.
- **Settings tabs:** bottom hairline rule; active tab has a 2px coral bottom border, plum text and 600 weight; inactive tabs are ink-soft with a transparent border and plum hover. Tabs, in order: Fuentes y canales, Claves y modelos, Disponibilidad, Webhooks, Cuenta. `Cuenta` is read-only: Cards hold `dl` grids for Inmobiliaria (Nombre, País, Zona horaria) and Tu usuario (Correo in mono, Rol); no account update command exists.

### Claves y modelos
- **Sections:** each opens with a 1px plum top rule (`border-t border-foreground`) and a `text-base` semibold `h2`, then a muted description where one exists (`Claves` does, `Modelos por uso` does not); no nested cards. Rows are `py-3` and divided by 1px hairlines; the last key row drops its bottom rule because the next section's plum rule follows.
- **One grid:** label `12rem` | field(s) fluid | action rail `12.5rem`, `gap-x-2`. The rail is two equal `grid-cols-2` cells; a lone action spans both. A primary that cannot act renders as `outline` (Guardar with no valid name/key or while pending, Rotar while the value is invalid or pending); a clean, unconfigured model slot renders no button but keeps the rail reserved. The new-key value input, key field and model input all end at the same right edge, just inside the rail.
- **Key row:** label, then a click-to-rotate field: soft blurred bullets (`blur-[2px]`, no provider prefix) followed by the real `last4`, in mono `text-xs`; editing swaps in a mono password input. The muted `text-xs` metadata line sits under the field (`col-start-2`), its direct-child spans separated by a CSS `·` (`before:content-['·']`): provider, version, `Creada`/`Rotada` as date-only with the full date and time in `title`, and metadata entries. A blocked key's "En uso por <links>" note joins that line in foreground color; the coral-underlined model titles focus and scroll to their row.
- **Slots:** only the live chat slot is listed. Imágenes, Audio and Transcripciones sit in a native `<details>` summary "Sin uso todavía: …" with title-only rows; it opens by default only when one of them is configured. Slot membership (chat vs. disclosure) never changes while editing — only the disclosure's open state does. Each row is a title (the live slot also has a muted hint), a key select listing key labels only, a mono model input and one rail action — Guardar when dirty, Quitar when saved and clean, none otherwise.
- **New-key form:** leads the Claves section; name and value start empty. The name input caps at 40 characters and accepts 1–40 letters, numbers, `.`, `_`, `-`, with an inline plum hint when invalid. Mutation and load-failure alerts sit with the intro paragraph in one `space-y-3` group above the sections.

### Inbox surfaces
- **Lead row:** 1px hairline bottom separator; active row is lift (`accent`), others hover surface. Truncated 14px semibold title, mono 11px `tabular-nums` time, ink-soft last message, stage and assistant badges (with cat) below.
- **Message bubbles:** max 85% width, 1px border, 4px radius, 14px. Inbound = surface + hairline; outbound assistant = lift + hairline, with a small cat avatar in the meta line; outbound human = surface + plum border. Mono 11px uppercase meta line carries cat (assistant only), channel icon, channel, actor and time; status repeats in mono, right-aligned.
- **Composer and controls:** surface strip with a hairline top rule, channel select, textarea, send button and a `text-xs` sans hint; errors are plum with coral detail. `Tomar control` is plum-filled, `Reactivar asistente` outlined; opt-out banners use coral borders and plum text.

## Do's and Don'ts

### Do:
- **Do** keep cream ground, plum ink, coral accent and the cat companion across the panel.
- **Do** reserve Manrope 800 for wordmarks/headings and 400 for body; mono for labels, badges, timestamps, keys and URLs.
- **Do** keep stage and assistant state as separate badges (D4), with only the assistant badge carrying a cat.
- **Do** keep every decorative avatar `aria-hidden` and every visible label unchanged.
- **Do** keep variant names and accessible names unchanged; e2e selects by role and name.

### Don't:
- **Don't** put small coral text on cream, or use green, brass, Bodoni or any new accent color.
- **Don't** add shadows, gradients or hard offset blocks; the focus halo is the only `box-shadow`.
- **Don't** invent assistant states or product copy; map cats only through existing states and message statuses.
- **Don't** put Manrope 800 in buttons, fields, badges or data, or add component-specific focus rings.
