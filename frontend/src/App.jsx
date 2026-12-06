import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const DIRS = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const TYPES = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'];
const EVENT_TYPES = ['', 'VEHICLE_ARRIVED', 'VEHICLE_CLEARED', 'PHASE_CHANGE', 'MODE_CHANGE', 'EMERGENCY_PREEMPT', 'MANUAL_GREEN_REQUEST', 'COMMAND_TIMEOUT', 'CONTROLLER_ACK', 'CONTROLLER_NACK', 'CONTROLLER_OFFLINE', 'EVENT_STALE'];
const MODES = ['', 'AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED', 'FAIL_SAFE'];
let uid = 0; const nid = () => `ui-${Date.now()}-${++uid}`;

function Icon({ name, className = '' }) {
  const paths = {
    plus: 'M12 5v14M5 12h14',
    truck: 'M3 6h11v11H3zM14 10h4l3 4v3h-7M7 17v2M18 17v2',
    alert: 'M12 3 2 21h20L12 3ZM12 9v5M12 17v1',
    arrow: 'M12 20V4M5 11l7-7 7 7',
    reset: 'M3 11a9 9 0 1 1 3 8M3 4v7h7',
    check: 'm5 12 4 4L19 6',
    cross: 'm6 6 12 12M6 18 18 6',
    clock: 'M12 8v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
    power: 'M12 2v10M5 5a9 9 0 1 0 14 0',
    play: 'm8 4 12 8-12 8V4Z',
    lanes: 'M8 3v18M16 3v18M3 8h18M3 16h18',
  };
  return <svg className={`icon ${className}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

const Lamp = ({ s, label }) => <span className={`lamp ${s}`} role="img" aria-label={`${label}: ${s}`} title={`${label}: ${s}`} />;
function Arm({ d, st }) {
  const q = st.queues[d];
  return (
    <div className={`arm ${d}`}>
      <b>{d}</b>
      <div className="lamps"><Lamp s={st.desired_signals[d]} label="desired" /><Lamp s={st.actual_signals[d]} label="actual" /></div>
      <small>desired / actual</small><span className="signal-text">{st.actual_signals[d]}</span>
      <div className="q">Queue {q.count}{q.highest_priority ? ` · ${q.highest_priority}` : ''}{q.count ? ` · ${q.oldest_wait_s}s` : ''}</div>
    </div>
  );
}

export default function App() {
  const [list, setList] = useState([]); const [jid, setJid] = useState('junction-a');
  const [st, setSt] = useState(null); const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false); const [log, setLog] = useState([]);
  const [hist, setHist] = useState([]); const [filter, setFilter] = useState({ type: '', direction: '', mode: '' });
  const [form, setForm] = useState({ direction: 'NORTH', type: 'TRUCK' }); const [newJ, setNewJ] = useState({ id: '', name: '' });
  const seqs = useRef({}); const activeView = useRef(null); const requestNumber = useRef(0);
  const viewKey = JSON.stringify([jid, filter]); activeView.current = viewKey;

  const refresh = useCallback(async () => {
    const view = JSON.stringify([jid, filter]); const request = ++requestNumber.current;
    try {
      const [s, l, h] = await Promise.all([api.junction(jid), api.junctions(), api.history(jid, filter)]);
      if (activeView.current !== view || request !== requestNumber.current) return;
      setSt(s); setList(l.junctions); setHist(h.events); setErr((e) => (e?.sticky ? e : null));
    } catch (e) { if (activeView.current !== view || request !== requestNumber.current) return; setErr({ msg: e.code === 'OFFLINE' ? 'Backend is offline — retrying…' : e.message }); }
  }, [jid, filter]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 1000); return () => clearInterval(t); }, [refresh]);   // polling

  // wrapper: disables buttons while in flight, shows rejected commands as banners
  const act = async (fn, label) => {
    setBusy(true);
    try { const r = await fn(); setLog((l) => [`${label}: ${JSON.stringify(r)}`, ...l].slice(0, 12)); setErr(null); }
    catch (e) { setErr({ msg: `${label} rejected: ${e.message}`, sticky: true }); setLog((l) => [`${label} ✗ ${e.code || e.message}`, ...l].slice(0, 12)); }
    finally { setBusy(false); refresh(); }
  };
  const send = (o) => { // builds a valid telemetry event with the next sequence number for that vehicle
    const vid = o.vehicle_id; const key = `${jid}:${vid}`; const seq = (seqs.current[key] = Math.max(seqs.current[key] ?? 0, st?.known_sequences?.[vid] ?? 0) + 1);
    return api.event({ event_id: o.event_id ?? nid(), junction_id: jid, timestamp: new Date().toISOString(), sequence_no: seq, ...o });
  };
  const arrive = (direction, vehicle_type, vid = `${vehicle_type[0]}-${nid().slice(-5)}`) => send({ vehicle_id: vid, event_type: 'VEHICLE_ARRIVED', vehicle_type, direction });
  const clear = (v) => send({ vehicle_id: v.vehicle_id, event_type: 'VEHICLE_CLEARED', vehicle_type: v.type, direction: v.direction });
  const manual = (direction, priority = 1) => api.command(jid, { type: 'MANUAL_GREEN_REQUEST', direction, operator_id: 'console', priority, duration_s: 30 });

  const stress = () => act(async () => {
    const dupId = nid(); const amb = `AMB-${nid().slice(-4)}`;
    const calls = [
      arrive('NORTH', 'TRUCK'),
      api.event({ event_id: dupId, junction_id: jid, vehicle_id: amb, event_type: 'VEHICLE_ARRIVED', vehicle_type: 'EMERGENCY', direction: 'EAST', sequence_no: 1, timestamp: new Date().toISOString() }),
      api.event({ event_id: dupId, junction_id: jid, vehicle_id: amb, event_type: 'VEHICLE_ARRIVED', vehicle_type: 'EMERGENCY', direction: 'EAST', sequence_no: 1, timestamp: new Date().toISOString() }), // duplicate
      manual('WEST', 1),
      api.event({ event_id: nid(), junction_id: jid, vehicle_id: 'late', event_type: 'VEHICLE_CLEARED', vehicle_type: 'FORKLIFT', direction: 'SOUTH', sequence_no: 2, timestamp: new Date().toISOString() }), // out-of-order pair
      api.event({ event_id: nid(), junction_id: jid, vehicle_id: 'late', event_type: 'VEHICLE_ARRIVED', vehicle_type: 'FORKLIFT', direction: 'SOUTH', sequence_no: 1, timestamp: new Date().toISOString() }),
    ];
    const res = await Promise.allSettled(calls);
    return res.map((r) => (r.status === 'fulfilled' ? (r.value.status ?? 'ok') : `✗ ${r.reason.code}`));
  }, 'Stress test');

  if (!st || st.id !== jid) return <div className="wrap">{err ? <div className="banner">{err.msg}</div> : <p>Loading…</p>}</div>;
  const unhealthy = ['DEGRADED', 'FAIL_SAFE'].includes(st.mode);
  return (
    <div className="wrap">
      {err && <div className="banner" role="alert">{err.msg} <button onClick={() => setErr(null)}>Dismiss</button></div>}
      <header>
        <div className="brand"><span className="brand-mark"><Icon name="lanes" /></span><div><h1>Bay Interlock Console</h1></div></div>
        <select aria-label="Junction" disabled={busy} value={jid} onChange={(e) => setJid(e.target.value)}>{list.map((j) => <option key={j.id} value={j.id}>{j.name} ({j.mode})</option>)}</select>
        <form className="inline" onSubmit={(e) => { e.preventDefault(); act(async () => { const r = await api.create(newJ); setJid(r.id); setNewJ({ id: '', name: '' }); return r.id; }, 'Create junction'); }}>
          <label>Junction ID<input placeholder="e.g. junction-b" value={newJ.id} onChange={(e) => setNewJ({ ...newJ, id: e.target.value })} required /></label>
          <label>Junction name<input placeholder="e.g. Junction B" value={newJ.name} onChange={(e) => setNewJ({ ...newJ, name: e.target.value })} /></label>
          <button disabled={busy} aria-label="+ Junction"><Icon name="plus" />Add junction</button>
        </form>
      </header>

      <div className="page-heading"><div><h2>{st.name}</h2><p>Monitor traffic, coordinate access, and keep every movement visible.</p></div><span className="connection" role="status">{busy && <Icon name="clock" />}{busy ? 'Sending command...' : err ? 'Connection needs attention' : 'Live updates / every second'}</span></div>
      <section className="metrics" aria-label="Junction overview">
        <div><span>Vehicles waiting</span><strong>{st.vehicles.length}</strong><small>Across all four approaches</small></div>
        <div><span>Controller</span><strong className={unhealthy ? 'warn' : ''}>{st.controller.status.replaceAll('_', ' ')}</strong><small>{st.pending_command ? 'Awaiting confirmation' : 'No command in flight'}</small></div>
        <div><span>Signal agreement</span><strong>{st.diverged ? 'Pending' : 'Matched'}</strong><small>Desired vs. last confirmed output</small></div>
      </section>
      <section className="grid">
        <div className="card">
          <h2>Live intersection <span className={`mode ${st.mode}`}>{st.mode}</span></h2>
          <div className="cross">
            {DIRS.map((d) => <Arm key={d} d={d} st={st} />)}
            <div className="center">{st.phase.state}<small>{st.phase.axis}{st.phase.remaining_ms != null ? ` · ${(st.phase.remaining_ms / 1000).toFixed(1)}s` : ''}</small></div>
          </div>
          <p>Controller: <b>{st.controller.status}</b> {st.pending_command ? `· awaiting ACK ${st.pending_command.command_id}` : ''} {st.diverged && <span className="warn">desired ≠ actual</span>}</p>
          {st.manual && <p>Manual: {st.manual.operator} → {st.manual.axis} until {new Date(st.manual.expiresAt).toLocaleTimeString()}</p>}
          <p><small>Scores NS {st.scores.NS.score.toFixed(1)} · EW {st.scores.EW.score.toFixed(1)}</small></p>
        </div>

        <div className="card">
          <h2>Operator & simulation <span className="simulation-tag">SIMULATED PLC</span></h2><p className="section-note">Send an intent. The controller manages safe clearance.</p><h3>Vehicle telemetry</h3>
          <div className="row">
            <select aria-label="Vehicle direction" value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>{DIRS.map((d) => <option key={d}>{d}</option>)}</select>
            <select aria-label="Vehicle type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{TYPES.map((d) => <option key={d}>{d}</option>)}</select>
            <button className="primary" disabled={busy} onClick={() => act(() => arrive(form.direction, form.type), 'Arrival')}><Icon name="truck" />Vehicle arrives</button>
            <button disabled={busy} className="danger" onClick={() => act(() => arrive(form.direction, 'EMERGENCY'), 'Emergency')}><Icon name="alert" />Emergency</button>
          </div>
          <h3>Manual access</h3><div className="row manual-controls">
            {DIRS.map((d) => <button className="direction-button" aria-pressed={st.manual?.axis === (d === 'NORTH' || d === 'SOUTH' ? 'NS' : 'EW')} key={d} disabled={busy || unhealthy || st.mode === 'EMERGENCY'} onClick={() => act(() => manual(d), `Manual ${d}`)}><Icon name="arrow" className={`arrow-${d}`} /><span>Manual green {d}</span></button>)}
            <button disabled={busy} onClick={() => act(() => api.command(jid, { type: 'RETURN_TO_AUTOMATIC', operator_id: 'console' }), 'Return to automatic')}><Icon name="reset" />Return to automatic</button>
          </div>
          <p><small>Recovery: select auto-ACK, wait for ALL_RED, then return to automatic.</small></p>
          <h3>Controller simulation</h3><div className="row controller-controls">
            {[['ACK', 0], ['NACK', 0], ['OFFLINE', 0], ['TIMEOUT', 0], ['ACK', 2000]].map(([r, d]) => <button className={`controller-button feedback-${r.toLowerCase()}`} title={r === 'ACK' ? 'Confirm the current or next signal command' : `Simulate controller ${r.toLowerCase()}`} key={r + d} disabled={busy} onClick={() => act(() => api.ack({ junction_id: jid, result: r, delay_ms: d }), `${r}${d ? ` +${d}ms` : ''}`)}><Icon name={d ? 'clock' : ({ ACK: 'check', NACK: 'cross', OFFLINE: 'power', TIMEOUT: 'clock' })[r]} />{r}{d ? ` (delayed ${d / 1000}s)` : ''}</button>)}
            <button disabled={busy} onClick={() => act(() => api.ack({ junction_id: jid, result: 'AUTO' }), 'Controller auto')}><Icon name="reset" />Controller → auto-ACK</button>
          </div>
          <div className="row"><button className="stress-button" disabled={busy} onClick={stress}><Icon name="play" />Concurrent stress test</button></div>
          <details><summary>Queued vehicles ({st.vehicles.length})</summary>
            {st.vehicles.map((v) => <div key={v.vehicle_id} className="veh">{v.vehicle_id} · {v.type} · {v.direction} · {v.wait_s}s <button disabled={busy} onClick={() => act(() => clear(v), 'Clear')}>clear</button></div>)}
          </details>
          <h3 className="activity-label">Recent actions</h3><ul className="log" aria-live="polite">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      </section>

      <section className="card">
        <h2>Audit history</h2><p className="section-note">A permanent record of junction activity. Most recent events appear first.</p>
        <div className="row">
          <select aria-label="Filter type" value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}>{EVENT_TYPES.map((t) => <option key={t} value={t}>{t || 'any event type'}</option>)}</select>
          <select aria-label="Filter direction" value={filter.direction} onChange={(e) => setFilter({ ...filter, direction: e.target.value })}>{['', ...DIRS].map((t) => <option key={t} value={t}>{t || 'any direction'}</option>)}</select>
          <select aria-label="Filter mode" value={filter.mode} onChange={(e) => setFilter({ ...filter, mode: e.target.value })}>{MODES.map((t) => <option key={t} value={t}>{t || 'any mode'}</option>)}</select>
        </div>
        <div className="scroll"><table><thead><tr><th>#</th><th>Time</th><th>Type</th><th>Dir</th><th>Mode</th><th>Details</th></tr></thead>
          <tbody>{hist.length === 0 && <tr><td colSpan="6" className="empty-state">No events match these filters.</td></tr>}{hist.map((h) => <tr key={h.id}><td>{h.id}</td><td>{new Date(h.ts).toLocaleTimeString()}</td><td>{h.type}</td><td>{h.direction}</td><td>{h.mode}</td><td><code>{JSON.stringify(h.details)}</code></td></tr>)}</tbody></table></div>
      </section>
    </div>
  );
}
