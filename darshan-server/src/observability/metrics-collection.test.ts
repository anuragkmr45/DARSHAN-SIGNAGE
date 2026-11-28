import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/db', () => ({ getDatabasePool: () => ({ query: mocks.query, totalCount: 0, idleCount: 0, waitingCount: 0 }) }));
import { getObservabilityRegistry, resetObservabilityMetricsForTests } from './metrics';

describe('collection evidence is distinct from healthy zero', () => {
  beforeEach(() => { resetObservabilityMetricsForTests(); mocks.query.mockReset(); });
  it('exposes persistent failed work and never-seen players on successful collection', async () => {
    mocks.query.mockImplementation(async (query: string) => {
      if (query.includes('FROM command_outbox') && query.includes('GROUP BY status')) return { rows: [{ status: 'FAILED', count: '2' }] };
      if (query.includes('FROM screens')) return { rows: [{ status: 'OFFLINE', count: '3', never_seen: '3' }] };
      if (query.includes('FROM playback_transition_targets')) return { rows: [{ phase: 'PENDING', delivery_state: 'FAILED', count: '1', age_seconds: 300 }] };
      if (query.includes('FROM heartbeats') && query.includes('MAX')) return { rows: [{ age_seconds: null }] };
      return { rows: [] };
    });
    const text = await getObservabilityRegistry().metrics();
    expect(text).toContain('darshan_server_command_outbox_rows{status="FAILED"} 2');
    expect(text).toContain('darshan_fleet_players_never_seen 3');
    expect(text).toMatch(/darshan_fleet_latest_heartbeat_age_seconds Na[nN]/);
    expect(text).toContain('darshan_server_observability_collector_available{collector="fleet_rollups"} 1');
    expect(text).toContain('darshan_server_playback_transition_targets{phase="PENDING",delivery_state="FAILED"} 1');
    expect(text).toContain('darshan_server_playback_transition_oldest_unobserved_age_seconds 300');
  });
  it('never fabricates healthy zero after SQL fails', async () => {
    mocks.query.mockRejectedValue(new Error('database unavailable'));
    const text = await getObservabilityRegistry().metrics();
    expect(text).toMatch(/darshan_server_command_outbox_rows\{status="FAILED"\} Na[nN]/);
    expect(text).toMatch(/darshan_server_command_outbox_oldest_pending_age_seconds Na[nN]/);
    expect(text).toMatch(/darshan_fleet_players_total\{state="ACTIVE"\} Na[nN]/);
    expect(text).toMatch(/darshan_fleet_players_never_seen Na[nN]/);
    expect(text).toContain('darshan_server_observability_collector_available{collector="command_outbox_rows"} 0');
    expect(text).toContain('darshan_server_observability_collection_errors_total{collector="command_outbox"}');
    expect(text).toContain('darshan_server_observability_collector_available{collector="playback_transitions"} 0');
    expect(text).toMatch(/darshan_server_playback_transition_oldest_unobserved_age_seconds Na[nN]/);
  });
});
