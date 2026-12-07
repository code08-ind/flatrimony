import { describe, expect, it } from 'vitest';
import { MIX, plan } from '../perf/load.js';

describe('load test plan (T6.7)', () => {
  it('needs the expected peak: no number is assumed', () => {
    expect(() => plan({})).toThrow(/PEAK_RPS/);
  });

  it('runs at 5 × the peak by default, with a pool no member of which exceeds the API limits', () => {
    const p = plan({ PEAK_RPS: '20' });
    expect(p.total).toBe(100);
    expect(p.duration).toBe('5m');
    // Per member: under 2 requests a second, 1 swipe, 0.5 messages (docs/05 §6.3).
    expect(p.total / p.pool).toBeLessThan(2);
    expect((p.total * MIX.swipe) / p.pool).toBeLessThan(1);
    expect((p.total * MIX.sendMessage) / p.pool).toBeLessThan(0.5);
    expect(p.pool % 2).toBe(0);
  });

  it("a smoke is short and small; durations stay within a token's life", () => {
    expect(plan({ LOAD_SMOKE: '1' })).toMatchObject({ total: 5, duration: '30s' });
    expect(() => plan({ PEAK_RPS: '10', LOAD_DURATION: '20m' })).toThrow(/at most 10m/);
    expect(plan({ PEAK_RPS: '10', LOAD_MULTIPLIER: '2' }).total).toBe(20);
  });
});
