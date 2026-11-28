#!/usr/bin/env tsx
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { config } from '../src/config';
import { createDatabasePoolConfig } from '../src/db';
import {
  collectPlaybackLegacyInventory,
  type InventoryKind,
} from '../src/services/playback-legacy-inventory';

async function run() {
  const { values } = parseArgs({
    options: {
      kind: { type: 'string' },
      limit: { type: 'string', default: '100' },
      cursor: { type: 'string' },
    },
  });
  if (!values.kind) throw new Error('--kind publications|requests|targets|reports is required');
  const pool = new Pool(
    createDatabasePoolConfig({
      connectionString: config.DATABASE_URL,
      tlsEnabled: config.DATABASE_TLS_ENABLED,
      caCertPath: config.DATABASE_CA_CERT_PATH,
    })
  );
  try {
    const client = await pool.connect();
    try {
      console.log(
        JSON.stringify(
          await collectPlaybackLegacyInventory(client, {
            kind: values.kind as InventoryKind,
            limit: Number(values.limit),
            cursor: values.cursor,
          })
        )
      );
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
run().catch(() => {
  console.error(
    JSON.stringify({
      status: 'unavailable',
      incomplete: true,
      message: 'Read-only playback inventory failed; no healthy-empty result is available.',
    })
  );
  process.exitCode = 1;
});
