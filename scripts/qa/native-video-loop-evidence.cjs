'use strict';

// Read-only evidence evaluation. Readiness snapshots alone cannot qualify a loop.
// Native looping seeks to zero and can briefly enter HAVE_METADATA while seeking.
// This check requires the corresponding lifecycle AND continuing frame callbacks.
const fs = require('node:fs');
const crypto = require('node:crypto');

function evaluateNativeVideoLoop(trace, { fps } = {}) {
  const result = {
    status: 'BLOCKED',
    scope: 'Tracked video native loop lifecycle and frame callback cadence only; current visible owner and physical pixels require separate evidence',
    physical_pixel_continuity: 'NOT RUN',
    failures: [],
  };
  const fail = reason => { if (!result.failures.includes(reason)) result.failures.push(reason); };
  const interruption = row => ['error', 'emptied', 'abort', 'ended', 'pause', 'stalled'].includes(row?.reason);
  if (trace?.status === 'COLLECTED' && ((Array.isArray(trace.errors) && trace.errors.length) ||
      (Array.isArray(trace.events) && trace.events.some(interruption)))) fail('MEDIA_ERROR_OR_INTERRUPTION');
  // Missing cadence data must not erase a failure that was actually observed.
  if (trace?.status === 'COLLECTED') {
    const observed = ['events', 'frames', 'states'].flatMap(key => Array.isArray(trace[key]) ? trace[key] : [])
      .concat(trace.final || []).filter(row => row && typeof row === 'object');
    if (observed.some(row => row.paused === true || row.ended === true || row.loop === false ||
        row.width === 0 || row.height === 0)) fail('VIDEO_NOT_PLAYING');
    const owners = observed.filter(row => row.scene_id != null && row.scene_node != null && row.video_node != null);
    if (owners.some(row => row.scene_id !== owners[0].scene_id || row.scene_node !== owners[0].scene_node ||
        row.video_node !== owners[0].video_node)) fail('OBSERVED_OWNER_CHANGED');
    const drops = observed.map(row => row.dropped_frames).filter(Number.isFinite);
    if (drops.length && Math.max(...drops) > Math.min(...drops)) fail('DROPPED_FRAMES');
  }
  const blocked = reason => result.failures.length
    ? { ...result, status: 'FAIL', reason: 'NATIVE_LOOP_CHECK_FAILED' }
    : { ...result, reason };
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) return blocked('VERIFIED_FRAME_RATE_REQUIRED');
  if (trace?.status !== 'COLLECTED' || !Array.isArray(trace.events) ||
      !Array.isArray(trace.frames) || !Array.isArray(trace.states) ||
      !Array.isArray(trace.errors) || !trace.final) return blocked('NATIVE_TRACE_REQUIRED');
  const { events, frames, states } = trace;
  if (frames.length < 3 || !states.length || !events.length) return blocked('INSUFFICIENT_NATIVE_OBSERVATIONS');
  const rows = [...events, ...frames, ...states, trace.final];
  const numeric = ['monotonic_ms', 'current_time', 'duration', 'ready_state', 'width', 'height', 'dropped_frames'];
  if (rows.some(row => !row || typeof row !== 'object' || numeric.some(key => !Number.isFinite(row[key])) ||
      typeof row.paused !== 'boolean' || typeof row.ended !== 'boolean' ||
      typeof row.seeking !== 'boolean' || typeof row.loop !== 'boolean' ||
      row.scene_id == null || row.scene_node == null || row.video_node == null) ||
      frames.some(row => !Number.isFinite(row.callback_now) || !Number.isFinite(row.media_time) ||
        !Number.isFinite(row.presented_frames))) return blocked('INCOMPLETE_NATIVE_FIELDS');
  if ([events, frames, states].some(list => list.some((row, i) => i && row.monotonic_ms < list[i - 1].monotonic_ms)) ||
      frames.some((row, i) => i && row.callback_now <= frames[i - 1].callback_now)) return blocked('UNORDERED_NATIVE_TRACE');

  const failures = result.failures;
  const framePeriod = 1000 / fps;
  // A declared QA budget: at most one frame period to seek, two between callbacks.
  // These are not product watchdog/deadline settings and never grant authority.
  result.policy = { fps, max_seek_ms: framePeriod, max_callback_gap_ms: 2 * framePeriod, minimum_loops: 2 };
  const first = frames[0];
  if (rows.some(row => row.scene_id !== first.scene_id || row.scene_node !== first.scene_node || row.video_node !== first.video_node)) fail('OBSERVED_OWNER_CHANGED');
  if (rows.some(row => !row.loop || row.paused || row.ended || row.width <= 0 || row.height <= 0 || row.duration <= 0)) fail('VIDEO_NOT_PLAYING');
  if (Math.max(...rows.map(row => row.dropped_frames)) > Math.min(...rows.map(row => row.dropped_frames))) fail('DROPPED_FRAMES');
  if (frames.some((row, i) => i && row.presented_frames <= frames[i - 1].presented_frames)) fail('FRAME_COUNTER_NOT_ADVANCING');
  if (frames.some((row, i) => i && row.media_time === frames[i - 1].media_time)) fail('MEDIA_TIME_NOT_ADVANCING');
  const gaps = frames.slice(1).map((row, i) => row.callback_now - frames[i].callback_now);
  if (gaps.some(gap => gap > 2 * framePeriod)) fail('FRAME_CALLBACK_STALL');
  if (first.monotonic_ms - states[0].monotonic_ms > 2 * framePeriod ||
      trace.final.monotonic_ms - frames.at(-1).monotonic_ms > 2 * framePeriod ||
      trace.final.monotonic_ms < frames.at(-1).monotonic_ms) fail('FRAME_COVERAGE_INCOMPLETE');

  const wraps = [];
  for (let i = 1; i < frames.length; i++) {
    const before = frames[i - 1], after = frames[i];
    if (after.media_time < before.media_time) {
      wraps.push({ before, after });
      if (before.media_time < before.duration - 2 / fps || after.media_time > 2 / fps) fail('UNEXPECTED_MEDIA_TIME_RESET');
    }
  }
  const seeks = [];
  for (let i = 0; i < events.length; i++) {
    const start = events[i];
    if (start.reason !== 'seeking') continue;
    let endIndex = i + 1;
    while (endIndex < events.length && events[endIndex].reason !== 'seeking') endIndex++;
    const group = events.slice(i + 1, endIndex);
    const seeked = group.find(row => row.reason === 'seeked');
    const playing = group.find(row => row.reason === 'playing');
    if (!start.seeking || start.current_time > 1 / fps || !seeked || !playing ||
        playing.monotonic_ms < seeked.monotonic_ms ||
        seeked.seeking || playing.seeking || seeked.ready_state < 2 || playing.ready_state < 2) {
      fail('LOOP_SEEK_NOT_RECOVERED');
      continue;
    }
    const end = playing.monotonic_ms;
    // The seeking property changes before its queued event is dispatched. Bound
    // that earlier observation by the unique frame wrap, not a loose time grace.
    const boundary = wraps.filter(wrap => start.monotonic_ms >= wrap.before.monotonic_ms &&
      end <= wrap.after.monotonic_ms + framePeriod);
    const propertyStarts = boundary.length === 1 ? rows.filter(row => row.ready_state === 1 &&
      row.seeking && row.current_time <= 1 / fps && row.monotonic_ms >= boundary[0].before.monotonic_ms &&
      row.monotonic_ms <= end).map(row => row.monotonic_ms) : [];
    const observedStart = Math.min(start.monotonic_ms, ...propertyStarts);
    const ms = end - observedStart;
    if (ms < 0 || ms > framePeriod) fail('LOOP_SEEK_TOO_LONG');
    seeks.push({ start: observedStart, end, duration_ms: ms });
  }
  if (seeks.length < 2 || wraps.length < 2) return failures.length
    ? { ...result, status: 'FAIL', reason: 'NATIVE_LOOP_CHECK_FAILED' }
    : blocked('TWO_COMPLETE_NATIVE_LOOPS_REQUIRED');
  const matches = (seek, wrap) => seek.start >= wrap.before.monotonic_ms && seek.end <= wrap.after.monotonic_ms + framePeriod;
  if (seeks.length !== wraps.length || seeks.some(seek => wraps.filter(wrap => matches(seek, wrap)).length !== 1) ||
      wraps.some(wrap => seeks.filter(seek => matches(seek, wrap)).length !== 1)) fail('SEEK_AND_FRAME_WRAP_MISMATCH');
  for (const row of rows) {
    if (row.ready_state >= 2) continue;
    if (row.ready_state !== 1 || !row.seeking || row.current_time > 1 / fps ||
        !seeks.some(seek => row.monotonic_ms >= seek.start && row.monotonic_ms <= seek.end)) fail('UNEXPLAINED_UNREADY_STATE');
  }
  result.metrics = {
    native_loops: seeks.length,
    frame_callbacks: frames.length,
    max_callback_gap_ms: Math.max(...gaps),
    max_wrap_callback_gap_ms: Math.max(...wraps.map(wrap => wrap.after.callback_now - wrap.before.callback_now)),
    max_seek_ms: Math.max(...seeks.map(seek => seek.duration_ms)),
    observed_duration_ms: trace.final.monotonic_ms - states[0].monotonic_ms,
  };
  result.status = failures.length ? 'FAIL' : 'PASS';
  result.reason = failures.length ? 'NATIVE_LOOP_CHECK_FAILED' : 'NATIVE_LOOP_RECOVERY_AND_CADENCE_VERIFIED';
  return result;
}

module.exports = { evaluateNativeVideoLoop };

if (require.main === module) {
  const [path, fpsArg] = process.argv.slice(2);
  if (!path || !fpsArg) {
    console.error('Usage: node scripts/qa/native-video-loop-evidence.cjs TRACE.json VERIFIED_FPS');
    process.exitCode = 2;
  } else {
    try {
      const bytes = fs.readFileSync(path);
      const result = evaluateNativeVideoLoop(JSON.parse(bytes), { fps: Number(fpsArg) });
      result.trace_sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.status === 'PASS' ? 0 : result.status === 'FAIL' ? 1 : 2;
    } catch (error) {
      console.error(JSON.stringify({ status: 'BLOCKED', reason: 'UNREADABLE_TRACE', detail: error.message }));
      process.exitCode = 2;
    }
  }
}
