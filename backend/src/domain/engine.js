// Framework-agnostic junction state machine. No HTTP, no DB, no timers, no Date.now():
// callers inject `now` (ms). Every mutating method is synchronous, so one engine
// instance is race-free as long as callers serialise access (see runtime/junctionRuntime.js).
import { DIRECTIONS, AXIS_DIRS, axisOf, otherAxis, signalsFor, sameSignals, assertNoConflict, assertTransition } from './signals.js';
import { scoreAxis } from './scoring.js';
import { mergeConfig } from './config.js';

export class ValidationError extends Error {
  constructor(details) { super('Invalid payload'); this.code = 'VALIDATION_FAILED'; this.details = details; }
}
export class CommandRejected extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const VEHICLE_TYPES = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'];
const EVENT_TYPES = ['VEHICLE_ARRIVED', 'VEHICLE_CLEARED'];
const UNHEALTHY = ['DEGRADED', 'FAIL_SAFE'];

export function validateEvent(e) {
  const errs = [];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['body must be a JSON object'];
  const str = (k) => typeof e[k] === 'string' && e[k].trim() && e[k].length <= 128;
  if (!str('event_id')) errs.push('event_id must be a non-empty string');
  if (!str('vehicle_id')) errs.push('vehicle_id must be a non-empty string');
  if (!EVENT_TYPES.includes(e.event_type)) errs.push(`event_type must be one of ${EVENT_TYPES}`);
  if (!Number.isSafeInteger(e.sequence_no) || e.sequence_no < 0) errs.push('sequence_no must be an integer >= 0');
  if (typeof e.timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(e.timestamp) || Number.isNaN(Date.parse(e.timestamp))) errs.push('timestamp must be an ISO-8601 string');
  const arrived = e.event_type === 'VEHICLE_ARRIVED';
  if (e.vehicle_type !== undefined || arrived) if (!VEHICLE_TYPES.includes(e.vehicle_type)) errs.push(`vehicle_type must be one of ${VEHICLE_TYPES}`);
  if (e.direction !== undefined || arrived) if (!DIRECTIONS.includes(e.direction)) errs.push(`direction must be one of ${DIRECTIONS}`);
  return errs;
}

export class JunctionEngine {
  constructor({ id, name, config, now }) {
    this.id = id; this.name = name || id; this.config = mergeConfig(config);
    this.mode = 'AUTOMATIC';
    this.phase = { state: 'ALL_RED', axis: 'EW', since: now };  // axis = last green axis (the one just cleared)
    this.desired = signalsFor('ALL_RED'); this.actual = signalsFor('ALL_RED');
    this.pending = null; this.lastTimedOut = null; this.hold = false;
    this.controller = { status: 'ONLINE', lastAckAt: null, lastResult: null };
    this.manual = null; this.emergencyAxis = null; this.nextAxis = null;
    this.vehicles = new Map(); this.seen = new Set(); this.cmdSeq = 0;
    this.out = { audit: [], commands: [], eventIds: [] }; this.dirty = true;
  }

  // ---------- persistence helpers ----------
  snapshot() {
    const { id, name, config, mode, phase, desired, actual, pending, lastTimedOut, hold, controller, manual, emergencyAxis, nextAxis, cmdSeq } = this;
    return { id, name, config, mode, phase, desired, actual, pending, lastTimedOut, hold, controller, manual, emergencyAxis, nextAxis, cmdSeq,
      vehicles: [...this.vehicles].map(([vehicle_id, v]) => ({ vehicle_id, ...v })) };
  }
  static restore(snap, eventIds = [], now) {
    const e = new JunctionEngine({ id: snap.id, name: snap.name, config: snap.config, now });
    Object.assign(e, { mode: snap.mode, phase: snap.phase, desired: snap.desired, actual: snap.actual, pending: snap.pending,
      lastTimedOut: snap.lastTimedOut, hold: snap.hold, controller: snap.controller, manual: snap.manual,
      emergencyAxis: snap.emergencyAxis, nextAxis: snap.nextAxis ?? null, cmdSeq: snap.cmdSeq });
    for (const { vehicle_id, ...v } of snap.vehicles) e.vehicles.set(vehicle_id, v);
    e.seen = new Set(eventIds);
    return e;
  }
  // Crash recovery: restart the *current* phase timer and re-send desired state to the controller.
  // Phase order is preserved (GREEN still goes YELLOW -> ALL_RED); actual is treated as unconfirmed until ACK.
  recover(now) {
    this.phase = { ...this.phase, since: now };
    this.pending = null;
    this._audit(now, 'RECOVERED_FROM_SNAPSHOT', { details: { phase: this.phase.state, axis: this.phase.axis, mode: this.mode } });
    this._issue(now);
  }
  drain() { const o = this.out; this.out = { audit: [], commands: [], eventIds: [] }; const d = this.dirty; this.dirty = false; return { ...o, dirty: d }; }

