export const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
export const AXIS_DIRS = { NS: ['NORTH', 'SOUTH'], EW: ['EAST', 'WEST'] };
export const axisOf = (d) => (d === 'NORTH' || d === 'SOUTH' ? 'NS' : 'EW');
export const otherAxis = (a) => (a === 'NS' ? 'EW' : 'NS');

export class SafetyViolation extends Error {
  constructor(m) { super(m); this.code = 'SAFETY_VIOLATION'; }
}

export function signalsFor(state, axis) {
  const s = Object.fromEntries(DIRECTIONS.map((d) => [d, 'RED']));
  if (state === 'GREEN' || state === 'YELLOW') for (const d of AXIS_DIRS[axis]) s[d] = state;
  return s;
}
export const sameSignals = (a, b) => DIRECTIONS.every((d) => a[d] === b[d]);

// Invariant 1: a GREEN axis may never coexist with any non-RED on the crossing axis.
export function assertNoConflict(sig) {
  const live = (axis) => AXIS_DIRS[axis].some((d) => sig[d] !== 'RED');
  const green = (axis) => AXIS_DIRS[axis].some((d) => sig[d] === 'GREEN');
  if ((green('NS') && live('EW')) || (green('EW') && live('NS'))) {
    throw new SafetyViolation(`Conflicting signals: ${JSON.stringify(sig)}`);
  }
}

// Invariant 2: GREEN -> YELLOW -> ALL_RED -> GREEN only.
export function assertTransition(from, to) {
  const ok =
    (from.state === 'GREEN' && to.state === 'YELLOW' && from.axis === to.axis) ||
    (from.state === 'YELLOW' && to.state === 'ALL_RED' && from.axis === to.axis) ||
    (from.state === 'ALL_RED' && to.state === 'GREEN');
  if (!ok) throw new SafetyViolation(`Illegal transition ${from.state}(${from.axis}) -> ${to.state}(${to.axis})`);
}
