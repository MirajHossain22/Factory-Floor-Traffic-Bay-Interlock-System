import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreAxis } from '../src/domain/scoring.js';
import { mergeConfig } from '../src/domain/config.js';

const config = mergeConfig();
const vehicle = (overrides = {}) => ({ direction: 'NORTH', type: 'TRUCK', arrivedAt: 0, present: true, ...overrides });

test('score includes queue size, highest priority and oldest wait', () => {
  const vehicles = new Map([
    ['truck', vehicle()],
    ['forklift', vehicle({ direction: 'SOUTH', type: 'FORKLIFT', arrivedAt: 5000 })],
    ['cleared', vehicle({ type: 'EMERGENCY', present: false })],
    ['crossing', vehicle({ direction: 'EAST', type: 'EMERGENCY' })],
  ]);
  const before = structuredClone(vehicles);
  assert.deepEqual(scoreAxis('NS', vehicles, 10000, config), { score: 19, queue: 2, oldest: 10 });
  assert.deepEqual(scoreAxis('NS', vehicles, 10000, config), { score: 19, queue: 2, oldest: 10 });
  assert.deepEqual(vehicles, before);
});

test('starvation bonus starts at 40 seconds and increases with waiting time', () => {
  const vehicles = new Map([['truck', vehicle()]]);
  assert.equal(scoreAxis('NS', vehicles, 39000, config).score, 31.5);
  assert.equal(scoreAxis('NS', vehicles, 40000, config).score, 132);
  assert.equal(scoreAxis('NS', vehicles, 50000, config).score, 147);
  assert.deepEqual(scoreAxis('EW', vehicles, 50000, config), { score: 0, queue: 0, oldest: 0 });
});

test('equal queues and waits preserve the specified vehicle priority order', () => {
  const scores = ['EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE'].map((type) =>
    scoreAxis('NS', new Map([['vehicle', vehicle({ type })]]), 0, config).score);
  assert.deepEqual(scores, [1002, 12, 8, 4]);
});

test('junction configuration cannot shorten either clearance interval', () => {
  const short = mergeConfig({ yellowMs: 1, allRedMs: 1 });
  assert.equal(short.yellowMs, 5000);
  assert.equal(short.allRedMs, 2000);
});
