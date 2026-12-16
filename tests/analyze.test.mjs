import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSong, buildMeasures, chordSegments } from '../js/analyze.js';
import { yinPitchTrack, getFFT, estimateTuning } from '../js/dsp.js';
import { chordName, parseChord } from '../js/theory.js';
import { synthProgression, synthMelody } from './synth.mjs';

const nameOf = (c) => chordName(c);

/** 取每小節佔多數的和弦名稱。 */
function measureChords(result) {
  return buildMeasures(result).map((m) => {
    const count = new Map();
    for (const b of m.beats) if (b) count.set(nameOf(b.chord), (count.get(nameOf(b.chord)) || 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  });
}

test('FFT matches a direct DFT', () => {
  const n = 64;
  const re = new Float64Array(n); const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin(i * 0.37) + 0.5 * Math.cos(i * 1.3);
  const src = Float64Array.from(re);
  getFFT(n)(re, im);
  for (const k of [0, 3, 17, 40]) {
    let r = 0; let s = 0;
    for (let i = 0; i < n; i++) { r += src[i] * Math.cos((-2 * Math.PI * k * i) / n); s += src[i] * Math.sin((-2 * Math.PI * k * i) / n); }
    assert.ok(Math.abs(r - re[k]) < 1e-9 && Math.abs(s - im[k]) < 1e-9);
  }
});

test('YIN detects A4 = 440 Hz', () => {
  const sr = 22050;
  const x = new Float32Array(sr);
  for (let i = 0; i < sr; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr) + 0.2 * Math.sin((2 * Math.PI * 880 * i) / sr);
  const track = yinPitchTrack(x, sr).filter((p) => p.freq > 0);
  assert.ok(track.length > 50);
  const f = track[Math.floor(track.length / 2)].freq;
  assert.ok(Math.abs(f - 440) < 2, `got ${f}`);
});

test('tuning estimate detects a 30-cent sharp recording', () => {
  const { samples, sr } = synthProgression(['C', 'G'], { cents: 30 });
  const t = estimateTuning(samples, sr);
  assert.ok(Math.abs(t - 0.3) < 0.08, `got ${t}`);
});

test('recognizes a C–G–Am–F progression with tempo and key', () => {
  const prog = ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'];
  const { samples, sr } = synthProgression(prog, { bpm: 120 });
  const r = analyzeSong(samples, sr, { melody: false });
  assert.ok(Math.abs(r.bpm - 120) < 4, `bpm ${r.bpm}`);
  const got = measureChords(r);
  // 允許開頭/結尾多出一個殘缺小節
  const joined = got.join(' ');
  assert.ok(joined.includes(prog.join(' ')), `got: ${joined}`);
  assert.equal(r.key.tonic, 0, `key tonic ${r.key.tonic}`);
  assert.equal(r.key.mode, 'major');
});

test('recognizes minor-key progression at 96 BPM, slightly detuned', () => {
  const prog = ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D'];
  const { samples, sr } = synthProgression(prog, { bpm: 96, cents: -25 });
  const r = analyzeSong(samples, sr, { melody: false });
  assert.ok(Math.abs(r.bpm - 96) < 4, `bpm ${r.bpm}`);
  const joined = measureChords(r).join(' ');
  assert.ok(joined.includes(prog.join(' ')), `got: ${joined}`);
  // E 小調或其關係大調 G 大調都算合理
  const ok = (r.key.tonic === 4 && r.key.mode === 'minor') || (r.key.tonic === 7 && r.key.mode === 'major');
  assert.ok(ok, `key ${JSON.stringify(r.key)}`);
});

test('extended vocabulary picks up seventh chords', () => {
  const prog = ['G', 'G', 'D7', 'D7', 'Am7', 'Am7', 'Cmaj7', 'Cmaj7'];
  const { samples, sr } = synthProgression(prog, { bpm: 110 });
  const r = analyzeSong(samples, sr, { melody: false, extended: true });
  const names = chordSegments(r).map((s) => nameOf(s.chord));
  for (const want of ['G', 'D7', 'Am7', 'Cmaj7']) assert.ok(names.includes(want), `missing ${want} in ${names.join(' ')}`);
});

test('melody extraction from a solo line', () => {
  const midis = [60, 62, 64, 65, 67, 69, 71, 72];
  const { samples, sr } = synthMelody(midis);
  const r = analyzeSong(samples, sr, { melody: true });
  const got = r.notes.map((n) => n.midi);
  assert.deepEqual(got, midis, `got ${got}`);
});

test('parseChord round-trips names', () => {
  for (const n of ['C', 'F#m', 'Bb7', 'Ebmaj7', 'Am7', 'Dsus4']) {
    const c = parseChord(n);
    assert.equal(chordName(c), n.replace('F#', 'F#').replace('Bb', 'Bb'));
  }
});
