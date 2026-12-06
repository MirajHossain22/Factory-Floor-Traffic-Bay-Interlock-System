import test from 'node:test';
import assert from 'node:assert/strict';
import { JunctionEngine, ValidationError, CommandRejected } from '../src/domain/engine.js';
import { DIRECTIONS } from '../src/domain/signals.js';

let n = 0;
const ev = (o) => ({ event_id: `e${++n}`, vehicle_id: 'v1', event_type: 'VEHICLE_ARRIVED', vehicle_type: 'TRUCK', direction: 'NORTH', sequence_no: 1, timestamp: new Date().toISOString(), ...o });
const mk = () => new JunctionEngine({ id: 'j', now: 0 });
// Drive the engine like the runtime does: tick, auto-ACK any pending command.
function run(e, from, to, step = 100) {
  for (let t = from; t <= to; t += step) { e.tick(t); if (e.pending) e.handleAck({ command_id: e.pending.command_id, result: 'ACK' }, t); assertSafe(e); }
  return to;
}
function assertSafe(e) {
  for (const s of [e.desired, e.actual]) {
    const ns = ['NORTH', 'SOUTH'].some((d) => s[d] === 'GREEN'), ew = ['EAST', 'WEST'].some((d) => s[d] === 'GREEN');
    assert.ok(!(ns && ew), 'conflicting greens');
  }
}

