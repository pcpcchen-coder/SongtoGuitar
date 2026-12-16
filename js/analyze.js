// 歌曲分析主流程：調音 → 頻譜特徵 → 拍點 → 逐拍和弦 (Viterbi 平滑) → 強拍 → 調性 → 旋律音符。
import { estimateTuning, spectralFeatures, yinPitchTrack, freqToMidi, highpass } from './dsp.js';
import { BASIC_VOCAB, CHORD_TYPES, EXTENDED_VOCAB, detectKey, mod12 } from './theory.js';

export const BEATS_PER_MEASURE = 4;
export const SLOTS_PER_BEAT = 4; // 十六分音符

const median = (arr) => {
  if (!arr.length) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** 由起音強度曲線估計速度並追蹤拍點（Ellis 2007 動態規劃法）。 */
export function trackBeats(flux, frameRate, { minBpm = 60, maxBpm = 190 } = {}) {
  const n = flux.length;
  // 1. 去除局部平均、半波整流、平滑、標準化
  const win = Math.max(1, Math.round(frameRate * 0.4));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + flux[i];
  const o = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - win); const b = Math.min(n, i + win + 1);
    o[i] = Math.max(0, flux[i] - (prefix[b] - prefix[a]) / (b - a));
  }
  let mean = 0;
  for (let i = 0; i < n; i++) mean += o[i];
  mean /= n || 1;
  let sd = 0;
  for (let i = 0; i < n; i++) sd += (o[i] - mean) ** 2;
  sd = Math.sqrt(sd / (n || 1));
  if (!(sd > 1e-9) || n < frameRate * 3) return null;
  for (let i = 0; i < n; i++) o[i] /= sd;

  // 2. 自相關估計速度，對數高斯加權偏好 ~110 BPM
  const minLag = Math.floor((60 * frameRate) / maxBpm);
  const maxLag = Math.ceil((60 * frameRate) / minBpm);
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += o[i] * o[i - lag];
    ac[lag] = s / (n - lag);
  }
  let bestLag = minLag; let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * frameRate) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    const sc = ac[lag] * w;
    if (sc > bestScore) { bestScore = sc; bestLag = lag; }
  }
  const a = ac[bestLag - 1]; const b = ac[bestLag]; const c = ac[bestLag + 1];
  const den = a - 2 * b + c;
  const period = bestLag + (den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0);

  // 3. 動態規劃找出最佳拍點序列
  const alpha = 100;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    const lo = Math.max(0, Math.floor(t - 2 * period));
    const hi = Math.floor(t - period / 2);
    let best = 0; let arg = -1;
    for (let tau = lo; tau <= hi; tau++) {
      const v = score[tau] - alpha * Math.log((t - tau) / period) ** 2;
      if (arg < 0 || v > best) { best = v; arg = tau; }
    }
    score[t] = o[t] + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  let t = n - 1;
  let bestEnd = -Infinity;
  for (let i = Math.max(0, Math.floor(n - period)); i < n; i++) if (score[i] > bestEnd) { bestEnd = score[i]; t = i; }
  const frames = [];
  while (t >= 0) { frames.push(t); t = back[t]; }
  frames.reverse();
  return { frames, period, bpm: (60 * frameRate) / period };
}

/** 依拍點時間建立「拍格」：每格 [start, end)，並往前/後延伸以覆蓋整首歌。 */
export function buildBeatGrid(beatTimes, beatPeriod, duration) {
  const times = beatTimes.slice();
  while (times.length && times[0] - beatPeriod > -beatPeriod * 0.3) times.unshift(times[0] - beatPeriod);
  times[0] = Math.max(0, times[0]);
  while (times[times.length - 1] + beatPeriod < duration + beatPeriod * 0.3) times.push(times[times.length - 1] + beatPeriod);
  const grid = [];
  for (let i = 0; i < times.length - 1; i++) {
    if (times[i] >= duration) break;
    grid.push({ start: times[i], end: Math.min(duration, times[i + 1]) });
  }
  return grid;
}

