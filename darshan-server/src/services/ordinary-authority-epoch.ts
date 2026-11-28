import { constants, openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '@/config';
import { getDatabase, type DbExecutor } from '@/db';
import { AppError } from '@/utils/app-error';

const witnessSchema = z.object({ version: z.literal(1), deployment_id: z.string().min(1).max(255),
  generation: z.string().regex(/^(0|[1-9][0-9]*)$/).refine(v => BigInt(v) <= 9223372036854775807n),
  epoch: z.string().uuid().transform(v => v.toLowerCase()),
}).strict();
export type OrdinaryAuthorityIdentity = Pick<z.infer<typeof witnessSchema>, 'deployment_id' | 'generation' | 'epoch'>;
type WitnessRead = { bytes: Buffer; identity: string };
function unavailable(message = 'Ordinary playback authority is unavailable.'): AppError {
  return new AppError({ statusCode: 503, code: 'PLAYBACK_AUTHORITY_UNAVAILABLE', message });
}

export function readProtectedOrdinaryWitness(file: string): WitnessRead {
  let fd: number | undefined;
  try {
    if (!isAbsolute(file) || !constants.O_NOFOLLOW) throw new Error('No protected absolute no-follow path');
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = fstatSync(fd), named = lstatSync(file);
    if (!before.isFile() || named.isSymbolicLink() || before.uid !== 0 || (before.mode & 0o022) !== 0 ||
        before.dev !== named.dev || before.ino !== named.ino || before.size < 1 || before.size > 4096) throw new Error('Witness file policy');
    const buffer = Buffer.alloc(4097);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    const bytes = buffer.subarray(0, length);
    const after = fstatSync(fd), namedAfter = lstatSync(file);
    if (bytes.length > 4096 || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mode !== after.mode || before.uid !== after.uid || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        namedAfter.isSymbolicLink() || after.dev !== namedAfter.dev || after.ino !== namedAfter.ino) throw new Error('Witness changed during read');
    return { bytes, identity: `${after.dev}:${after.ino}:${after.mode}:${after.uid}:${createHash('sha256').update(bytes).digest('hex')}` };
  } catch { throw unavailable('Playback authority witness is missing, unsafe or unreadable.'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

export class OrdinaryAuthorityEpochGuard {
  private fingerprint: string;
  private identity: OrdinaryAuthorityIdentity;
  private invalid = false;
  constructor(private readonly file: string, private readonly reader: (file: string) => WitnessRead = readProtectedOrdinaryWitness) {
    const first = reader(file);
    this.fingerprint = first.identity;
    try {
      const { version: _version, ...identity } = witnessSchema.parse(JSON.parse(first.bytes.toString('utf8')));
      this.identity = identity;
    } catch { throw unavailable('Playback authority witness has invalid identity fields.'); }
  }
  current(): OrdinaryAuthorityIdentity {
    if (this.invalid) throw unavailable('Playback authority witness changed; drain and restart this process after recovery reconciliation.');
    try {
      if (this.reader(this.file).identity !== this.fingerprint) throw new Error('Changed witness');
    } catch {
      this.invalid = true;
      throw unavailable('Playback authority witness changed; drain and restart this process after recovery reconciliation.');
    }
    return { ...this.identity };
  }
  async assertReady(tx: Pick<DbExecutor, 'execute'>): Promise<OrdinaryAuthorityIdentity> {
    const identity = this.current();
    try {
      const result = await tx.execute(sql`
        SELECT deployment_id, generation::text AS generation, epoch::text AS epoch
        FROM playback_authority_epochs WHERE singleton = true FOR SHARE
      `);
      const rows = (result as unknown as { rows: OrdinaryAuthorityIdentity[] }).rows;
      if (rows.length !== 1 || rows[0].deployment_id !== identity.deployment_id || rows[0].generation !== identity.generation || rows[0].epoch !== identity.epoch) {
        throw new Error('Witness/database generation mismatch');
      }
      this.current();
      return identity;
    } catch { throw unavailable('Playback authority witness does not match the active database generation.'); }
  }
}

let guard: OrdinaryAuthorityEpochGuard | undefined;
let selectedFile: string | undefined;
export function ordinaryAuthorityEnabled(): boolean { return Boolean(config.DARSHAN_PLAYBACK_AUTHORITY_FILE); }
export async function assertOrdinaryAuthorityReady(tx?: Pick<DbExecutor, 'execute'>): Promise<OrdinaryAuthorityIdentity> {
  const file = config.DARSHAN_PLAYBACK_AUTHORITY_FILE;
  if (!file) throw unavailable('Ordinary playback authority is not configured.');
  if (selectedFile && selectedFile !== file) throw unavailable('Playback authority path changed; restart after reconciliation.');
  guard ??= new OrdinaryAuthorityEpochGuard(file);
  selectedFile = file;
  return guard.assertReady(tx ?? getDatabase());
}
