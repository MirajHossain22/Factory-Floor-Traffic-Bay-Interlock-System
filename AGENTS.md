# AGENTS.md (Codex/Copilot read this automatically)
Project: Factory Floor Traffic & Bay Interlock (CSI Smart Tech backend intern assessment).
Layout: `backend/src/domain` (pure engine) · `runtime` (actor/concurrency) · `persistence` (SQLite) · `adapters` (simulated PLC) · `server.js` (HTTP) · `frontend` (React+Vite).
Commands: `npm test` · `npm run backend` · `npm run install:all && npm run frontend`. Node >= 22.12.
Hard invariants (never break): no conflicting greens; GREEN→YELLOW(5s)→ALL_RED(2s)→GREEN only; clients send commands never raw states; desired_signals and actual_signals tracked separately, timeout/NACK/OFFLINE → DEGRADED/FAIL_SAFE.
Required endpoints: POST /api/telemetry/events, POST /api/junctions/:id/commands, POST /api/controller/ack, GET /api/junctions/:id/history, POST /api/junctions.
Never use blocking sleep in handlers. Persist mode, queues, audit. README must keep the 6 mandatory sections.

Repository workflow: use main only; preserve history and never force-push.
Verification: npm test; npm run build; npm run test:e2e (Chrome). Keep docs/PLAN.md current.
Clearance timers start on matching ACK. Recovery requires confirmed ALL_RED. Never discard sequence tombstones without preserving high-water marks.
