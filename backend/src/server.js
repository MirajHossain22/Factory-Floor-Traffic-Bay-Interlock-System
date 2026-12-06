// Transport layer only: parses HTTP, calls the runtime, maps errors. No business rules here.
import http from 'node:http';
import { Store } from './persistence/store.js';
import { SimulatedController } from './adapters/controller.js';
import { Registry } from './runtime/junctionRuntime.js';
import { CommandRejected } from './domain/engine.js';

const store = new Store();
const controller = new SimulatedController();
const registry = new Registry(store, controller);
await registry.boot();
if (!registry.list().length) await registry.create({ id: 'junction-a', name: 'Junction A' });

class HttpError extends Error { constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; } }
const STATUS = { VALIDATION_FAILED: 400, NOT_FOUND: 404, SAFETY_VIOLATION: 500 };

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('error', reject);
    req.on('aborted', () => reject(new HttpError(400, 'ABORTED', 'Request aborted')));
    req.on('data', (c) => { size += c.length; if (size > 100_000) { reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(new HttpError(400, 'INVALID_JSON', 'Body is not valid JSON')); } });
  });
}
const rt = (id) => registry.get(id) ?? (() => { throw new HttpError(404, 'NOT_FOUND', `Unknown junction ${id}`); })();

const routes = [
  ['GET', /^\/api\/health$/, async () => ({ ok: true, junctions: registry.list().length, time: Date.now() })],
  ['GET', /^\/api\/junctions$/, async () => ({ junctions: await Promise.all(registry.list().map((r) => r.state())) })],
  ['POST', /^\/api\/junctions$/, async (_, body) => {
    const errs = [];
    if (typeof body.id !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(body.id)) errs.push('id must match [a-zA-Z0-9_-]{1,32}');
    if (body.name !== undefined && typeof body.name !== 'string') errs.push('name must be a string');
    if (errs.length) throw new HttpError(400, 'VALIDATION_FAILED', 'Invalid payload', errs);
    if (registry.get(body.id)) throw new HttpError(409, 'ALREADY_EXISTS', `Junction ${body.id} exists`);
    return { status: 201, body: await (await registry.create(body)).state() };
  }],
  ['GET', /^\/api\/junctions\/([^/]+)$/, async ([id]) => rt(id).state()],
  ['POST', /^\/api\/junctions\/([^/]+)\/commands$/, async ([id], body) => rt(id).command(body)],
  ['GET', /^\/api\/junctions\/([^/]+)\/history$/, async ([id], _b, q) => { rt(id); return { events: store.history(id, Object.fromEntries(q)) }; }],
  ['POST', /^\/api\/telemetry\/events$/, async (_, body) => {
    const r = rt(body?.junction_id ?? 'junction-a');
    const res = await r.ingest(body);
    return { status: res.status === 'duplicate' ? 200 : 202, body: res };
  }],
  // Simulate controller feedback. If a command is in flight it is answered now; otherwise the result applies to the next command (or all, if sticky).
  ['POST', /^\/api\/controller\/ack$/, async (_, b) => {
    const result = String(b?.result ?? '').toUpperCase();
    if (!['ACK', 'NACK', 'OFFLINE', 'TIMEOUT', 'AUTO'].includes(result)) throw new HttpError(400, 'VALIDATION_FAILED', 'result must be ACK|NACK|OFFLINE|TIMEOUT|AUTO');
    const r = rt(b.junction_id ?? 'junction-a'); const delayMs = Math.max(0, Number(b.delay_ms) || 0);
    if (b.delay_ms !== undefined && (typeof b.delay_ms !== 'number' || !Number.isFinite(b.delay_ms) || b.delay_ms < 0 || b.delay_ms > 60000)) throw new HttpError(400, 'VALIDATION_FAILED', 'delay_ms must be between 0 and 60000');
    if (b.sticky !== undefined && typeof b.sticky !== 'boolean') throw new HttpError(400, 'VALIDATION_FAILED', 'sticky must be boolean');
    if (b.command_id !== undefined && (typeof b.command_id !== 'string' || !b.command_id.trim() || b.command_id.length > 128)) throw new HttpError(400, 'VALIDATION_FAILED', 'command_id must be a nonempty string');
    if (b.command_id !== undefined) return r.ack({ command_id: b.command_id, result });
    const st = await r.state();
    if (result === 'AUTO') { controller.setBehaviour(r.engine.id, { result }); return { applied_to: 'controller_behaviour', behaviour: 'AUTO' }; }
    if (st.pending_command && !b.sticky) {
      controller.respond(r.engine.id, b.command_id ?? st.pending_command.command_id, { result, delayMs }, r);
      return { applied_to: 'pending_command', command_id: st.pending_command.command_id, delay_ms: delayMs };
    }
    controller.setBehaviour(r.engine.id, { result, delayMs, sticky: !!b.sticky });
    return { applied_to: b.sticky ? 'all_future_commands' : 'next_command', result, delay_ms: delayMs };
  }],
];

http.createServer(async (req, res) => {
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') return send(204, {});
  const url = new URL(req.url, 'http://x');
  try {
    for (const [method, re, fn] of routes) {
      const m = url.pathname.match(re);
      if (method !== req.method || !m) continue;
      const body = method === 'POST' ? await readJson(req) : undefined;
      if (method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body))) throw new HttpError(400, 'VALIDATION_FAILED', 'body must be a JSON object');
      const out = await fn(m.slice(1).map(decodeURIComponent), body, url.searchParams);
      return out?.status && out?.body ? send(out.status, out.body) : send(200, out);
    }
    throw new HttpError(404, 'NOT_FOUND', `${req.method} ${url.pathname}`);
  } catch (e) {
    const status = e.status ?? STATUS[e.code] ?? (e instanceof CommandRejected ? 409 : 500);
    if (status === 500) console.error(e);
    send(status, { error: { code: e.code ?? 'INTERNAL', message: e.message, details: e.details } });
  }
}).listen(process.env.PORT || 4000, process.env.HOST || '127.0.0.1', function () { console.log(`Bay Interlock API on :${this.address().port}`); });
