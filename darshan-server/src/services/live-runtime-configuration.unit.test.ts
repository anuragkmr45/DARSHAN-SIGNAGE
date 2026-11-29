import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const fixture = vi.hoisted(() => ({ enabled: true, directory: '', ca: undefined as string | undefined }));
vi.mock('@/config', async original => {
  const actual = await original<typeof import('@/config')>();
  return { ...actual, config: { ...actual.config, get DARSHAN_LIVE_RUNTIME_ENABLED() { return fixture.enabled; },
    get DARSHAN_LIVE_AUTHORITY_FILE() { return path.join(fixture.directory, 'authority'); },
    DARSHAN_LIVE_MEDIA_CONTROL_URL: 'https://media.example.test:4443',
    get DARSHAN_LIVE_MEDIA_CONTROL_SECRET_FILE() { return path.join(fixture.directory, 'control'); },
    get DARSHAN_LIVE_MEDIA_CA_CERT_PATH() { return fixture.ca; },
    DARSHAN_LIVE_NODE_WITNESS_SECRET_FILE: undefined, DEVICE_DESIRED_STATE_ENABLED: true, COMMAND_OUTBOX_WRITE_ENABLED: true } };
});
beforeEach(async () => {
  vi.resetModules(); fixture.enabled = true; fixture.ca = undefined;
  fixture.directory = await mkdtemp(path.join(tmpdir(), 'darshan-owned-live-config-'));
  await writeFile(path.join(fixture.directory, 'authority'), JSON.stringify({ version: 1, epoch_id: randomUUID(), authority_secret: Buffer.alloc(32, 4).toString('base64url') }), { mode: 0o600 });
  await writeFile(path.join(fixture.directory, 'control'), 'owned-good-control-secret-'.repeat(2), { mode: 0o600 });
});
afterEach(async () => { await rm(fixture.directory, { recursive: true, force: false }); });
it.each(['missing', 'short', 'multiline', 'symlink', 'public-mode', 'invalid-ca'])('refuses enabled startup with %s media configuration before opening services', async kind => {
  const control = path.join(fixture.directory, 'control');
  if (kind === 'missing') await rm(control);
  if (kind === 'short') await writeFile(control, 'short');
  if (kind === 'multiline') await writeFile(control, 'a'.repeat(40) + '\n' + 'b'.repeat(40));
  if (kind === 'symlink') { await rm(control); await symlink(path.join(fixture.directory, 'authority'), control); }
  if (kind === 'public-mode') await chmod(control, 0o644);
  if (kind === 'invalid-ca') { fixture.ca = path.join(fixture.directory, 'ca.pem'); await writeFile(fixture.ca, 'not a certificate'); }
  const { initializeLiveAuthorityEpoch } = await import('./live-authority-epoch');
  expect(initializeLiveAuthorityEpoch).toThrowError(expect.objectContaining({ code: 'LIVE_AUTHORITY_UNAVAILABLE' }));
});
it('accepts protected enabled configuration without exposing secrets and keeps disabled legacy/ordinary startup independent', async () => {
  const { initializeLiveAuthorityEpoch, requireLiveAuthorityEpoch } = await import('./live-authority-epoch');
  expect(initializeLiveAuthorityEpoch).not.toThrow(); expect(requireLiveAuthorityEpoch().epoch_id).toMatch(/^[a-f0-9-]{36}$/);
  fixture.enabled = false; await rm(path.join(fixture.directory, 'control'));
  expect(initializeLiveAuthorityEpoch).not.toThrow();
  expect(requireLiveAuthorityEpoch).toThrowError(expect.objectContaining({ code: 'LIVE_RUNTIME_DISABLED' }));
});
