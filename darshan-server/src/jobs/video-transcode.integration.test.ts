import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import ffmpeg from 'fluent-ffmpeg';
import { beforeAll, describe, expect, it } from 'vitest';
import { runVideoTranscode } from './video-transcode';

const area = process.env.DARSHAN_FFMPEG_FIXTURE_DIR;
const binary = process.env.DARSHAN_FFMPEG_FIXTURE_BINARY;
const probe = process.env.DARSHAN_FFPROBE_FIXTURE_BINARY;
const actual = area && binary && probe ? describe : describe.skip;
actual('actual offline screen-video encoding (no application worker/database)', () => {
  const tag = randomUUID();
  let odd: string;
  const run = (args: string[]) => execFileSync(binary!, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe' });
  const inspect = (file: string) => JSON.parse(execFileSync(probe!, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }));
  beforeAll(() => {
    ffmpeg.setFfmpegPath(binary!); ffmpeg.setFfprobePath(probe!);
    odd = path.join(area!, `${tag}-accepted-odd.mp4`);
    // MP4/video-mp4 is explicitly allowed by the real CMS/backend upload
    // policy. MPEG-4 Part2 supports this legitimate odd-sized yuv420p input.
    run(['-f', 'lavfi', '-i', 'testsrc=size=321x239:rate=5', '-t', '1', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-threads', '1', odd]);
  });
  it('reproduces the old encoder failure on an accepted MP4 input, then produces decoded even H264/yuv420p without stretching', async () => {
    const source = inspect(odd).streams.find((v: { codec_type: string }) => v.codec_type === 'video');
    expect(source).toMatchObject({ width: 321, height: 239, codec_name: 'mpeg4', pix_fmt: 'yuv420p' });
    let oldFailure = '';
    try { run(['-i', odd, '-preset', 'slower', '-crf', '20', '-b:a', '192k', '-vcodec', 'libx264', '-acodec', 'aac', '-movflags', 'faststart', path.join(area!, `${tag}-old.mp4`)]); }
    catch (error) { oldFailure = String((error as { stderr: Buffer }).stderr); }
    expect(oldFailure).toContain('width not divisible by 2');
    const output = path.join(area!, `${tag}-fixed.mp4`);
    const result = await runVideoTranscode(odd, output, { quality: 'high', targetFormat: 'mp4' }, 'unused');
    expect(result).toMatchObject({ width: 322, height: 240, duration_seconds: 1 });
    const ready = inspect(output).streams.find((v: { codec_type: string }) => v.codec_type === 'video');
    expect(ready).toMatchObject({ width: 322, height: 240, codec_name: 'h264', pix_fmt: 'yuv420p' });
    run(['-i', output, '-f', 'null', '-']); // Actual decode, not file presence.
  });
  it('preserves even geometry and reflects normal display rotation in delivered metadata', async () => {
    const base = path.join(area!, `${tag}-even.mp4`), rotated = path.join(area!, `${tag}-rotated.mp4`);
    run(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=5', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', base]);
    run(['-i', base, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', rotated]);
    expect(await runVideoTranscode(base, path.join(area!, `${tag}-even-ready.mp4`), { quality: 'high', targetFormat: 'mp4' }, 'unused')).toMatchObject({ width: 320, height: 240 });
    expect(await runVideoTranscode(rotated, path.join(area!, `${tag}-rotated-ready.mp4`), { quality: 'high', targetFormat: 'mp4' }, 'unused')).toMatchObject({ width: 240, height: 320 });
  });
  it('continues rejecting corrupt inputs instead of concealing decoder failures', async () => {
    const input = path.join(area!, `${tag}-corrupt.mp4`);
    await fs.writeFile(input, 'deliberately invalid disposable video fixture');
    await expect(runVideoTranscode(input, path.join(area!, `${tag}-corrupt-output.mp4`), { quality: 'high', targetFormat: 'mp4' }, 'unused')).rejects.toBeTruthy();
  });
});
