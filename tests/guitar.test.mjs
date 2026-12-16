import test from 'node:test';
import assert from 'node:assert/strict';
import { chordShape, shapeNotes, suggestCapo, mapToFretboard, renderTabText, chordDiagramSVG, STANDARD_TUNING } from '../js/guitar.js';
import { CHORD_TYPES, chordPitchClasses, chordName, mod12, parseChord } from '../js/theory.js';

test('every chord shape plays exactly the chord tones and includes the root in the bass', () => {
  for (const type of Object.keys(CHORD_TYPES)) {
    for (let root = 0; root < 12; root++) {
      const chord = { root, type };
      const shape = chordShape(chord);
      const notes = shapeNotes(shape.frets);
      const pcs = new Set(notes.map(mod12));
      const want = new Set(chordPitchClasses(chord));
      for (const p of pcs) assert.ok(want.has(p), `${chordName(chord)} ${shape.frets} plays non-chord tone ${p}`);
      // 至少包含根音與三音（sus4 為四音）
      assert.ok(pcs.has(root), `${chordName(chord)} missing root`);
      assert.equal(mod12(Math.min(...notes)), root, `${chordName(chord)} ${shape.frets} bass is not the root`);
      assert.ok(shape.frets.every((f) => f <= 15));
      const fretted = shape.frets.filter((f) => f > 0);
      // add9 的封閉按法需要跨 4 格（小指延伸），其餘不超過 3 格
      const maxStretch = type === 'add9' ? 4 : 3;
      if (fretted.length) assert.ok(Math.max(...fretted) - Math.min(...fretted) <= maxStretch, `${chordName(chord)} stretch too wide`);
    }
  }
});

test('capo suggestion turns Eb–Bb–Cm–Ab into easy open shapes', () => {
  const usage = ['Eb', 'Bb', 'Cm', 'Ab'].map((n) => ({ chord: parseChord(n), duration: 2 }));
  const best = suggestCapo(usage)[0];
  assert.ok([1, 3].includes(best.capo), `capo ${best.capo}`);
  // 全是開放和弦時不需要 Capo
  assert.equal(suggestCapo(['C', 'G', 'Am', 'Em'].map((n) => ({ chord: parseChord(n), duration: 1 })))[0].capo, 0);
  // C–G–Am–F：Capo 5 可改彈 G–D–Em–C，避開 F 橫按
  assert.equal(suggestCapo(['C', 'G', 'Am', 'F'].map((n) => ({ chord: parseChord(n), duration: 1 })))[0].capo, 5);
});

test('fretboard mapping produces correct pitches and stays in position', () => {
  const midis = [64, 66, 67, 69, 71, 72, 74, 76];
  const pos = mapToFretboard(midis);
  pos.forEach((p, i) => assert.equal(STANDARD_TUNING[p.string] + p.fret, midis[i]));
  const frets = pos.filter((p) => p.fret > 0).map((p) => p.fret);
  assert.ok(Math.max(...frets) - Math.min(...frets) <= 5);
  // 有 Capo 時琴格相對於 Capo
  const withCapo = mapToFretboard([67], { capo: 3 });
  assert.equal(STANDARD_TUNING[withCapo[0].string] + 3 + withCapo[0].fret, 67);
  // 超出音域的音會移八度
  const low = mapToFretboard([28]);
  assert.equal(mod12(STANDARD_TUNING[low[0].string] + low[0].fret), mod12(28));
});

test('renderTabText lays out six strings with chord names', () => {
  const txt = renderTabText([
    { chords: [{ beat: 0, name: 'C' }, { beat: 2, name: 'G' }], notes: [{ slot: 0, string: 4, fret: 3 }, { slot: 8, string: 5, fret: 10 }] },
  ]);
  const lines = txt.split('\n');
  assert.match(lines[0], /C\s+G/);
  assert.equal(lines.filter((l) => /^[eBGDAE] \|/.test(l)).length, 6);
  assert.match(lines[1], /^e .*10/); // string 5 = 高音 e 弦
  assert.match(lines.find((l) => l.startsWith('B ')), /^B \|-3-/); // string 4 = B 弦
});

test('chord diagram SVG renders', () => {
  const svg = chordDiagramSVG(parseChord('F'));
  assert.match(svg, /<svg[\s\S]*F[\s\S]*<\/svg>/);
});
