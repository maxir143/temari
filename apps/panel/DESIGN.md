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
| Line | `#3D314A` | `border` (structural edges); `hairline` = `rgba(32,27,45,.18)` for cards, dividers, row separators and panel borders |
| Coral | `#F07F4F` | `destructive`, `brass`, `halo` (fills, rules, focus) |

**Coral is never small text.** It rides icons, rules, fills, underlines and focus halos. Error and destructive copy is plum (`text-destructive` is remapped in CSS). There is no green and no brass; legacy token names keep their class names but resolve into the calico palette. No gradients, no shadows other than the focus halo.

## Typography

Manrope is self-hosted as a variable face from `public/fonts/manrope-latin.woff2` and `public/fonts/manrope-latin-ext.woff2` (`@font-face`, weights 200–800, `font-display: swap`), with system sans fallback. Mono is the record font.

- **Display** (Manrope 800, `-0.02em`): header and account-entry wordmarks (`font-display text-*-font-extrabold`), page h1 (`text-2xl font-extrabold tracking-[-0.02em]` via `PageHeader`), lead name in `LeadHeader`.
- **Body** (Manrope 400, `0.875rem`): fields, rows, descriptions, buttons (600 for button emphasis).
- **Label** (mono, 11px uppercase, `0.06em`): badges, message meta/status and Inventario project group headers. The lead-row timestamp is mono 11px without uppercase or tracking; `time` and `[data-numeric]` use `tabular-nums`.
- **Mono data** (`font-mono`, `text-xs` = 12px, no uppercase or tracking): keys, URLs, secret inputs and inline `<code>`.
- **Dates** (`src/lib/dates.ts`, es-MX, 24h `hourCycle: 'h23'`): `formatDate` → `18 dic 2026`, `formatDateTime` → `18 dic 2026, 19:04`, `formatTime` → `19:04`. Relative `hace` labels stay relative. Date cells in tables carry `whitespace-nowrap` so they never wrap mid-value.

Roles never swap to add personality. Empty-state notes keep their existing italic note typography in Manrope.

## Brand surfaces

- **Header wordmark:** ready-cat avatar (`/brand/avatar-ready.svg`, `size-7`, `aria-hidden`) beside "Temari" in Manrope 800.
- **Account-entry wordmark:** same ready-cat avatar at `size-10` beside the `Temari` h1.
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

Shell: one always-visible `h-14` header, cream, with a 1px plum bottom rule — ready-cat wordmark, the horizontal nav labeled "Navegación principal", then a right-aligned inline account name (`text-muted-foreground`, truncated, `title`), a 1px `line` divider, the humanized account email (`font-semibold`, truncated, `title` = full email) and an outline "Cambiar cuenta" button. Below `xl` the nav lives in a right-side `role="dialog"` drawer: domain links, the active domain expanded with its children (Ajustes grouped under `Empezar`, `Asistente`, `Integración`, `Cuenta`) and the active item boxed as in the header; its footer holds the account name (semibold), the humanized account email (muted xs) and an outline `Cambiar cuenta` button. No sidebar, no account dropdown. The shell is an `h-screen` flex column; `main` is `p-6` and scrolls. `humanizeEmail` (`apps/panel/src/lib/humanize-email.ts`) takes the email's local part, drops `+tag`, splits on `. _ - /` and capitalizes each word. `LoadingShell` is a header pulse bar plus content pulse blocks; `ErrorShell` has no skeletons.

