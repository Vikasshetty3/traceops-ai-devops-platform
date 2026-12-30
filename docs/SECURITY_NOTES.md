# TraceOps Security Notes

## Current demo deployment boundary

TraceOps is currently configured as a trusted-network/final-year-project demonstration, not as an internet-facing multi-user service.

- The API does not yet enforce user login/JWT authentication on all project, repair, approval, and DevOps routes.
- `approvedBy` is a client-supplied audit label. The approval state machine prevents invalid state transitions, but it does not authenticate the person's identity.
- Docker Compose mounts the Docker socket into the backend so the deployment provider can build and start project containers. Access to that socket is effectively host-level control; do not expose the backend to untrusted users or public networks.
- Deployment containers have CPU, memory, PID, capability-drop, and no-new-privileges restrictions, but they share the TraceOps Docker network so deployed applications can reach configured dependencies.
- Repair build/test commands run in disposable Docker containers with a read-only source mount and no Docker socket. Package installation and project scripts can use the container network, but cannot directly write to the mounted source tree or host filesystem.
- `METRICS_INGEST_TOKEN` protects only `POST /api/metrics/ingest`. It does not replace API-wide authentication.

## Before production exposure

1. Add authenticated users and role-based authorization for approval and execution routes.
2. Move Docker build/deploy operations behind a separately isolated worker or remote builder with a restricted API.
3. Separate untrusted deployed applications from the backend/database network and expose only required ports.
4. Persist telemetry snapshots/history and apply retention limits.
5. Add rate limits, request-size limits, audit retention, and secret redaction for all externally reachable APIs.

The current safeguards reduce accidental and common unsafe execution paths, but they do not make an unauthenticated Docker-enabled backend safe for public exposure.
