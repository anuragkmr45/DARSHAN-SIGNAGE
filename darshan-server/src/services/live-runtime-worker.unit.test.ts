import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ enabled: true, dispatch: vi.fn(), boundaries: vi.fn(), reconcile: vi.fn() }));
vi.mock('@/config', () => ({ config: { get DARSHAN_LIVE_RUNTIME_ENABLED() { return fixture.enabled; } } }));
vi.mock('@/db', () => ({ registerDatabaseShutdownHook: vi.fn() }));
vi.mock('./live-authority-epoch', () => ({ initializeLiveAuthorityEpoch: vi.fn() }));
vi.mock('./live-runtime', () => ({ dispatchOneLiveMediaOperation: fixture.dispatch, reconcileLiveRuntime: fixture.reconcile,
  reconcileLiveWindowBoundaries: fixture.boundaries }));
import { startLiveRuntimeWorker, stopLiveRuntimeWorker } from './live-runtime-worker';
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(0); fixture.enabled = true;
  fixture.dispatch.mockReset().mockResolvedValue(null); fixture.boundaries.mockReset().mockResolvedValue(undefined);
  fixture.reconcile.mockReset().mockResolvedValue(undefined);
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});
afterEach(async () => { await stopLiveRuntimeWorker(); vi.useRealTimers(); vi.restoreAllMocks(); });
it.each([0, 0.5, 1])('bounds idle claim traffic while preserving at-most-one-second authority checks (jitter %s)', async random => {
  vi.spyOn(Math, 'random').mockReturnValue(random);
  startLiveRuntimeWorker(); await vi.advanceTimersByTimeAsync(5000);
  expect(fixture.dispatch.mock.calls.length).toBeLessThanOrEqual(48);
  expect(fixture.boundaries.mock.calls.length).toBeLessThanOrEqual(12);
  expect(fixture.reconcile.mock.calls.length).toBeGreaterThanOrEqual(5);
  expect(fixture.reconcile.mock.calls.length).toBeLessThanOrEqual(6);
});
it('returns promptly to active dispatch after work and cancels every scheduled retry on stop', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  startLiveRuntimeWorker(); await vi.advanceTimersByTimeAsync(5000);
  let observedWork = false;
  fixture.dispatch.mockImplementationOnce(async () => { observedWork = true; return { id: 'owned observed work' }; });
  for (let step = 0; step < 100 && !observedWork; step++) await vi.advanceTimersByTimeAsync(10);
  expect(observedWork).toBe(true);
  const afterWork = fixture.dispatch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(150);
  expect(fixture.dispatch.mock.calls.length).toBeGreaterThan(afterWork);
  await stopLiveRuntimeWorker(); const stopped = fixture.dispatch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10000); expect(fixture.dispatch.mock.calls.length).toBe(stopped);
});
it('does not start polling or alter retained state while Live is disabled', async () => {
  fixture.enabled = false; startLiveRuntimeWorker(); await vi.advanceTimersByTimeAsync(5000);
  expect(fixture.dispatch).not.toHaveBeenCalled(); expect(fixture.reconcile).not.toHaveBeenCalled(); expect(fixture.boundaries).not.toHaveBeenCalled();
});

it('backs off failing discovery without a hot retry loop', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.5); fixture.boundaries.mockRejectedValue(new Error('owned discovery unavailable'));
  startLiveRuntimeWorker(); await vi.advanceTimersByTimeAsync(5000);
  expect(fixture.boundaries.mock.calls.length).toBeLessThanOrEqual(12);
  expect(fixture.dispatch).not.toHaveBeenCalled();
});

it('joins all claimed peers before Stop resolves when one claim rejects early', async () => {
  let release!: () => void;
  const held = new Promise<null>(resolve => { release = () => resolve(null); });
  fixture.dispatch.mockRejectedValueOnce(new Error('owned claim transaction failure'));
  for (let peer = 0; peer < 3; peer++) fixture.dispatch.mockImplementationOnce(() => held);
  startLiveRuntimeWorker(); await vi.advanceTimersByTimeAsync(0);
  expect(fixture.dispatch.mock.calls.length).toBe(4);
  let stopped = false;
  const stopping = stopLiveRuntimeWorker().then(() => { stopped = true; });
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped, 'three claimed peer operations still own pending RPC work').toBe(false);
  } finally { release(); await stopping; }
  expect(stopped).toBe(true);
  await vi.advanceTimersByTimeAsync(5000); expect(fixture.dispatch.mock.calls.length).toBe(4);
});
