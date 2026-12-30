# Landing

The landing is the public product page: a static Astro site that explains Temari in Spanish. It has no forms, no login, no link to the panel and no API calls.

The diagram answers one question: how the page gets from source to the browser.

```mermaid
flowchart LR
  src["Astro source and public files"]
  build["astro build"]
  dist["Static files in dist"]
  nginx["Nginx image serves dist"]
  src --> build --> dist --> nginx
```

## In and out

- **In:** `src/` pages and styles, `public/` brand files and fonts, and `VITE_LANDING_URL` at build time.
- **Out:** plain HTML, CSS and fonts in `dist/`. The image serves them on port 80. Compose maps that to `127.0.0.1:8081`.

`VITE_LANDING_URL` is baked into the build. The page uses it for its own absolute URLs, such as the social image. Its default is `http://localhost:8081`. Set it to the public URL and build again.

## Main files

| File | Role |
| --- | --- |
| `src/pages/index.astro` | the page: hero, how it works, connections, privacy link |
| `src/pages/privacidad.astro` | the aviso de privacidad page (placeholder) |
| `src/styles/global.css` | global styles |
| `public/` | brand images and fonts |
| [`PRODUCT.md`](PRODUCT.md), [`DESIGN.md`](DESIGN.md) | product and visual rules for this page |

## Run and check

```sh
pnpm dev                                          # from the repository root: astro dev on the slot's port
pnpm --filter @temari/landing build               # static build into dist/
VITE_LANDING_URL=https://example.com pnpm --filter @temari/landing build
pnpm --filter @temari/landing typecheck           # astro check
```

The landing has no unit tests. `astro check` is its typecheck.

## Rules

- The page is public and static. It has no forms, no sign-up, no login, no API call and no public command ([docs/deploy.md](../../docs/deploy.md#static-builds)).
- Copy follows [docs/vision.md](../../docs/vision.md). The page makes no claim beyond the customer's own inventory and no claim of a listings network or portal.

Root setup and gates: [README.md](../../README.md).
