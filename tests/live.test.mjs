import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveChordTracker, StreamResampler, encodeWav } from '../js/live.js';
import { chordName } from '../js/theory.js';
import { synthProgression } from './synth.mjs';

/** 以小區塊（模擬音訊回呼）把整段音訊餵給追蹤器。 */
function feed(tracker, samples, block = 1024) {
  for (let i = 0; i < samples.length; i += block) tracker.push(samples.subarray(i, i + block));
}

const names = (segs, minDur = 0.6) => segs.filter((s) => s.end - s.start >= minDur).map((s) => chordName(s.chord))
  .filter((n, i, a) => i === 0 || n !== a[i - 1]);

test('live tracker follows a progression in real time', () => {
  const prog = ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'];
  const { samples, sr, lead, beat } = synthProgression(prog, { bpm: 100 });
  const changes = [];
  const t = new LiveChordTracker({ sampleRate: sr, onChange: (c, start) => changes.push({ c, start }) });
  feed(t, samples);
  const got = names(t.segments).filter((n) => n !== 'N.C.');
  assert.deepEqual(got, prog, `got ${got.join(' ')}`);
  // 換和弦時間誤差在 0.5 秒內
  const g = changes.filter((x) => x.c && chordName(x.c) === 'G');
  assert.ok(Math.abs(g[0].start - (lead + 4 * beat)) < 0.5, `G at ${g[0].start}`);
});

test('live tracker reports N.C. on silence', () => {
  const t = new LiveChordTracker();
  feed(t, new Float32Array(22050 * 2));
  assert.equal(t.segments.length, 1);
  assert.equal(t.segments[0].chord, null);
});

test('stream resampler converts 44.1 kHz → 22.05 kHz consistently across blocks', () => {
  const src = 44100; const dst = 22050;
  const x = new Float32Array(src);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 440 * i) / src);
  const r = new StreamResampler(src, dst);
  const parts = [];
  for (let i = 0; i < x.length; i += 128) parts.push(r.process(x.subarray(i, i + 128)));
  const y = Float32Array.from(parts.flatMap((p) => Array.from(p)));
  assert.ok(Math.abs(y.length - dst) <= 2, `length ${y.length}`);
  for (const i of [100, 5000, 20000]) assert.ok(Math.abs(y[i] - Math.sin((2 * Math.PI * 440 * i) / dst)) < 0.02);
  // 48 kHz 非整數倍
  const r2 = new StreamResampler(48000, dst);
  let n = 0;
  for (let i = 0; i < 48000; i += 128) n += r2.process(new Float32Array(128)).length;
  assert.ok(Math.abs(n - dst) <= 2, `length ${n}`);
});

test('encodeWav writes a valid header', () => {
  const buf = encodeWav(new Float32Array([0, 0.5, -0.5, 1]), 22050);
  const v = new DataView(buf);
  assert.equal(String.fromCharCode(...new Uint8Array(buf, 0, 4)), 'RIFF');
  assert.equal(v.getUint32(24, true), 22050);
  assert.ok(Math.abs(v.getInt16(46, true) - 16383) <= 1);
  assert.equal(v.getInt16(50, true), 32767);
  assert.equal(buf.byteLength, 44 + 8);
});
