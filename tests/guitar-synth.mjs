// 以真實吉他按法與較豐富的泛音合成「刷和弦」，用來重現老師回報的誤判。
import { STANDARD_TUNING } from '../js/guitar.js';
import { makeRng } from './synth.mjs';

/** frets: 6 弦按法（-1 不彈）。brightness 越大泛音越強（鋼弦吉他約 0.75）。 */
export function synthStrums(voicings, { bpm = 90, beatsEach = 8, sr = 22050, brightness = 0.75, seed = 3 } = {}) {
  const beat = 60 / bpm;
  const lead = 0.2;
  const duration = lead + voicings.length * beatsEach * beat + 0.5;
  const buf = new Float32Array(Math.ceil(duration * sr));
  const rng = makeRng(seed);
  voicings.forEach((frets, vi) => {
    for (let b = 0; b < beatsEach; b++) {
      const t0 = lead + (vi * beatsEach + b) * beat;
      // 掃弦：每條弦間隔 12 ms，下刷/上刷交替
      const order = b % 2 === 0 ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0];
      order.forEach((s, k) => {
        if (frets[s] < 0) return;
        const midi = STANDARD_TUNING[s] + frets[s];
        const f0 = 440 * 2 ** ((midi - 69) / 12);
        const start = Math.floor((t0 + k * 0.012) * sr);
        const n = Math.floor(beat * sr);
        const amp = (b % 2 === 0 ? 0.16 : 0.1) * (0.85 + 0.3 * rng());
        for (let h = 1; h <= 10; h++) {
          const f = f0 * h * Math.sqrt(1 + 0.00008 * h * h); // 弦的非諧性
          if (f > sr / 2) break;
          const a = amp * brightness ** (h - 1);
          const w = (2 * Math.PI * f) / sr;
          const decay = 1.5 + 0.5 * h;
          for (let i = 0; i < n && start + i < buf.length; i++) {
            buf[start + i] += a * Math.exp((-decay * i) / sr) * Math.min(1, i / 40) * Math.sin(w * i);
          }
        }
      });
    }
  });
  return { samples: buf, sr, lead, beat, beatsEach };
}
