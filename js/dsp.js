// 低階訊號處理：FFT、頻譜特徵（色度 / 低音色度 / 頻譜通量）、調音偏移估計、YIN 音高偵測。
// 全部為純函式，可在瀏覽器、Web Worker 與 Node 中執行。

const fftCache = new Map();

/** 建立長度 n（2 的次方）的 FFT 計算器，預先計算旋轉因子與位元反轉表。 */
export function getFFT(n) {
  if (fftCache.has(n)) return fftCache.get(n);
  if (n & (n - 1)) throw new Error(`FFT size must be a power of two, got ${n}`);
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  /** 原地 FFT；inverse=true 時計算未正規化的反轉換。 */
  function transform(re, im, inverse = false) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step];
          const wi = sign * sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
  fftCache.set(n, transform);
  return transform;
}

export function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * 估計整首歌相對 A440 的調音偏移（單位：半音，範圍 -0.5 ~ 0.5）。
 * 取部分音框的頻譜峰值，以拋物線內插精修頻率後做加權環狀平均。
 */
export function estimateTuning(samples, sr, { frameSize = 4096, maxFrames = 120 } = {}) {
  const fft = getFFT(frameSize);
  const win = hann(frameSize);
  const total = Math.floor((samples.length - frameSize) / frameSize);
  if (total < 1) return 0;
  const stride = Math.max(1, Math.floor(total / maxFrames));
  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);
  const logMag = new Float64Array(frameSize / 2);
  let sx = 0;
  let sy = 0;
  const kMin = Math.ceil((200 * frameSize) / sr);
  const kMax = Math.min(frameSize / 2 - 2, Math.floor((2000 * frameSize) / sr));
  for (let fi = 0; fi < total; fi += stride) {
    const off = fi * frameSize;
    for (let i = 0; i < frameSize; i++) { re[i] = samples[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let maxMag = 0;
    for (let k = 0; k < frameSize / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      logMag[k] = Math.log(m + 1e-9);
      if (k >= kMin && k <= kMax && m > maxMag) maxMag = m;
    }
    const floor = Math.log(maxMag * 0.05 + 1e-9);
    for (let k = kMin; k <= kMax; k++) {
      const b = logMag[k];
      if (b < floor || b <= logMag[k - 1] || b <= logMag[k + 1]) continue;
      const a = logMag[k - 1];
      const c = logMag[k + 1];
      const p = (0.5 * (a - c)) / (a - 2 * b + c);
      const f = ((k + p) * sr) / frameSize;
      const midi = freqToMidi(f);
      const dev = midi - Math.round(midi);
      const w = Math.exp(b);
      sx += w * Math.cos(2 * Math.PI * dev);
      sy += w * Math.sin(2 * Math.PI * dev);
    }
  }
  if (sx === 0 && sy === 0) return 0;
  return Math.atan2(sy, sx) / (2 * Math.PI);
}

/**
 * 短時傅立葉分析，逐音框輸出：
 *  - chroma：12 維色度（80–2000 Hz）
 *  - bass：12 維低音色度（40–250 Hz）
 *  - energy：音框 RMS
 *  - flux：頻譜通量（起音強度）
 */
export function spectralFeatures(samples, sr, { frameSize = 4096, hop = 512, tuning = 0, compress = 100, onProgress } = {}) {
  const fft = getFFT(frameSize);
  const win = hann(frameSize);
  const half = frameSize / 2;
  const nFrames = Math.max(1, Math.floor((samples.length - frameSize) / hop) + 1);
  const chroma = new Float32Array(nFrames * 12);
  const bass = new Float32Array(nFrames * 12);
  const energy = new Float32Array(nFrames);
  const flux = new Float32Array(nFrames);

  // 預先計算每個頻率格對應的音級與權重
  const pcOf = new Int8Array(half).fill(-1);
  const bassPcOf = new Int8Array(half).fill(-1);
  const bassW = new Float32Array(half);
  const wOf = new Float32Array(half);
  for (let k = 1; k < half; k++) {
    const f = (k * sr) / frameSize;
    const midi = freqToMidi(f) - tuning;
    const near = Math.round(midi);
    const pc = ((near % 12) + 12) % 12;
    const d = Math.abs(midi - near);
    if (f >= 80 && f <= 2000) {
      pcOf[k] = pc;
      wOf[k] = Math.cos(Math.PI * d) ** 2 * 0.5 + 0.5;
    }
    if (f >= 40 && f <= 250) {
      bassPcOf[k] = pc;
      bassW[k] = (270 - f) / 230; // 越低的音權重越大，讓「最低音」更突出
    }
  }

  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);
  const prevLog = new Float64Array(half);
  const norm = frameSize / 4; // 振幅 1 的正弦在 Hann 窗下的峰值
  const fluxMaxBin = Math.min(half, Math.floor((8000 * frameSize) / sr));

  for (let fi = 0; fi < nFrames; fi++) {
    const off = fi * hop;
    let e = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = off + i < samples.length ? samples[off + i] : 0;
      e += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    energy[fi] = Math.sqrt(e / frameSize);
    fft(re, im);
    let fl = 0;
    const cBase = fi * 12;
    for (let k = 1; k < half; k++) {
      const mag = Math.hypot(re[k], im[k]) / norm;
      const lm = Math.log1p(100 * mag);
      const cm = compress === 100 ? lm : Math.log1p(compress * mag); // 色度用的壓縮（越小越不放大弱泛音）
      if (k < fluxMaxBin) {
        const d = lm - prevLog[k];
        if (d > 0) fl += d;
      }
      prevLog[k] = lm;
      const pc = pcOf[k];
      if (pc >= 0) chroma[cBase + pc] += cm * wOf[k];
      const bpc = bassPcOf[k];
      if (bpc >= 0) bass[cBase + bpc] += cm * bassW[k];
    }
    flux[fi] = fi === 0 ? 0 : fl;
    if (onProgress && fi % 200 === 0) onProgress(fi / nFrames);
  }
  return { chroma, bass, energy, flux, nFrames, frameRate: sr / hop, hop, frameSize };
}

