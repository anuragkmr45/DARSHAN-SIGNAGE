import { describe, expect, it } from 'vitest';
import { liveDiscoveryInterval } from './liveDiscoveryPolling';
import type { LiveRuntimeOccurrence } from '@/api/liveRuntimeTypes';

const idle = { items: [], successes: 1, failures: 0, pending: false, now: 100000 };
describe('LIVE bounded idle discovery versus active work', () => {
  it('backs off repeated empty discovery with bounded jitter instead of every3s forever', () => {
    expect(liveDiscoveryInterval(idle, () => 0.5)).toBe(3000);
    expect(liveDiscoveryInterval({ ...idle, successes: 2 }, () => 0.5)).toBe(6000);
    expect(liveDiscoveryInterval({ ...idle, successes: 3 }, () => 0.5)).toBe(12000);
    const low = liveDiscoveryInterval({ ...idle, successes: 20 }, () => 0);
    const high = liveDiscoveryInterval({ ...idle, successes: 20 }, () => 1);
    expect(low).toBeGreaterThanOrEqual(3000); expect(high).toBeLessThanOrEqual(30000);
    expect(high).toBeGreaterThan(low);
  });
  it('bounds failed idle discovery and keeps explicit pending admin actions fast', () => {
    expect(liveDiscoveryInterval({ ...idle, failures: 8 }, () => 0.5)).toBe(30000);
    expect(liveDiscoveryInterval({ ...idle, successes: 20, failures: 8, pending: true })).toBe(3000);
  });
  for (const state of ['PREPARING', 'RUNNING', 'STOPPING'] as const) it(`does not slow ${state} status discovery`, () => {
    const row = { run: { state }, enabled: true, start_at: new Date(0).toISOString() } as LiveRuntimeOccurrence;
    expect(liveDiscoveryInterval({ ...idle, successes: 20, items: [row] })).toBe(3000);
  });
  it('keeps eligible or near-start schedules fast while distant future discovery backs off', () => {
    const row = { run: null, enabled: true, can_start: false, start_at: new Date(idle.now + 3600000).toISOString(), end_at: new Date(idle.now + 7200000).toISOString() } as LiveRuntimeOccurrence;
    expect(liveDiscoveryInterval({ ...idle, successes: 20, items: [row] }, () => 0.5)).toBe(30000);
    expect(liveDiscoveryInterval({ ...idle, successes: 20, items: [{ ...row, start_at: new Date(idle.now + 30000).toISOString() }] })).toBe(3000);
    expect(liveDiscoveryInterval({ ...idle, successes: 20, items: [{ ...row, can_start: true }] })).toBe(3000);
  });
});
