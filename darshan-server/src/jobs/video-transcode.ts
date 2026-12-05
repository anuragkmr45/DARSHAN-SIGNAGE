import ffmpeg from 'fluent-ffmpeg';

export type ScreenVideoEncoding = { targetFormat: 'mp4' | 'webm' | 'hls'; quality: 'low' | 'medium' | 'high' };
const QUALITY_OPTIONS = {
  low: ['-preset', 'veryfast', '-crf', '30', '-b:a', '96k'],
  medium: ['-preset', 'fast', '-crf', '24', '-b:a', '128k'],
  high: ['-preset', 'slower', '-crf', '20', '-b:a', '192k'],
};

/** Keep every source pixel, adding at most one border pixel per dimension.
 * Do not stretch/crop odd-sized inputs or rely on their inherited chroma
 * format: screen-ready H.264 must be even-sized yuv420p. FFmpeg's normal
 * autorotation runs before this filter. */
export const SCREEN_VIDEO_PADDING = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';

export async function runVideoTranscode(inputPath: string, outputPath: string, options: ScreenVideoEncoding, segmentTemplate: string) {
  await new Promise<void>((resolve, reject) => {
    const command = ffmpeg(inputPath).outputOptions([...(QUALITY_OPTIONS[options.quality] ?? QUALITY_OPTIONS.medium)])
      .videoFilters(SCREEN_VIDEO_PADDING).outputOptions(['-pix_fmt', 'yuv420p']);
    if (options.targetFormat === 'hls') {
      command.videoCodec('libx264').audioCodec('aac').format('hls').outputOptions([
        '-hls_time', '6', '-hls_list_size', '0', '-hls_playlist_type', 'vod', '-hls_segment_filename', segmentTemplate,
      ]);
    } else if (options.targetFormat === 'webm') {
      command.videoCodec('libvpx-vp9').audioCodec('libopus').format('webm');
    } else {
      command.videoCodec('libx264').audioCodec('aac').format('mp4').outputOptions(['-movflags', 'faststart']);
    }
    command.output(outputPath).on('end', () => resolve()).on('error', error => reject(error)).run();
  });
  // Persist the delivered representation's real dimensions/duration, rather
  // than source/browser metadata that may predate padding or autorotation.
  return inspectEncodedVideo(outputPath);
}

export async function inspectEncodedVideo(file: string) {
  const metadata = await new Promise<ffmpeg.FfprobeData>((resolve, reject) => {
    ffmpeg.ffprobe(file, (error, data) => error ? reject(error) : resolve(data));
  });
  const stream = metadata.streams.find(value => value.codec_type === 'video');
  const width = Number(stream?.width), height = Number(stream?.height);
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error('Encoded video is missing valid dimensions');
  }
  const duration = Number(metadata.format.duration ?? stream?.duration);
  return { width, height, ...(Number.isFinite(duration) && duration > 0 && duration < 2147483647 ? { duration_seconds: Math.ceil(duration) } : {}) };
}
