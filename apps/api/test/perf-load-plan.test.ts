import { describe, expect, it } from 'vitest';
import { MIX, PLANNED_PEAK_RPS, plan } from '../perf/load.js';

describe('load test plan (T6.7)', () => {
  it('the planned peak by default; a given peak must be above 0', () => {
    // Unset: the planned peak (docs/07 T6.7), run at 5 ×.
    expect(plan({}).total).toBe(PLANNED_PEAK_RPS * 5);
    expect(PLANNED_PEAK_RPS).toBe(50);
    expect(() => plan({ PEAK_RPS: '0' })).toThrow(/PEAK_RPS/);
  });

  it('runs at 5 × the peak by default, with a pool no member of which exceeds the API limits', () => {
    const p = plan({ PEAK_RPS: '20' });
    expect(p.total).toBe(100);
    expect(p.duration).toBe('5m');
    // Per member, counting the deck page each swipe loads: at most half the API's limits (2 requests,
    // 1 swipe and 0.5 messages a second; docs/05 §6.3), as members take turns.
    expect(p.requests).toBe(125);
    expect(p.requests / p.pool).toBeLessThanOrEqual(1);
    expect((p.total * MIX.swipe) / p.pool).toBeLessThanOrEqual(0.5);
    expect((p.total * MIX.sendMessage) / p.pool).toBeLessThanOrEqual(0.25);
    expect(p.pool % 2).toBe(0);
  });

  it("a smoke is short and small; durations stay within a token's life", () => {
    expect(plan({ LOAD_SMOKE: '1' })).toMatchObject({ total: 5, duration: '30s' });
    expect(() => plan({ PEAK_RPS: '10', LOAD_DURATION: '20m' })).toThrow(/at most 10m/);
    expect(() => plan({ PEAK_RPS: '10', LOAD_DURATION: '1200s' })).toThrow(/at most 10m/);
    expect(() => plan({ PEAK_RPS: '10', LOAD_DURATION: '0s' })).toThrow(/above 0/);
    expect(() => plan({ PEAK_RPS: '10', LOAD_MULTIPLIER: 'abc' })).toThrow(/LOAD_MULTIPLIER/);
    expect(() => plan({ PEAK_RPS: '10', LOAD_MULTIPLIER: '0' })).toThrow(/LOAD_MULTIPLIER/);
    expect(plan({ PEAK_RPS: '10', LOAD_MULTIPLIER: '2' }).total).toBe(20);
  });
});
