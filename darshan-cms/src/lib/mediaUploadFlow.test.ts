import { ApiError, apiClient } from "@/api/apiClient";
import { mediaApi } from "@/api/domains/media";
import {
  getFriendlyUploadError,
  waitForMediaReady,
  MediaReadinessPendingError,
  sha256File,
  uploadMediaWithPresign,
  validateUploadFile,
  resolveUploadContentType,
  UploadHttpError,
  UploadPipelineError,
} from "@/lib/mediaUploadFlow";
import { maybeCompressForUpload } from "@/lib/mediaCompression";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/api/domains/media", () => ({
  mediaApi: {
    getUploadPolicy: vi.fn(),
    getById: vi.fn(),
    createUploadSession: vi.fn(),
    getUploadSession: vi.fn(),
    presignUploadParts: vi.fn(),
    completeUploadSession: vi.fn(),
  },
}));

vi.mock("@/lib/mediaCompression", () => ({
  maybeCompressForUpload: vi.fn(),
}));

const mockedMediaApi = vi.mocked(mediaApi);
const mockedCompress = vi.mocked(maybeCompressForUpload);

const originalXmlHttpRequest = globalThis.XMLHttpRequest;
const originalWindow = globalThis.window;

class MockXMLHttpRequest {
  static instances: MockXMLHttpRequest[] = [];
  static etag = '"part-etag"';

  status = 200;
  responseText = "";
  upload = { onprogress: null as ((event: ProgressEvent<EventTarget>) => void) | null };
  onerror: (() => void) | null = null;
  onload: (() => void) | null = null;
  getResponseHeader = vi.fn(() => MockXMLHttpRequest.etag);
  open = vi.fn();
  setRequestHeader = vi.fn();
  send = vi.fn((file: File) => {
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded: file.size,
      total: file.size,
    } as ProgressEvent<EventTarget>);
    this.onload?.();
  });

  constructor() {
    MockXMLHttpRequest.instances.push(this);
  }
}

const makeFile = (name: string, type: string, size: number) =>
  new File([new Uint8Array(size)], name, { type, lastModified: 1 });

const activeSingleSession = (mediaId: string, uploadUrl = "https://cms.test/media-staging/upload") => ({
  session_id: `session-${mediaId}`,
  media_id: mediaId,
  state: "ACTIVE" as const,
  strategy: "single" as const,
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  part_size: null,
  part_count: 0,
  uploaded_parts: [],
  upload_url: uploadUrl,
  media: null,
  failure_reason: null,
});