Every top-level page (list, inventory, projects, project detail, imports, settings and test chat) opens with the shared `PageHeader` band: surface fill, `p-4`, 1px `line` bottom rule, Display h1 at `text-2xl`, optional description and actions slot, and optional filter row below. Inbox is two panes: a `380px` lead list on `md` with a 1px hairline right rule and a flexible detail pane. The list header is that surface band with the `Conversaciones` h1 and the new-lead dialog. The detail pane has a plum bottom-rule header (`LeadHeader`), opt-out banners in coral and a scrollable conversation ending in a surface takeover guidance strip above a hairline top rule when the assistant is not active; the lead pane has no composer (the only composer is in Chat de prueba); in Chat de prueba the lead list scrolls inside its own pane under a fixed `PageHeader`. `SettingsPage` is `max-w-6xl` with a Manrope h1 and a two-column grid: a ~13rem vertical section nav (sticky at top while content scrolls) and tab content. Importaciones, Proyectos and project detail use `mx-auto max-w-6xl` like Ajustes; Inventario and Conversaciones are full width; the property form keeps `max-w-4xl`. `/inventario/zonas` uses the same `mx-auto max-w-6xl` shell with a hairline-row table. In the property form's media section each row is a hairline block whose `Enlace N` heading and reorder/remove buttons share one top line (buttons right), with the URL input in mono. The Importaciones wizard shows `Paso N de 7 · <label>` above a `h-1` progress bar (`role="progressbar"`, `aria-valuetext` with the step), with no step list. When a failure is mapping-only, `Corregir mapeo` is primary, both retry buttons are hidden, and a plain muted hint — `Reintentar no lo arregla: primero corrige el mapeo de columnas.` — sits beside it.

## Elevation

Flat: no shadows, no gradients. Depth comes from surface on cream, `rgba(32,27,45,.04)` lift and 1px rules — plum for structural edges, `hairline` (`--color-hairline`, `border-hairline`) for cards, dividers, row separators and panel borders. The account-entry card adds an inset hairline outline at 5px, not a shadow. Focus-visible is a 2px plum outline at 2px offset plus a coral-tinted `0 0 0 4px` halo; components drop their own rings. Motion is `transition-colors duration-[120ms] ease-out` plus existing Radix animations; skeletons pulse, nothing else enters.

## Shapes

Cards, buttons, dialogs, popovers, selects and inputs take the minimum radii via `--radius-sm/md/lg/xl` (2px small, 4px elsewhere). Only the identity cat avatars and app icon stay round. Structure is a 1px plum edge (`border`, inputs, overlays, default and outline buttons, header, account-entry card) or a hairline (`border-hairline`, secondary buttons, cards, dividers, row separators, panel borders); coral marks destructive fills and rules. Nothing is tilted.

**The Minimal Roundiness Rule.** Corners are design tokens, never ad-hoc values; identity assets are the only circles.

## Components

### Buttons and badges
- **Button:** Manrope 14px semibold, `h-8` default (`sm` `h-7`, `xs` `h-6`, `lg` `h-9`, icon `size-8`), `px-3` default, 4px radius (`--radius-md`). Variant names and behavior are unchanged: `default` plum fill/cream text with a visible lighter hover (`bg-primary/80`), `destructive` coral fill/plum text with hover `bg-destructive/80`, `outline` surface fill/plum border, `secondary` surface fill + hairline border, `ghost` borderless with lift hover, `link` plum text with coral underline. Disabled is 55% opacity.
- **Badge:** 1px border, mono 11px uppercase, `0.06em` tracking, with the assistant cat when it represents the assistant. `default` lift/plum, `secondary` surface/ink-soft, `destructive` ground/plum text with coral border, `outline` transparent/ink-soft, `ghost` lift hover, `link` plum text with coral underline. Stage badges: `appointment` default, `trash` destructive, rest secondary. Assistant badges: `opted_out` destructive, `active` default, `paused` and `handoff` outline. Inventario's ESTADO column uses the same `outline` Badge for `Activa` and `Inactiva`; the word carries the state, not the styling.

### Fields, cards and overlays
- **Inputs:** `Input` and `SelectTrigger` are `h-8`, surface fill, 1px plum border, 14px; `Textarea` uses the same field with `min-h-16`. `aria-invalid` turns the border coral; focus is global.
- **Card:** surface fill, 1px hairline border, 4px radius, `py-6`, `gap-6`; `CardTitle` is Manrope 14px semibold. Account-entry card is surface with a 1px plum outer rule and an inset hairline outline.
- **Dialog and overlays:** content is surface with a 1px plum border, `p-6`, `max-w-[calc(100%-2rem)]` (`sm:max-w-lg`); overlay is plum at 40%; menu, select and popover surfaces are surface with a 1px plum border. Menu items hover/focus to lift, destructive items to plum text on coral tint. No shadow.
- **Typed confirmation:** `ConfirmDialog` with `confirmText` adds a mono input labeled `Escribe <name> para confirmar`; confirm stays disabled until the text matches exactly. Key removal uses it; rule in `docs/heuristics.md` under "Panel UI".

