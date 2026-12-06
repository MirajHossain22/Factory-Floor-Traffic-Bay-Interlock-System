import { JunctionEngine } from '../domain/engine.js';

// CONCURRENCY STRATEGY: per-junction actor. Every operation on a junction is a closure appended to
// a promise chain, so they run strictly one-at-a-time in arrival order, even if HTTP requests,
// timer ticks and controller ACKs land in the same millisecond. Engine methods are synchronous,
// so nothing can interleave inside one. Different junctions run independently.
export class JunctionRuntime {
  constructor(engine, store, controller) { this.engine = engine; this.store = store; this.controller = controller; this.chain = Promise.resolve(); }
  run(fn) {
    const job = this.chain.then(() => {
      const now = Date.now();
      const before = structuredClone(this.engine.snapshot());
      try { return fn(this.engine, now); }
      finally { this._flush(now, before); }                 // persist even if fn threw after partially auditing
    });
    this.chain = job.catch(() => {});
    return job;
  }
  _flush(now, before) {
    const out = this.engine.drain();
    try {
      if (out.dirty || out.audit.length) this.store.persist(this.engine, out, now);
    } catch (error) {
      // A failed commit must not leave an accepted event only in memory.
      for (const id of out.eventIds) this.engine.seen.delete(id);
      this.engine = JunctionEngine.restore(before, this.engine.seen, now);
      throw error;
    }
    for (const c of out.commands) this.controller.send(c, this);   // send only AFTER the state is durable
  }
  ingest(ev) { return this.run((e, now) => e.ingest(ev, now)); }
  command(cmd) { return this.run((e, now) => {
    try { return e.command(cmd, now); }
    catch (error) { if (error.code !== 'VALIDATION_FAILED') e._audit(now, 'COMMAND_REJECTED', { details: { code: error.code, operator: cmd.operator_id ?? 'operator' } }); throw error; }
  }); }
  ack(a) { return this.run((e, now) => e.handleAck(a, now)); }
  tick() { return this.run((e, now) => e.tick(now)); }
  state() { return this.run((e, now) => e.publicState(now)); }
  start(intervalMs = 250) { this.timer = setInterval(() => this.tick().catch((e) => console.error('tick', e)), intervalMs); this.timer.unref?.(); }
}

export class Registry {
  constructor(store, controller) { this.store = store; this.controller = controller; this.map = new Map(); }
  async boot() {
    for (const { snapshot, eventIds } of this.store.loadAll()) {
      const rt = this._add(JunctionEngine.restore(snapshot, eventIds, Date.now()));
      await rt.run((e, now) => e.recover(now));
    }
  }
  _add(engine) { const rt = new JunctionRuntime(engine, this.store, this.controller); this.map.set(engine.id, rt); rt.start(); return rt; }
  create({ id, name, config }) {
    const rt = this._add(new JunctionEngine({ id, name, config, now: Date.now() }));
    return rt.run(() => {}).then(() => rt).catch((error) => { clearInterval(rt.timer); this.map.delete(id); throw error; });
  }
  get(id) { return this.map.get(id); }
  list() { return [...this.map.values()]; }
}
