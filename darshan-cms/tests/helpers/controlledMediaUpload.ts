import type { Page } from '@playwright/test';

/** Real browser upload controller/XHR against a stateful controlled HTTP contract. */
export async function installControlledMediaUpload(page: Page, onComplete: (media: any) => void) {
  const id = '77777777-7777-4777-8777-777777777777';
  const sessionId = '88888888-8888-4888-8888-888888888888';
  const writes: string[] = [];
  let media: any;
  const requests: Array<{ method: string; path: string; body?: unknown; bytes?: string }> = [];
  await page.route('**/api/v1/media/upload-policy', route => route.fulfill({ json: {
    max_bytes: 10_000_000, max_mb: 10, multipart_threshold_bytes: 5_000_000,
    part_size_bytes: 5_000_000, multipart_concurrency: 3, allowed_mime_types: ['application/pdf'],
  } }));
  await page.route('**/api/v1/media/uploads', route => {
    writes.push('create');
    const body = route.request().postDataJSON();
    requests.push({ method: route.request().method(), path: new URL(route.request().url()).pathname, body });
    media = { id, name: body.display_name || body.filename, filename: body.filename, type: 'DOCUMENT',
      content_type: 'application/pdf', source_content_type: 'application/pdf', status: 'READY', size: body.size, media_url: null };
    return route.fulfill({ json: { session_id: sessionId, media_id: id, state: 'ACTIVE', strategy: 'single',
      expires_at: '2099-01-01T00:00:00Z', part_size: null, part_count: 1, uploaded_parts: [],
      upload_url: `${new URL(route.request().url()).origin}/controlled-upload-storage`, media: null } });
  });
  await page.route('**/controlled-upload-storage', route => {
    writes.push('storage');
    requests.push({ method: route.request().method(), path: new URL(route.request().url()).pathname, bytes: route.request().postDataBuffer()?.toString('base64') });
    return route.fulfill({ status: 200, headers: { ETag: '"controlled-upload"' } });
  });
  await page.route(`**/api/v1/media/uploads/${sessionId}/complete`, route => {
    writes.push('complete');
    requests.push({ method: route.request().method(), path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    onComplete(media);
    return route.fulfill({ json: { session_id: sessionId, media_id: id, state: 'COMPLETED', strategy: 'single',
      expires_at: '2099-01-01T00:00:00Z', part_size: null, part_count: 1, uploaded_parts: [], media } });
  });
  await page.route(`**/api/v1/media/${id}`, route => route.fulfill({ json: media }));
  return { writes, requests, id, sessionId };
}
