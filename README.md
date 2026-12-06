# Factory Floor Traffic & Bay Interlock System

CSI Smart Tech assessment implementation: Node.js REST API, a pure domain engine, SQLite persistence, a simulated PLC, and a React operator console.

Requires **Node >= 22.12** (tested on Node 26.13) and npm. Open this repository folder in VS Code.

```sh
npm run install:all
npm test
npm run build
npm run backend
# In a second terminal:
npm run frontend
```

Console: http://localhost:5173. API: http://127.0.0.1:4000. The backend binds to loopback by default. `PORT`, `HOST`, and `DB_PATH` override backend settings. With `npm run backend`, the database is `backend/data/interlock.db`. `API_TARGET` overrides the frontend development proxy.

Browser checks: `npm run test:e2e` uses installed Google Chrome and isolated in-memory servers on ports 43100/43174. To use Playwright Chromium, run `cd frontend && npx playwright install chromium` and set `PLAYWRIGHT_CHANNEL=chromium`. No assessment database is touched by tests.

API examples: [REST Client requests](api/requests.http), [Postman collection](api/postman_collection.json), and [API guide](api/README.md). Delivery checklist: [PLAN](docs/PLAN.md). Continuing in Codex: [MASTER_PROMPT](MASTER_PROMPT.md).

## 1. Architecture & Concurrency Strategy

```text
React console -- HTTP + 1-second polling --> server.js
                                             |
                                    per-junction runtime actor
                                    /          |          \
                              domain engine  SQLite   simulated controller
```

- Transport validates JSON and maps errors; business logic lives in `backend/src/domain` and uses an injected clock. It runs without HTTP, a browser, or a database.
- Each junction has one promise-chain actor. Telemetry, operator commands, ticks, reads, and controller feedback are serialized. A second junction gets a separate actor and configuration.
- SQLite commits the snapshot, immutable audit rows, and deduplication IDs in one transaction. Controller commands are dispatched only after commit. Failed persistence restores the previous in-memory snapshot, so retrying an event remains possible.
- SQLite triggers reject audit updates/deletes. History is ordered by increasing database IDs internally and returned newest first. An administrator with direct database access can still alter the schema; this is application-level immutability, not tamper-proof storage.
- Timers enqueue work every 250 ms; HTTP handlers never block with sleeps. This is a **single-backend-process** design. Multiple processes sharing the same database are unsupported.

## 2. Scheduling & State Machine

Each axis combines two compatible directions: NS = NORTH + SOUTH; EW = EAST + WEST. Every desired output is checked for conflicting greens and legal phase transitions.

`GREEN -> YELLOW (at least 5 seconds) -> ALL_RED (at least 2 seconds) -> GREEN`

Clearance timers restart on matching controller ACK, so delayed execution cannot shorten confirmed physical clearance. Minimum durations cannot be configured below the specification. While a command is pending, normal progression waits for its acknowledgement.

For each axis:

`score = 2 * queue + highest_vehicle_priority + 0.5 * oldest_wait_seconds + starvation_bonus`

Priorities: EMERGENCY 1000, TRUCK 10, FORKLIFT 6, EMPLOYEE_VEHICLE 2. After 40 seconds, starvation contributes `100 + (wait_seconds - 40)`. Ties retain the current axis. Automatic operation has an 8-second minimum green and 30-second maximum green when the other axis is waiting. The maximum-green guard reserves the next grant for that waiting axis even if its score remains lower; emergency/manual decisions take precedence. Timings and scoring can be supplied when creating a junction.

Operator policy:

- One operator can replace its own manual request. A different operator requesting the opposite axis must have strictly greater priority; otherwise the command is rejected and audited.
- Emergencies bypass minimum green, retain mandatory clearance, and suspend manual control. Manual resumes after emergencies clear if its TTL remains valid.
- Manual requests expire after 60 seconds by default; requested duration is capped at 300 seconds. Commands during emergency or unhealthy operation are rejected.
- Emergency axes remain active until their emergency vehicles clear; otherwise the oldest emergency wins. An in-flight controller command must resolve or time out before preemption progresses.

Desired and actual signals are separate. Only a matching ACK confirms the commanded signals. A bounded pending mismatch is expected; an uncommanded mismatch, NACK, or 3-second timeout causes DEGRADED. OFFLINE causes FAIL_SAFE. Both modes attempt the clearance sequence toward ALL_RED and hold; they never grant a new green. Red commands are still tracked and acknowledged. A late ACK for a timed-out command forces degraded handling and cannot overwrite a newer confirmed state.

Recovery demonstration: choose **Controller -> auto-ACK**, wait for desired **ALL_RED**, then **Return to automatic**. This sends a fresh ALL_RED command; a matching ACK and the full all-red interval are required before green. A controller that stays offline fails this resynchronization and remains unhealthy.

