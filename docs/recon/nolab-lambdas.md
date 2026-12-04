# Recon: `nolab-lambdas`

Scope: read-only recon of `/home/agent/repos/_recon/nolab-lambdas` at `0c2c520` (2026-12-02, `main`, origin `github.com/nolab-it/nolab-lambdas.git`). Git is a **shallow clone** — only 50 commits back to `7ec4653` (2026-07-22) are visible. This repo is a **Lambda sidecar for the Nolab marketplace**, not the CRM core. The temari features in the brief (lead/deal funnels, AI assistant, WhatsApp/iMessage/Telegram/SMS/email, outbound event bus, accounts/owners/users entities) are **absent here**; where relevant I say so explicitly and mark any conjecture as a guess.

## 1. What it is and the stack

Five functions (four live, one disabled) plus a shared library; no HTTP surface at all: "no API Gateway, no ALB … only Lambda `Invoke` and the S3 event" (`README.md:16-21`).

| Function (`template.yaml`) | Trigger | Job |
| --- | --- | --- |
| `pdf-brochure-prod` (`template.yaml:30-47`) | SDK `InvokeCommand` from `nolab-marketplace` | Zod-validated React-PDF brochures/price lists → S3, stable URL returned |
| `public-images-prod` (`template.yaml:77-104`) | S3 `ObjectCreated:*` on `originals/` **or** direct invoke | sharp resize to 4 variants + 32px base64 blur thumb |
| `public-videos-prod` (`template.yaml:111-155`) | S3 `ObjectCreated:*` on `video-originals/` **or** direct invoke | multipart-upload routes + ffmpeg transcode, manifest as readiness flag |
| `zoho-token-rotation-prod` (`template.yaml:160-195`) | EventBridge `cron(0/50 * * * ? *)` | refresh Zoho OAuth token into SSM/Secrets Manager across 3 regions |
| `property-sync-prod` (`template.yaml:198-220`) | EventBridge hourly, **`Enabled: false`** | Zoho ↔ EasyBroker sync + Zoho → Meta Catalog feed |

- Deploy: AWS SAM, prod only; `npm run deploy:<name>` = root install → `npm run build:utils` → per-lambda esbuild → `sam build` + `sam deploy --force-upload` (`package.json:11-20`, `lambdas/README.md:79-83`). Deploy workflow was removed in commit `315db99`.
- Infra: region `mx-central-1`, account `410450514243`, nodejs24.x/arm64, Lambda layers `sharp-arm:1` and `ffmpeg-arm:1` **published by hand** (`lambdas/README.md:25-46`, `template.yaml:39,123`). S3: `nolab-pdf-storage-prod` (24h expiry), `nolab-public-images-prod` (public read), `nolab-public-videos-prod` (private, CloudFront OAC + console-created WAF ACL, 7-day original expiry, abort incomplete multipart after 1 day; `template.yaml:12-27,50-74,222-300`).
- Versions: TypeScript `~5.9.2`, Jest `30.0.2` + ts-jest `29.4.0`, esbuild `0.19.2`, ESLint `9.8.0`, Prettier `2.6.2`, Husky `9.1.7`, AWS SDK v3 `^3.1172.0`, mongodb `6.20.0`, sharp `^0.34.5`, zod `^4.4.3`, `@react-pdf/renderer ^3.4.4`, React `^18.3.1`, lucide-static `1.53.0` (`package.json`, `lambdas/*/package.json`). Node 24 + SDK v3 migration was commit `25c7558`.
- DB/auth: external MongoDB URI + DB name come from SSM; no ORM/migrations. Secrets in SSM SecureString (`SecretsService`, `lambdas/lambda-utils/src/services/secrets-service.ts:4-55`) and Secrets Manager (`...:94-117`); Zoho OAuth refresh token, EasyBroker `X-Authorization` key, Meta Bearer token, presigned S3 PUT/part URLs. No end-user auth code here.
- AI/LLM: **none**. Only data flags `Generar_descripci_n_Ai: boolean`, `Keywords`, SEO title/description on `IProperty` (`lambdas/lambda-utils/src/repositories/properties.ts:198-205`) and a deprecated note in `easybroker-to-zoho.ts`. No model calls, prompts, embeddings, or agent orchestration in any tracked file. Guess: the AI lead assistant lives in `nolab-marketplace` (README repeatedly names it as the caller).
- Queues/deploy-ops: no SQS/EventBridge event bus beyond the two cron triggers; async video invoke has `MaximumRetryAttempts: 0` (`template.yaml:140-148`); errors go to CloudWatch and a fire-and-forget Zoho Cliq webhook (`lambdas/property-sync/src/services/cliq-service.ts`). Local dev is `npm run dev` on `floci` (local AWS emulator) with the marketplace compose stack and hot reload over `dist/`; every invoke is cold (~4–6 s) and a "timeout" usually means `Runtime.ImportModuleError` visible only in `docker logs nolab_floci` (`README.md:75-111`).

