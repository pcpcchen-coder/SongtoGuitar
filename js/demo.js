// 範例歌曲：在瀏覽器裡即時合成一段原創的木吉他刷奏 + 主旋律，讓使用者不用準備音檔就能體驗全部功能。
// （不需下載任何音檔，也沒有版權問題。）
import { STANDARD_TUNING } from './guitar.js';

export const DEMO_TITLE = '範例歌曲（原創示範）';
export const DEMO_BPM = 92;
const MELODY_GAIN = 0.45;

// 吉他按法（6 弦 → 1 弦，-1 = 不彈）
const V = {
  G: [3, 2, 0, 0, 0, 3],
  D: [-1, -1, 0, 2, 3, 2],
  Dsus4: [-1, -1, 0, 2, 3, 3],
  Em7: [0, 2, 2, 0, 3, 0],
  Cadd9: [-1, 3, 2, 0, 3, 0],
  Am7: [-1, 0, 2, 0, 1, 0],
};
const BASS = { G: 43, D: 38, Dsus4: 38, Em7: 40, Cadd9: 36, Am7: 45 };

// 每小節的和弦（[名稱, 拍數]），G 大調、16 小節
export const DEMO_CHORDS = [
  [['G', 4]], [['D', 4]], [['Em7', 4]], [['Cadd9', 4]],
  [['G', 4]], [['D', 4]], [['Am7', 4]], [['Dsus4', 2], ['D', 2]],
  [['Em7', 4]], [['Cadd9', 4]], [['G', 4]], [['D', 4]],
  [['Am7', 4]], [['Cadd9', 4]], [['Dsus4', 2], ['D', 2]], [['G', 4]],
];

// 主旋律（原創）：每小節 [MIDI, 拍數]，null = 休止
const G4 = 67; const A4 = 69; const B4 = 71; const C5 = 72; const D5 = 74; const E5 = 76;
const D4 = 62; const E4 = 64; const Fs4 = 66;
export const DEMO_MELODY = [
  [[B4, 1], [D5, 1], [D5, 1.5], [B4, 0.5]],
  [[A4, 1], [Fs4, 1], [A4, 2]],
  [[G4, 0.5], [A4, 0.5], [B4, 1], [D5, 1], [B4, 1]],
  [[G4, 2], [E4, 1], [D4, 1]],
  [[D4, 1], [G4, 1], [B4, 1], [D5, 1]],
  [[D5, 1.5], [A4, 0.5], [Fs4, 2]],
  [[C5, 1], [B4, 0.5], [A4, 0.5], [G4, 1], [A4, 1]],
  [[A4, 3], [null, 1]],
  [[B4, 1], [B4, 0.5], [D5, 0.5], [E5, 2]],
  [[D5, 1], [E5, 0.5], [D5, 0.5], [G4, 2]],
  [[G4, 0.5], [A4, 0.5], [B4, 1], [D5, 1.5], [B4, 0.5]],
  [[A4, 2], [Fs4, 2]],
  [[E4, 1], [G4, 1], [A4, 1], [C5, 1]],
  [[E5, 1.5], [D5, 0.5], [C5, 2]],
  [[A4, 1], [G4, 1], [A4, 1], [Fs4, 1]],
  [[G4, 4]],
];

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** 撥一條弦：帶非諧性泛音、指數衰減。 */
function pluck(buf, sr, start, dur, midi, amp, brightness = 0.72) {
  const f0 = mtof(midi);
  const i0 = Math.floor(start * sr);
  const n = Math.min(Math.floor(dur * sr), buf.length - i0);
  for (let h = 1; h <= 9; h++) {
    const f = f0 * h * Math.sqrt(1 + 0.00008 * h * h);
    if (f > sr / 2) break;
    const w = (2 * Math.PI * f) / sr;
    const d = Math.exp(-(1.6 + 0.55 * h) / sr);
    // 以旋轉遞迴產生衰減正弦（比每點呼叫 sin/exp 快很多）
    const c = Math.cos(w) * d; const sn = Math.sin(w) * d;
    let x = amp * brightness ** (h - 1); let y = 0;
    for (let i = 0; i < n; i++) {
      buf[i0 + i] += (i < 40 ? i / 40 : 1) * y;
      const nx = x * c - y * sn; y = x * sn + y * c; x = nx;
    }
  }
}

