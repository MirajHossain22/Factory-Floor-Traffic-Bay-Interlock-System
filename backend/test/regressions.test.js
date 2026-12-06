import test from 'node:test';
import assert from 'node:assert/strict';
import { JunctionEngine } from '../src/domain/engine.js';
import { JunctionRuntime } from '../src/runtime/junctionRuntime.js';
import { Store } from '../src/persistence/store.js';
import { SimulatedController } from '../src/adapters/controller.js';
const event = (id, seq = 1, extra = {}) => ({ event_id: `${id}-${seq}`, vehicle_id: id, sequence_no: seq, timestamp: '2026-12-07T00:00:00Z', event_type: 'VEHICLE_ARRIVED', direction: 'NORTH', vehicle_type: 'TRUCK', ...extra });
const ack = (e, now) => e.handleAck({ command_id: e.pending.command_id, result: 'ACK' }, now);

test('delayed ACK cannot shorten physical yellow or all-red clearance', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 }); e.tick(2000); ack(e, 2100);
  e.command({ type: 'MANUAL_GREEN_REQUEST', axis: 'NS' }, 2200);
  assert.equal(e.phase.state, 'YELLOW'); ack(e, 4200);
  e.tick(7200); assert.equal(e.phase.state, 'YELLOW');
  e.tick(9200); assert.equal(e.phase.state, 'ALL_RED'); ack(e, 11200);
  e.tick(11201); assert.equal(e.phase.state, 'ALL_RED');
  e.tick(13200); assert.equal(e.phase.state, 'GREEN');
});

test('max green grants the waiting axis even when its score remains lower', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 });
  for (let i = 0; i < 20; i++) e.ingest(event(`east${i}`, 1, { direction: 'EAST' }), 0);
  e.tick(2000); ack(e, 2000); e.ingest(event('north'), 2001);
  e.tick(32000); assert.equal(e.phase.state, 'YELLOW'); ack(e, 32000);
  e.tick(37000); ack(e, 37000); e.tick(39000);
  assert.equal(e.phase.axis, 'NS'); assert.equal(e.phase.state, 'GREEN');
});

test('offline recovery requires all-red resync and confirmed clearance', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 }); e.tick(2000);
  e.handleAck({ command_id: e.pending.command_id, result: 'OFFLINE' }, 2100);
  assert.equal(e.mode, 'FAIL_SAFE'); ack(e, 2200); e.tick(7200); ack(e, 7300);
  assert.equal(e.phase.state, 'ALL_RED');
  e.command({ type: 'RETURN_TO_AUTOMATIC' }, 7400);
  assert.ok(e.pending); e.tick(8000); assert.equal(e.phase.state, 'ALL_RED');
  ack(e, 8500); e.tick(10499); assert.equal(e.phase.state, 'ALL_RED');
  e.tick(10500); assert.equal(e.phase.state, 'GREEN');
});

test('old sequence tombstones survive more than 2000 vehicles', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 });
  for (let i = 0; i < 2100; i++) e.ingest(event(`v${i}`, 2, { event_type: 'VEHICLE_CLEARED' }), 0);
  assert.equal(e.ingest(event('v0'), 1).status, 'stale');
  assert.equal(e.queues(1).NORTH.count, 0);
});

test('failed transaction rolls memory back and permits a genuine retry', async () => {
  const store = new Store(':memory:'); const engine = new JunctionEngine({ id: 'j', now: Date.now() });
  const rt = new JunctionRuntime(engine, store, { send() { assert.fail('No dispatch before commit'); } });
  await rt.run(() => {});
  const persist = store.persist.bind(store); store.persist = () => { throw new Error('disk full'); };
  await assert.rejects(rt.ingest(event('v')), /disk full/);
  assert.equal(rt.engine.queues(Date.now()).NORTH.count, 0);
  store.persist = persist;
  assert.equal((await rt.ingest(event('v'))).status, 'applied');
  assert.equal(store.history('j').length, 1); store.db.close();
});

test('audit database rejects updates and deletes', () => {
  const store = new Store(':memory:'); const e = new JunctionEngine({ id: 'j', now: 0 });
  e.ingest(event('v'), 0); store.persist(e, e.drain(), 0);
  assert.throws(() => store.db.exec("UPDATE audit SET type='changed'"), /immutable/);
  assert.throws(() => store.db.exec('DELETE FROM audit'), /immutable/); store.db.close();
});

test('invalid configuration and manual payloads are rejected', () => {
  for (const config of [null, [], { ackTimeoutMs: -1 }, { minGreenMs: 40000 }, { scoring: { priority: { TRUCK: 0 } } }])
    assert.throws(() => new JunctionEngine({ id: 'j', now: 0, config }), { code: 'VALIDATION_FAILED' });
  const e = new JunctionEngine({ id: 'j', now: 0 });
  for (const extra of [{ axis: 'constructor' }, { duration_s: '10' }, { priority: -1 }])
    assert.throws(() => e.command({ type: 'MANUAL_GREEN_REQUEST', axis: 'NS', ...extra }, 0), { code: 'VALIDATION_FAILED' });
});

test('simulated TIMEOUT cancels an already scheduled automatic ACK', async () => {
  const c = new SimulatedController({ defaultDelayMs: 10 }); let calls = 0;
  const rt = { ack: async () => { calls++; } };
  c.send({ junction_id: 'j', command_id: 'j-1' }, rt);
  c.respond('j', 'j-1', { result: 'TIMEOUT' }, rt);
  await new Promise((resolve) => setTimeout(resolve, 30)); assert.equal(calls, 0);
});


test('late and stale feedback cannot replace newer confirmed signals', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 }); e.tick(2000);
  const old = e.pending.command_id;
  e.tick(5100); assert.equal(e.mode, 'DEGRADED');
  ack(e, 5200); const confirmed = { ...e.actual };
  e.handleAck({ command_id: old, result: 'ACK' }, 5300);
  assert.deepEqual(e.actual, confirmed); assert.equal(e.mode, 'DEGRADED');
  e.handleAck({ command_id: 'unknown', result: 'OFFLINE' }, 5400);
  assert.equal(e.mode, 'DEGRADED');
});

test('recovering mid-yellow restarts the full clearance interval', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 }); e.tick(2000); ack(e, 2000);
  e.command({ type: 'MANUAL_GREEN_REQUEST', axis: 'NS' }, 2100); ack(e, 2200);
  const restored = JunctionEngine.restore(structuredClone(e.snapshot()), [], 6000);
  restored.recover(6000); ack(restored, 7000);
  restored.tick(11999); assert.equal(restored.phase.state, 'YELLOW');
  restored.tick(12000); assert.equal(restored.phase.state, 'ALL_RED');
});

test('telemetry rejects non-ISO dates and unsafe sequence numbers', () => {
  const e = new JunctionEngine({ id: 'j', now: 0 });
  for (const extra of [{ timestamp: '1' }, { timestamp: '2026-12-07' }, { sequence_no: 9007199254740992 }])
    assert.throws(() => e.ingest(event('v', 1, extra), 0), { code: 'VALIDATION_FAILED' });
});
