// 歌曲分析主流程：調音 → 頻譜特徵 → 拍點 → 逐拍和弦 (Viterbi 平滑) → 強拍 → 調性 → 旋律音符。
import { estimateTuning, spectralFeatures, yinPitchTrack, freqToMidi, highpass } from './dsp.js';
import { CHORD_TYPES, EXTENDED_VOCAB, detectKey, mod12 } from './theory.js';

export const BEATS_PER_MEASURE = 4;
export const SLOTS_PER_BEAT = 4; // 十六分音符
// 色度的對數壓縮強度：太大會把弱泛音放大到和基音差不多，造成七和弦 / 掛留和弦誤判
export const CHROMA_COMPRESS = 100;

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

/**
 * 辨識參數（可在介面調整）：
 *  types       要辨識的和弦種類
 *  harmonics   泛音補償：樣板中每個和弦音也包含其泛音（0 = 不補償，越大越假設音色泛音豐富）
 *  complexity  複雜和弦門檻：七和弦 / add9 / 掛留和弦要比三和弦明顯好多少才採用
 *  switchPenalty 和弦換和弦的門檻（越大越穩定、越小越靈敏）
 *  bassWeight  低音加權：最低音是根音時加分；是其他和弦內音時加一部分分數（轉位和弦）
 */
export const DEFAULT_SETTINGS = Object.freeze({
  types: ['maj', 'min', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9'],
  harmonics: 0.7,
  complexity: 0.035,
  switchPenalty: 0.09,
  bassWeight: 0.12,
});

export const PRESETS = {
  default: { label: '一般（預設）', ...DEFAULT_SETTINGS },
  beginner: { label: '初學：只用大三 / 小三和弦', ...DEFAULT_SETTINGS, types: ['maj', 'min'] },
  folk: { label: '民謠 / 流行彈唱', ...DEFAULT_SETTINGS, types: ['maj', 'min', '7', 'sus4', 'sus2', 'add9'], complexity: 0.045, switchPenalty: 0.11 },
  ballad: { label: '抒情 / 爵士（七和弦多）', ...DEFAULT_SETTINGS, types: ['maj', 'min', '7', 'm7', 'maj7', 'add9'], complexity: 0.02, bassWeight: 0.14 },
  rock: { label: '搖滾 / 失真音色', ...DEFAULT_SETTINGS, types: ['maj', 'min', 'sus4'], harmonics: 0.85, complexity: 0.06, switchPenalty: 0.12, bassWeight: 0.2 },
};

// 第 1～6 泛音相對於基音的半音數 → 音級位移：同度、八度、五度、八度、大三度、五度
const HARMONIC_SHIFTS = [0, 0, 7, 0, 4, 7];

export function normalizeSettings(settings = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (!s.types || !s.types.length) s.types = ['maj', 'min'];
  return s;
}

export function chordTemplates(settingsOrTypes = DEFAULT_SETTINGS) {
  const st = Array.isArray(settingsOrTypes) ? normalizeSettings({ types: settingsOrTypes }) : normalizeSettings(settingsOrTypes);
  const list = [];
  for (const type of st.types) {
    const iv = CHORD_TYPES[type].intervals;
    for (let root = 0; root < 12; root++) {
      const v = new Float64Array(12);
      iv.forEach((i, idx) => {
        const w = idx === 3 ? 0.85 : idx === 0 ? 1.1 : 1;
        HARMONIC_SHIFTS.forEach((shift, h) => { v[mod12(root + i + shift)] += w * st.harmonics ** h; });
      });
      let norm = 0;
      for (let k = 0; k < 12; k++) norm += v[k] * v[k];
      norm = Math.sqrt(norm);
      for (let k = 0; k < 12; k++) v[k] /= norm;
      // 越複雜的和弦給越多懲罰，避免泛音讓三和弦被誤判成七和弦 / 掛留和弦
      const penalty = type === 'maj' || type === 'min' ? 0 : type === 'sus4' || type === 'sus2' ? st.complexity * 1.4 : st.complexity;
      const tones = iv.map((i) => mod12(root + i));
      list.push({ chord: { root, type }, v, penalty, tones, bassWeight: st.bassWeight });
    }
  }
  return list;
}

/**
 * 以色度（去底噪、正規化）與和弦樣板的餘弦相似度，加上低音根音加權，為每個樣板打分。
 * 結果寫入 out（長度至少為 templates.length）並回傳。
 */
export function scoreTemplates(chroma, bass, templates, out = new Float64Array(templates.length)) {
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
    // 低音：根音全額加分；其他和弦內音（轉位，如 D/A）給 60%
    const nb = (pc) => (bass[pc] - bmn) / brange;
    let bonus = nb(t.chord.root);
    for (let j = 1; j < t.tones.length; j++) bonus = Math.max(bonus, 0.6 * nb(t.tones[j]));
    out[i] = dot - t.penalty + t.bassWeight * bonus;
  });
  return out;
}

