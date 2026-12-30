# TraceOps Implementation Patch Notes

This patch applies functional and safety fixes to the supplied project source. It does not replace the existing architecture or project report.

## Main changes

- Improved repository analysis: Compose service parsing, Go module detection, Kubernetes workload discovery, scan/archive limits, correct requirement operator preservation, and explicit `Unassigned` service association when documentation does not identify a service.
- Added external telemetry ingestion at `POST /api/metrics/ingest`; validates metric fields, optionally requires `x-metrics-token`, updates the Prometheus exporter, and evaluates active SLOs.
- Connected telemetry evaluation to incident creation, duplicate-open-incident updates, and automatic resolution after recovery.
- Corrected SLO evaluation to avoid using one service's metric for another service's SLO.
- Aligned embedded ML fallback scaler values with the trained model artifact.
- Made offline RCA evidence-based; unsupported root causes are reported as undetermined rather than asserted with high confidence.
- Hardened Git clone commands with argument-based process execution and branch validation.
- Hardened ZIP extraction, workspace path resolution, symlink handling, and storage IDs.
- Removed direct host execution of uploaded code. Repair build/test checks use a disposable Docker container; deployment now fails safely if Docker is unavailable.
- Added runtime resource limits to deployed containers and removed fabricated deployment baselines. Health-check latency is explicitly labelled as a proxy, not production-traffic p95.
- Corrected traceability associations to require both project and service matches.
- Fixed incident/approval state handling and stopped creating fabricated incident evidence.
- Added Prometheus rule mounts, Kubernetes Prometheus ConfigMap, ML deployment application, namespace alignment, and least-privilege Kubernetes RBAC.
- Replaced the frontend's hardcoded localhost API URL with same-origin API routing through Vite/Nginx proxies.
- Added unit-test commands and tests for monitoring, analyzer, and repair safety.

## Setup

From the repository root:

```bash
npm run install:all
npm run test:unit
```

Copy `.env.example` to the repository root as `.env` for Docker Compose, or to `backend/.env` for local backend development. Configure a strong `METRICS_INGEST_TOKEN` before using telemetry ingestion in production mode.

Build checks:

```bash
npm run build:backend
npm run build:frontend
npm run build:ml
```

Repair validation and Docker deployment require Docker to be installed and running. Full end-to-end tests require the backend and MongoDB to be running; execute them with `npm test`.

## Verified in the patch environment

- Backend TypeScript typecheck: passed.
- Frontend application and Vite config TypeScript typechecks: passed.
- ML service TypeScript typecheck: passed.
- Unit tests: passed (DevOps adapter 16, experiment engine 7, ML service 15, plus the new monitoring, analyzer, and repair-safety test groups).
- Docker Compose and Kubernetes YAML parsing: passed.
- Frontend Vite production bundle: not verified because the extracted Linux environment lacks the platform-specific optional Rolldown native binding. Reinstall dependencies on the target OS with `npm ci` before building.
- Docker build, sandbox validation, Kubernetes deployment, and MongoDB-backed end-to-end tests: not run because Docker/MongoDB are unavailable in the patch environment.

## Remaining production boundary

See [Security Notes](SECURITY_NOTES.md). In particular, API-wide user authentication is not yet implemented; the `approvedBy` field is an audit label, not verified identity. Keep this demo on a trusted local network and do not expose its Docker-enabled backend publicly.

External telemetry snapshots are currently held in backend memory; senders should publish periodically. Durable metric history is a separate future enhancement.