describe("uploadMediaWithPresign", () => {
  test.each([
    ["photo.jpg", "image/jpeg"], ["photo.jpeg", "image/jpeg"],
    ["photo.png", "image/png"], ["photo.webp", "image/webp"],
    ["clip.mp4", "video/mp4"], ["clip.mov", "video/quicktime"],
    ["report.pdf", "application/pdf"],
    ["slides.ppt", "application/vnd.ms-powerpoint"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["sheet.csv", "text/csv"], ["report.doc", "application/msword"],
    ["report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["sheet.xls", "application/vnd.ms-excel"],
    ["sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ])("normalizes %s to the server-supported MIME %s", (name, mimeType) => {
    const file = makeFile(name, "application/octet-stream", 1);
    expect(validateUploadFile(file)).toBeNull();
    expect(resolveUploadContentType(file)).toBe(mimeType);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    MockXMLHttpRequest.instances = [];
    MockXMLHttpRequest.etag = '"part-etag"';
    globalThis.XMLHttpRequest = MockXMLHttpRequest as unknown as typeof XMLHttpRequest;
    globalThis.window = undefined as typeof window;
    mockedMediaApi.getUploadPolicy.mockResolvedValue({
      max_bytes: 500 * 1024 * 1024,
      max_mb: 500,
      multipart_threshold_bytes: 100 * 1024 * 1024,
      part_size_bytes: 16 * 1024 * 1024,
      multipart_concurrency: 3,
      allowed_mime_types: [],
    });
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = originalXmlHttpRequest;
    globalThis.window = originalWindow;
    vi.unstubAllGlobals();
  });

  test.each([true, false])("creates, uploads, and completes a single-part session (native randomUUID available: %s)", async (nativeUuidAvailable) => {
    if (!nativeUuidAvailable) {
      // Model LAN HTTP: native UUID is absent, but cryptographic randomness remains available.
      vi.stubGlobal("crypto", {
        getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
      });
      expect(globalThis.crypto.randomUUID).toBeUndefined();
    }

    const originalFile = makeFile("poster.png", "image/png", 800_000);
    const compressedFile = makeFile("poster.webp", "image/webp", 220_000);

    mockedCompress.mockResolvedValue({
      file: compressedFile,
      didCompress: true,
      originalSize: originalFile.size,
      finalSize: compressedFile.size,
      width: 1920,
      height: 1440,
    });
    mockedMediaApi.createUploadSession.mockResolvedValue(activeSingleSession("media-1"));
    mockedMediaApi.completeUploadSession.mockResolvedValue({
      ...activeSingleSession("media-1"),
      state: "COMPLETED",
      media: {
      id: "media-1",
      filename: "poster.webp",
      content_type: "image/webp",
      media_url: "http://cdn/poster.webp",
      size: compressedFile.size,
      },
    });

    const onPrepared = vi.fn();
    const onProgress = vi.fn();

    const result = await uploadMediaWithPresign(originalFile, { onPrepared, onProgress });

    expect(mockedMediaApi.createUploadSession).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "poster.webp",
        display_name: "poster",
        content_type: "image/webp",
        size: 220_000,
        checksum_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    );
    expect(MockXMLHttpRequest.instances[0].send).toHaveBeenCalledWith(compressedFile);
    expect(mockedMediaApi.completeUploadSession).toHaveBeenCalledWith("session-media-1", {
      width: 1920,
      height: 1440,
      duration_seconds: undefined,
    });
    expect(onPrepared).toHaveBeenCalledWith({
      file: compressedFile,
      didCompress: true,
      originalSize: 800_000,
      finalSize: 220_000,
      width: 1920,
      height: 1440,
    });
    expect(onProgress).toHaveBeenCalledWith(100);
    expect(result.media.id).toBe("media-1");
    expect(result.finalSize).toBe(220_000);
  });

  test("passes through non-image file metadata unchanged", async () => {
    const file = makeFile("report.pdf", "application/pdf", 450_000);

    mockedCompress.mockResolvedValue({
      file,
      didCompress: false,
      originalSize: file.size,
      finalSize: file.size,
    });
    mockedMediaApi.createUploadSession.mockResolvedValue(activeSingleSession("media-2"));
    mockedMediaApi.completeUploadSession.mockResolvedValue({
      ...activeSingleSession("media-2"),
      state: "COMPLETED",
      media: {
      id: "media-2",
      filename: "report.pdf",
      content_type: "application/pdf",
      size: file.size,
      },
    });

    const result = await uploadMediaWithPresign(file);

    expect(mockedMediaApi.createUploadSession).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "report.pdf", display_name: "report", content_type: "application/pdf", size: 450_000 }),
      expect.any(String),
    );
    expect(mockedMediaApi.completeUploadSession).toHaveBeenCalledWith("session-media-2", {});
    expect(result.didCompress).toBe(false);
  });

  test("uses an accepted extension when the browser reports a generic MIME type", async () => {
    const file = makeFile("report.pdf", "application/octet-stream", 32);
    mockedCompress.mockImplementation(async (normalized) => ({
      file: normalized,
      didCompress: false,
      originalSize: normalized.size,
      finalSize: normalized.size,
    }));
    mockedMediaApi.createUploadSession.mockResolvedValue(activeSingleSession("media-generic"));
    mockedMediaApi.completeUploadSession.mockResolvedValue({
      ...activeSingleSession("media-generic"),
      state: "COMPLETED",
      media: { id: "media-generic", filename: "report.pdf", status: "READY" },
    });

    expect(validateUploadFile(file)).toBeNull();
    await uploadMediaWithPresign(file);

    expect(mockedCompress.mock.calls[0][0].type).toBe("application/pdf");
    expect(mockedMediaApi.createUploadSession).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "report.pdf", content_type: "application/pdf" }),
      expect.any(String),
    );
  });

  test("rejects unsupported extensions even when the browser supplies an accepted MIME", async () => {
    const file = makeFile("disguised.txt", "image/png", 12);
    expect(resolveUploadContentType(file)).toBeNull();
    expect(validateUploadFile(file)).toContain("Unsupported file type");
    await expect(uploadMediaWithPresign(file)).rejects.toMatchObject({ status: 415, stage: "policy" });
    expect(mockedCompress).not.toHaveBeenCalled();
  });

  test("stops before hashing when a current server policy excludes the prepared MIME type", async () => {
    const file = makeFile("report.pdf", "application/pdf", 32);
    mockedCompress.mockResolvedValue({ file, didCompress: false, originalSize: file.size, finalSize: file.size });
    mockedMediaApi.getUploadPolicy.mockResolvedValue({
      max_bytes: 500 * 1024 * 1024,
      max_mb: 500,
      multipart_threshold_bytes: 100 * 1024 * 1024,
      part_size_bytes: 16 * 1024 * 1024,
      multipart_concurrency: 3,
      allowed_mime_types: ["image/png"],
    });
    await expect(uploadMediaWithPresign(file)).rejects.toMatchObject({ status: 415, stage: "policy" });
    expect(mockedMediaApi.createUploadSession).not.toHaveBeenCalled();
  });

  test("rejects an oversized prepared file before hashing or session creation", async () => {
    const file = makeFile("too-large.mp4", "video/mp4", 11);
    mockedMediaApi.getUploadPolicy.mockResolvedValue({
      max_bytes: 10,
      max_mb: 0.00001,
      multipart_threshold_bytes: 5,
      part_size_bytes: 5,
      multipart_concurrency: 3,
      allowed_mime_types: [],
    });
    mockedCompress.mockResolvedValue({ file, didCompress: false, originalSize: file.size, finalSize: file.size });

    await expect(uploadMediaWithPresign(file)).rejects.toMatchObject({ status: 413, stage: "policy" });
    expect(mockedMediaApi.createUploadSession).not.toHaveBeenCalled();
  });

  test("resumes server-listed multipart state and uploads remaining parts with bounded part URLs", async () => {
    const file = makeFile("large.mp4", "video/mp4", 9);
    mockedCompress.mockResolvedValue({ file, didCompress: false, originalSize: file.size, finalSize: file.size });
    mockedMediaApi.createUploadSession.mockResolvedValue({
      session_id: "multipart-session",
      media_id: "media-multipart",
      state: "ACTIVE",
      strategy: "multipart",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      part_size: 5,
      part_count: 2,
      uploaded_parts: [{ part_number: 1, etag: '"already-uploaded"', size: 5 }],
      media: null,
      failure_reason: null,
    });
    mockedMediaApi.presignUploadParts.mockResolvedValue({
      session_id: "multipart-session",
      parts: [{ part_number: 2, upload_url: "https://cms.test/media-staging/part-2", expires_in: 900 }],
    });
    MockXMLHttpRequest.etag = '"newly-uploaded"';
    mockedMediaApi.completeUploadSession.mockResolvedValue({
      session_id: "multipart-session",
      media_id: "media-multipart",
      state: "COMPLETED",
      strategy: "multipart",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      part_size: 5,
      part_count: 2,
      uploaded_parts: [],
      media: { id: "media-multipart", filename: "large.mp4", content_type: "video/mp4", size: 9 },
      failure_reason: null,
    });

    const result = await uploadMediaWithPresign(file);

    expect(mockedMediaApi.presignUploadParts).toHaveBeenCalledWith("multipart-session", [2]);
    expect(MockXMLHttpRequest.instances).toHaveLength(1);
    expect(MockXMLHttpRequest.instances[0].send.mock.calls[0]?.[0].size).toBe(4);
    expect(mockedMediaApi.completeUploadSession).toHaveBeenCalledWith("multipart-session", {
      parts: [
        { part_number: 1, etag: '"already-uploaded"' },
        { part_number: 2, etag: '"newly-uploaded"' },
      ],
    });
    expect(result.media.id).toBe("media-multipart");
  });
});