## 3. Crash Recovery Protocol

Every persisted snapshot contains mode, phase, desired/actual signals, pending command, manual TTL, vehicle queues, sequence numbers, and scheduling state. Dedupe IDs and audit rows commit atomically with it.

On startup, persisted junctions are restored before the HTTP server listens. Each current phase is reissued with a fresh command ID and restarted timing; acknowledgement starts its clearance clock. A GREEN snapshot still transitions through YELLOW and ALL_RED when switching axes. Degraded/fail-safe modes persist until an operator recovers them. Manual expiration is evaluated against current server time. Recovery is audited.

A process killed before transaction commit leaves the prior consistent snapshot; no command from that transaction was dispatched. A kill after commit but before dispatch is handled by reissuing the desired state on boot. The simulator's feedback timers are intentionally not persisted.

The HTTP integration test kills/restarts a child backend using the same SQLite database and verifies mode, queues, junctions, history, sequence tombstones, and duplicate suppression. Domain tests verify snapshot recovery and full clearance after delayed ACKs.

## 4. Assumptions / Questions / Requirement Issues

- The PDF omits direction and junction from the telemetry example. ARRIVED requires `direction`; `junction_id` defaults to `junction-a`. Vehicle types follow the four specified enums; AGVs are mentioned in context but have no specified enum.
- `sequence_no` is a nonnegative safe integer **per vehicle per junction**. Older/equal sequences are stale even with a new event ID. CLEARED before ARRIVED creates a persistent tombstone. Repeated ARRIVED with a higher sequence updates a vehicle rather than double-counting it.
- Timestamps require ISO-8601 with timezone; wait duration uses server receipt time to avoid client clock skew. The host clock is assumed stable; production requires a monotonic timing strategy.
- Missing CLEARED leaves the vehicle queued. Automatic TTL removal was deliberately omitted because deleting a real waiting vehicle, especially an emergency, needs an explicit operational policy.
- Dedupe IDs, tombstones, and audit history are retained indefinitely. Snapshots, actor rollback copies, and SQLite work are synchronous. This is suitable for an assessment/demo workload, not a high-volume deployment; bounded retention must preserve sequence high-water marks.
- The adapter assumes one atomic signal command and that a matching ACK confirms it. It does not measure physical lamps. During OFFLINE/timeout, ALL_RED is a desired safety request, **not proof of physical red**; actual retains the last confirmation. Startup assumes the simulator begins all-red. Real equipment needs an independent fail-safe watchdog, ordered/fenced commands, physical-state reconciliation, and commissioning tests.
- The console polls once per second; no MQTT or SSE is required. The junction form creates ID/name; advanced configuration is available through REST.
- Authentication, authorization, TLS, rate limits, and multi-instance ownership are not implemented. The default loopback server and simulator are intended for local evaluation.

## 5. Implementation Status & Next Steps

Implemented: required REST endpoints, domain separation, deterministic scheduling, safe transitions, manual arbitration/expiry, emergency preemption, desired/actual tracking, controller fault simulation and recovery, persistence, immutable/filterable audit, dynamic junction creation, responsive console, and error/loading/disabled states.

Validation: **26 backend tests and 2 Chrome tests pass**, including a fresh-source install/build check. `npm test` includes original invariants/fuzz plus regression and real-HTTP concurrency/restart tests. `npm run build` produces the frontend bundle. Browser tests cover console controls, junction management, history filters, mobile overflow, offline feedback, controller failures and recovery. See [PLAN](docs/PLAN.md) for the final recorded results.

Future work, in order: real PLC reconciliation/watchdog; authentication/authorization; monotonic timing and durable outbox; database-backed sequence/dedupe retention and multi-process ownership; optional MQTT/SSE; configurable scoring controls in the UI. See the plan for submission steps still requiring the candidate.

## 6. AI / Tool Usage

Claude generated the supplied scaffold, initial engine, tests, console, and draft documentation (as reported by the candidate). OpenAI Codex inspected the assignment PDF and scaffold, implemented safety/recovery and validation fixes, added backend/HTTP/browser tests, updated dependencies and console accessibility/error handling, and prepared the plan, API guide, continuation prompt, and ZIP. Local Node tests, SQLite, Vite, npm audit, and Playwright were used for verification.

This disclosure does not claim that the candidate personally wrote or reviewed every line. Before submitting, the candidate should run the project and be able to explain the actor queue, atomic persistence, clearance timing, arbitration policy, and limits of simulated controller acknowledgements.

Console screenshots: [desktop](docs/console-desktop.png) and [mobile](docs/console-mobile.png).