  _audit(now, type, { direction = null, details = {} } = {}) {
    this.out.audit.push({ ts: now, type, direction, mode: this.mode, details });
    this.dirty = true;
  }

  // ---------- telemetry ----------
  ingest(ev, now) {
    const errs = validateEvent(ev);
    if (errs.length) throw new ValidationError(errs);
    if (this.seen.has(ev.event_id)) return { status: 'duplicate' };      // idempotent
    this.seen.add(ev.event_id); this.out.eventIds.push(ev.event_id); this.dirty = true;
    const v = this.vehicles.get(ev.vehicle_id);
    if (v && ev.sequence_no <= v.lastSeq) {                              // out-of-order / replayed older state
      this._audit(now, 'EVENT_STALE', { direction: ev.direction ?? v.direction, details: { event_id: ev.event_id, sequence_no: ev.sequence_no, last_seq: v.lastSeq } });
      return { status: 'stale' };
    }
    let status = 'applied';
    if (ev.event_type === 'VEHICLE_ARRIVED') {
      this.vehicles.set(ev.vehicle_id, { direction: ev.direction, type: ev.vehicle_type, arrivedAt: v?.present ? v.arrivedAt : now, present: true, lastSeq: ev.sequence_no });
      this._audit(now, 'VEHICLE_ARRIVED', { direction: ev.direction, details: { event_id: ev.event_id, vehicle_id: ev.vehicle_id, vehicle_type: ev.vehicle_type, sequence_no: ev.sequence_no, event_ts: ev.timestamp } });
    } else if (v?.present) {
      v.present = false; v.lastSeq = ev.sequence_no;
      this._audit(now, 'VEHICLE_CLEARED', { direction: v.direction, details: { event_id: ev.event_id, vehicle_id: ev.vehicle_id, sequence_no: ev.sequence_no, event_ts: ev.timestamp } });
    } else {                                                             // cleared before arrived (or unknown): tombstone so a late ARRIVED is stale; queue never < 0
      this.vehicles.set(ev.vehicle_id, { direction: ev.direction ?? v?.direction ?? 'NORTH', type: ev.vehicle_type ?? v?.type ?? 'EMPLOYEE_VEHICLE', arrivedAt: now, present: false, lastSeq: ev.sequence_no });
      this._audit(now, 'VEHICLE_CLEARED_NO_ARRIVAL', { direction: ev.direction ?? null, details: { event_id: ev.event_id, vehicle_id: ev.vehicle_id, sequence_no: ev.sequence_no } });
      status = 'ignored_no_arrival';
    }
    this.tick(now);                                                      // react immediately (emergency preemption)
    return { status };
  }
  // ---------- operator commands ----------
  command(cmd, now) {
    if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) throw new ValidationError(['body must be a JSON object']);
    if (cmd.duration_s !== undefined && (typeof cmd.duration_s !== 'number' || !Number.isFinite(cmd.duration_s) || cmd.duration_s <= 0)) throw new ValidationError(['duration_s must be a positive finite number']);
    if (cmd.priority !== undefined && (!Number.isSafeInteger(cmd.priority) || cmd.priority < 0)) throw new ValidationError(['priority must be a nonnegative safe integer']);
    if (cmd.operator_id !== undefined && (typeof cmd.operator_id !== 'string' || !cmd.operator_id.trim() || cmd.operator_id.length > 128)) throw new ValidationError(['operator_id must be a nonempty string up to 128 characters']);
    const op = typeof cmd.operator_id === 'string' && cmd.operator_id ? cmd.operator_id : 'operator';
    if (cmd.type === 'MANUAL_GREEN_REQUEST') {
      const axis = cmd.axis ?? (DIRECTIONS.includes(cmd.direction) ? axisOf(cmd.direction) : null);
      if (!['NS', 'EW'].includes(axis)) throw new ValidationError(['direction (NORTH|SOUTH|EAST|WEST) or axis (NS|EW) required']);
      const prio = Number.isInteger(cmd.priority) ? cmd.priority : 1;
      const ttl = Math.min(this.config.manualMaxTtlMs, cmd.duration_s > 0 ? cmd.duration_s * 1000 : this.config.manualDefaultTtlMs);
      if (UNHEALTHY.includes(this.mode)) throw new CommandRejected('CONTROLLER_UNHEALTHY', `Rejected: junction is ${this.mode}; fix controller then RETURN_TO_AUTOMATIC`);
      if (this.mode === 'EMERGENCY') throw new CommandRejected('EMERGENCY_ACTIVE', 'Rejected: emergency vehicle has priority; retry after it clears');
      const m = this.manual;
      if (m && m.operator !== op && m.axis !== axis && prio <= m.priority)
        throw new CommandRejected('MANUAL_CONFLICT', `Rejected: ${m.operator} holds manual ${m.axis} (priority ${m.priority}); send higher priority to override`);
      if (m && m.operator !== op) this._audit(now, 'MANUAL_OVERRIDDEN', { details: { by: op, previous: m } });
      this.manual = { axis, operator: op, priority: prio, expiresAt: now + ttl };
      this.mode = 'MANUAL';
      this._audit(now, 'MANUAL_GREEN_REQUEST', { direction: cmd.direction ?? null, details: { axis, operator: op, priority: prio, expires_in_ms: ttl } });
      this.tick(now);
      return { accepted: true, axis, expires_at: this.manual.expiresAt };
    }
    if (cmd.type === 'RETURN_TO_AUTOMATIC') {
      if (UNHEALTHY.includes(this.mode)) {
        if (this.phase.state !== 'ALL_RED') throw new CommandRejected('CLEARANCE_IN_PROGRESS', 'Wait for ALL_RED before requesting recovery');
        this.hold = false; this.manual = null; this.mode = 'AUTOMATIC';
        this._audit(now, 'RECOVERY_REQUESTED', { details: { operator: op } });
        this._issue(now);                                                // resync controller with desired
      } else {
        this.manual = null;
        if (this.mode === 'MANUAL') this.mode = 'AUTOMATIC';
        this._audit(now, 'RETURN_TO_AUTOMATIC', { details: { operator: op } });
      }
      this.tick(now);
      return { accepted: true, mode: this.mode };
    }
    throw new ValidationError(['type must be MANUAL_GREEN_REQUEST or RETURN_TO_AUTOMATIC']);
  }

  // ---------- controller feedback ----------
  handleAck({ command_id = null, result }, now) {
    if (!['ACK', 'NACK', 'OFFLINE'].includes(result)) throw new ValidationError(['result must be ACK | NACK | OFFLINE']);
    const p = this.pending;
    if (command_id && command_id !== p?.command_id && command_id !== this.lastTimedOut?.command_id) {
      this._audit(now, 'ACK_IGNORED', { details: { command_id, result } }); return { applied: false };
    }
    if (result === 'OFFLINE') {
      this.controller = { ...this.controller, status: 'OFFLINE', lastResult: result }; this.pending = null;
      this._audit(now, 'CONTROLLER_OFFLINE'); this._degrade(now, 'CONTROLLER_OFFLINE', true); this.tick(now);
      return { applied: true };
    }
    if (!p || (command_id && command_id !== p.command_id)) {
      const lt = this.lastTimedOut;
      if (result === 'ACK' && lt && command_id === lt.command_id) {   // delayed ACK for an already-timed-out command
        this.lastTimedOut = null; this._degrade(now, 'LATE_ACK_UNCONFIRMED');
        this._audit(now, 'LATE_ACK', { details: { command_id: lt.command_id, note: 'still DEGRADED until operator RETURN_TO_AUTOMATIC' } });
        return { applied: true, late: true };
      }
      this._audit(now, 'ACK_IGNORED', { details: { command_id, result } });
      return { applied: false };
    }
    this.pending = null;
    if (result === 'ACK') {
      // Clearance time starts when the controller confirms execution, never at send time.
      this.phase = { ...this.phase, since: now };
      this.actual = { ...p.desired_signals }; this.controller = { status: 'ONLINE', lastAckAt: now, lastResult: 'ACK' };
      this._audit(now, 'CONTROLLER_ACK', { details: { command_id: p.command_id } });
    } else {
      this.controller = { ...this.controller, status: 'REJECTING', lastResult: 'NACK' };
      this._audit(now, 'CONTROLLER_NACK', { details: { command_id: p.command_id } }); this._degrade(now, 'CONTROLLER_NACK');
    }
    this.tick(now);
    return { applied: true };
  }

  // ---------- the clock ----------
  tick(now) {
    if (this.manual && now >= this.manual.expiresAt) {
      this._audit(now, 'MANUAL_EXPIRED', { details: { operator: this.manual.operator } });
      this.manual = null; if (this.mode === 'MANUAL') this.mode = 'AUTOMATIC';
    }
    if (this.pending && now - this.pending.sentAt >= this.config.ackTimeoutMs) {   // Invariant 4: timeout => DEGRADED
      this.lastTimedOut = this.pending; this.pending = null;
      this.controller = { ...this.controller, status: 'UNRESPONSIVE', lastResult: 'TIMEOUT' };
      this._audit(now, 'COMMAND_TIMEOUT', { details: { command_id: this.lastTimedOut.command_id } }); this._degrade(now, 'COMMAND_TIMEOUT');
    }
    if (!this.pending && !UNHEALTHY.includes(this.mode) && !sameSignals(this.actual, this.desired)) this._degrade(now, 'STATE_DIVERGED');
    this._updateMode(now);
    this._step(now);
  }

  _degrade(now, reason, failSafe = false) {
    const from = this.mode;
    this.mode = failSafe || this.mode === 'FAIL_SAFE' ? 'FAIL_SAFE' : 'DEGRADED';
    this.hold = true; this.manual = null;
    this._audit(now, 'MODE_CHANGE', { details: { from, to: this.mode, reason } });
  }
  _emergencyAxis() {
    let best = null;
    for (const v of this.vehicles.values()) {
      if (!v.present || v.type !== 'EMERGENCY') continue;
      if (this.emergencyAxis && axisOf(v.direction) === this.emergencyAxis) return this.emergencyAxis;   // sticky: finish current axis first
      if (!best || v.arrivedAt < best.arrivedAt) best = v;                                               // else FIFO
    }
    return best ? axisOf(best.direction) : null;
  }
  _updateMode(now) {
    if (UNHEALTHY.includes(this.mode)) return;
    const ax = this._emergencyAxis();
    if (ax) {
      if (this.mode !== 'EMERGENCY') { this.mode = 'EMERGENCY'; this._audit(now, 'EMERGENCY_PREEMPT', { details: { axis: ax, suspended_manual: this.manual } }); }
      this.emergencyAxis = ax;
    } else if (this.mode === 'EMERGENCY') {
      this.emergencyAxis = null; this.mode = this.manual ? 'MANUAL' : 'AUTOMATIC';
      this._audit(now, 'EMERGENCY_CLEARED', { details: { resumed: this.mode } });
    }
  }
  scores(now) { return { NS: scoreAxis('NS', this.vehicles, now, this.config), EW: scoreAxis('EW', this.vehicles, now, this.config) }; }
  _desiredAxis(now) {
    if (this.hold || UNHEALTHY.includes(this.mode)) return null;
    if (this.mode === 'EMERGENCY') return this.emergencyAxis;
    if (this.mode === 'MANUAL') return this.manual.axis;
    const cur = this.phase.axis, s = this.scores(now);
    return s[otherAxis(cur)].score > s[cur].score ? otherAxis(cur) : cur;
  }
  _step(now) {
    if (this.pending) return;                                  // wait for ACK before the next physical step
    const p = this.phase, elapsed = now - p.since, c = this.config;
    if (p.state === 'GREEN') {
      const want = this._desiredAxis(now);
      if (want !== p.axis) {
        const forced = this.mode !== 'AUTOMATIC';              // emergency / manual / degraded bypass min-green
        if (forced || elapsed >= c.minGreenMs) this._setPhase(now, 'YELLOW', p.axis, `switch_to_${want ?? 'ALL_RED'}`);
      } else if (this.mode === 'AUTOMATIC' && elapsed >= c.maxGreenMs && this.scores(now)[otherAxis(p.axis)].queue > 0) {
        this.nextAxis = otherAxis(p.axis);
        this._setPhase(now, 'YELLOW', p.axis, 'max_green_starvation_guard');
      }
    } else if (p.state === 'YELLOW') {
      if (elapsed >= c.yellowMs) this._setPhase(now, 'ALL_RED', p.axis, 'yellow_elapsed');
    } else if (elapsed >= c.allRedMs) {
      const want = this.mode === 'AUTOMATIC' && this.nextAxis ? this.nextAxis : this._desiredAxis(now);                     // decided only now, so late emergencies are honoured
      if (want) { this.nextAxis = null; this._setPhase(now, 'GREEN', want, `grant_${want}`); }
    }
  }
  _setPhase(now, state, axis, reason) {
    const next = { state, axis, since: now };
    assertTransition(this.phase, next);
    const desired = signalsFor(state, axis); assertNoConflict(desired);
    this.phase = next; this.desired = desired;
    this._audit(now, 'PHASE_CHANGE', { details: { state, axis, reason } });
    this._issue(now);
  }
  _issue(now) {
    const cmd = { command_id: `${this.id}-${++this.cmdSeq}`, junction_id: this.id, desired_signals: { ...this.desired }, issued_at: now };
    this.out.commands.push(cmd); this.dirty = true;
    this.pending = { command_id: cmd.command_id, desired_signals: cmd.desired_signals, sentAt: now };
  }

  // ---------- read model ----------
  queues(now) {
    const q = Object.fromEntries(DIRECTIONS.map((d) => [d, { count: 0, highest_priority: null, oldest_wait_s: 0 }]));
    const rank = this.config.scoring.priority;
    for (const v of this.vehicles.values()) {
      if (!v.present) continue; const e = q[v.direction];
      e.count++; e.oldest_wait_s = Math.max(e.oldest_wait_s, Math.round((now - v.arrivedAt) / 1000));
      if (!e.highest_priority || rank[v.type] > rank[e.highest_priority]) e.highest_priority = v.type;
    }
    return q;
  }
  publicState(now) {
    const p = this.phase, c = this.config, total = p.state === 'YELLOW' ? c.yellowMs : p.state === 'ALL_RED' ? c.allRedMs : null;
    return {
      id: this.id, name: this.name, mode: this.mode, server_time: now,
      phase: { state: p.state, axis: p.axis, elapsed_ms: now - p.since, remaining_ms: total === null ? null : Math.max(0, total - (now - p.since)) },
      desired_signals: this.desired, actual_signals: this.actual, diverged: !sameSignals(this.desired, this.actual),
      pending_command: this.pending, controller: this.controller,
      manual: this.manual, emergency_axis: this.emergencyAxis,
      queues: this.queues(now), scores: this.scores(now),
      vehicles: [...this.vehicles].filter(([, v]) => v.present).map(([vehicle_id, v]) => ({ vehicle_id, direction: v.direction, type: v.type, last_seq: v.lastSeq, wait_s: Math.round((now - v.arrivedAt) / 1000) })),
      known_sequences: Object.fromEntries([...this.vehicles].map(([id, v]) => [id, v.lastSeq])),
      config: c,
    };
  }
}
