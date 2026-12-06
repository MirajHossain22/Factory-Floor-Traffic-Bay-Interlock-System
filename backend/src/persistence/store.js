import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  constructor(path = process.env.DB_PATH || './data/interlock.db') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS junctions (id TEXT PRIMARY KEY, name TEXT NOT NULL, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (junction_id TEXT NOT NULL, event_id TEXT NOT NULL, PRIMARY KEY (junction_id, event_id));
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, junction_id TEXT NOT NULL, ts INTEGER NOT NULL,
        type TEXT NOT NULL, direction TEXT, mode TEXT, details_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS audit_j ON audit (junction_id, id);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;
    `);
  }
  loadAll() {
    return this.db.prepare('SELECT id, state_json FROM junctions').all().map((r) => ({
      snapshot: JSON.parse(r.state_json),
      eventIds: this.db.prepare('SELECT event_id FROM events WHERE junction_id = ?').all(r.id).map((x) => x.event_id),
    }));
  }
  // One transaction: snapshot + audit + dedupe ids commit together or not at all (crash-safe).
  persist(engine, { audit, eventIds }, now) {
    const db = this.db; db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO junctions (id,name,state_json,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, state_json=excluded.state_json, updated_at=excluded.updated_at')
        .run(engine.id, engine.name, JSON.stringify(engine.snapshot()), now);
      const a = db.prepare('INSERT INTO audit (junction_id,ts,type,direction,mode,details_json) VALUES (?,?,?,?,?,?)');
      for (const r of audit) a.run(engine.id, r.ts, r.type, r.direction, r.mode, JSON.stringify(r.details));
      const e = db.prepare('INSERT OR IGNORE INTO events (junction_id,event_id) VALUES (?,?)');
      for (const id of eventIds) e.run(engine.id, id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  history(junctionId, { type, direction, mode, since, limit = 200 } = {}) {
    const w = ['junction_id = ?'], p = [junctionId];
    if (type) { w.push('type = ?'); p.push(type); }
    if (direction) { w.push('direction = ?'); p.push(direction); }
    if (mode) { w.push('mode = ?'); p.push(mode); }
    if (since) { w.push('ts >= ?'); p.push(Number(since)); }
    if ((since !== undefined && !Number.isFinite(Number(since))) || !Number.isInteger(Number(limit)) || Number(limit) < 1) { const e = new Error('since must be a numeric timestamp; limit must be a positive integer'); e.code = 'VALIDATION_FAILED'; throw e; }
    const lim = Math.min(1000, Number(limit));
    return this.db.prepare(`SELECT id, ts, type, direction, mode, details_json FROM audit WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ${lim}`)
      .all(...p).map((r) => ({ id: r.id, ts: r.ts, type: r.type, direction: r.direction, mode: r.mode, details: JSON.parse(r.details_json) }));
  }
}
