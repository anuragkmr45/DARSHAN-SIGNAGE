import type { PoolClient } from 'pg';

export type InventoryKind = 'publications' | 'requests' | 'targets' | 'reports';
const kinds = ['publications', 'requests', 'targets', 'reports'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cursorFields: Record<InventoryKind, string[]> = {
  publications: ['id'],
  requests: ['id'],
  targets: ['operation_id', 'screen_id'],
  reports: ['publish_id', 'snapshot_id', 'screen_id'],
};

/** Bounded catalog inventory. Deliberately never invokes mutation/repair
 * helpers; PostgreSQL enforces READ ONLY for the complete page transaction. */
export async function collectPlaybackLegacyInventory(
  client: Pick<PoolClient, 'query'>,
  input: { kind: InventoryKind; limit?: number; cursor?: string }
) {
  if (!kinds.includes(input.kind)) throw new Error('Invalid inventory kind');
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
    throw new Error('Inventory limit must be 1..1000');
  let key: string[] = [];
  if (input.cursor) {
    if (input.cursor.length > 1024) throw new Error('Invalid inventory cursor');
    let cursor: any;
    try {
      cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'));
    } catch {
      throw new Error('Invalid inventory cursor');
    }
    if (
      cursor?.v !== 1 ||
      cursor.kind !== input.kind ||
      !Array.isArray(cursor.key) ||
      cursor.key.length !== cursorFields[input.kind].length ||
      !cursor.key.every((id: unknown) => typeof id === 'string' && uuid.test(id))
    )
      throw new Error('Invalid inventory cursor');
    key = cursor.key;
  }
  const values: unknown[] = [limit + 1, ...key];
  const tail = key.length
    ? `WHERE (${cursorFields[input.kind].map((field) => `candidate.${field}`).join(',')}) > (${key.map((_, index) => `$${index + 2}::uuid`).join(',')})`
    : '';
  const page = (table: string, columns: string) =>
    `SELECT ${columns} FROM ${table} candidate ${tail} ORDER BY ${cursorFields[input.kind].map((field) => `candidate.${field}`).join(',')} LIMIT $1`;
  let query: string;
  if (input.kind === 'publications')
    query = `WITH page AS (${page('publishes', 'candidate.id,candidate.status,candidate.schedule_id,candidate.schedule_request_id')})
    SELECT page.*,COALESCE(proof.owners,'{}'::uuid[]) owners FROM page LEFT JOIN LATERAL (
      SELECT array_agg(owner ORDER BY owner) owners FROM (SELECT owner FROM (
        SELECT page.schedule_request_id owner UNION SELECT schedule_request_id FROM schedule_reservations WHERE publish_id=page.id
        UNION SELECT schedule_request_id FROM live_schedule_occurrences WHERE publish_id=page.id
        UNION SELECT schedule_request_id FROM playback_transitions WHERE publish_ids @> ARRAY[page.id]
      ) links WHERE owner IS NOT NULL ORDER BY owner LIMIT 101) bounded) proof ON true`;
  else if (input.kind === 'requests')
    query = `WITH page AS (${page('schedule_requests', 'candidate.id,candidate.status,candidate.schedule_id')})
    SELECT page.*,COALESCE(proof.publications,'{}'::uuid[]) publications,
      EXISTS(SELECT 1 FROM schedule_reservations WHERE schedule_request_id=page.id AND state='PUBLISHED')
        OR EXISTS(SELECT 1 FROM live_schedule_occurrences WHERE schedule_request_id=page.id AND state='PUBLISHED') published_owner,
      EXISTS(SELECT 1 FROM publishes WHERE id=ANY(COALESCE(proof.publications,'{}'::uuid[])) AND status='ACTIVE' AND taken_down_at IS NULL) active_publication
    FROM page LEFT JOIN LATERAL (SELECT array_agg(publication ORDER BY publication) publications FROM (SELECT publication FROM (
      SELECT id publication FROM publishes WHERE schedule_request_id=page.id
      UNION SELECT publish_id FROM schedule_reservations WHERE schedule_request_id=page.id
      UNION SELECT publish_id FROM live_schedule_occurrences WHERE schedule_request_id=page.id
      UNION SELECT unnest(publish_ids) FROM playback_transitions WHERE schedule_request_id=page.id
    ) links WHERE publication IS NOT NULL ORDER BY publication LIMIT 101) bounded) proof ON true`;
  else if (input.kind === 'targets')
    query = `WITH page AS (SELECT candidate.operation_id,candidate.screen_id,candidate.generation,candidate.status,candidate.command_id,candidate.attempts
      FROM playback_transition_targets candidate JOIN playback_transitions current_operation
      ON current_operation.id=candidate.operation_id AND current_operation.latest_generation=candidate.generation
      ${tail} ORDER BY candidate.operation_id,candidate.screen_id LIMIT $1)
    SELECT page.*,operation.latest_generation,
      EXISTS(SELECT 1 FROM screens WHERE id=page.screen_id) screen_exists,
      command.status command_status,EXISTS(SELECT 1 FROM command_outbox WHERE command_id=page.command_id) outbox_exists,
      EXISTS(SELECT 1 FROM command_outbox WHERE command_id=page.command_id AND status='FAILED') outbox_failed
    FROM page JOIN playback_transitions operation ON operation.id=page.operation_id
      LEFT JOIN device_commands command ON command.id=page.command_id`;
  else
    query = `WITH page AS (${page(
      'playback_applied_reports',
      `candidate.publish_id,candidate.snapshot_id,candidate.screen_id,
      to_char(candidate.first_received_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') first_received_at,
      to_char(candidate.last_received_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') last_received_at`
    )})
    SELECT page.*,publication.status publication_status,publication.snapshot_id current_snapshot_id,
      COALESCE(proof.operations,'{}'::uuid[]) operations,
      CASE WHEN cardinality(proof.operations)=1 THEN EXISTS(SELECT 1 FROM playback_transition_targets target
        JOIN playback_transitions operation ON operation.id=target.operation_id
        WHERE operation.id=proof.operations[1] AND target.screen_id=page.screen_id AND target.generation=operation.latest_generation) ELSE false END retained_current_target
    FROM page LEFT JOIN publishes publication ON publication.id=page.publish_id
      LEFT JOIN LATERAL(SELECT array_agg(id ORDER BY id) operations FROM
        (SELECT id FROM playback_transitions WHERE publish_ids @> ARRAY[page.publish_id] ORDER BY id LIMIT 2) bounded) proof ON true`;
  query += ` ORDER BY ${cursorFields[input.kind].map((field) => `page.${field}`).join(',')}`;
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout='5000ms'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='5000ms'");
    const snapshot = await client.query('SELECT transaction_timestamp() AS observed_at');
    const result = await client.query(query, values);
    const rows = result.rows.slice(0, limit);
    const items = rows.flatMap((row: any) => {
      const flags: string[] = [];
      if (input.kind === 'publications') {
        if (!row.owners.length) flags.push('DIRECT_OR_UNLINKED_REQUEST_OWNER');
        if (row.owners.length > 1) flags.push('AMBIGUOUS_PROVEN_REQUEST_OWNER');
        row.owner_links_truncated = row.owners.length > 100;
        row.owners = row.owners.slice(0, 100);
        if (row.owner_links_truncated) flags.push('PROVENANCE_LINKS_TRUNCATED');
      } else if (input.kind === 'requests') {
        if (['PUBLISHED', 'TAKEN_DOWN'].includes(row.status) && !row.publications.length)
          flags.push('NO_PROVEN_PUBLICATION_LINK');
        if (
          !['PUBLISHED', 'TAKEN_DOWN'].includes(row.status) &&
          (row.published_owner || row.active_publication)
        )
          flags.push('REGRESSED_PUBLISHED_REQUEST_STATUS');
        row.publication_links_truncated = row.publications.length > 100;
        row.publications = row.publications.slice(0, 100);
        if (row.publication_links_truncated) {
          flags.push('PROVENANCE_LINKS_TRUNCATED');
          if (!row.active_publication) row.active_publication = null;
        }
      } else if (input.kind === 'targets') {
        // The page query selects current generation before applying LIMIT.
        if (row.generation !== row.latest_generation) return [];
        if (!row.screen_exists) flags.push('HISTORICAL_SCREEN_MISSING');
        if (['PENDING', 'CONTROL_ACCEPTED'].includes(row.status)) {
          if (!row.command_status) flags.push('COMMAND_MISSING');
          if (!row.outbox_exists) flags.push('OUTBOX_MISSING');
          if (
            row.outbox_failed ||
            [
              'COMPLETED',
              'FAILED',
              'ACKED_SUCCESS',
              'ACKED_FAILURE',
              'EXPIRED',
              'DEAD_LETTER',
              'CANCELLED',
            ].includes(row.command_status)
          )
            flags.push('DELIVERY_TERMINAL');
          if (row.command_status === 'ACKNOWLEDGED') flags.push('LEGACY_ACK_WITHOUT_RENDERER');
          if (row.attempts >= 5) flags.push('AUTOMATIC_COMMAND_CAP_REACHED');
        }
      } else {
        if (!row.publication_status) flags.push('PUBLICATION_MISSING');
        else if (row.current_snapshot_id !== row.snapshot_id)
          flags.push('SNAPSHOT_RELATION_CHANGED');
        if (row.operations.length > 1) flags.push('AMBIGUOUS_CANONICAL_OPERATION');
        if (row.publication_status === 'TAKEN_DOWN') {
          if (!row.operations.length) flags.push('WITHDRAWN_REPORT_WITHOUT_OPERATION');
          else if (row.operations.length === 1 && !row.retained_current_target)
            flags.push('WITHDRAWN_REPORT_TARGET_MISSING');
        }
      }
      return flags.length ? [{ ...row, flags }] : [];
    });
    await client.query('COMMIT');
    const last = rows.at(-1);
    const incomplete = items.some((row) => row.flags.includes('PROVENANCE_LINKS_TRUNCATED'));
    return {
      status: incomplete ? ('partial_page' as const) : ('complete_page' as const),
      incomplete,
      observed_at: new Date(snapshot.rows[0].observed_at).toISOString(),
      kind: input.kind,
      scanned: rows.length,
      items,
      next_cursor:
        result.rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                v: 1,
                kind: input.kind,
                key: cursorFields[input.kind].map((field) => last[field]),
              })
            ).toString('base64url')
          : null,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
