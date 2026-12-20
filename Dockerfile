FROM node:24-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/panel/package.json apps/panel/
COPY apps/landing/package.json apps/landing/
COPY packages/adapters/package.json packages/adapters/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
RUN pnpm install --frozen-lockfile
COPY . .
ARG VITE_API_URL=http://localhost:3100
ARG VITE_LANDING_URL=http://localhost:8081
ARG PUBLIC_API_URL=http://localhost:3100
ARG PUBLIC_PANEL_URL=http://localhost:8080
ENV VITE_API_URL=$VITE_API_URL \
    VITE_LANDING_URL=$VITE_LANDING_URL \
    PUBLIC_API_URL=$PUBLIC_API_URL \
    PUBLIC_PANEL_URL=$PUBLIC_PANEL_URL
RUN pnpm --filter @temari/api build \
 && pnpm --filter @temari/worker build \
 && pnpm --filter @temari/panel build \
 && pnpm --filter @temari/landing build

FROM build AS migrate
CMD ["pnpm", "--filter", "@temari/core", "db:migrate"]

FROM node:24-slim AS api
WORKDIR /app
COPY --from=build /repo/apps/api/dist/server.js ./server.js
USER node
EXPOSE 3100
ENV NODE_ENV=production
CMD ["node", "server.js"]

FROM node:24-slim AS worker
WORKDIR /app
COPY --from=build /repo/apps/worker/dist/main.js ./main.js
USER node
ENV NODE_ENV=production
CMD ["node", "main.js"]

FROM nginx:alpine AS panel
COPY --from=build /repo/apps/panel/dist /usr/share/nginx/html
RUN printf '%s\n' \
 'server {' \
 '    listen 80;' \
 '    server_name _;' \
 '    root /usr/share/nginx/html;' \
 '    index index.html;' \
 '    location / {' \
 '        try_files $uri $uri/ /index.html;' \
 '    }' \
 '}' > /etc/nginx/conf.d/default.conf

FROM nginx:alpine AS landing
COPY --from=build /repo/apps/landing/dist /usr/share/nginx/html
