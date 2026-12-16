import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSong, chordSegments, rerecognize, chordCandidates, PRESETS, DEFAULT_SETTINGS } from '../js/analyze.js';
import { chordName, CHORD_TYPES } from '../js/theory.js';
import { synthStrums } from './guitar-synth.mjs';

const main = (r) => chordSegments(r).filter((s) => s.end - s.start > 0.5 && s.chord).map((s) => chordName(s.chord));

// 吉他老師回報的誤判：Am7→A7、D→Asus4、G→Gmaj7、Cadd9→Cmaj7
const TEACHER_CASES = {
  Am7: [-1, 0, 2, 0, 1, 0],
  D: [-1, -1, 0, 2, 3, 2],
  'D (刷到 A 弦)': [-1, 0, 0, 2, 3, 2],
  G: [3, 2, 0, 0, 0, 3],
  Cadd9: [-1, 3, 2, 0, 3, 0],
};

for (const [name, frets] of Object.entries(TEACHER_CASES)) {
  for (const brightness of [0.6, 0.8]) {
    test(`guitar ${name} (brightness ${brightness}) is recognized correctly with default settings`, () => {
      const { samples, sr } = synthStrums([frets], { brightness });
      const got = main(analyzeSong(samples, sr, { melody: false }));
      assert.deepEqual(got, [name.split(' ')[0]], `got ${got.join(' ')}`);
    });
  }
}

test('plain triads are not inflated into 7th / add9 chords', () => {
  const voicings = { C: [-1, 3, 2, 0, 1, 0], G: [3, 2, 0, 0, 0, 3], F: [1, 3, 3, 2, 1, 1], Am: [-1, 0, 2, 2, 1, 0], Bm: [-1, 2, 4, 4, 3, 2] };
  for (const [name, frets] of Object.entries(voicings)) {
    const { samples, sr } = synthStrums([frets], { brightness: 0.75 });
    assert.deepEqual(main(analyzeSong(samples, sr, { melody: false })), [name]);
  }
});

test('rerecognize applies new settings without re-analysing audio', () => {
  const { samples, sr } = synthStrums([TEACHER_CASES.Am7, TEACHER_CASES.Cadd9]);
  const r = analyzeSong(samples, sr, { melody: false });
  assert.deepEqual(main(r), ['Am7', 'Cadd9']);
  const simple = rerecognize(r, PRESETS.beginner);
  assert.deepEqual(main(simple), ['Am', 'C']);
  assert.equal(simple.grid, r.grid);
  // 換和弦門檻極高 → 整首只剩一個和弦
  assert.equal(main(rerecognize(r, { ...DEFAULT_SETTINGS, switchPenalty: 5 })).length, 1);
});

test('chordCandidates ranks the true chord near the top', () => {
  const { samples, sr } = synthStrums([TEACHER_CASES.G]);
  const r = analyzeSong(samples, sr, { melody: false, settings: PRESETS.beginner });
  const cands = chordCandidates(r, 4, 5).map((c) => chordName(c.chord));
  assert.equal(cands[0], 'G');
  assert.ok(cands.length === 5);
});

test('presets only use known chord types', () => {
  for (const p of Object.values(PRESETS)) for (const t of p.types) assert.ok(CHORD_TYPES[t], t);
});
