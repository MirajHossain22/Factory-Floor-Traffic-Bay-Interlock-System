import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function start(db) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/server.js', import.meta.url))], { env: { ...process.env, PORT: '0', DB_PATH: db }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stderr.on('data', (b) => { output += b; });
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error(output || 'Server startup timed out')); }, 10000);
    child.on('error', (e) => { clearTimeout(timeout); reject(e); });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(output)); });
    child.stdout.on('data', (b) => { const m = String(b).match(/API on :(\d+)/); if (m) { clearTimeout(timeout); resolve(`http://127.0.0.1:${m[1]}`); } });
  });
  const request = async (path, body) => {
    const r = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { request, stop: () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); child.kill(); }) };
}
const event = (i, extra = {}) => ({ event_id: `e${i}`, vehicle_id: `v${i}`, event_type: 'VEHICLE_ARRIVED', vehicle_type: 'TRUCK', direction: 'NORTH', sequence_no: 1, timestamp: '2026-12-07T00:00:00Z', ...extra });

test('real HTTP: 50 concurrent posts, duplicate suppression, history, isolation and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-http-')); const db = join(dir, 'test.db'); let server;
  try {
    server = await start(db); let request = server.request;
    const responses = await Promise.all(Array.from({ length: 50 }, (_, i) => request('/api/telemetry/events', event(i % 25))));
    assert.equal(responses.filter((r) => r.data.status === 'applied').length, 25);
    assert.equal(responses.filter((r) => r.data.status === 'duplicate').length, 25);
    const history = (await request('/api/junctions/junction-a/history?type=VEHICLE_ARRIVED&direction=NORTH')).data.events;
    assert.equal(history.length, 25); assert.equal(new Set(history.map((r) => r.details.event_id)).size, 25);
    assert.ok(history.every((r, i) => i === 0 || r.id < history[i - 1].id));
    assert.equal((await request('/api/junctions/junction-a')).data.queues.NORTH.count, 25);
    await request('/api/telemetry/events', event('late', { event_id: 'clear-first', event_type: 'VEHICLE_CLEARED', sequence_no: 2 }));
    assert.equal((await request('/api/telemetry/events', event('late'))).data.status, 'stale');
    assert.equal((await request('/api/junctions', { id: 'junction-b', config: { minGreenMs: 1000 } })).status, 201);
    assert.equal((await request('/api/junctions/junction-b')).data.queues.NORTH.count, 0);
    for (const body of [null, [], { id: 'invalid', config: null }]) assert.equal((await request('/api/junctions', body)).status, 400);
    assert.equal((await request('/api/junctions/junction-a/history?limit=1.5')).status, 400);
    assert.equal((await request('/api/junctions/junction-a/commands', { type: 'SET_STATE', NORTH: 'GREEN' })).status, 400);
    assert.equal((await request('/api/junctions/junction-a/commands', { type: 'MANUAL_GREEN_REQUEST', axis: 'NS', duration_s: 120 })).status, 200);
    await server.stop(); server = await start(db); request = server.request;
    const state = (await request('/api/junctions/junction-a')).data;
    assert.equal(state.mode, 'MANUAL'); assert.equal(state.queues.NORTH.count, 25);
    assert.equal((await request('/api/telemetry/events', event(0))).data.status, 'duplicate');
    assert.equal((await request('/api/telemetry/events', event('late', { event_id: 'late-after-restart' }))).data.status, 'stale');
    assert.equal((await request('/api/junctions/junction-a/history?type=VEHICLE_ARRIVED')).data.events.length, 25);
    assert.equal((await request('/api/junctions')).data.junctions.length, 2);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});
