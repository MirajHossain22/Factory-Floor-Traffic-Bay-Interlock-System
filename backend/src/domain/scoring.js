import { AXIS_DIRS } from './signals.js';

// score(axis) = wQueue*queue + priority(highest type waiting) + wWait*oldestWaitSec
//               + (oldestWaitSec >= starvationSec ? starvationBonus + 2*wWait*(oldestWait - starvationSec) : 0)
// Empty axis scores 0. Deterministic: pure function of (vehicles, now, config).
export function scoreAxis(axis, vehicles, now, cfg) {
  const s = cfg.scoring;
  let q = 0, pr = 0, oldest = 0;
  for (const v of vehicles.values()) {
    if (!v.present || !AXIS_DIRS[axis].includes(v.direction)) continue;
    q++;
    pr = Math.max(pr, s.priority[v.type] ?? 0);
    oldest = Math.max(oldest, (now - v.arrivedAt) / 1000);
  }
  if (q === 0) return { score: 0, queue: 0, oldest: 0 };
  let score = s.wQueue * q + pr + s.wWait * oldest;
  if (oldest >= s.starvationSec) score += s.starvationBonus + 2 * s.wWait * (oldest - s.starvationSec);
  return { score, queue: q, oldest };
}