export function chordTemplates(vocab) {
  const list = [];
  for (const type of vocab) {
    const iv = CHORD_TYPES[type].intervals;
    for (let root = 0; root < 12; root++) {
      const v = new Float64Array(12);
      iv.forEach((i, idx) => { v[mod12(root + i)] = idx === 3 ? 0.85 : idx === 0 ? 1.1 : 1; });
      let norm = 0;
      for (let k = 0; k < 12; k++) norm += v[k] * v[k];
      norm = Math.sqrt(norm);
      for (let k = 0; k < 12; k++) v[k] /= norm;
      // 越複雜的和弦給一點懲罰，避免把三和弦誤判成七和弦
      const penalty = type === 'maj' || type === 'min' ? 0 : type === 'sus4' ? 0.06 : 0.035;
      list.push({ chord: { root, type }, v, penalty });
    }
  }
  return list;
}

/**
 * 以色度（去底噪、正規化）與和弦樣板的餘弦相似度，加上低音根音加權，為每個樣板打分。
 * 結果寫入 out（長度至少為 templates.length）並回傳。
 */
export function scoreTemplates(chroma, bass, templates, bassWeight = 0.12, out = new Float64Array(templates.length)) {
  let mn = Infinity;
  for (let k = 0; k < 12; k++) mn = Math.min(mn, chroma[k]);
  const c = new Float64Array(12);
  let norm = 0;
  for (let k = 0; k < 12; k++) { c[k] = chroma[k] - mn; norm += c[k] * c[k]; }
  norm = Math.sqrt(norm) || 1;
  let bmn = Infinity; let bmx = 0;
  for (let k = 0; k < 12; k++) { bmn = Math.min(bmn, bass[k]); bmx = Math.max(bmx, bass[k]); }
  const brange = bmx - bmn || 1;
  templates.forEach((t, i) => {
    let dot = 0;
    for (let k = 0; k < 12; k++) dot += (c[k] / norm) * t.v[k];
    out[i] = dot - t.penalty + bassWeight * ((bass[t.chord.root] - bmn) / brange);
  });
  return out;
}

/**
 * 對每一拍的色度向量做和弦辨識，再用 Viterbi 平滑，避免和弦頻繁亂跳。
 * beats: [{ chroma:[12], bass:[12], energy }]
 */
export function recognizeChords(beats, { vocab = BASIC_VOCAB, switchPenalty = 0.09, bassWeight = 0.12 } = {}) {
  const templates = chordTemplates(vocab);
  const S = templates.length + 1; // 最後一個狀態 = N.C.（無和弦）
  const energies = beats.map((b) => b.energy);
  const loud = median(energies.filter((e) => e > 0)) || 0;
  const emissions = beats.map((b) => {
    const em = new Float64Array(S);
    const silent = b.energy < loud * 0.12 || b.energy < 1e-4;
    scoreTemplates(b.chroma, b.bass, templates, bassWeight, em);
    em[S - 1] = silent ? 2 : 0.25;
    return em;
  });

  const T = beats.length;
  if (!T) return [];
  let prev = Float64Array.from(emissions[0]);
  const back = [new Int32Array(S).fill(-1)];
  for (let t = 1; t < T; t++) {
    let bestPrev = 0;
    for (let j = 1; j < S; j++) if (prev[j] > prev[bestPrev]) bestPrev = j;
    const cur = new Float64Array(S);
    const bk = new Int32Array(S);
    for (let s = 0; s < S; s++) {
      const stay = prev[s];
      const sw = prev[bestPrev] - switchPenalty;
      if (stay >= sw) { cur[s] = stay + emissions[t][s]; bk[s] = s; } else { cur[s] = sw + emissions[t][s]; bk[s] = bestPrev; }
    }
    prev = cur;
    back.push(bk);
  }
  let s = 0;
  for (let j = 1; j < S; j++) if (prev[j] > prev[s]) s = j;
  const path = new Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s; s = back[t][s]; }
  return path.map((st, t) => ({
    chord: st === S - 1 ? null : templates[st].chord,
    confidence: st === S - 1 ? 1 : Math.max(0, Math.min(1, emissions[t][st])),
  }));
}

