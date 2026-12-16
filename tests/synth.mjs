// 測試用合成音訊
import { chordPitchClasses, parseChord } from '../js/theory.js';

export function makeRng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 以泛音合成一個音（含衰減包絡）。 */
function addTone(buf, sr, start, dur, midi, amp, cents = 0) {
  const f0 = 440 * Math.pow(2, (midi - 69 + cents / 100) / 12);
  const i0 = Math.floor(start * sr);
  const n = Math.floor(dur * sr);
  for (let h = 1; h <= 5; h++) {
    const f = f0 * h;
    if (f > sr / 2) break;
    const a = amp / (h * h * 0.6 + 0.4);
    const w = (2 * Math.PI * f) / sr;
    for (let i = 0; i < n && i0 + i < buf.length; i++) {
      const env = Math.exp((-2.2 * i) / sr) * Math.min(1, i / (0.005 * sr));
      buf[i0 + i] += a * env * Math.sin(w * i);
    }
  }
}

/**
 * 合成一段和弦進行：每拍刷一次和弦、每拍一個鼓點、低音彈根音。
 * progression: 每小節一個和弦名稱
 */
export function synthProgression(progression, { bpm = 120, sr = 22050, cents = 0, melody = null, seed = 7 } = {}) {
  const beat = 60 / bpm;
  const lead = 0.25; // 開頭留一點空白
  const duration = lead + progression.length * 4 * beat + 0.5;
  const buf = new Float32Array(Math.ceil(duration * sr));
  const rng = makeRng(seed);
  progression.forEach((name, m) => {
    const chord = parseChord(name);
    const pcs = chordPitchClasses(chord);
    for (let b = 0; b < 4; b++) {
      const t = lead + (m * 4 + b) * beat;
      // 鼓點：短促雜訊
      const i0 = Math.floor(t * sr);
      const strength = b === 0 ? 0.5 : 0.3;
      for (let i = 0; i < 0.04 * sr; i++) buf[i0 + i] += strength * (rng() * 2 - 1) * Math.exp((-i / sr) * 120);
      // 和弦（中音域）
      pcs.forEach((pc) => addTone(buf, sr, t, beat, 60 + pc, 0.12, cents));
      // 低音根音
      addTone(buf, sr, t, beat, 36 + chord.root, 0.18, cents);
    }
  });
  if (melody) {
    // melody: [{ beat, beats, midi }]
    for (const nt of melody) addTone(buf, sr, lead + nt.beat * beat, nt.beats * beat * 0.95, nt.midi, 0.35, cents);
  }
  return { samples: buf, sr, lead, beat, duration };
}

/** 純旋律（無伴奏）。 */
export function synthMelody(midis, { noteDur = 0.4, sr = 22050 } = {}) {
  const buf = new Float32Array(Math.ceil((midis.length * noteDur + 0.5) * sr));
  midis.forEach((m, i) => addTone(buf, sr, 0.2 + i * noteDur, noteDur * 0.9, m, 0.5));
  return { samples: buf, sr };
}
