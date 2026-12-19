# syntax=docker/dockerfile:1
# Mascote web (Next.js standalone). Requires `output: "standalone"` in next.config.ts.
# MASCOTE_API_URL is a BUILD argument: Next.js bakes rewrite destinations (/api/* -> API) at build time.
ARG NODE_IMAGE=node:24.11-alpine3.22

# ---------- deps (includes devDependencies: needed only to build) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------- build ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ARG MASCOTE_API_URL=http://api:8000
ENV MASCOTE_API_URL=$MASCOTE_API_URL
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public \
 && npm run build \
 && test -f .next/standalone/server.js \
    || { echo 'next.config.ts must set output: "standalone"' >&2; exit 1; }

# ---------- runtime: only the traced production server, no dev deps, no sources ----------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
COPY --from=build --chown=root:root /app/.next/standalone ./
COPY --from=build --chown=root:root /app/.next/static ./.next/static
COPY --from=build --chown=root:root /app/public ./public
# Writable only where Next.js needs it at runtime (image/fetch cache).
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
