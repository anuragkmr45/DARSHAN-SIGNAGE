'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateNativeVideoLoop: evaluate } = require('./native-video-loop-evidence.cjs');

// Synthetic evidence tests are controls for the checker, not Windows playback.
function fixture() {
  const row = (t, extra = {}) => ({ monotonic_ms: t, current_time: (t % 1000) / 1000,
    duration: 1, ready_state: 4, width: 320, height: 180, dropped_frames: 0,
    scene_id: 'qa-scene', scene_node: 1, video_node: 2, paused: false, ended: false,
    seeking: false, loop: true, ...extra });
  const frames = Array.from({ length: 40 }, (_, i) => row(i * 1000 / 12, {
    callback_now: i * 1000 / 12, media_time: (i % 12) / 12, presented_frames: i + 1,
  }));
  const events = [], states = [row(0)];
  for (const t of [1000, 2000, 3000]) {
    states.push(row(t - 12, { current_time: 0, ready_state: 1, seeking: true }));
    events.push(row(t - 10, { reason: 'seeking', current_time: 0, ready_state: 1, seeking: true }),
      row(t - 9, { reason: 'waiting', current_time: 0, ready_state: 1, seeking: true }),
      row(t - 5, { reason: 'seeked', current_time: 0 }),
      row(t - 4, { reason: 'playing', current_time: 0 }));
  }
  return { status: 'COLLECTED', events, frames, states, errors: [], final: row(3260) };
}
const check = trace => evaluate(trace, { fps: 12 });
const rejects = (mutate, reason) => {
  const trace = fixture(); mutate(trace);
  const result = check(trace);
  assert.equal(result.status, 'FAIL');
  assert.ok(result.failures.includes(reason), JSON.stringify(result));
};

test('accepts bounded native seeks, including property-before-event ordering', () => {
  const result = check(fixture());
  assert.equal(result.status, 'PASS');
  assert.equal(result.metrics.native_loops, 3);
  assert.equal(result.metrics.max_seek_ms, 8);
  assert.equal(result.physical_pixel_continuity, 'NOT RUN');
});
test('sparse readiness snapshots cannot qualify playback', () => assert.equal(evaluate({ measured_samples: [] }, { fps: 12 }).status, 'BLOCKED'));
test('unknown frame rate is blocked', () => assert.equal(evaluate(fixture()).status, 'BLOCKED'));
test('missing native timestamps are blocked', () => { const t = fixture(); delete t.frames[0].callback_now; assert.equal(check(t).status, 'BLOCKED'); });
test('malformed row is blocked without a thrown exception', () => { const t = fixture(); t.frames[1] = null; assert.equal(check(t).status, 'BLOCKED'); });
test('out-of-order evidence is blocked', () => { const t = fixture(); t.events.reverse(); assert.equal(check(t).status, 'BLOCKED'); });
test('missing rVFC is blocked', () => { const t = fixture(); t.frames = []; assert.equal(check(t).status, 'BLOCKED'); });
test('no complete loops is blocked', () => { const t = fixture(); t.events = t.events.slice(0, 4); t.frames = t.frames.slice(0, 13); t.states = t.states.slice(0, 2); t.final = { ...t.frames.at(-1) }; assert.equal(check(t).status, 'BLOCKED'); });
test('persistent frame stall fails even with successful seek events', () => rejects(t => { t.frames.splice(15, 4); }, 'FRAME_CALLBACK_STALL'));
test('paused media fails', () => rejects(t => { t.states[1].paused = true; }, 'VIDEO_NOT_PLAYING'));
test('ended media fails', () => rejects(t => { t.final.ended = true; }, 'VIDEO_NOT_PLAYING'));
test('element replacement fails', () => rejects(t => { t.frames[15].video_node = 3; }, 'OBSERVED_OWNER_CHANGED'));
test('scene change fails', () => rejects(t => { t.final.scene_id = 'other'; }, 'OBSERVED_OWNER_CHANGED'));
test('media errors fail', () => rejects(t => { t.errors.push('decode error'); }, 'MEDIA_ERROR_OR_INTERRUPTION'));
test('frame-counter freeze fails', () => rejects(t => { t.frames[15].presented_frames = t.frames[14].presented_frames; }, 'FRAME_COUNTER_NOT_ADVANCING'));
test('unchanged media time cannot pass from advancing callback counters', () => rejects(t => { t.frames[15].media_time = t.frames[14].media_time; }, 'MEDIA_TIME_NOT_ADVANCING'));
test('dropped frames fail', () => rejects(t => { t.final.dropped_frames = 1; }, 'DROPPED_FRAMES'));
test('unexplained low readiness fails', () => rejects(t => { t.states.push({ ...t.states[0], monotonic_ms: 3200, ready_state: 1 }); }, 'UNEXPLAINED_UNREADY_STATE'));
test('unrecovered seek fails', () => rejects(t => { t.events.splice(3, 1); }, 'LOOP_SEEK_NOT_RECOVERED'));
test('long seek before a queued event is not excused', () => rejects(t => { t.states[1].monotonic_ms = 917; t.events[3].monotonic_ms = 1010; }, 'LOOP_SEEK_TOO_LONG'));
test('seeking to the middle is not a loop', () => rejects(t => { t.events[0].current_time = 0.5; }, 'LOOP_SEEK_NOT_RECOVERED'));
test('extra uncorrelated media reset fails', () => rejects(t => { t.frames[8].media_time = 0; }, 'UNEXPECTED_MEDIA_TIME_RESET'));
test('missing terminal frame coverage fails', () => rejects(t => { t.final.monotonic_ms += 1000; }, 'FRAME_COVERAGE_INCOMPLETE'));
test('known errors cannot become blocked just because recording ended early', () => {
  const t = fixture(); t.events = t.events.slice(0, 1); t.errors.push('decode error');
  assert.equal(check(t).status, 'FAIL');
});
test('decoder error dominates a truncated recording with only two frames', () => {
  const t = fixture(); t.frames = t.frames.slice(0, 2); t.errors.push('decode error');
  const result = check(t);
  assert.equal(result.status, 'FAIL');
  assert.ok(result.failures.includes('MEDIA_ERROR_OR_INTERRUPTION'));
});
for (const [label, mutate, reason] of [
  ['pause', t => { t.states[0].paused = true; }, 'VIDEO_NOT_PLAYING'],
  ['ended', t => { t.final.ended = true; }, 'VIDEO_NOT_PLAYING'],
  ['stalled event', t => { t.events[0].reason = 'stalled'; }, 'MEDIA_ERROR_OR_INTERRUPTION'],
  ['owner change', t => { t.final.video_node = 9; }, 'OBSERVED_OWNER_CHANGED'],
  ['dropped frame', t => { t.final.dropped_frames = 1; }, 'DROPPED_FRAMES'],
]) test(`${label} remains FAIL when frame evidence is truncated`, () => {
  const t = fixture(); t.frames = t.frames.slice(0, 2); mutate(t);
  const result = check(t); assert.equal(result.status, 'FAIL'); assert.ok(result.failures.includes(reason));
});