## 2. Architecture: modules, boundaries, data model

**Boundaries.** Each lambda is an independent package with `src/handler.ts`, own `package.json`/`tsconfig.json`, esbuild bundle into `dist/`; `@nolab-lambdas/lambda-utils` is a shared library, not a function (`lambdas/README.md:70-83`). Since `1fa8671` ("lambdas invoke-only, no HTTP") the common HTTP shim, Express-style server and a large `src/legacy/` tree were deleted; callers pass typed envelopes:

```ts
// lambdas/pdf-generator/src/handler.ts:6-33
type Route = 'v3/brochure' | 'v3/unit-availability' | 'v3/listings-sheet' | 'v4/price-list'
export type InvokeEvent = { route: Route; payload: unknown }
const routes: Record<Route, RouteEntry> = { /* validate + run per route */ }
export const handler = async (event: InvokeEvent) => invoke(event) // throws → FunctionError
```

`public-videos/src/handler.ts:8-46` reuses the `{route,payload}` envelope and discriminates S3 events by `Records[].eventSource`; `public-images/src/handler.ts:4-40` discriminates S3 vs two direct-invoke shapes. `property-sync/src/handler.ts` loads SSM config, connects Mongo, delegates to `runSync`, then disconnects in `finally`; `sync/orchestrator.ts` sequences outbound → inbound → Meta flows and emits a Cliq heartbeat. Mappers (`property-sync/src/mappers/*`) keep Zoho/EasyBroker/Meta vocabularies at the edges; `pdf-generator/src/v3/brochure-schema.ts:1-20` deliberately makes the renderer domain-free ("everything is a value, not a hint").

**Core persisted entities/tables in this repo** (external CRM objects are mirrored, not owned): Mongo `Properties` (`.../repositories/properties.ts:333`), `UsersZoho` (`.../repositories/users.ts:72`), `property_sync_map` (`property-sync/src/repositories/sync-map.repository.ts:15`); S3 object families `originals/`, `optimized/{large,medium,small,thumb}/`, `video-originals/`, `videos/<id>/manifest.json`, `pdfs/...`. External entities: Zoho `Products` + `Leads`, EasyBroker `properties`/`locations`, Meta `HOME_LISTING` catalog items.

```ts
// lambdas/lambda-utils/src/repositories/properties.ts:56-... (~260 fields, Zoho-Spanish keys)
export interface IProperty extends BaseDocument {
  zohoID: string
  Owner: { id: string; name: string; email?: string }
  Product_Name: string; Product_Code: string; Product_Active: boolean
  Unit_Price: number; Renta_Mensual: number; Moneda: string
  Estatus_de_la_Propiedad: string               // En Venta | Preventa | En Renta | Vendida | ...
  Propietario: string                            // 'Nolab' | 'Alianzas' — sync loop guard
  Coloniaa: { id: string; name: string }         // :143
  Estado_LU / Pa_s_LU / Zona1 / Alcald_a_Municipio_Ciudad_LU: { id: string; name: string }
  Citas: string[]; Grupo_de_Whatsapp: string     // :178, :313 — only event/channel fields here
  Generar_descripci_n_Ai: boolean; Keywords: string // :198
  webId?: string                                 // public slug, required by Meta feed :319
}
export const PROPERTY_ACTIVE_STATUSES = ['En Venta', 'Preventa', 'En Renta'] // :322
```

```ts
// lambdas/lambda-utils/src/types/lead.ts:1-24 — the ONLY lead model; used by deprecated dedup
export enum LeadStatus {
  Duplicate = 'Lead Duplicado', Trash = 'Lead Falso',
  Lost = 'Lead Inservible', noContact = 'Sin Contactar',
}
export interface ZohoOwner { id: string; name?: string; email?: string }
export interface ZohoLead {
  id: string; Email?: string; Phone?: string; Mobile?: string
  Created_Time: string; Lead_Status: LeadStatus; Owner?: ZohoOwner
}
export type UpdateZohoLead = Partial<Omit<ZohoLead, 'id'>>
```

