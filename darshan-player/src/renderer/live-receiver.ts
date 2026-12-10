import { LogLevel, Room, RoomEvent, Track, setLogLevel } from 'livekit-client'
import type { RemoteParticipant, RemoteTrack, RemoteTrackPublication } from 'livekit-client'
import type { LiveReceiverBridge, LiveReceiverGrant, LiveReceiverObservation } from '../common/live-runtime'
import { LiveReceiverLeaseClock } from './live-receiver-lease'
import { isLiveVideoHealthy } from './live-video-health'
declare global { interface Window { liveReceiver: LiveReceiverBridge } }
setLogLevel(LogLevel.silent)
const stage = (code: string): void => { console.info(`DARSHAN_LIVE_RX_STAGE:${code}`) }
const video = document.getElementById('live-video') as HTMLVideoElement
let grant: LiveReceiverGrant | null = null
let room: Room | undefined
let disposed = false
let activated = false
let firstFrame = false
let videoTrack: MediaStreamTrack | undefined
let releaseVideoHealth: (() => void) | undefined
let heartbeat: ReturnType<typeof setInterval> | undefined
let leaseClock: LiveReceiverLeaseClock | undefined
const tracks = new Set<RemoteTrack>()
const audio = new Map<RemoteTrack, HTMLMediaElement | undefined>()
function current(): boolean { return !disposed && leaseClock?.isAuthorized() === true }
function report(kind: LiveReceiverObservation['kind']): void { if (grant && !disposed && (current() || ['failed', 'disconnected'].includes(kind))) window.liveReceiver.report({ view_epoch: grant.view_epoch, kind }) }
function cleanup(): void {
  if (disposed) return
  disposed = true
  releaseVideoHealth?.(); releaseVideoHealth = undefined
  leaseClock?.stop()
  if (heartbeat) clearInterval(heartbeat)
  for (const element of audio.values()) if (element) { element.pause(); element.srcObject = null; element.remove() }
  audio.clear(); video.pause(); video.srcObject = null
  video.style.display = 'none'
  const unavailable = document.getElementById('live-unavailable')
  if (unavailable) unavailable.style.display = 'grid'
  for (const track of tracks) { track.detach(); track.stop() }
  tracks.clear(); void room?.disconnect(true)
}
function fail(kind: 'failed' | 'disconnected', reason: string): void {
  if (disposed) return
  stage(reason)
  report(kind); cleanup()
}
function allowed(publication: RemoteTrackPublication, participant: RemoteParticipant): boolean {
  if (!current() || participant.identity !== grant?.presenter_participant_id) return false
  return publication.source === Track.Source.ScreenShare ||
    (publication.source === Track.Source.Microphone && grant.microphone) ||
    (publication.source === Track.Source.ScreenShareAudio && grant.screen_share_audio)
}
function subscribe(publication: RemoteTrackPublication, participant: RemoteParticipant): void {
  const permitted = !disposed && allowed(publication, participant)
  publication.setSubscribed(permitted)
  if (permitted) stage('SUBSCRIBE_REQUESTED')
}
function playAudio(track: RemoteTrack): void {
  if (!firstFrame || !activated || !current() || audio.get(track)) return
  const element = track.attach()
  element.autoplay = true; audio.set(track, element); document.body.appendChild(element)
  void element.play().then(() => { if (!disposed && activated) report('audio-ready') }).catch(() => report('audio-degraded'))
}
window.liveReceiver.onActivate(() => {
  if (!current() || !firstFrame) return
  activated = true
  for (const track of audio.keys()) playAudio(track)
})
async function start(): Promise<void> {
  stage('RECEIVER_START')
  // Windows can block synchronously while first creating a native peer and
  // its codecs. Prepare without credentials, signaling or media capture before
  // requesting authority; that work must not consume an issued renderer lease.
  // The main process still enforces its original connecting deadline.
  let preparationPeer: RTCPeerConnection | undefined
  try {
    preparationPeer = new RTCPeerConnection({ iceServers: [] })
    preparationPeer.addTransceiver('audio', { direction: 'recvonly' })
    preparationPeer.addTransceiver('video', { direction: 'recvonly' })
  } finally {
    preparationPeer?.close()
  }
  if (disposed) return
  const started = performance.now()
  grant = await window.liveReceiver.grant()
  if (!grant || disposed) { if (!disposed) stage('GRANT_UNAVAILABLE'); cleanup(); return }
  stage('GRANT_ACCEPTED')
  leaseClock = new LiveReceiverLeaseClock({ viewEpoch: grant.view_epoch, request: () => window.liveReceiver.lease(), expired: reason => fail('failed', reason) })
  leaseClock.start(started, grant.lease_remaining_ms)
  if (!current()) { cleanup(); return }
  room = new Room({ adaptiveStream: false, dynacast: false, reconnectPolicy: { nextRetryDelayInMs: () => null } })
  room.on(RoomEvent.SignalConnected, () => stage('SIGNAL_JOINED'))
  room.on(RoomEvent.ConnectionStateChanged, state => { if (state === 'connected') stage('ROOM_CONNECTED') })
  room.on(RoomEvent.TrackPublished, (publication, participant) => { stage('TRACK_PUBLISHED'); subscribe(publication, participant) })
  room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
    stage('TRACK_SUBSCRIBED')
    if (disposed || !allowed(publication, participant)) { publication.setSubscribed(false); track.detach(); return }
    tracks.add(track)
    if (track.kind === Track.Kind.Video && publication.source === Track.Source.ScreenShare) {
      releaseVideoHealth?.()
      const nativeTrack = track.mediaStreamTrack
      videoTrack = nativeTrack
      let decoded = false
      const reportVideoHealth = (): void => {
        if (decoded && firstFrame && current() && videoTrack === nativeTrack && tracks.has(track) && isLiveVideoHealthy(video, nativeTrack)) report('media-healthy')
      }
      // Native unmute can be brief between low-rate screen-share frames. A
      // fixed1s poll alone may miss every healthy period and falsely expire
      // the unchanged5s media deadline. Report the actual healthy transition.
      nativeTrack.addEventListener('unmute', reportVideoHealth)
      video.addEventListener('playing', reportVideoHealth)
      releaseVideoHealth = () => {
        nativeTrack.removeEventListener('unmute', reportVideoHealth)
        video.removeEventListener('playing', reportVideoHealth)
      }
      track.attach(video); video.muted = true; video.playsInline = true
      const confirmDecodedFrame = (): void => {
        if (!current() || videoTrack !== nativeTrack || !tracks.has(track) || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth <= 0 || video.videoHeight <= 0) return
        decoded = true
        if (!firstFrame) { firstFrame = true; report('first-frame') }
      }
      // The receiver view stays hidden behind the fallback until a decoded
      // frame is ready. Chromium need not composite a hidden view, so a video
      // frame callback alone can leave the fallback on screen indefinitely.
      video.addEventListener('loadeddata', () => { stage('VIDEO_LOADED_DATA'); confirmDecodedFrame() }, { once: true })
      video.addEventListener('loadedmetadata', () => stage('VIDEO_METADATA'), { once: true })
      video.addEventListener('playing', () => stage('VIDEO_PLAYING'), { once: true })
      video.addEventListener('waiting', () => stage('VIDEO_WAITING'), { once: true })
      video.requestVideoFrameCallback(() => {
        stage('FRAME_CALLBACK')
        confirmDecodedFrame()
      })
      void video.play().then(() => stage('VIDEO_PLAY_STARTED')).catch(() => fail('failed', 'VIDEO_PLAY_FAILED'))
    } else if (track.kind === Track.Kind.Audio && publication.source !== Track.Source.ScreenShare) {
      audio.set(track, undefined); playAudio(track)
    } else { publication.setSubscribed(false); track.detach() }
  })
  room.on(RoomEvent.TrackUnsubscribed, track => {
    stage(disposed ? 'TRACK_UNSUBSCRIBED_AFTER_DISPOSAL' : 'TRACK_UNSUBSCRIBED')
    if (disposed) return
    tracks.delete(track)
    const element = audio.get(track)
    if (element) { element.pause(); element.srcObject = null; element.remove() }
    audio.delete(track)
    if (track.kind === Track.Kind.Video) fail('disconnected', 'VIDEO_UNSUBSCRIBED')
    else report('audio-degraded')
  })
  room.on(RoomEvent.ParticipantDisconnected, participant => { if (participant.identity === grant?.presenter_participant_id) fail('disconnected', 'PRESENTER_DISCONNECTED') })
  room.on(RoomEvent.Reconnecting, () => fail('disconnected', 'ROOM_RECONNECTING'))
  room.on(RoomEvent.SignalReconnecting, () => fail('disconnected', 'SIGNAL_RECONNECTING'))
  room.on(RoomEvent.Disconnected, () => fail('disconnected', 'ROOM_DISCONNECTED'))
  // Initial release uses direct private-LAN ICE. Never fall back to public
  // STUN/TURN; routed/private TURN is an explicit later deployment gate.
  await room.connect(grant.signaling.url, grant.signaling.ticket, { autoSubscribe: false, maxRetries: 0, rtcConfig: { iceServers: [] } })
  stage('SIGNAL_CONNECTED')
  if (!current()) { cleanup(); await room.disconnect(true); return }
  report('connected')
  heartbeat = setInterval(() => {
    report('heartbeat')
    if (firstFrame && isLiveVideoHealthy(video, videoTrack)) report('media-healthy')
  }, 1000)
  for (const participant of room.remoteParticipants.values()) for (const publication of participant.trackPublications.values()) subscribe(publication, participant)
}
window.addEventListener('beforeunload', () => { if (!disposed) stage('DISPOSE_BEFORE_UNLOAD'); cleanup() })
void start().catch(() => fail('failed', 'CONNECT_FAILED'))
