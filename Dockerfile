# syntax=docker/dockerfile:1

# ── Stage 1: Build frontend & server bundle ───────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

# Build-time public feature flags (keep API keys out of image layers)
ARG VITE_USE_MOCK_FIREBASE="true"
ENV VITE_USE_MOCK_FIREBASE=$VITE_USE_MOCK_FIREBASE

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run lint && npm run build
RUN ./node_modules/.bin/esbuild server.ts \
  --bundle \
  --platform=node \
  --format=esm \
  --packages=external \
  --outfile=dist-server/server.mjs

# ── Stage 2: Minimal production runtime ───────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server

RUN chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-server/server.mjs"]
