import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ config: {
  NODE_ENV: 'test', MINIO_ENDPOINT: 'data.internal', MINIO_PORT: 9443,
  MINIO_USE_SSL: true, MINIO_REGION: 'us-east-1', MINIO_ACCESS_KEY: 'SyntheticSigningKey',
  MINIO_SECRET_KEY: 'SyntheticSigningSecret-OnlyForOfflineTests',
  MINIO_PUBLIC_ENDPOINT: 'https://devices.example.test:9444',
  MINIO_CMS_PUBLIC_ENDPOINT: undefined as string | undefined,
} }));
vi.mock('@/config', () => fixture);
vi.mock('@/observability/metrics', () => ({ observeS3Operation: (_name: string, action: () => Promise<unknown>) => action() }));

const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();

/** Independent check of the real SDK's host-bound AWS SigV4 URL. No network. */
function signatureIsValid(url: URL, method: 'GET' | 'PUT') {
  expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  const credential = url.searchParams.get('X-Amz-Credential')!.split('/');
  const scope = credential.slice(1).join('/');
  const query = [...url.searchParams].filter(([key]) => key !== 'X-Amz-Signature')
    .map(([key, value]) => [encode(key), encode(value)])
    .sort(([ak, av], [bk, bv]) => ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join('&');
  const canonical = `${method}\n${url.pathname}\n${query}\nhost:${url.host}\n\nhost\nUNSIGNED-PAYLOAD`;
  const signing = `AWS4-HMAC-SHA256\n${url.searchParams.get('X-Amz-Date')}\n${scope}\n${hash(canonical)}`;
  const key = hmac(hmac(hmac(hmac(`AWS4${fixture.config.MINIO_SECRET_KEY}`, credential[1]), credential[2]), credential[3]), credential[4]);
  return hmac(key, signing).toString('hex') === url.searchParams.get('X-Amz-Signature');
}

describe('actual recipient-specific S3 signing', () => {
  beforeEach(() => { vi.resetModules(); fixture.config.MINIO_CMS_PUBLIC_ENDPOINT = undefined; });
  afterEach(() => { vi.resetModules(); });

  it('preserves the unchanged shared gateway default for CMS and device GETs', async () => {
    const s3 = await import('./index'); s3.initializeS3();
    expect(s3.getS3ClientForAudience('cms')).toBe(s3.getS3ClientForAudience('device'));
    for (const audience of ['cms', 'device'] as const) {
      const url = new URL(await s3.getPresignedUrl('media-ready', 'owned/ready.pdf', { audience, responseContentType: 'application/pdf' }));
      expect(url.origin).toBe('https://devices.example.test:9444');
      expect(url.pathname).toBe('/media-ready/owned/ready.pdf');
      expect(url.searchParams.get('response-content-type')).toBe('application/pdf');
      expect(signatureIsValid(url, 'GET')).toBe(true);
    }
  });

  it('signs only CMS GETs for the separate same-origin gateway, retaining internal and device endpoints', async () => {
    fixture.config.MINIO_CMS_PUBLIC_ENDPOINT = 'http://localhost:5185';
    const s3 = await import('./index'); s3.initializeS3();
    const internal = await s3.getS3Client().config.endpoint!();
    expect(internal).toMatchObject({ protocol: 'https:', hostname: 'data.internal', port: 9443 });
    const cms = new URL(await s3.getPresignedUrl('media-ready', 'owned/ready.pdf', { audience: 'cms' }));
    const device = new URL(await s3.getPresignedUrl('media-ready', 'owned/ready.pdf', { audience: 'device' }));
    expect(cms.origin).toBe('http://localhost:5185');
    expect(device.origin).toBe('https://devices.example.test:9444');
    expect(signatureIsValid(cms, 'GET')).toBe(true);
    expect(signatureIsValid(device, 'GET')).toBe(true);
    const rewritten = new URL(device); rewritten.host = cms.host;
    expect(signatureIsValid(rewritten, 'GET')).toBe(false);
  });

  it('keeps CMS upload and multipart URL methods/hosts correctly signed without changing default device PUT', async () => {
    fixture.config.MINIO_CMS_PUBLIC_ENDPOINT = 'https://operators.example.test';
    const s3 = await import('./index'); s3.initializeS3();
    const cms = new URL(await s3.getPresignedPutUrl('media-staging', 'owned/upload.pdf', 900, 'cms'));
    const part = new URL(await s3.getPresignedUploadPartUrl({ bucket: 'media-staging', key: 'owned/upload.pdf', uploadId: 'owned-upload', partNumber: 1, audience: 'cms' }));
    const device = new URL(await s3.getPresignedPutUrl('device-screenshots', 'owned/screenshot.png'));
    for (const url of [cms, part]) {
      expect(url.origin).toBe('https://operators.example.test');
      expect(signatureIsValid(url, 'PUT')).toBe(true);
    }
    expect(device.origin).toBe('https://devices.example.test:9444');
    expect(signatureIsValid(device, 'PUT')).toBe(true);
  });

  it('does not retain a previous CMS override when clients are initialized again', async () => {
    fixture.config.MINIO_CMS_PUBLIC_ENDPOINT = 'https://operators.example.test';
    const s3 = await import('./index'); s3.initializeS3();
    expect(s3.getS3ClientForAudience('cms')).not.toBe(s3.getS3ClientForAudience('device'));
    fixture.config.MINIO_CMS_PUBLIC_ENDPOINT = undefined; s3.initializeS3();
    expect(s3.getS3ClientForAudience('cms')).toBe(s3.getS3ClientForAudience('device'));
  });
});