/**
 * YIN 基頻偵測（以 FFT 計算自相關，速度快）。
 * 回傳每個音框的 { time, freq, conf }，freq=0 代表無聲 / 非週期。
 */
export function yinPitchTrack(samples, sr, {
  frameSize = 2048, hop = 256, fmin = 70, fmax = 1100, threshold = 0.2, silence = 0.01, onProgress,
} = {}) {
  const W = frameSize / 2;
  const tauMin = Math.max(2, Math.floor(sr / fmax));
  const tauMax = Math.min(W - 1, Math.ceil(sr / fmin));
  const N = frameSize;
  const fft = getFFT(N);
  const nFrames = Math.max(0, Math.floor((samples.length - frameSize) / hop) + 1);
  const out = new Array(nFrames);

  // 平方前綴和：快速算出任一區段能量
  const sq = new Float64Array(samples.length + 1);
  for (let i = 0; i < samples.length; i++) sq[i + 1] = sq[i] + samples[i] * samples[i];

  const aRe = new Float64Array(N); const aIm = new Float64Array(N);
  const bRe = new Float64Array(N); const bIm = new Float64Array(N);
  const d = new Float64Array(tauMax + 2);

  for (let fi = 0; fi < nFrames; fi++) {
    const off = fi * hop;
    const time = (off + W / 2) / sr;
    const rms = Math.sqrt((sq[off + frameSize] - sq[off]) / frameSize);
    if (rms < silence) { out[fi] = { time, freq: 0, conf: 0 }; continue; }

    for (let i = 0; i < N; i++) {
      aRe[i] = i < W ? samples[off + i] : 0; aIm[i] = 0;
      bRe[i] = samples[off + i]; bIm[i] = 0;
    }
    fft(aRe, aIm);
    fft(bRe, bIm);
    // conj(A) * B → 互相關
    for (let k = 0; k < N; k++) {
      const r = aRe[k] * bRe[k] + aIm[k] * bIm[k];
      const i = aRe[k] * bIm[k] - aIm[k] * bRe[k];
      aRe[k] = r; aIm[k] = i;
    }
    fft(aRe, aIm, true);
    const e0 = sq[off + W] - sq[off];
    d[0] = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      const eT = sq[off + tau + W] - sq[off + tau];
      d[tau] = e0 + eT - (2 * aRe[tau]) / N;
    }
    // 累積平均正規化差分函數 (CMNDF)
    let running = 0;
    let best = -1;
    const cm = new Float64Array(tauMax + 2);
    cm[0] = 1;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      running += d[tau];
      cm[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cm[tau] < threshold) {
        while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) { out[fi] = { time, freq: 0, conf: 0 }; continue; }
    const a = cm[best - 1]; const b = cm[best]; const c = cm[best + 1];
    const den = a - 2 * b + c;
    const shift = den !== 0 ? (0.5 * (a - c)) / den : 0;
    const period = best + Math.max(-1, Math.min(1, shift));
    out[fi] = { time, freq: sr / period, conf: Math.max(0, 1 - b) };
    if (onProgress && fi % 500 === 0) onProgress(fi / nFrames);
  }
  return out;
}

/** 將多聲道降為單聲道。 */
export function toMono(channels) {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i];
  for (let i = 0; i < n; i++) out[i] /= channels.length;
  return out;
}

/** 二階 Butterworth 高通濾波（套用兩次 = 四階），用於旋律擷取前濾掉低音與大鼓。 */
export function highpass(samples, sr, cutoff = 180) {
  const w0 = (2 * Math.PI * cutoff) / sr;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b0 = (1 + cosw) / 2 / a0;
  const b1 = -(1 + cosw) / a0;
  const b2 = b0;
  const a1 = (-2 * cosw) / a0;
  const a2 = (1 - alpha) / a0;
  let x = samples;
  for (let pass = 0; pass < 2; pass++) {
    const y = new Float32Array(x.length);
    let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
      y[i] = v;
    }
    x = y;
  }
  return x;
}
