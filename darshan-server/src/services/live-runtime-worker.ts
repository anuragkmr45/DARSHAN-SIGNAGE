import { config } from '@/config';
import { performance } from 'node:perf_hooks';
import { registerDatabaseShutdownHook } from '@/db';
import { initializeLiveAuthorityEpoch } from './live-authority-epoch';
import { dispatchOneLiveMediaOperation, reconcileLiveRuntime, reconcileLiveWindowBoundaries } from './live-runtime';

let timer: ReturnType<typeof setTimeout> | undefined;
let active: Promise<void> | undefined;
let stopped = true;
export function startLiveRuntimeWorker() {
  if (!config.DARSHAN_LIVE_RUNTIME_ENABLED || !stopped) return;
  initializeLiveAuthorityEpoch(); stopped = false;
  let lastReconciled = -Infinity, idleDelayMs = 100;
  const tick = async () => {
    let worked = false, failed = false;
    try {
      await reconcileLiveWindowBoundaries();
      if (performance.now() - lastReconciled >= 1000) { await reconcileLiveRuntime(); lastReconciled = performance.now(); }
      // At most four active control requests and sixteen intents per packet.
      // Claims coordinate workers; network never runs under transaction locks.
      for (let batch = 0; batch < 4 && !stopped; batch++) {
        const outcomes = await Promise.allSettled(Array.from({ length: 4 }, () => dispatchOneLiveMediaOperation()));
        const claimed = outcomes.some(outcome => outcome.status === 'fulfilled' && Boolean(outcome.value));
        worked ||= claimed;
        // A claim can reject before its operation handler. Join every peer
        // before rescheduling or resolving Stop; no RPC escapes this packet.
        for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
        if (!claimed) break;
      }
    } catch { failed = true; /* Persisted operation status and REST expose failure; no secrets logged. */ }
    finally {
      active = undefined;
      if (!stopped) {
        idleDelayMs = worked ? 100 : Math.min(1000, idleDelayMs * 2);
        const jittered = worked ? 100 : Math.round(idleDelayMs * (0.85 + Math.random() * 0.3));
        // Back off empty discovery without postponing authority/window checks
        // beyond their existing one-second cadence. Active dispatch stays100ms.
        const untilAuthorityCheck = failed ? 1000 : Math.max(25, 1000 - (performance.now() - lastReconciled));
        timer = setTimeout(run, Math.min(jittered, untilAuthorityCheck)); timer.unref();
      }
    }
  };
  const run = () => { active = tick(); };
  registerDatabaseShutdownHook('live-runtime-worker', stopLiveRuntimeWorker);
  run();
}
export async function stopLiveRuntimeWorker() {
  stopped = true; if (timer) clearTimeout(timer); timer = undefined;
  await active;
}