Owner/location shapes from the two other seams (note: **no `Owner`/`Account` collection exists here**; `Owner` interface at `properties.ts:14` is an unused mirror of Zoho's `Propietario`):

```ts
// lambdas/lambda-utils/src/types/easybroker.ts:1-26,81-92
export interface EBOperation { type: 'sale' | 'rental'; amount: number; currency: 'MXN' | 'USD';
  commission?: { total_commission_value: number; total_commission_currency: string } | null }
export interface EBLocationRef { name: string; city?: string; state?: string; country?: string
  latitude: number | string; longitude: number | string; street?: string;
  exterior_number?: string; interior_number?: string; postal_code?: string }
// city/state/country are NOT returned on the single-property object; `name` combines colony/municipality/state.
export interface EBLocation { location_id: string; name: string; slug?: string; state?: string;
  country?: string; has_parent: boolean; parent?: { location_id: string; name: string } | null; children?: EBLocation[] }
```

```ts
// lambdas/property-sync/src/repositories/sync-map.repository.ts:4-13 — cross-system id map
export interface PropertySyncMap extends BaseDocument {
  zoho_id: string; easybroker_id: string; target_id: string; origin_system: string
  created_at: Date; updated_at: Date  // upsert key { zoho_id, target_id }
}
// lambdas/lambda-utils/src/types/meta.ts:19-39
export interface MetaHomeListing { home_listing_id: string; name?: string; price?: string
  availability?: 'for_sale' | 'for_rent'; listing_type?: MetaListingType;
  property_type?: MetaPropertyType; address?: MetaAddress; image?: { url: string }[] }
```

**Messaging / event models: none.** No message, thread, call, appointment, notification, deal or funnel collection/type exists. The nearest event-ish contracts are (a) the Cliq notification text builders (`property-sync/src/sync/outbound-flow.ts:264-330`) and (b) the video status object used as a polling event:

```ts
// lambdas/public-videos/src/manifest.ts:15-34
interface ReadyManifest { version: 1; videoId: string; status: 'ready'; durationS: number;
  renditions: Record<'1080'|'720'|'480', { url: string; width: number; height: number; bytes: number }>;
  poster: string; posterBlurDataUrl: string }
interface FailedManifest { version: 1; videoId: string; status: 'failed'; reason: string }
// lambdas/public-images/src/main.ts:76-90
interface ProcessImagesRequest { images: ImageRequest[]; preferences?: ImagePreferences; externalId?: string }
interface SizeVariantUrls { large: string; medium: string; small: string; thumb: string /* base64 data URL */ }
```

## 3. What is worth reusing for temari

- **Invoke-only router + Zod boundary contracts** — `pdf-generator/src/handler.ts:6-33`, `v3/brochure-schema.ts`, `public-videos/src/upload.ts:20-58`. A deep module with one `{route,payload}` door and validation that throws gives the backend/frontend decoupling temari wants; errors are explicit, not HTTP-shaped.
- **Domain-free renderers** — `pdf-generator/src/v3/brochure-schema.ts:1-20`, `README.md:87-110`: caller supplies labels/values; lambda never infers property semantics. Reuse for documents/notifications/templates where per-account business rules would otherwise leak into shared infra.
- **Stable derived S3 keys** (`pdfs/brochures/<folder>/<name>.pdf`, `optimized/large/<id>.<ext>`, `videos/<id>/manifest.json`) — `pdf-generator/README.md:88-96`, `public-images/src/main.ts:255-275`. Same input → same key → idempotent regeneration and stable URLs; good for attachments/artifacts.
- **SSRF-safe server-side image fetch** — `pdf-generator/src/utils/safe-fetch.ts:1-150`: resolves DNS, blocks private/link-local/IPv4-mapped IPv6 ranges, follows redirects manually. Directly reusable for any URL a lead/property payload can inject into a renderer or webhook.
- **Cross-system sync map + loop guards** — `property-sync/src/repositories/sync-map.repository.ts:4-55`, `sync/inventory-filter.ts:19-29`, `README.md:41-49`. If temari ingests from portals/CRMs, an explicit `{source_id,external_id,target}` map with `origin_system` is safer than guessing from a marker field.
- **Config-driven ETL with `omit_update_fields`, dry-run and per-target filters** — `property-sync/src/config.ts:3-68`, `meta-outbound-flow.ts:27`, `lambdas/property-sync/README.md:91-127`. Per-account ETL behavior without code forks; dry-run scrubs credentials but keeps real filters.
- **Normalized override table for messy location data** — `property-sync/src/services/location-service.ts:1-70`, `mappers/location-overrides.json`, `scripts/refresh-eb-locations.mjs`. Accent/case-insensitive index + manual `street|colony → canonical path` escape hatch is the right shape for Mexico/Spain addresses.
- **Presigned multipart upload + manifest polling** — `public-videos/src/upload.ts:12-110`, `manifest.ts`, `README.md:38-60`: generic pattern for large customer uploads without an HTTP API; 403/404 = "not ready", manifest written last.
- **Image variant/blur pipeline** — `public-images/src/main.ts:45-95,229-266`: `large→medium→small→thumb` derived sequentially from the downscaled large buffer, thumb inlined as `blurDataURL`. Good for property/lead avatars and feeds.
- **Test seams** — per-lambda Jest configs plus `src/tests/local-invoke*.ts` scripts and validator tests (`pdf-generator/src/tests/handler.test.ts`, `public-videos/src/tests/{upload,manifest}.test.ts`). Same contract is tested at validation, render and handler level; floci mirror for end-to-end invoke.
- **Docs as contracts** — root/lambda READMEs spell out envelopes, key prefixes, polling semantics and gotchas (`README.md`, `lambdas/pdf-generator/README.md`). Copy the *form*, not the stale content (see §5).

## 4. What to drop or simplify for a generic SaaS

- All Nolab-only sync business rules: `Propietario === 'Nolab'`, `Propiedad_individual === 'SI'`, price/commission floors (`5_000_000`, `40_000`, 3%, 50%) and four ping-pong guards (`inventory-filter.ts:5-130`, `property-sync/README.md:41-49`). Temari needs per-tenant config, not one broker's owner taxonomy.
- The ~260-field `IProperty` Zoho mirror (`repositories/properties.ts:56-319`) — `Imagen_1..50`, `Miniatura_*`, dozens of `Rangos_*`/`Promedio_*`, Spanish accented keys mangled to `Rec_maras`, `Ba_os`. Model a small `Property` + `Listing` + `Media` + `Location` set instead.
- Zoho/EasyBroker/Meta-specific mappers and their string error classifier (`mappers/*`, `outbound-flow.ts:264-330`); keep only the generic "external id + source + last sync + error" log.
- Deprecated artifacts: `[deprecated] zoho-leads-deduplicator` (hardcoded phone blacklist, v2 API, `LeadStatus = 'Sin Contactar'`), live-but-deprecated `v3/*` PDF routes, `legacy` comments and flat `optimized/<id>` compatibility copy in `public-images/src/main.ts:129-136,295-302`.
- Token rotation fan-out to 3 AWS regions and 3 Secrets Manager IDs with `ssm:*:*:parameter/*` / `secretsmanager:*:*:secret:*` wildcards (`zoho-token-rotation/src/handler.ts:45-86`, `template.yaml:170-188`); a single tenant-scoped secret store suffices.
- Hand-published native layers (sharp/ffmpeg), CloudFront WAF coupling, and 10 GB/15-minute transcode Lambda (`template.yaml:111-145`) unless video is a temari requirement at launch.
- `BaseRepository.generateId()` using `Math.random()` and Mongo IDs as strings (`database-service.ts:88-128`): use UUIDv7/ULID and DB-generated timestamps in the real system.

## 5. Recurring problems and traps seen

- **Churn hotspots** (shallow 50 commits, 2026-07-22 → 2026-12-02): PDF layout — `pdf-generator/README.md` (10 touches), `src/handler.ts` (9), `components/types.ts` (9), `templates/technical-brochure.tsx` (8), `DescriptionSection.tsx` (8), `UnitAvailabilityHeader.tsx` (7); image pipeline `public-images/src/main.ts` (8); local dev `scripts/floci-up.sh` (7). Commit mix: 12 `feat`, 6 `fix`, 5 `chore`, 3 `refactor`, 2 `style`, ~22 irregular subjects (`Fix/reoptimize optimized source`, `Worktree freeze v1 brochure`) — ticket links are often absent.
- **Location-mapping firefighting**: `f5172e2`, `f679d7f`, `b4c16ff`, `e75f8e1`, `cfe4861` are successive alias/override/coordinate fixes; `classifyOutboundError` still string-matches Spanish EB errors (`outbound-flow.ts:264-330`). Root cause: canonical location IDs were never modeled; fix at the data model, not with more aliases.
- **OOM under load**: `ee55648` made image variants sequential (full-res decode ×4 OOM'd 1024 MB); `main.ts:238-241` explains it, but the comment at `main.ts:113` and log at `:304` still say "in parallel" — stale wording. `public-videos` runs 3 concurrent 15-minute 10 GB executions (`template.yaml:125-141`).
- **Doc drift**: `lambdas/property-sync/README.md:45,104` claims `ID_de_importaci_n` is an outbound loop guard, but `inventory-filter.ts:26-28` explicitly says it is **not** used (Zoho CSV imports stamp it) and the real guards are `Propietario`/sync-map. `README.md:143` says esbuild targets `node20` while `package.json` targets `node24`; `lambdas/README.md:3` says "four deployed functions" but lists five. `lambdas/README.md:49` points to `plan/public-videos/V0-RESULTS.md`, which is not in the repo.
- **Stale config from deletions**: root `tsconfig.json:8` still references `./lambdas/zoho-leads-deduplicator` (directory is now `[deprecated] zoho-leads-deduplicator`); `eslint.config.mjs:12-14` still ignores `**/src/legacy` after `1fa8671` deleted it. `eslint.config.mjs` is written with semicolons while `.prettierrc` sets `semi: false`, and `.mjs` is not in the lint-staged prettier glob (`package.json:48-56`).
- **Local/prod URL split**: the browser-facing vs in-network endpoint distinction (`AWS_PUBLIC_ENDPOINT_URL` vs `AWS_ENDPOINT_URL`, `FLOCI_PUBLIC_URL`) caused fixes `f39af76`, `1ee8296`, `6ef44a3`; presigned URLs are Host-bound, so signer endpoint must match the opener (`public-images/src/main.ts:11-29`). "Timed out" invokes are usually module-load errors (`README.md:104-110`).
- **Silent partial failure**: token rotation catches and logs SSM/Secrets Manager write failures per region but still returns `statusCode: 200` (`zoho-token-rotation/src/handler.ts:45-86`), and logs refresh URL/client ID (`...:103-105`). `Cliq-service.ts` is fire-and-forget; per-property sync errors only increment counters (`outbound-flow.ts:172-199`).
- **Sharp edges in "simple" helpers**: `EasyBrokerService.listAllLocations` logs `"locations raw response (page 1)"` on every page (`easybroker-service.ts:102`); `updateSecrets` writes SSM as `Type: 'String'` not `SecureString` (`secrets-service.ts:66-72`); `BaseRepository.update` passes a plain object as `UpdateFilter` with no `$set` (`database-service.ts:105-115`).
- **Contract mismatches to avoid inheriting**: `LeadStatus` has only duplicate/trash/lost/no-contact, not temari's new/contacted/appointment/trash (`types/lead.ts:1-7`); `Citas`/`Grupo_de_Whatsapp` are unstructured strings on a property record (`repositories/properties.ts:178,313`), not event/message entities; no deal funnel or outbound event schema anywhere.
- **Retirement debt**: property sync is disabled in CloudWatch but still deployed and documented as live (`template.yaml:217-220`); v2/v3 PDF routes "stay live for older app versions" with no removal date (`pdf-generator/src/handler.ts:16-22`). Guess: the parent app still calls them.
- **Shallow history** limits conclusions: blame/log before 2026-07-22 is unavailable in this worktree; counts above are for the visible window only.

## 6. Agent docs and memory conventions

- There is **no `CLAUDE.md`, no `docs/` directory, no glossary and no ADR/plan files** in this repo (verified with `git ls-files` and `find`). Agent-facing memory is the four READMEs (544 lines total: `README.md`, `lambdas/README.md`, `lambdas/pdf-generator/README.md`, `lambdas/property-sync/README.md`) plus in-code comments.
- What works: contracts are written next to the code they govern — invoke envelopes and key prefixes (`README.md:22-73`), PDF route payload examples and caps (`pdf-generator/README.md:15-135`), sync invariants, loop guards, env flags and sync-map schema (`property-sync/README.md:41-127`). Explicit "why" comments prevent regressions: `ponytail:` marks deliberate shortcuts/debt (`config.ts:14,61`, `easybroker-to-zoho.ts:20`, `meta-outbound-flow.ts:27`, `public-images/src/main.ts:171`), `@deprecated` marks compatibility routes, `PLAN:` marks assumptions (`public-videos/src/manifest.ts:14`, `transcode.ts:26`).
- What does not: conventions are prose-only and unenforced, so they drift (§5 doc drift); cross-repo pointers (`plan/public-videos/V0-RESULTS.md`, marketplace `src/core/components/icons/registry.ts` in `scripts/gen-lucide-icons.ts:19`) do not resolve inside this worktree; "four functions"/`node20`/loop-guard claims contradict code; `ponytail:` debt has no index or owner. Commit messages rarely state why a layout or mapping changed, so the README comments are carrying memory that git history cannot.
- For temari: keep the "contract in the README next to the handler" habit, but add a short glossary (Lead/Deal/Event/Owner/Account/Location semantics), an owner for each documented invariant, and a CI check that README examples match the Zod schemas — otherwise the same drift appears within a few dozen commits.