### Controls and navigation
- **Switch:** `h-4 w-7` with a 1px plum border in both states. Unchecked: cream (`background`) track and plum (`foreground`) `size-3` thumb at `translate-x-0`. Checked: plum (`green`) track and surface (`card`) thumb at `translate-x-3.5`. Both thumb/track pairs clear 3:1 contrast. Color-only transition at 120ms.
- **Nav item:** ink-soft 14px, `px-3 py-2`, hover surface + ink, active = 1px hairline border + surface fill + 600 ink and `aria-current="page"`. The header strip carries the nav at `xl`; below `xl` the drawer repeats it and expands the active domain.
- **Settings nav:** vertical section nav ~13rem left of the content in a `gap-8` grid, sticky at top while content scrolls, divided into four groups under Label headings (`Empezar`, `Asistente`, `Integración`, `Cuenta`), each a list named by its heading. Items are ink-soft 14px `px-3 py-2`; active = 1px hairline border + surface fill + 600 ink (`aria-current="page"`); inactive has a transparent border and lift hover. Groups, in order: Empezar (Inicio, Claves y modelos), Asistente (Asistente, Disponibilidad, Conocimiento), Integración (API y MCP, Webhooks), Cuenta (Cuenta, Uso, Registros bloqueados). `Cuenta` is read-only: two rule-top sections (Inmobiliaria: Nombre, País, Zona horaria; Cuenta: Correo in mono) render `dl` grids with no cards; no account update command exists.
- **Asistente preset tiles:** Perfil (two columns, name, description, `Recomendado` mark) and Seguimiento render as a radiogroup of 1px option tiles: selected = plum border + surface fill + a `size-3.5` check beside the name; unselected = hairline border; radio semantics and arrow-key roving focus preserved.

### Claves y modelos
- **Sections:** every settings tab's sections open with a 1px plum top rule (`border-t border-foreground`) and a `text-base` semibold `h2`, then a muted description where one exists; no nested cards (Agente keys and webhooks are hairline-divided lists, Cuenta is two sections). Rows are `py-3` and divided by 1px hairlines; the last key row drops its bottom rule because the next section's plum rule follows. Asistente renders a Perfil section, then an `Ajustes básicos` section of simple fields, and pins its save button in a sticky bottom action bar (`sticky -bottom-6`, hairline top rule, surface fill, `px-4 py-3`) flush to the bottom edge of the scroll area, with normal spacing so it never covers the last control when scrolled to the end.
- **One grid:** label `12rem` | field(s) fluid | action rail `12.5rem`, `gap-x-2`. The rail is two equal `grid-cols-2` cells; a lone action spans both. A primary that cannot act renders as `outline` (Guardar with no valid name/key or while pending, Rotar while the value is invalid or pending); a clean, unconfigured model slot renders no button but keeps the rail reserved. The new-key value input, key field and model input all end at the same right edge, just inside the rail.
- **Key row:** label, then a click-to-rotate field: soft blurred bullets (`blur-[2px]`, no provider prefix) followed by the real `last4`, in mono `text-xs`; editing swaps in a mono password input. The muted `text-xs` metadata line sits under the field (`col-start-2`), its direct-child spans separated by a CSS `·` (`before:content-['·']`): provider, version, `Creada`/`Rotada` as date-only with the full date and time in `title`, and metadata entries. A blocked key's "En uso por <links>" note joins that line in foreground color; the coral-underlined model titles focus and scroll to their row.
- **Slots:** only the live chat slot is listed. Imágenes, Audio and Transcripciones sit in a native `<details>` summary "Sin uso todavía: …" with title-only rows; it opens by default only when one of them is configured. Slot group (chat vs. disclosure) never changes while editing — only the disclosure's open state does. Each row is a title (the live slot also has a muted hint), a key select listing key labels only, a mono model input and one rail action — Guardar when dirty, Quitar when saved and clean, none otherwise. Quitar opens `ConfirmDialog` and only clears on confirm; the chat slot warns that the assistant stops responding to leads until another model is assigned. Key-row Rotar and Quitar are `outline`; note Editar is `ghost`, Eliminar `outline`.
- **New-key form:** leads the Claves section with visible labels for Nombre, Clave, Proveedor and URL base (solo compatibles con OpenAI); placeholders are examples only and name/value start empty. The name input caps at 40 characters and accepts 1–40 letters, numbers, `.`, `_`, `-`, with an inline plum hint when invalid. Mutation and load-failure alerts sit with the intro paragraph in one `space-y-3` group above the sections.

