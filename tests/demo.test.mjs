import test from 'node:test';
import assert from 'node:assert/strict';
import { synthDemoSong, DEMO_CHORDS, DEMO_MELODY, DEMO_BPM } from '../js/demo.js';
import { analyzeSong, buildMeasures } from '../js/analyze.js';
import { chordName, detectKey, parseChord } from '../js/theory.js';

test('demo song analyses cleanly: key, tempo, chords and melody', () => {
  const { samples, sampleRate } = synthDemoSong();
  const r = analyzeSong(samples, sampleRate, { melody: true });
  assert.deepEqual([r.key.tonic, r.key.mode], [7, 'major']);
  assert.ok(Math.abs(r.bpm - DEMO_BPM) < 2, `bpm ${r.bpm}`);
  // 每小節第一拍的和弦根音要對（範例的目的是展示正確結果）
  const measures = buildMeasures(r).filter((m) => m.beats.some(Boolean));
  let rootOk = 0;
  DEMO_CHORDS.forEach((bar, i) => {
    const want = parseChord(bar[0][0]);
    const got = measures[i]?.beats.find(Boolean)?.chord;
    if (got && got.root === want.root) rootOk++;
  });
  assert.ok(rootOk >= 15, `roots ${rootOk}/16`);
  // 旋律：大多數擷取到的音都在原曲的音名集合裡
  const pcs = new Set(DEMO_MELODY.flat().filter(([m]) => m !== null).map(([m]) => m % 12));
  const inKey = r.notes.filter((n) => pcs.has(n.midi % 12)).length;
  assert.ok(r.notes.length >= 50, `notes ${r.notes.length}`);
  assert.ok(inKey / r.notes.length > 0.85, `in-set ${inKey}/${r.notes.length}`);
});

test('chord fit breaks ties between fifth-related keys', () => {
  // 色度偏向 D 大調（缺少 C），但和弦是 G 大調的 G、C、Am、D
  const dist = [34.6, 18.7, 111.3, 9.7, 88.8, 6.2, 69.3, 102.3, 23.3, 100.9, 9.5, 97.1];
  assert.equal(detectKey(dist).tonic, 2);
  const chords = ['G', 'D', 'Em7', 'Cadd9', 'G', 'D', 'Am7', 'D'].flatMap((c) => Array(4).fill(parseChord(c)));
  const k = detectKey(dist, chords);
  assert.deepEqual([k.tonic, k.mode], [7, 'major']);
  assert.equal(chordName(chords[12], k), 'Cadd9');
});