test('boot sequence: ALL_RED -> GREEN after 2s', () => { const e = mk(); run(e, 0, 2500); assert.equal(e.phase.state, 'GREEN'); });
test('clearance: green -> yellow(5s) -> all_red(2s) -> green, never direct', () => {
  const e = mk(); let t = run(e, 0, 2500);
  e.ingest(ev({ direction: e.phase.axis === 'NS' ? 'EAST' : 'NORTH', vehicle_id: 'x', event_id: 'x1' }), t);
  const seen = []; for (let i = t; i < t + 20000; i += 100) { run(e, i, i); if (seen.at(-1) !== e.phase.state) seen.push(e.phase.state); }
  assert.deepEqual(seen.slice(0, 4), ['GREEN', 'YELLOW', 'ALL_RED', 'GREEN']);
});
test('yellow lasts >= 5s and all-red >= 2s', () => {
  const e = mk(); run(e, 0, 2500); const g = e.phase.axis;
  e.ingest(ev({ direction: g === 'NS' ? 'EAST' : 'NORTH', event_id: 'y1', vehicle_id: 'y' }), 2500);
  let yStart, rStart, gStart;
  for (let t = 2500; t < 30000; t += 50) { const prev = e.phase.state; run(e, t, t, 50); if (prev !== e.phase.state) { if (e.phase.state === 'YELLOW') yStart = t; if (e.phase.state === 'ALL_RED' && prev === 'YELLOW') { rStart = t; assert.ok(t - yStart >= 5000); } if (e.phase.state === 'GREEN' && rStart) { gStart = t; assert.ok(t - rStart >= 2000); break; } } }
  assert.ok(gStart);
});
test('dedupe by event_id', () => { const e = mk(); const a = ev({}); assert.equal(e.ingest(a, 0).status, 'applied'); assert.equal(e.ingest(a, 1).status, 'duplicate'); assert.equal(e.queues(1).NORTH.count, 1); });
test('malformed payloads rejected', () => { const e = mk(); for (const bad of [null, {}, ev({ direction: 'UP' }), ev({ sequence_no: -1 }), ev({ vehicle_type: 'BIKE' }), ev({ timestamp: 'nope' })]) assert.throws(() => e.ingest(bad, 0), ValidationError); });
test('out-of-order: CLEARED(seq2) before ARRIVED(seq1) leaves queue at 0, never negative', () => {
  const e = mk(); e.ingest(ev({ event_type: 'VEHICLE_CLEARED', sequence_no: 2, vehicle_id: 'o' }), 0);
  assert.equal(e.ingest(ev({ sequence_no: 1, vehicle_id: 'o' }), 1).status, 'stale');
  assert.ok(DIRECTIONS.every((d) => e.queues(2)[d].count === 0));
});
test('emergency preempts: yellow immediately, emergency axis gets green', () => {
  const e = mk(); let t = run(e, 0, 2500); const other = e.phase.axis === 'NS' ? 'EAST' : 'NORTH';
  e.ingest(ev({ vehicle_type: 'EMERGENCY', direction: other, vehicle_id: 'amb', event_id: 'amb1' }), t);
  assert.equal(e.mode, 'EMERGENCY'); assert.equal(e.phase.state, 'YELLOW');
  t = run(e, t, t + 9000); assert.equal(e.phase.state, 'GREEN'); assert.ok(e.actual[other] === 'GREEN');
});
test('emergency during MANUAL suspends manual; manual resumes after', () => {
  const e = mk(); let t = run(e, 0, 2500);
  e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'NORTH', operator_id: 'a', duration_s: 120 }, t);
  e.ingest(ev({ vehicle_type: 'EMERGENCY', direction: 'EAST', vehicle_id: 'amb', event_id: 'a1' }), t);
  assert.equal(e.mode, 'EMERGENCY'); assert.throws(() => e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'NORTH', operator_id: 'b' }, t), CommandRejected);
  t = run(e, t, t + 9000);
  e.ingest(ev({ event_type: 'VEHICLE_CLEARED', sequence_no: 2, vehicle_id: 'amb', event_id: 'a2' }), t);
  assert.equal(e.mode, 'MANUAL');
});
test('manual conflict: lower priority from another operator rejected, higher wins', () => {
  const e = mk(); e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'NORTH', operator_id: 'a' }, 0);
  assert.throws(() => e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'EAST', operator_id: 'b' }, 1), /MANUAL|Rejected/);
  assert.equal(e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'EAST', operator_id: 'b', priority: 5 }, 2).axis, 'EW');
});
test('manual expires back to AUTOMATIC', () => { const e = mk(); e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'NORTH', operator_id: 'a', duration_s: 1 }, 0); e.tick(1500); assert.equal(e.mode, 'AUTOMATIC'); });
test('ack timeout -> DEGRADED, drives to ALL_RED, rejects manual', () => {
  const e = mk(); e.tick(2500); assert.ok(e.pending); e.tick(6000);   // never ACKed
  assert.equal(e.mode, 'DEGRADED'); for (let t = 6000; t < 20000; t += 100) e.tick(t);
  assert.equal(e.phase.state, 'ALL_RED'); assert.throws(() => e.command({ type: 'MANUAL_GREEN_REQUEST', direction: 'NORTH' }, 20000), CommandRejected);
});
test('NACK -> DEGRADED; OFFLINE -> FAIL_SAFE; recovery blocked until ALL_RED', () => {
  const a = mk(); a.tick(2500); a.handleAck({ result: 'NACK' }, 2500); assert.equal(a.mode, 'DEGRADED');
  const b = mk(); b.tick(2500); b.handleAck({ result: 'OFFLINE' }, 2500); assert.equal(b.mode, 'FAIL_SAFE');
  assert.throws(() => b.command({ type: 'RETURN_TO_AUTOMATIC' }, 2600), CommandRejected);
});
test('snapshot/restore round-trips and recover() re-issues desired state', () => {
  const e = mk(); const t = run(e, 0, 5000); e.ingest(ev({ vehicle_id: 'q', event_id: 'q1', direction: 'WEST' }), t);
  const r = JunctionEngine.restore(JSON.parse(JSON.stringify(e.snapshot())), ['q1'], t + 9999); r.recover(t + 9999);
  assert.equal(r.queues(t + 9999).WEST.count, 1); assert.ok(r.pending); assert.equal(r.ingest(ev({ event_id: 'q1' }), t + 10000).status, 'duplicate');
});
test('fuzz: random bursts never produce conflicting greens or negative queues', () => {
  const e = mk(); let t = 0, seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 3000; i++) {
    t += Math.floor(rnd() * 400);
    const r = rnd();
    if (r < 0.3) e.ingest(ev({ vehicle_id: `v${i % 15}`, direction: DIRECTIONS[i % 4], vehicle_type: rnd() < 0.1 ? 'EMERGENCY' : 'TRUCK', sequence_no: i, event_id: `f${i}` }), t);
    else if (r < 0.5) e.ingest(ev({ vehicle_id: `v${i % 15}`, event_type: 'VEHICLE_CLEARED', sequence_no: i, event_id: `f${i}` }), t);
    else if (r < 0.55) { try { e.command({ type: 'MANUAL_GREEN_REQUEST', direction: DIRECTIONS[i % 4], operator_id: `o${i % 3}`, duration_s: 5 }, t); } catch {} }
    e.tick(t); if (e.pending && rnd() < 0.97) e.handleAck({ command_id: e.pending.command_id, result: 'ACK' }, t);
    assertSafe(e); assert.ok(DIRECTIONS.every((d) => e.queues(t)[d].count >= 0));
    if (e.mode === 'DEGRADED' || e.mode === 'FAIL_SAFE') { e.controller.status = 'ONLINE'; e.command({ type: 'RETURN_TO_AUTOMATIC' }, t); }
  }
});