### Inbox surfaces
- **Lead row:** 1px hairline bottom separator; active row is lift (`accent`), others hover surface. Truncated 14px semibold title, mono 11px `tabular-nums` time, ink-soft last message, stage and assistant badges (with cat) below.
- **Message bubbles:** max 85% width, 1px border, 4px radius, 14px. Inbound = surface + hairline; outbound assistant = lift + hairline, with a small cat avatar in the meta line; outbound human = surface + plum border. Mono 11px uppercase meta line is who + time (+ status for outbound, right-aligned); inbound who is the lead's first name (or `Lead` when unnamed), outbound who is the actor (`Asistente`, `Usuario`, `Sistema`, `Integración`), and the cat appears on outbound assistant bubbles only. Status (e.g. `Enviado`) shows only on the last outbound message, and always on a failed one. The channel is shown once, in the timeline channel filter and the chat composer footer, never per bubble.
- **Inbox empty states:** the empty detail pane centers the resting cat avatar (`size-10`, decorative) above one muted Manrope line `Elige una conversación para ver los mensajes.`; the empty lead list shows an inbox icon above the italic Manrope note linking to `Ajustes`.
- **Loading skeletons:** shared `Skeleton` (`components/loading.tsx`) for page, list and settings loads, and the inbox skeletons reuse the same pattern: `animate-pulse` `bg-foreground/10` blocks matching the real layout — six lead rows, the lead detail header + timeline controls + three message blocks, and alternating message blocks — inside `role="status" aria-busy="true"` with `sr-only` `Cargando …` text, never bare loading lines.
- **Composer and controls:** the composer exists only in Chat de prueba: a strip with a hairline top rule, textarea, send button and the mono channel footer; errors are plum with coral detail. The lead detail pane ends with a surface takeover guidance strip above a hairline top rule when the assistant is `handoff` or `paused` — resting cat avatar and muted `text-sm` copy to reply from the connected system — and shows nothing while active. `Tomar control` is plum-filled, `Reactivar asistente` outlined; opt-out banners use coral borders and plum text.
- **Chat de prueba reply indicator:** after an inbound message, `El asistente está respondiendo…` with the thinking cat shows in the timeline only while the lead is active and a chat model is bound; after 60 s without a reply it turns into a muted `El asistente no respondió…` line. No indicator when the assistant is inactive or no model is configured.

## Do's and Don'ts

### Do:
- **Do** keep cream ground, plum ink, coral accent and the cat companion across the panel.
- **Do** reserve Manrope 800 for wordmarks/headings and 400 for body; mono for labels, badges, timestamps, keys and URLs.
- **Do** keep stage and assistant state as separate badges (D4), with only the assistant badge carrying a cat.
- **Do** keep every decorative avatar `aria-hidden` and every visible label unchanged.
- **Do** keep variant names and accessible names unchanged; e2e selects by role and name.
- **Do** label top-level create buttons `Nuevo/Nueva + noun` (`Nuevo lead`, `Nueva nota`, `Nueva clave de agente`, `Nuevo servidor MCP`); reserve `Agregar` for sub-items inside a form (`Agregar operación`).

### Don't:
- **Don't** put small coral text on cream, or use green, brass, Bodoni or any new accent color.
- **Don't** add shadows, gradients or hard offset blocks; the focus halo is the only `box-shadow`.
- **Don't** invent assistant states or product copy; map cats only through existing states and message statuses.
- **Don't** put Manrope 800 in buttons, fields, badges or data, or add component-specific focus rings.
