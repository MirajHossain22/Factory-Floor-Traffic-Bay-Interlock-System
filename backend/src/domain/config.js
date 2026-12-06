// All timing/scoring knobs live here. Nothing about "Junction A" is hardcoded anywhere.
export const DEFAULT_CONFIG = {
  yellowMs: 5000,          // SAFETY: fixed by spec
  allRedMs: 2000,          // SAFETY: fixed by spec
  minGreenMs: 8000,        // automatic mode only; emergency/manual bypass
  maxGreenMs: 30000,       // starvation guard: force switch if other axis is waiting
  manualDefaultTtlMs: 60000,
  manualMaxTtlMs: 300000,
  ackTimeoutMs: 3000,      // no ACK within this => COMMAND_TIMEOUT => DEGRADED
  scoring: {
    wQueue: 2,             // points per waiting vehicle
    wWait: 0.5,            // points per second of the oldest waiter
    priority: { EMERGENCY: 1000, TRUCK: 10, FORKLIFT: 6, EMPLOYEE_VEHICLE: 2 }, // highest type in axis
    starvationSec: 40,     // oldest waiter older than this gets a bonus
    starvationBonus: 100,
  },
};
// SAFETY values may not be shortened by callers.
export function mergeConfig(c = {}) {
  const invalid = (message) => { const e = new Error(message); e.code = 'VALIDATION_FAILED'; throw e; };
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(c)) invalid('config must be an object');
  if (c.scoring !== undefined && !object(c.scoring)) invalid('scoring must be an object');
  if (c.scoring?.priority !== undefined && !object(c.scoring.priority)) invalid('priority must be an object');
  for (const key of Object.keys(c)) if (!(key in DEFAULT_CONFIG)) invalid(`Unknown config: ${key}`);
  for (const [key, value] of Object.entries(c)) if (key !== 'scoring' && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 86400000)) invalid(`Invalid timing: ${key}`);
  for (const [key, value] of Object.entries(c.scoring || {})) {
    if (!(key in DEFAULT_CONFIG.scoring)) invalid(`Unknown score: ${key}`);
    if (key !== 'priority' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) invalid(`Invalid score: ${key}`);
  }
  for (const [key, value] of Object.entries(c.scoring?.priority || {})) {
    if (!(key in DEFAULT_CONFIG.scoring.priority) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid(`Invalid priority: ${key}`);
  }
  const s = { ...DEFAULT_CONFIG.scoring, ...(c.scoring || {}), priority: { ...DEFAULT_CONFIG.scoring.priority, ...((c.scoring || {}).priority || {}) } };
  const m = { ...DEFAULT_CONFIG, ...c, scoring: s };
  m.yellowMs = Math.max(DEFAULT_CONFIG.yellowMs, Number(m.yellowMs) || 0);
  m.allRedMs = Math.max(DEFAULT_CONFIG.allRedMs, Number(m.allRedMs) || 0);
  if (m.minGreenMs > m.maxGreenMs) invalid('minGreenMs must be <= maxGreenMs');
  if (m.manualDefaultTtlMs > m.manualMaxTtlMs) invalid('manualDefaultTtlMs must be <= manualMaxTtlMs');
  const p = m.scoring.priority;
  if (!(p.EMERGENCY > p.TRUCK && p.TRUCK > p.FORKLIFT && p.FORKLIFT > p.EMPLOYEE_VEHICLE)) invalid('Vehicle priority ordering must be preserved');
  return m;
}
