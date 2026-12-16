import test from 'node:test';
import assert from 'node:assert/strict';
import {
  jianpuDegree, jianpuTonic, referenceTonic, holeFor, bestOctaveShift, harmonicaBase,
  buildJianpu, jianpuUnitText, renderJianpuText, holeMapper,
} from '../js/harmonica.js';

const deg = (m, ref) => { const d = jianpuDegree(m, ref); return `${d.acc}${d.num}${d.octave > 0 ? "'".repeat(d.octave) : ','.repeat(-d.octave)}`; };

test('jianpu numbers follow the key, with octaves and accidentals', () => {
  // C 大調：C4=1、G4=5、C5=高音 1、B3=低音 7、F#4=#4、Bb4=b7
  assert.deepEqual([60, 67, 72, 59, 66, 70].map((m) => deg(m, 60)), ['1', '5', "1'", '7,', '#4', 'b7']);
  // G 大調：G4=1、F#5=7
  assert.deepEqual([67, 78].map((m) => deg(m, 67)), ['1', '7']);
  // A 小調以 C 為 1：A 是 6
  assert.equal(jianpuTonic({ tonic: 9, mode: 'minor' }), 0);
  assert.equal(jianpuTonic({ tonic: 7, mode: 'major' }), 7);
});

test('reference octave centres the melody', () => {
  const ref = referenceTonic([64, 65, 67, 69, 72], 0);
  assert.equal(ref, 60);
  assert.equal(referenceTonic([76, 79, 81], 0), 72);
});

test('10-hole diatonic (C) holes, bends and unplayable notes', () => {
  const tok = (m) => holeFor(m, 'diatonic', 0)?.token ?? null;
  assert.equal(tok(60), '+1');
  assert.equal(tok(62), '-1');
  assert.equal(tok(64), '+2');
  assert.ok(['+3', '-2'].includes(tok(67)));
  assert.equal(tok(71), '-3');
  assert.equal(tok(72), '+4');
  assert.equal(tok(74), '-4');
  assert.equal(tok(77), '-5');
  assert.equal(tok(81), '-6');
  assert.equal(tok(69), "-3''"); // A4 需要壓音
  assert.equal(tok(75), null); // Eb5 需要超吹
  // G 調口琴從 G3 開始
  assert.equal(harmonicaBase(7), 55);
  assert.equal(holeFor(55, 'diatonic', 7).token, '+1');
});

test('12-hole chromatic (C) holes with slide', () => {
  const tok = (m) => holeFor(m, 'chromatic', 0).token;
  assert.equal(tok(60), '1');
  assert.equal(tok(61), '<1');
  assert.equal(tok(62), '-1');
  assert.equal(tok(65), '-2');
  assert.equal(tok(71), '-4');
  assert.equal(tok(76), '6');
});

test('octave shift moves a low melody into the easy middle register', () => {
  // C 大調音階（C3～C4）在 C 調 10 孔口琴吹不到 → 移到不必壓音的第 4～7 孔（高兩個八度）
  const scale = [48, 50, 52, 53, 55, 57, 59, 60];
  assert.equal(bestOctaveShift(scale, 'diatonic', 0), 24);
  const map = holeMapper('diatonic', 0, 24);
  assert.deepEqual(scale.map((m) => map(m).token), ['+4', '-4', '+5', '-5', '+6', '-6', '-7', '+7']);
});

test('rhythm: quarter, eighths, sixteenths, dotted, holds and rests', () => {
  // 一小節（16 格）：拍1 四分音符延長到第 2 拍、拍3 兩個八分、拍4 附點八分 + 十六分
  const notes = [
    { slot: 0, endSlot: 8, midi: 60 },
    { slot: 8, endSlot: 10, midi: 62 },
    { slot: 10, endSlot: 12, midi: 64 },
    { slot: 12, endSlot: 15, midi: 65 },
    { slot: 15, endSlot: 16, midi: 67 },
  ];
  const [m] = buildJianpu(notes, 16);
  const text = m.beats.map((b) => b.map((u) => jianpuUnitText(u, 60)).join('')).join(' ');
  assert.equal(text, '1 - 2_3_ 4_·5=');
  // 休止符與拍中間開始的音不跨拍
  const [m2] = buildJianpu([{ slot: 2, endSlot: 9, midi: 67 }], 16);
  assert.equal(m2.beats.map((b) => b.map((u) => jianpuUnitText(u, 60)).join('')).join(' '), '0_5_ 0 0 0');
});

test('text rendering shows chords, numbers and hole tabs', () => {
  const measures = buildJianpu([{ slot: 0, endSlot: 4, midi: 72 }, { slot: 4, endSlot: 8, midi: 55 }], 16);
  const map = holeMapper('diatonic', 0, 0);
  const txt = renderJianpuText(measures, { refTonic: 60, holeOf: map, chordsPerMeasure: [['C']] });
  assert.match(txt, /^ {2}C/);
  assert.match(txt, /1̇\(\+4\)/); // 高音 1、第 4 孔吹
  assert.match(txt, /5̣\(✕\)/); // G3 在 C 調口琴吹不到
});
