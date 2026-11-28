import path from 'path';

type MediaRecord = {
  id: string;
  name: string;
  display_name?: string | null;
  type?: string | null;
  status?: string | null;
  status_reason?: string | null;
  source_bucket?: string | null;
  source_object_key?: string | null;
  source_content_type?: string | null;
  source_size?: number | null;
  source_url?: string | null;
  ready_object_id?: string | null;
  thumbnail_object_id?: string | null;
  duration_seconds?: number | null;
  width?: number | null;
  height?: number | null;
  page_count?: number | null;
  created_by?: string | null;
  created_at?: Date | string | null;
  updated_at?: Date | string | null;
};

type SerializeMediaOptions = {
  ready_reference_status?: 'FROZEN' | 'FROZEN_UNAVAILABLE' | 'LEGACY_UNKNOWN';
  status?: string | null;
  status_reason?: string | null;
  content_type?: string | null;
  source_content_type?: string | null;
  size?: number | null;
  ready_object_id?: string | null;
  ready_object_sha256?: string | null;
  ready_object_created_at?: Date | string | null;
};

const trimToUndefined = (value?: string | null) => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const humanizeMediaFilename = (filename: string) => {
  const basename = path.basename(filename).replace(/\.[^.]+$/, '');
  const normalized = basename
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || path.basename(filename);
};

export const deriveMediaDisplayName = (displayName: string | undefined | null, filename: string) =>
  trimToUndefined(displayName) ?? humanizeMediaFilename(filename);

export const sanitizeStorageFilename = (filename: string) =>
  path
    .basename(filename)
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_');

const toIso = (value?: Date | string | null) => {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : value;
};

export const serializeMediaRecord = (
  media: MediaRecord,
  mediaUrl?: string | null,
  options?: SerializeMediaOptions
) => {
  const displayName = trimToUndefined(media.display_name) ?? media.name;
  const contentType = options?.content_type ?? media.source_content_type;
  const sourceContentType = options?.source_content_type ?? media.source_content_type;
  const size = options?.size ?? media.source_size;
  const isWebpage = (media.type ?? '').toUpperCase() === 'WEBPAGE';
  const playableMediaUrl = isWebpage ? null : mediaUrl ?? null;
  // This is the delivered READY representation, which may differ from its
  // uploaded source (for example Office -> PDF). Never infer a source digest.
  const readySha256 = !isWebpage && typeof options?.ready_object_sha256 === 'string' && /^[0-9a-f]{64}$/i.test(options.ready_object_sha256)
    ? options.ready_object_sha256.toLowerCase() : undefined;

  return {
    id: media.id,
    name: displayName,
    display_name: displayName,
    filename: media.name,
    type: media.type ?? undefined,
    status: options?.status ?? media.status ?? undefined,
    status_reason: options?.status_reason ?? media.status_reason ?? undefined,
    content_type: contentType ?? undefined,
    source_bucket: media.source_bucket ?? undefined,
    source_object_key: media.source_object_key ?? undefined,
    source_content_type: sourceContentType ?? undefined,
    source_size: media.source_size ?? undefined,
    source_url: null,
    size: typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : undefined,
    sha256: readySha256,
    ready_object_id: options?.ready_object_id ?? media.ready_object_id ?? undefined,
    ready_object_sha256: readySha256,
    ready_object_created_at: toIso(options?.ready_object_created_at),
    ready_reference_status: options?.ready_reference_status,
    thumbnail_object_id: media.thumbnail_object_id ?? undefined,
    duration_seconds: media.duration_seconds ?? undefined,
    width: media.width ?? undefined,
    height: media.height ?? undefined,
    page_count: media.page_count ?? null,
    created_by: media.created_by ?? undefined,
    created_at: toIso(media.created_at),
    updated_at: toIso(media.updated_at),
    media_url: playableMediaUrl,
    fallback_media_url: null,
    fallback_media_revision: null,
    fallback_media_sha256: null,
    fallback_media_captured_at: null,
    webpage_preview_refresh_status: null,
    webpage_preview_last_error: null,
  };
};