/**
 * 對每一拍的色度向量做和弦辨識，再用 Viterbi 平滑，避免和弦頻繁亂跳。
 * beats: [{ chroma:[12], bass:[12], energy }]
 */
// 拍位權重：小節第 1 拍最容易換和弦，第 3 拍次之，第 2、4 拍換和弦需要更多證據
const METRIC_WEIGHT = [0.6, 1.6, 1.0, 1.6];
const VARIANT_FACTOR = 2;

/** downbeatOffset：已知的強拍位置（null = 未知，各拍一視同仁）。 */
export function recognizeChords(beats, settings = {}, downbeatOffset = null) {
  const st = normalizeSettings(settings);
  const { switchPenalty } = st;
  const templates = chordTemplates(st);
  const S = templates.length + 1; // 最後一個狀態 = N.C.（無和弦）
  const energies = beats.map((b) => b.energy);
  const loud = median(energies.filter((e) => e > 0)) || 0;
  const emissions = beats.map((b) => {
    const em = new Float64Array(S);
    const silent = b.energy < loud * 0.12 || b.energy < 1e-4;
    scoreTemplates(b.chroma, b.bass, templates, em);
    em[S - 1] = silent ? 2 : 0.25;
    return em;
  });

  const T = beats.length;
  if (!T) return [];
  // 轉移成本：同和弦 0；換和弦 switchPenalty × 拍位權重；同根音的變體（C ↔ Cadd9 ↔ Cmaj7）再加倍，
  // 因為旋律的經過音常讓三和弦短暫「看起來像」七和弦或 add9。
  const rootOf = templates.map((t) => t.chord.root).concat([-1]);
  const metric = (t) => (downbeatOffset === null ? 1 : METRIC_WEIGHT[mod12(t - downbeatOffset) % BEATS_PER_MEASURE]);
  let prev = Float64Array.from(emissions[0]);
  const back = [new Int32Array(S).fill(-1)];
  for (let t = 1; t < T; t++) {
    const pen = switchPenalty * metric(t);
    const cur = new Float64Array(S);
    const bk = new Int32Array(S);
    for (let s = 0; s < S; s++) {
      let bestVal = prev[s]; let arg = s; // 維持同一個和弦不扣分
      for (let j = 0; j < S; j++) {
        if (j === s) continue;
        const sameRoot = rootOf[j] >= 0 && rootOf[j] === rootOf[s];
        const v = prev[j] - pen * (sameRoot ? VARIANT_FACTOR : 1);
        if (v > bestVal) { bestVal = v; arg = j; }
      }
      cur[s] = bestVal + emissions[t][s];
      bk[s] = arg;
    }
    prev = cur;
    back.push(bk);
  }
  let s = 0;
  for (let j = 1; j < S; j++) if (prev[j] > prev[s]) s = j;
  const path = new Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s; s = back[t][s]; }
  return path.map((state, t) => ({
    chord: state === S - 1 ? null : templates[state].chord,
    confidence: state === S - 1 ? 1 : Math.max(0, Math.min(1, emissions[t][state])),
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
  const total = grid.length * slotsPerBeat;
  // 時間 → 十六分音符格（以拍格內的位置換算，二分搜尋所在拍）
  const toSlot = (t) => {
    let lo = 0; let hi = grid.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (grid[mid].start <= t) lo = mid; else hi = mid - 1;
    }
    const g = grid[lo];
    const frac = (t - g.start) / (g.end - g.start || 1);
    return Math.max(0, Math.min(total, lo * slotsPerBeat + Math.round(frac * slotsPerBeat)));
  };
  const bySlot = new Map();
  for (const nt of notes) {
    if (!grid.length) break;
    const slot = Math.min(total - 1, toSlot(nt.start));
    const endSlot = Math.max(slot + 1, toSlot(nt.end));
    const prev = bySlot.get(slot);
    if (!prev || nt.end - nt.start > prev.end - prev.start) bySlot.set(slot, { ...nt, slot, endSlot });
  }
  const out = [...bySlot.values()].sort((x, y) => x.slot - y.slot);
  // 前一個音不能延續到下一個音開始之後
  for (let i = 0; i < out.length - 1; i++) out[i].endSlot = Math.min(out[i].endSlot, out[i + 1].slot);
  return out;
}

/**
 * 主分析函式。samples：單聲道 Float32Array；sr：取樣率。
 * options: { settings: 辨識參數（見 DEFAULT_SETTINGS）, extended: 舊選項（= 所有和弦種類）, melody:boolean }
 */
export function analyzeSong(samples, sr, options = {}, onProgress = () => {}) {
  const { extended = false, melody = true } = options;
  const settings = normalizeSettings(options.settings || (extended ? { types: EXTENDED_VOCAB } : {}));
  const duration = samples.length / sr;
  onProgress(0.02, '估計調音偏移…');
  const tuning = estimateTuning(samples, sr);

  onProgress(0.05, '計算頻譜特徵…');
  const feats = spectralFeatures(samples, sr, {
    tuning,
    compress: options.compress ?? CHROMA_COMPRESS,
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
  const { beatChords, downbeatOffset } = recognizeWithMeter(beats, settings);
  // 保留逐拍特徵，之後調整辨識參數時不必重新分析音檔
  const beatFeatures = beats.map((b) => ({ chroma: Array.from(b.chroma), bass: Array.from(b.bass), energy: b.energy }));

  // 調性：以各拍「去底噪」後的色度加總
  const dist = new Array(12).fill(0);
  for (const b of beats) {
    const mn = Math.min(...b.chroma);
    for (let k = 0; k < 12; k++) dist[k] += (b.chroma[k] - mn) * b.energy;
  }
  const key = detectKey(dist, beatChords.map((b) => b.chord));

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
    grid, beatChords, downbeatOffset, key, notes, beatFeatures, settings,
  };
}

/** 兩階段辨識：先不看拍位找出強拍，再用拍位先驗重新辨識。 */
export function recognizeWithMeter(beats, settings) {
  const first = recognizeChords(beats, settings);
  const downbeatOffset = findDownbeatOffset(first);
  const beatChords = recognizeChords(beats, settings, downbeatOffset);
  return { beatChords, downbeatOffset };
}

/** 以新的辨識參數重新辨識和弦（不需重新分析音檔）。回傳新的 result。 */
export function rerecognize(result, settings) {
  const st = normalizeSettings(settings);
  return { ...result, settings: st, ...recognizeWithMeter(result.beatFeatures, st) };
}

/**
 * 逐拍列出最可能的幾個和弦（供編輯時參考）。
 * 回傳 [{ chord, score }]，score 為相對分數（越高越像）。
 */
export function chordCandidates(result, gi, count = 6, settings = result.settings) {
  const templates = chordTemplates(normalizeSettings({ ...settings, types: EXTENDED_VOCAB }));
  const b = result.beatFeatures[gi];
  const scores = scoreTemplates(b.chroma, b.bass, templates);
  return templates.map((t, i) => ({ chord: t.chord, score: scores[i] }))
    .sort((x, y) => y.score - x.score).slice(0, count);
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
