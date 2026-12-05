#!/usr/bin/env tsx
import { program } from 'commander';
import { closeDatabase, initializeDatabase } from '../src/db/index.js';
import { initializeS3 } from '../src/s3/index.js';
import { repairNativePdf } from '../src/services/native-pdf-repair.js';

program.name('repair-native-pdf')
  .description('Verify one legacy READY native PDF and optionally bind a measured immutable ready descriptor; never edits published snapshots')
  .requiredOption('--media-id <uuid>', 'Exact media UUID; no scan or wildcard')
  .option('--apply', 'Apply the single-item repair; default is read-only')
  .option('--operator-user-id <uuid>', 'Existing active SUPER_ADMIN operator UUID, required for Apply/audit');
await program.parseAsync(process.argv);
try {
  await initializeDatabase(); initializeS3();
  const result = await repairNativePdf(program.opts<{ mediaId: string; apply?: boolean; operatorUserId?: string }>());
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status === 'STALE') process.exitCode = 2;
} catch (error) {
  // Dependency errors may contain endpoint or credential data; expose only a
  // stable safe category, never raw exceptions or presigned URLs.
  const code = (error as { code?: unknown })?.code;
  process.stderr.write(`${JSON.stringify({ status: 'FAIL', code: typeof code === 'string' ? code : 'NATIVE_PDF_REPAIR_FAILED' })}\n`);
  process.exitCode = 1;
} finally { await closeDatabase(); }
