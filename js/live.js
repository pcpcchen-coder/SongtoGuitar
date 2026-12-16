// 即時（邊聽邊扒譜）模式的核心邏輯：串流重新取樣、即時和弦追蹤。純邏輯，可在 Node 中測試。
import { spectralFeatures, estimateTuning } from './dsp.js';
import { chordTemplates, normalizeSettings, scoreTemplates } from './analyze.js';
import { EXTENDED_VOCAB } from './theory.js';

/** 串流線性內插重新取樣（輸入應已先低通濾波以避免疊頻）。 */
export class StreamResampler {
  constructor(fromRate, toRate) {
    this.step = fromRate / toRate;
    this.pos = 0; // 下一個輸出樣本在「目前輸入區塊」中的位置
    this.last = 0; // 上一區塊最後一個樣本
  }

  process(input) {
    if (this.step === 1) return Float32Array.from(input);
    const out = [];
    // pos 介於 -1 與 0 之間時，在「上一區塊最後一個樣本」與 input[0] 之間內插
    while (this.pos < input.length - 1) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = i < 0 ? this.last : input[i];
      const b = input[i + 1];
      out.push(a + (b - a) * f);
      this.pos += this.step;
    }
    this.pos -= input.length;
    this.last = input[input.length - 1];
    return Float32Array.from(out);
  }
}

/**
 * 即時和弦追蹤器。
 * 每收到 hop 個樣本，就對最近 frameSize 個樣本算一次色度，做指數平滑後與和弦樣板比對；
 * 新和弦需要連續領先 holdHops 次才切換，避免閃爍。
 */
export class LiveChordTracker {
  constructor({
    sampleRate = 22050, frameSize = 4096, hop = 2048, extended = false, settings,
    tau = 0.35, holdHops = 3, margin = 0.015, silenceRms = 0.004, onChange = () => {},
  } = {}) {
    Object.assign(this, { sampleRate, frameSize, hop, tau, holdHops, margin, silenceRms, onChange });
    this.setSettings(settings || (extended ? { types: EXTENDED_VOCAB } : {}));
    this.window = new Float32Array(frameSize);
    this.pending = 0; // 自上次分析後累積的樣本數
    this.total = 0; // 已處理的總樣本數
    this.chroma = new Float64Array(12);
    this.bass = new Float64Array(12);
    this.alpha = 1 - Math.exp(-hop / sampleRate / tau);
    this.started = false;
    this.current = undefined; // undefined = 尚未決定；null = N.C.
    this.candidate = undefined;
    this.candidateCount = 0;
    this.segments = []; // [{ chord, start, end }]
    this.tuning = 0;
    this.level = 0;
    this.history = []; // 最近一段時間的樣本，用來更新調音估計
    this.historySamples = 0;
    this.lastTuningAt = 0;
  }

  get time() { return this.total / this.sampleRate; }

  /** 聆聽中也可以即時更換辨識參數。 */
  setSettings(settings) {
    this.settings = normalizeSettings(settings);
    this.templates = chordTemplates(this.settings);
  }

  /** 餵入新的單聲道樣本（取樣率需為 sampleRate）。 */
  push(samples) {
    let off = 0;
    while (off < samples.length) {
      const take = Math.min(samples.length - off, this.hop - this.pending);
      const chunk = samples.subarray(off, off + take);
      // 滑動視窗
      this.window.copyWithin(0, take);
      this.window.set(chunk, this.frameSize - take);
      this.pending += take;
      this.total += take;
      off += take;
      if (this.pending >= this.hop) {
        this.pending = 0;
        this.analyzeFrame();
      }
    }
    this.history.push(samples.slice());
    this.historySamples += samples.length;
    const keep = this.sampleRate * 20;
    while (this.historySamples - this.history[0].length > keep) this.historySamples -= this.history.shift().length;
    // 每 10 秒以最近 20 秒重新估計調音（非 A440 的錄音也能對準）
    if (this.time - this.lastTuningAt >= 10) {
      this.lastTuningAt = this.time;
      const buf = new Float32Array(this.historySamples);
      let p = 0;
      for (const h of this.history) { buf.set(h, p); p += h.length; }
      this.tuning = estimateTuning(buf, this.sampleRate);
    }
  }

  analyzeFrame() {
    let e = 0;
    for (let i = 0; i < this.frameSize; i++) e += this.window[i] * this.window[i];
    const rms = Math.sqrt(e / this.frameSize);
    this.level = rms;
    const f = spectralFeatures(this.window, this.sampleRate, { frameSize: this.frameSize, hop: this.frameSize, tuning: this.tuning });
    const a = this.started ? this.alpha : 1;
    this.started = true;
    for (let k = 0; k < 12; k++) {
      this.chroma[k] += a * (f.chroma[k] - this.chroma[k]);
      this.bass[k] += a * (f.bass[k] - this.bass[k]);
    }
    const now = this.time;
    let best = null;
    let bestScore = -Infinity;
    let currentScore = -Infinity;
    if (rms >= this.silenceRms) {
      const scores = scoreTemplates(this.chroma, this.bass, this.templates);
      scores.forEach((s, i) => {
        if (s > bestScore) { bestScore = s; best = this.templates[i].chord; }
        if (this.current && same(this.templates[i].chord, this.current)) currentScore = s;
      });
    }
    this.lastScore = bestScore;
    if (this.current === undefined) { this.switchTo(best, now); return; }
    if (same(best, this.current)) { this.candidate = undefined; this.candidateCount = 0; this.extend(now); return; }
    if (same(best, this.candidate)) this.candidateCount++;
    else { this.candidate = best; this.candidateCount = 1; }
    // 同根音的變體（C ↔ Cadd9 ↔ Cmaj7）多半是旋律經過音造成，需要穩定兩倍時間、兩倍差距才切換
    const variant = best && this.current && best.root === this.current.root;
    const factor = variant ? 2 : 1;
    const clearlyBetter = best === null || this.current === null || bestScore - currentScore > this.margin * factor;
    if (this.candidateCount >= this.holdHops * factor && clearlyBetter) {
      // 和弦實際開始於候選第一次出現的時間（扣掉確認延遲）
      const start = Math.max(this.segments.length ? this.segments[this.segments.length - 1].start : 0,
        now - (this.candidateCount - 1) * (this.hop / this.sampleRate) - this.frameSize / this.sampleRate / 2);
      this.switchTo(best, start, now);
    } else {
      this.extend(now);
    }
  }

  extend(now) {
    const last = this.segments[this.segments.length - 1];
    if (last) last.end = now;
  }

  switchTo(chord, start, now = start) {
    const last = this.segments[this.segments.length - 1];
    if (last) last.end = start;
    this.segments.push({ chord, start, end: now });
    this.current = chord;
    this.candidate = undefined;
    this.candidateCount = 0;
    this.onChange(chord, start, this.segments);
  }
}

function same(a, b) {
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.root === b.root && a.type === b.type;
}

/** 把錄到的單聲道樣本編碼成 16-bit WAV Blob 資料（ArrayBuffer）。 */
export function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
