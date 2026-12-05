import { describe, expect, it, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(() => ({ head: vi.fn(), sign: vi.fn(), objects: [] as any[] }));
vi.mock('@/db', async () => ({ schema: await import('@/db/schema'), getDatabase: () => executor }));
vi.mock('@/s3', () => ({ headObject: mocks.head, getPresignedUrl: mocks.sign }));
vi.mock('./media-permanent-delete', () => ({ MEDIA_PURGED: 'MEDIA_PURGED', MEDIA_PURGE_PENDING: 'MEDIA_PURGE_PENDING' }));
import { deletedMediaPreview } from './deleted-media-preview';
const executor: any = { select: () => ({ from: () => ({ where: async () => mocks.objects }) }) };
const media: any = { id: '11111111-1111-4111-8111-111111111111', name: 'Example', type: 'IMAGE', deleted_at: new Date(),
  source_bucket: 'media-source', source_object_key: 'owned.png', source_content_type: 'image/png' };
describe('privileged deleted media previews', () => {
  beforeEach(() => { mocks.objects = []; mocks.head.mockReset().mockResolvedValue({}); mocks.sign.mockReset().mockResolvedValue('https://cms.invalid/signed'); });
  it('signs source image for CMS for five minutes after protected lookup', async () => {
    expect((await deletedMediaPreview(media, executor)).preview_url).toBe('https://cms.invalid/signed');
    expect(mocks.sign).toHaveBeenCalledWith('media-source', 'owned.png', expect.objectContaining({ audience: 'cms', expiresIn: 300 }));
  });
  it('uses converted document READY bytes, and independently supplies video thumbnail', async () => {
    mocks.objects = [{ id: 'ready', bucket: 'media-ready', object_key: 'converted.pdf', content_type: 'application/pdf' },
      { id: 'thumbnail', bucket: 'media-thumbnails', object_key: 'thumbnail.jpg', content_type: 'image/jpeg' }];
    const result = await deletedMediaPreview({ ...media, type: 'DOCUMENT', source_content_type: 'application/msword', ready_object_id: 'ready', thumbnail_object_id: 'thumbnail' }, executor);
    expect(result.preview_url).toBeTruthy(); expect(result.thumbnail_url).toBeTruthy(); expect(result.content_type).toBe('application/pdf');
  });
  it('does not sign external HTML/WEBPAGE or unsupported source documents', async () => {
    expect((await deletedMediaPreview({ ...media, type: 'WEBPAGE' }, executor)).preview_url).toBeNull();
    expect((await deletedMediaPreview({ ...media, type: 'DOCUMENT', source_content_type: 'text/html' }, executor)).preview_url).toBeNull();
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('uses safe original MP4 when the ready object is an HLS manifest', async () => {
    mocks.objects = [{ id: 'ready', bucket: 'media-ready', object_key: 'video/ready.m3u8', content_type: 'application/vnd.apple.mpegurl' }];
    const result = await deletedMediaPreview({ ...media, type: 'VIDEO', ready_object_id: 'ready', source_content_type: 'video/mp4', source_object_key: 'owned.mp4' }, executor);
    expect(result.content_type).toBe('video/mp4');
    expect(mocks.sign).toHaveBeenCalledWith('media-source', 'owned.mp4', expect.objectContaining({ audience: 'cms', expiresIn: 300 }));
  });
  it('returns explicit unavailable for missing or unreachable objects without pretending restore succeeded', async () => {
    mocks.head.mockRejectedValue(new Error('missing'));
    const result = await deletedMediaPreview(media, executor);
    expect(result.preview_url).toBeNull(); expect(result.preview_unavailable_reason).toBe('PREVIEW_UNAVAILABLE');
  });
  it.each(['MEDIA_PURGE_PENDING', 'MEDIA_PURGED'])('never issues new previews after irreversible intent %s', async status_reason => {
    const result = await deletedMediaPreview({ ...media, status_reason }, executor);
    expect(result.preview_url).toBeNull(); expect(result.preview_unavailable_reason).toBe('PERMANENT_DELETE_REQUESTED');
    expect(mocks.head).not.toHaveBeenCalled(); expect(mocks.sign).not.toHaveBeenCalled();
  });
});
