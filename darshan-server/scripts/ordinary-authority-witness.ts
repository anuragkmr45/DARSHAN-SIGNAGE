#!/usr/bin/env tsx
/** Explicit maintenance tooling. No API path mints or rotates this witness. */
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase } from '../src/db';
import { OrdinaryAuthorityEpochGuard } from '../src/services/ordinary-authority-epoch';

async function run() {
  const { values } = parseArgs({ options: { action: { type: 'string', default: 'check' }, file: { type: 'string' },
    'maintenance-confirmed': { type: 'boolean', default: false }, deployment: { type: 'string' }, generation: { type: 'string' }, epoch: { type: 'string' } } });
  const file = values.file;
  if (!file || !isAbsolute(file)) throw new Error('--file must select the protected absolute witness path');
  if (!['check', 'write', 'reconcile'].includes(values.action!)) throw new Error('--action must be check, write or reconcile');
  if (values.action !== 'check' && (!values['maintenance-confirmed'] || process.getuid?.() !== 0)) {
    throw new Error('Mutations require root and --maintenance-confirmed after draining all writers and player-facing APIs');
  }
  const lockFile = `${file}.maintenance.lock`;
  const lock = values.action === 'check' ? undefined : openSync(lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
  if (values.action === 'write') {
    if (!values.deployment || values.deployment.length > 255 || !/^(0|[1-9][0-9]*)$/.test(values.generation ?? '') ||
        BigInt(values.generation!) > 9223372036854775807n || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(values.epoch ?? '')) {
      throw new Error('Provide --deployment, canonical bigint --generation and a retained fresh UUID --epoch');
    }
    const witness = { version: 1, deployment_id: values.deployment, generation: values.generation!, epoch: values.epoch!.toLowerCase() };
    const parent = lstatSync(dirname(file));
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== 0 || (parent.mode & 0o022) !== 0) throw new Error('Witness directory must be a protected root-owned directory');
    if (existsSync(file)) {
      const old = new OrdinaryAuthorityEpochGuard(file).current();
      if (old.deployment_id !== witness.deployment_id || BigInt(old.generation) > BigInt(witness.generation) ||
          (old.generation === witness.generation && old.epoch !== witness.epoch) || (old.generation !== witness.generation && old.epoch === witness.epoch)) {
        throw new Error('Refuse downgrade, deployment replacement, same-generation epoch change or epoch reuse');
      }
      if (old.generation === witness.generation && old.epoch === witness.epoch) {
        console.log(JSON.stringify({ status: 'already_written', ...old })); return;
      }
    }
    const temporary = `${file}.rotation-${randomUUID()}`;
    let fd: number | undefined;
    try {
      fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      const body = JSON.stringify(witness) + '\n';
      if (writeSync(fd, body) !== Buffer.byteLength(body)) throw new Error('Incomplete witness write');
      fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temporary, file);
      const directory = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(directory); } finally { closeSync(directory); }
    } finally { if (fd !== undefined) closeSync(fd); if (existsSync(temporary)) unlinkSync(temporary); }
    console.log(JSON.stringify({ status: 'written_requires_database_reconciliation_and_node_distribution', ...witness }));
    return;
  }
  const guard = new OrdinaryAuthorityEpochGuard(file);
  const witness = guard.current();
  await initializeDatabase();
  try {
    const db = getDatabase();
    if (values.action === 'reconcile') {
      await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('ordinary_authority_epoch_recovery'))`);
        const result = await tx.execute(sql`SELECT deployment_id,generation::text AS generation,epoch::text AS epoch FROM playback_authority_epochs WHERE singleton=true FOR UPDATE`);
        const old = result.rows[0] as typeof witness | undefined;
        if (old && (old.deployment_id !== witness.deployment_id || BigInt(old.generation) > BigInt(witness.generation) ||
          (old.generation === witness.generation && old.epoch !== witness.epoch) ||
          (old.generation !== witness.generation && old.epoch === witness.epoch))) throw new Error('Refuse incompatible database authority generation');
        guard.current();
        await tx.execute(sql`INSERT INTO playback_authority_epochs(singleton,deployment_id,generation,epoch)
          VALUES(true,${witness.deployment_id},${witness.generation}::bigint,${witness.epoch}::uuid)
          ON CONFLICT(singleton) DO UPDATE SET deployment_id=excluded.deployment_id,generation=excluded.generation,epoch=excluded.epoch,updated_at=now() AT TIME ZONE 'UTC'`);
        guard.current();
      });
    }
    await guard.assertReady(db);
    console.log(JSON.stringify({ status: 'ready', ...witness }));
  } finally { await closeDatabase(); }
  } finally { if (lock !== undefined) { closeSync(lock); unlinkSync(lockFile); } }
}
run().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
