# DevOps Architecture & Runbook

This project includes end-to-end DevOps practices across build, test, security, containerization, observability, and deployment.

## 1. Local Quality Gates
- `npm run lint` — TypeScript static typecheck (`tsc --noEmit`)
- `npm test` — Automated HTTP/API integration tests (`tests/server.test.ts`)
- `npm run build` — Production Vite bundle into `dist/`
- `npm run ci` — Runs lint, tests, and build sequentially

## 2. Server Hardening & Observability (`server.ts`)
- **Security Headers**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `X-Request-Id`, and `x-powered-by` disabled.
- **Rate Limiting & Payload Cap**: `/api/*` rate-limited (`RATE_LIMIT_MAX`, default `120` req/min per IP) with `1mb` JSON payload limit.
- **Structured JSON Logging**: Emits JSON logs for API requests/errors and lifecycle events.
- **Health & Readiness Probes**:
  - `GET /api/health` — Overall status, uptime, environment, Firebase Admin status
  - `GET /api/health/live` — Liveness probe (`200`)
  - `GET /api/health/ready` — Readiness probe (`200` when ready, `503` during shutdown or if `dist/index.html` is missing in production)
- **Prometheus Metrics**: `GET /api/metrics` exposes `process_uptime_seconds`, `process_resident_memory_bytes`, `nodejs_heap_used_bytes`, `http_request_duration_ms_*`, and `http_requests_total`.
- **Graceful Shutdown**: Handles `SIGINT` and `SIGTERM`, immediately flips readiness to `503`, and drains active connections.

## 3. Containerization & Monitoring
- **Multi-stage `Dockerfile`**: Builds Vite assets and bundles `server.ts` into `dist-server/server.mjs` in the builder stage, then runs as non-root `node` on `node:22-alpine` with `HEALTHCHECK`.
- **Docker Compose**:
  - Start app: `docker compose up -d --build`
  - Start app + Prometheus (`:9090`): `docker compose --profile monitoring up -d --build`

## 4. CI/CD & Kubernetes
- **GitHub Actions (`.github/workflows/ci-cd.yml`)**: Runs typecheck, tests, build, `npm audit`, Trivy filesystem + container scans, container smoke tests, GHCR image publishing, and Kubernetes rollout on `main`.
- **Dependabot (`.github/dependabot.yml`)**: Weekly dependency and GitHub Actions updates.
- **Kubernetes (`k8s/`)**: Namespace, ConfigMap, Secret template, zero-downtime `RollingUpdate` Deployment (non-root, read-only rootfs, resource limits, probes, Prometheus annotations), ClusterIP Service, and CPU HPA (`2–6` replicas).
