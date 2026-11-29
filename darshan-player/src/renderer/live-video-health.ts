/** Decoded-frame readiness and ongoing media health are independent of renderer
 * liveness. Screen shares may legitimately keep one frame for many minutes. */
export function isLiveVideoHealthy(video: Pick<HTMLVideoElement, 'readyState' | 'videoWidth' | 'videoHeight' | 'paused' | 'ended' | 'error'>,
  track: Pick<MediaStreamTrack, 'readyState' | 'muted'> | undefined): boolean {
  return Boolean(track && track.readyState === 'live' && !track.muted && !video.error && !video.ended && !video.paused &&
    video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)
}
