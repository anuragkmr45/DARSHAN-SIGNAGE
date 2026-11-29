import type { LiveRuntimeOccurrence } from '@/api/liveRuntimeTypes';

export type LiveDiscoverySample = { items?: LiveRuntimeOccurrence[]; successes: number; failures: number; pending: boolean; now?: number };
/** Discovery is independent of the presenter's ticket/renewal lease timers. */
export function liveDiscoveryInterval(sample: LiveDiscoverySample, random: () => number = Math.random): number {
  const now = sample.now ?? Date.now();
  const active = sample.pending || sample.items?.some(row =>
    row.run && ['PREPARING', 'RUNNING', 'STOPPING'].includes(row.run.state) || row.can_start ||
    row.enabled && Date.parse(row.start_at) <= now + 60000 && Date.parse(row.end_at) > now);
  if (active) return 3000;
  const idleRounds = Math.max(0, sample.successes - 1, sample.failures);
  if (idleRounds === 0) return 3000;
  const base = Math.min(30000, 3000 * 2 ** Math.min(4, idleRounds));
  return Math.max(3000, Math.min(30000, Math.round(base * (0.85 + Math.max(0, Math.min(1, random())) * 0.3))));
}