/** 主旋律音色：柔和的「哼唱 / 口琴」音色，帶顫音，起音與收尾平滑。 */
function sing(buf, sr, start, dur, midi, amp) {
  const f0 = mtof(midi);
  const i0 = Math.floor(start * sr);
  const n = Math.min(Math.floor(dur * sr), buf.length - i0);
  const att = 0.025 * sr; const rel = 0.06 * sr;
  const harm = [1, 0.45, 0.28, 0.14, 0.08, 0.04];
  const phase = new Float64Array(harm.length);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t / 0.25);
    const env = Math.min(1, i / att) * Math.min(1, (n - i) / rel) * (0.85 + 0.15 * Math.exp(-t * 3));
    let v = 0;
    for (let h = 0; h < harm.length; h++) {
      phase[h] += (2 * Math.PI * f0 * (h + 1) * vib) / sr;
      v += harm[h] * Math.sin(phase[h]);
    }
    buf[i0 + i] += amp * env * v;
  }
}

/** 合成整首範例，回傳 { samples: Float32Array（-1～1）, sampleRate }。 */
export function synthDemoSong({ sampleRate = 22050, seed = 11 } = {}) {
  const sr = sampleRate;
  const beat = 60 / DEMO_BPM;
  const lead = 0.3;
  const beats = DEMO_CHORDS.length * 4;
  const buf = new Float32Array(Math.ceil((lead + beats * beat + 1.5) * sr));
  const rng = makeRng(seed);

  // 吉他刷奏（下、下上、下上…的民謠節奏）＋ 低音根音 ＋ 輕打擊
  let b0 = 0;
  DEMO_CHORDS.forEach((bar) => {
    for (const [name, len] of bar) {
      const frets = V[name];
      for (let k = 0; k < len; k++) {
        const beatIdx = b0 + k;
        const t = lead + beatIdx * beat;
        const strokes = k === 0 && len === 4 ? [[0, true, 0.15]] : [[0, true, 0.12], [0.5, false, 0.07]];
        for (const [off, down, amp] of strokes) {
          const order = down ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0];
          order.forEach((s, j) => {
            if (frets[s] < 0) return;
            const ts = t + off * beat + j * 0.011;
            pluck(buf, sr, ts, beat * (1 - off) + 0.25, STANDARD_TUNING[s] + frets[s], amp * (0.85 + 0.3 * rng()));
          });
        }
        if (k % 2 === 0) pluck(buf, sr, t, beat * 1.8, BASS[name], 0.2, 0.5);
        // 打擊：1、3 拍低沉、2、4 拍清脆
        const i0 = Math.floor(t * sr);
        const strong = beatIdx % 2 === 0;
        for (let i = 0; i < 0.05 * sr && i0 + i < buf.length; i++) {
          const e = Math.exp((-i / sr) * (strong ? 60 : 140));
          buf[i0 + i] += (strong ? 0.35 * Math.sin((2 * Math.PI * 70 * i) / sr) : 0) * e + (rng() * 2 - 1) * (strong ? 0.08 : 0.16) * e;
        }
      }
      b0 += len;
    }
  });

  // 主旋律
  let pos = 0;
  DEMO_MELODY.forEach((bar) => {
    for (const [midi, len] of bar) {
      if (midi !== null) sing(buf, sr, lead + pos * beat, len * beat * 0.94, midi, MELODY_GAIN);
      pos += len;
    }
  });

  // 結尾收掉
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  const g = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < buf.length; i++) buf[i] *= g;
  return { samples: buf, sampleRate: sr };
}