/** 找出最可能的小節起點（和弦通常在強拍換）。 */
export function findDownbeatOffset(beatChords, beatsPerMeasure = BEATS_PER_MEASURE) {
  const counts = new Array(beatsPerMeasure).fill(0);
  const same = (a, b) => (a && b ? a.root === b.root && a.type === b.type : a === b);
  for (let i = 1; i < beatChords.length; i++) {
    if (!same(beatChords[i].chord, beatChords[i - 1].chord)) counts[i % beatsPerMeasure] += 1;
  }
  let best = 0;
  for (let m = 1; m < beatsPerMeasure; m++) if (counts[m] > counts[best]) best = m;
  return best;
}

/** 由 YIN 音高曲線切出音符。 */
export function segmentNotes(track, tuning = 0, { minDur = 0.09, confMin = 0.55, maxGap = 2 } = {}) {
  const raw = track.map((p) => (p.freq > 0 && p.conf >= confMin ? freqToMidi(p.freq) - tuning : null));
  // 中位數濾波（只在有聲音框之間）
  const m = raw.map((v, i) => {
    if (v === null) return null;
    const w = [];
    for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < raw.length && raw[k] !== null) w.push(raw[k]);
    return median(w);
  });
  const notes = [];
  let cur = null; let gap = 0;
  const close = () => {
    if (cur && cur.end - cur.start >= minDur) notes.push({ start: cur.start, end: cur.end, midi: cur.midi });
    cur = null; gap = 0;
  };
  for (let i = 0; i < m.length; i++) {
    const v = m[i];
    const p = v === null ? null : Math.round(v);
    if (cur && p === cur.midi) { cur.end = track[i].time; gap = 0; continue; }
    if (cur && gap < maxGap) { gap++; continue; }
    close();
    if (p !== null) cur = { start: track[i].time, end: track[i].time, midi: p };
  }
  close();
  return notes;
}

/** 把音符對齊到十六分音符格。回傳 [{ slot, midi, start, end }]，slot 為全曲的格索引（以拍格為基準）。 */
export function quantizeNotes(notes, grid, slotsPerBeat = SLOTS_PER_BEAT) {
  const bySlot = new Map();
  let bi = 0;
  for (const nt of notes) {
    while (bi < grid.length - 1 && grid[bi].end <= nt.start) bi++;
    const g = grid[bi];
    if (!g) continue;
    const frac = (nt.start - g.start) / (g.end - g.start || 1);
    let slot = bi * slotsPerBeat + Math.round(frac * slotsPerBeat);
    slot = Math.max(0, Math.min(grid.length * slotsPerBeat - 1, slot));
    const prev = bySlot.get(slot);
    if (!prev || nt.end - nt.start > prev.end - prev.start) bySlot.set(slot, { ...nt, slot });
  }
  return [...bySlot.values()].sort((x, y) => x.slot - y.slot);
}

/**
 * 主分析函式。samples：單聲道 Float32Array；sr：取樣率。
 * options: { extended:boolean, melody:boolean }
 */