describe("getFriendlyUploadError", () => {
  test("reports policy rejection without guessing which transport failed", () => {
    expect(getFriendlyUploadError(new ApiError({ status: 413, message: "too large" }))).toBe(
      "Upload rejected by an upstream HTTP gateway because its configured size limit was exceeded.",
    );
    expect(getFriendlyUploadError(new ApiError({ status: 415, message: "bad type" }))).toBe(
      "Upload failed: unsupported file type.",
    );
    expect(getFriendlyUploadError(new ApiError({ status: 403, message: "forbidden" }))).toBe(
      "Upload failed: you do not have permission to upload this file.",
    );
  });

  test("identifies the rejecting layer and preserves diagnostic metadata", () => {
    const failure = new UploadPipelineError(
      "part-upload",
      new UploadHttpError(413, "payload too large", "part-upload", "request-123", "ENTITY_TOO_LARGE"),
    );

    expect(failure).toMatchObject({
      status: 413,
      code: "ENTITY_TOO_LARGE",
      requestId: "request-123",
      retryable: false,
      remediation: "Start a new upload or contact an administrator with the reference code.",
    });
    expect(getFriendlyUploadError(failure)).toBe(
      "Upload rejected by the object-storage upload gateway because its configured size limit was exceeded. Stage: part-upload. Code: ENTITY_TOO_LARGE. Reference: request-123.",
    );
  });
});

