import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { beginDeploymentRun, inspectDeploymentRun, markDeploymentStep } from './deployment-run-state';

const connectionString = process.env.DARSHAN_DEPLOYMENT_TEST_DATABASE_URL;

describe.skipIf(!connectionString)('deployment progress on actual PostgreSQL', () => {
  it('marks all INSTALL boundaries, binds the artifact identity and records terminal completion', async () => {
    const url = new URL(connectionString!);
    if (!url.pathname.endsWith('_test')) throw new Error('Dedicated owned _test database required');
    const ca = process.env.DARSHAN_DEPLOYMENT_TEST_CA;
    const client = new Client({ connectionString, ...(ca ? { ssl: { ca: fs.readFileSync(ca, 'utf8'), rejectUnauthorized: true } } : {}) });
    const schema = `deployment_review_${randomUUID().replaceAll('-', '')}`;
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      const identity = { releaseId: 'owned-native-postgres-regression', siteName: 'owned-review', manifestSha256: 'a'.repeat(64) };
      const c = client as unknown as PoolClient;
      await beginDeploymentRun(c, { ...identity, mode: 'INSTALL' });
      await expect(markDeploymentStep(c, { ...identity, manifestSha256: 'b'.repeat(64), step: 'MIGRATIONS_APPLIED' }))
        .rejects.toMatchObject({ code: 'DEPLOYMENT_RUN_NOT_RUNNING' });
      await expect(markDeploymentStep(c, { ...identity, step: 'BACKEND_READY' }))
        .rejects.toMatchObject({ code: 'DEPLOYMENT_STEP_OUT_OF_ORDER' });
      for (const step of ['MIGRATIONS_APPLIED', 'BOOTSTRAP_COMPLETE', 'BACKEND_READY', 'BACKEND_ACCEPTED']) {
        const run = await markDeploymentStep(c, { ...identity, step });
        expect(run.last_step).toBe(step);
        expect(run.status).toBe('RUNNING');
        expect(run.completed_at).toBeNull();
      }
      await expect(markDeploymentStep(c, { ...identity, step: 'FULL_ACCEPTANCE_COMPLETE' }))
        .rejects.toMatchObject({ code: 'DEPLOYMENT_COMPLETION_INVALID' });
      const complete = await markDeploymentStep(c, { ...identity, step: 'FULL_ACCEPTANCE_COMPLETE', complete: true });
      expect(complete.status).toBe('COMPLETE');
      expect(complete.completed_at).toBeInstanceOf(Date);
      expect((await inspectDeploymentRun(c, identity.releaseId))?.status).toBe('COMPLETE');
      await expect(beginDeploymentRun(c, { ...identity, mode: 'INSTALL' }))
        .rejects.toMatchObject({ code: 'DEPLOYMENT_ALREADY_COMPLETE' });
    } finally {
      await client.query('SET search_path TO public');
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  }, 30_000);
});
