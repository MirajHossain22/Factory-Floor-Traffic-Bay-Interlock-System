# API guide

Base: `http://127.0.0.1:4000`. JSON bodies only. Errors: `{ "error": { "code", "message", "details" } }`. Validation errors return 400; unknown junctions 404; conflicting commands/duplicate junction IDs 409. Accepted telemetry returns 202; duplicates return 200.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/health | Liveness |
| GET | /api/junctions | All junction states |
| GET | /api/junctions/:id | Signals, phase, queues, mode, pending ACK and scores |
| POST | /api/junctions | Create `{id, name?, config?}` |
| POST | /api/telemetry/events | Ingest vehicle arrival/clearance |
| POST | /api/junctions/:id/commands | Manual intent or return/recovery |
| POST | /api/controller/ack | Simulated controller feedback/behavior |
| GET | /api/junctions/:id/history | Immutable history |

Telemetry example:
```json
{"event_id":"truck-1-arrival","junction_id":"junction-a","vehicle_id":"truck-1","vehicle_type":"TRUCK","direction":"NORTH","event_type":"VEHICLE_ARRIVED","sequence_no":1,"timestamp":"2026-12-07T05:00:00Z"}
```
Clear with a new event ID, `VEHICLE_CLEARED`, and a higher sequence. Arrival requires type and direction; clear can inherit them from the known vehicle. Reuse the exact event ID to demonstrate deduplication.

Manual intent:
```json
{"type":"MANUAL_GREEN_REQUEST","axis":"EW","operator_id":"operator-1","priority":1,"duration_s":30}
```
`direction` can replace `axis`. Return/recovery uses `{"type":"RETURN_TO_AUTOMATIC"}`. Arbitrary raw states are not supported.

Junction configuration:
```json
{"id":"junction-b","name":"Junction B","config":{"minGreenMs":5000,"maxGreenMs":20000,"scoring":{"wQueue":3}}}
```
Invalid timing, scoring, and priority ordering are rejected. Yellow/all-red values are clamped to at least 5000/2000 ms. Duplicate IDs return 409.

Controller simulation:
```json
{"junction_id":"junction-a","result":"ACK","delay_ms":2000}
```
Without `command_id`, applies to the current in-flight command, or the next command if idle. Results: ACK, NACK, OFFLINE, TIMEOUT. `sticky:true` applies to future commands until changed. `AUTO` clears queued/sticky faults for subsequent sends; it does not fabricate an ACK or automatically recover the mode. Delayed feedback replaces the scheduled automatic response for that command. `delay_ms` is 0..60000.

With `command_id`, ACK/NACK/OFFLINE is delivered immediately as explicit feedback. Unknown/stale IDs are ignored and audited; no raw physical state is accepted. Delay simulation should omit `command_id`.

For recovery after a fault: set AUTO, wait for ALL_RED, send RETURN_TO_AUTOMATIC. Recovery before ALL_RED returns `CLEARANCE_IN_PROGRESS`.

History filters: `type`, `direction`, `mode`, `since` (Unix milliseconds), `limit` (positive integer, maximum 1000). Results are newest first. Example: `/api/junctions/junction-a/history?direction=NORTH&type=VEHICLE_ARRIVED&limit=50`. Phase-wide events have no individual direction.