describe("sha256File", () => {
  test("hashes incrementally across chunk boundaries", async () => {
    const file = new File([new TextEncoder().encode("abcdefghi")], "payload.bin");
    expect(await sha256File(file, 3)).toBe(
      "19cc02f26df43cc571bc9ed7b0c4d29224a3ec229529221725ef76d021c8326f",
    );
  });

  test("rejects invalid chunk sizes", async () => {
    await expect(sha256File(makeFile("payload.bin", "application/octet-stream", 1), 0)).rejects.toThrow(
      "Hash chunk size must be a positive safe integer.",
    );
  });
});


describe("readiness after a committed upload", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
  afterEach(() => { vi.useRealTimers(); });

  test("retries only transient GETs and observes READY without replaying completion", async () => {
    mockedMediaApi.getById.mockRejectedValueOnce(new ApiError({ status: 503, message: "Unavailable" }))
      .mockResolvedValueOnce({ id: "saved", status: "PROCESSING" })
      .mockResolvedValueOnce({ id: "saved", status: "READY" });
    const pending = waitForMediaReady("saved", { intervalMs: 10, timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(20);
    await expect(pending).resolves.toMatchObject({ id: "saved", status: "READY" });
    expect(mockedMediaApi.getById).toHaveBeenCalledTimes(3);
    expect(mockedMediaApi.createUploadSession).not.toHaveBeenCalled();
    expect(mockedMediaApi.completeUploadSession).not.toHaveBeenCalled();
  });

  test.each(["processing", "unavailable"])("%s at the observation bound stays pending, not failed", async (kind) => {
    if (kind === "processing") mockedMediaApi.getById.mockResolvedValue({ id: "saved", status: "PROCESSING" });
    else mockedMediaApi.getById.mockRejectedValue(new ApiError({ status: 408, message: "Read timed out" }));
    const pending = waitForMediaReady("saved", { intervalMs: 10, timeoutMs: 20 });
    const assertion = expect(pending).rejects.toBeInstanceOf(MediaReadinessPendingError);
    await vi.advanceTimersByTimeAsync(40);
    await assertion;
    expect(mockedMediaApi.completeUploadSession).not.toHaveBeenCalled();
  });

  test("a confirmed processing failure remains a failure", async () => {
    mockedMediaApi.getById.mockResolvedValue({ id: "saved", status: "FAILED", status_reason: "DOCUMENT_CONVERSION_FAILED" });
    await expect(waitForMediaReady("saved")).rejects.toMatchObject({ stage: "verification", message: "The server could not convert this document into a displayable PDF." });
  });

  test("a pending observer never reads the old media under a new session", async () => {
    mockedMediaApi.getById.mockResolvedValue({ id: "saved", status: "PROCESSING" });
    const pending = waitForMediaReady("saved", { intervalMs: 10, timeoutMs: 100 });
    const assertion = expect(pending).rejects.toThrow("The session changed");
    await vi.advanceTimersByTimeAsync(1);
    apiClient.invalidateSession();
    await vi.advanceTimersByTimeAsync(10);
    await assertion;
    expect(mockedMediaApi.getById).toHaveBeenCalledTimes(1);
  });

  test("an access denial is not retried as successful processing", async () => {
    mockedMediaApi.getById.mockRejectedValue(new ApiError({ status: 403, message: "Access denied" }));
    await expect(waitForMediaReady("saved")).rejects.toMatchObject({ status: 403 });
    expect(mockedMediaApi.getById).toHaveBeenCalledTimes(1);
  });
});