export function analyzeSong(samples, sr, options = {}, onProgress = () => {}) {
  const { extended = false, melody = true } = options;
  const duration = samples.length / sr;
  onProgress(0.02, '估計調音偏移…');
  const tuning = estimateTuning(samples, sr);

  onProgress(0.05, '計算頻譜特徵…');
  const feats = spectralFeatures(samples, sr, {
    tuning,
    onProgress: (p) => onProgress(0.05 + p * (melody ? 0.45 : 0.8), '計算頻譜特徵…'),
  });
  const { frameRate, frameSize, hop } = feats;

  onProgress(melody ? 0.5 : 0.85, '偵測拍點與速度…');
  const bt = trackBeats(feats.flux, frameRate);
  let bpm; let beatPeriod; let beatTimes;
  const frameTime = (f) => (f * hop + frameSize / 2) / sr;
  if (bt && bt.frames.length >= 8 && bt.bpm > 40) {
    bpm = bt.bpm;
    beatPeriod = 60 / bpm;
    beatTimes = bt.frames.map(frameTime);
  } else {
    bpm = 120; beatPeriod = 0.5;
    beatTimes = [0];
  }
  const grid = buildBeatGrid(beatTimes, beatPeriod, duration);

  onProgress(melody ? 0.55 : 0.9, '辨識和弦…');
  const beats = grid.map(() => ({ chroma: new Float64Array(12), bass: new Float64Array(12), energy: 0, count: 0 }));
  let gi = 0;
  for (let f = 0; f < feats.nFrames; f++) {
    const t = frameTime(f);
    while (gi < grid.length - 1 && t >= grid[gi].end) gi++;
    const b = beats[gi];
    for (let k = 0; k < 12; k++) { b.chroma[k] += feats.chroma[f * 12 + k]; b.bass[k] += feats.bass[f * 12 + k]; }
    b.energy += feats.energy[f];
    b.count++;
  }
  for (const b of beats) if (b.count) {
    for (let k = 0; k < 12; k++) { b.chroma[k] /= b.count; b.bass[k] /= b.count; }
    b.energy /= b.count;
  }
  const beatChords = recognizeChords(beats, { vocab: extended ? EXTENDED_VOCAB : BASIC_VOCAB });
  const downbeatOffset = findDownbeatOffset(beatChords);

  // 調性：以各拍「去底噪」後的色度加總
  const dist = new Array(12).fill(0);
  for (const b of beats) {
    const mn = Math.min(...b.chroma);
    for (let k = 0; k < 12; k++) dist[k] += (b.chroma[k] - mn) * b.energy;
  }
  const key = detectKey(dist);

  let notes = [];
  if (melody) {
    onProgress(0.6, '擷取旋律音高…');
    // 先濾掉低音與大鼓，讓 YIN 鎖定主旋律而不是貝斯
    const hp = highpass(samples, sr, 160);
    const track = yinPitchTrack(hp, sr, { fmin: 140, onProgress: (p) => onProgress(0.6 + p * 0.37, '擷取旋律音高…') });
    notes = quantizeNotes(segmentNotes(track, tuning), grid);
  }
  onProgress(1, '完成');
  return {
    duration, sampleRate: sr, tuning, bpm, beatsDetected: !!bt,
    grid, beatChords, downbeatOffset, key, notes,
  };
}

/**
 * 把逐拍結果整理成小節。第一小節前面若不足一整小節，以空拍（null）補齊。
 * 回傳 [{ index, start, end, beats:[{ chord, start, end }|null] }]
 */
export function buildMeasures(result, beatsPerMeasure = BEATS_PER_MEASURE) {
  const { grid, beatChords, downbeatOffset } = result;
  const pad = (beatsPerMeasure - (downbeatOffset % beatsPerMeasure)) % beatsPerMeasure;
  const measures = [];
  const total = grid.length + pad;
  for (let m = 0; m * beatsPerMeasure < total; m++) {
    const beats = [];
    for (let k = 0; k < beatsPerMeasure; k++) {
      const gi = m * beatsPerMeasure + k - pad;
      beats.push(gi >= 0 && gi < grid.length ? { gi, chord: beatChords[gi].chord, start: grid[gi].start, end: grid[gi].end } : null);
    }
    const real = beats.filter(Boolean);
    if (!real.length) continue;
    measures.push({ index: measures.length, start: real[0].start, end: real[real.length - 1].end, beats, pad: m === 0 ? pad : 0 });
  }
  return measures;
}

/** 合併相鄰同和弦，得到時間軸段落。 */
export function chordSegments(result) {
  const segs = [];
  result.beatChords.forEach((bc, i) => {
    const g = result.grid[i];
    const last = segs[segs.length - 1];
    const same = last && (last.chord && bc.chord ? last.chord.root === bc.chord.root && last.chord.type === bc.chord.type : last.chord === bc.chord);
    if (same) last.end = g.end; else segs.push({ chord: bc.chord, start: g.start, end: g.end });
  });
  return segs;
}
