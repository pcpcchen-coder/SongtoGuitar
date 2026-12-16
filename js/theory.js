// 樂理工具：和弦型態、命名、移調、調性偵測。

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// 沒有調性資訊時的常用拼法
export const COMMON_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export const CHORD_TYPES = {
  maj: { suffix: '', intervals: [0, 4, 7], label: '大三' },
  min: { suffix: 'm', intervals: [0, 3, 7], label: '小三' },
  7: { suffix: '7', intervals: [0, 4, 7, 10], label: '屬七' },
  m7: { suffix: 'm7', intervals: [0, 3, 7, 10], label: '小七' },
  maj7: { suffix: 'maj7', intervals: [0, 4, 7, 11], label: '大七' },
  sus4: { suffix: 'sus4', intervals: [0, 5, 7], label: '掛四' },
  sus2: { suffix: 'sus2', intervals: [0, 2, 7], label: '掛二' },
  add9: { suffix: 'add9', intervals: [0, 4, 7, 14], label: '加九' },
};

// 介面顯示順序（物件的數字鍵 '7' 會被 JS 排到最前面，所以另外列出順序）
export const CHORD_TYPE_ORDER = ['maj', 'min', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9'];

export const BASIC_VOCAB = ['maj', 'min'];
export const EXTENDED_VOCAB = ['maj', 'min', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9'];

export const mod12 = (n) => ((n % 12) + 12) % 12;

/** 判斷某調是否慣用降記號拼法。 */
export function keyPrefersFlats(key) {
  if (!key) return false;
  const tonic = key.mode === 'minor' ? mod12(key.tonic + 3) : key.tonic; // 關係大調
  return [5, 10, 3, 8, 1, 6].includes(tonic); // F Bb Eb Ab Db Gb
}

export function noteName(pc, key) {
  if (key === undefined) return COMMON_NAMES[mod12(pc)];
  return (keyPrefersFlats(key) ? FLAT_NAMES : SHARP_NAMES)[mod12(pc)];
}

export function chordName(chord, key) {
  if (!chord) return 'N.C.';
  return noteName(chord.root, key) + CHORD_TYPES[chord.type].suffix;
}

export function transposeChord(chord, semitones) {
  if (!chord) return null;
  return { root: mod12(chord.root + semitones), type: chord.type };
}

export function transposeKey(key, semitones) {
  if (!key) return key;
  return { ...key, tonic: mod12(key.tonic + semitones) };
}

export function keyName(key) {
  if (!key) return '—';
  return noteName(key.tonic, key) + (key.mode === 'minor' ? 'm' : '') + (key.mode === 'minor' ? '（小調）' : '（大調）');
}

/** 解析 "C#m7" 這類和弦名稱。 */
export function parseChord(name) {
  if (!name || /^n\.?c\.?$/i.test(name)) return null;
  const m = /^([A-G])([#b]?)(.*)$/.exec(name.trim());
  if (!m) throw new Error(`Cannot parse chord ${name}`);
  let root = 'C D EF G A B'.indexOf(m[1]);
  if (m[2] === '#') root++;
  if (m[2] === 'b') root--;
  const type = Object.keys(CHORD_TYPES).find((t) => CHORD_TYPES[t].suffix === m[3]);
  if (!type) throw new Error(`Unknown chord type in ${name}`);
  return { root: mod12(root), type };
}

export function chordPitchClasses(chord) {
  return CHORD_TYPES[chord.type].intervals.map((i) => mod12(chord.root + i));
}

// Krumhansl–Kessler 調性輪廓
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a, b) {
  const n = a.length;
  let ma = 0; let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0; let da = 0; let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** 以 Krumhansl–Schmuckler 演算法從 12 維音級分佈判斷調性。 */
export function detectKey(pcDistribution) {
  let best = { tonic: 0, mode: 'major', score: -Infinity };
  for (let t = 0; t < 12; t++) {
    const rotated = Array.from({ length: 12 }, (_, i) => pcDistribution[mod12(i + t)]);
    const maj = pearson(rotated, MAJOR_PROFILE);
    const min = pearson(rotated, MINOR_PROFILE);
    if (maj > best.score) best = { tonic: t, mode: 'major', score: maj };
    if (min > best.score) best = { tonic: t, mode: 'minor', score: min };
  }
  return best;
}
