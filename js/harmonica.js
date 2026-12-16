// 口琴簡譜：MIDI 音高 → 簡譜數字（含升降、高低八度），十六分音符格 → 簡譜節奏，
// 以及 10 孔藍調口琴（Richter 調音）與 12 孔半音階口琴的孔位換算。純邏輯，可在 Node 測試。
import { mod12, noteName } from './theory.js';

// 主音以上的半音數 → 簡譜（升降記號 + 數字）
const DEGREES = [
  ['', '1'], ['#', '1'], ['', '2'], ['b', '3'], ['', '3'], ['', '4'],
  ['#', '4'], ['', '5'], ['#', '5'], ['', '6'], ['b', '7'], ['', '7'],
];

/** 簡譜的「1」：大調用主音，小調用關係大調的主音（A 小調 → 1 = C，主音唱 6）。 */
export function jianpuTonic(key) {
  if (!key) return 0;
  return key.mode === 'minor' ? mod12(key.tonic + 3) : key.tonic;
}

/** 選定參考八度：讓旋律的中位數落在「中音」（不加點）這個八度。回傳該八度「1」的 MIDI。 */
export function referenceTonic(midis, tonicPc) {
  if (!midis.length) return 60 + tonicPc;
  const sorted = [...midis].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  // 中位數放在八度的中間偏下（約 1～5 之間）
  return tonicPc + 12 * Math.floor((median - tonicPc - 2) / 12);
}

/** 單一音 → { acc, num, octave }，octave 0 = 中音、1 = 高音（上加點）、-1 = 低音（下加點）。 */
export function jianpuDegree(midi, refTonic) {
  const rel = midi - refTonic;
  const [acc, num] = DEGREES[mod12(rel)];
  return { acc, num, octave: Math.floor(rel / 12) };
}

// ---------- 口琴孔位 ----------
// 以 C 調口琴為準，相對 C4 的半音數
const RICHTER = {
  blow: [0, 4, 7, 12, 16, 19, 24, 28, 31, 36],
  draw: [2, 7, 11, 14, 17, 21, 23, 26, 29, 33],
  // [孔, 吹/吸, 壓音層數, 音高]
  bends: [
    [1, 'draw', 1, 1], [2, 'draw', 1, 6], [2, 'draw', 2, 5], [3, 'draw', 1, 10], [3, 'draw', 2, 9], [3, 'draw', 3, 8],
    [4, 'draw', 1, 13], [6, 'draw', 1, 20], [8, 'blow', 1, 27], [9, 'blow', 1, 30], [10, 'blow', 1, 35], [10, 'blow', 2, 34],
  ],
};

export const HARMONICA_TYPES = {
  jianpu: { label: '只看簡譜（24 孔複音口琴等）' },
  diatonic: { label: '10 孔藍調口琴（Richter）' },
  chromatic: { label: '12 孔半音階口琴' },
};

/** 口琴最低孔吹音的 MIDI：G～B 調比 C 調低，C～F# 調比 C 調高（實際口琴的慣例）。 */
export function harmonicaBase(keyPc) {
  const k = mod12(keyPc);
  return 60 + (k <= 6 ? k : k - 12);
}

function buildTable(type, keyPc) {
  const base = harmonicaBase(keyPc);
  const table = new Map(); // midi → [{ token, cost }]
  const add = (midi, token, cost) => {
    if (!table.has(midi)) table.set(midi, []);
    table.get(midi).push({ token, cost });
  };
  if (type === 'diatonic') {
    // 中音區（4～7 孔）最好吹；低音孔偏悶、高音孔偏尖；吹音壓音（8～10 孔）比吸音壓音難
    const region = (hole) => (hole <= 3 ? 0.1 : hole >= 8 ? 0.2 : 0);
    RICHTER.blow.forEach((n, i) => add(base + n, `+${i + 1}`, region(i + 1)));
    RICHTER.draw.forEach((n, i) => add(base + n, `-${i + 1}`, 0.05 + region(i + 1)));
    for (const [hole, dir, depth, n] of RICHTER.bends) {
      add(base + n, `${dir === 'blow' ? '+' : '-'}${hole}${"'".repeat(depth)}`, (dir === 'blow' ? 1.0 : 0.6) * depth + region(hole));
    }
  } else if (type === 'chromatic') {
    for (let h = 1; h <= 12; h++) {
      const o = 12 * Math.floor((h - 1) / 4);
      const i = (h - 1) % 4;
      const blow = [0, 4, 7, 12][i] + o;
      const draw = [2, 5, 9, 11][i] + o;
      add(base + blow, `${h}`, 0);
      add(base + draw, `-${h}`, 0.05);
      add(base + blow + 1, `<${h}`, 0.2);
      add(base + draw + 1, `<-${h}`, 0.25);
    }
  }
  for (const list of table.values()) list.sort((a, b) => a.cost - b.cost);
  return table;
}

/** 單音的孔位；吹不出來（需超吹或超出音域）回傳 null。 */
export function holeFor(midi, type, keyPc, table = buildTable(type, keyPc)) {
  const list = table.get(midi);
  return list ? list[0] : null;
}

/** 旋律整體要移幾個八度最好吹（吹不到的音 + 壓音最少，且盡量不移）。 */
export function bestOctaveShift(midis, type, keyPc) {
  if (type === 'jianpu' || !midis.length) return 0;
  const table = buildTable(type, keyPc);
  let best = 0; let bestCost = Infinity;
  for (const shift of [0, -12, 12, -24, 24, -36, 36]) {
    let cost = Math.abs(shift) / 12 * 0.4;
    for (const m of midis) {
      const h = holeFor(m + shift, type, keyPc, table);
      cost += h ? h.cost : 3;
    }
    if (cost < bestCost - 1e-9) { bestCost = cost; best = shift; }
  }
  return best;
}

/** 建議的口琴調：與歌曲（關係）大調相同，用第一把位吹奏。 */
export function suggestHarmonicaKey(key) {
  return jianpuTonic(key);
}

export function harmonicaKeyName(keyPc) {
  return noteName(keyPc, { tonic: keyPc, mode: 'major' });
}

/** 建立口琴孔位查詢函式（含整體移八度）。 */
export function holeMapper(type, keyPc, shift = 0) {
  if (type === 'jianpu') return () => null;
  const table = buildTable(type, keyPc);
  return (midi) => holeFor(midi + shift, type, keyPc, table) || { token: '✕', cost: 3 };
}

// ---------- 節奏 ----------
/**
 * 把音符（十六分音符格）整理成簡譜的「每小節、每拍」結構。
 * notes: [{ slot, endSlot, midi }]（slot 已包含小節補齊的偏移）
 * 規則（簡譜常見寫法的簡化）：拍中間開始的音不跨拍；拍頭開始的長音以整拍延長（「-」）。
 * 回傳 measures: [{ beats: [[unit]] }]，unit = { type: 'note'|'rest'|'hold', midi?, len }
 */
export function buildJianpu(notes, totalSlots, { slotsPerBeat = 4, beatsPerMeasure = 4 } = {}) {
  const sorted = notes.filter((n) => n.slot >= 0 && n.slot < totalSlots).sort((a, b) => a.slot - b.slot);
  const occ = new Int32Array(totalSlots).fill(-1);
  const norm = sorted.map((n, i) => {
    const s = n.slot;
    let e = Math.max(s + 1, Math.min(n.endSlot ?? s + 1, totalSlots));
    const nextStart = i + 1 < sorted.length ? sorted[i + 1].slot : totalSlots;
    e = Math.min(e, nextStart);
    if (s % slotsPerBeat !== 0) {
      e = Math.min(e, (Math.floor(s / slotsPerBeat) + 1) * slotsPerBeat);
    } else if (e - s > slotsPerBeat) {
      // 長音取整拍（超過半拍就算一拍），但不能蓋到下一個音
      // （此時 nextStart ≥ e > s + 一拍，所以取整後至少仍有一拍）
      const beats = Math.max(1, Math.round((e - s) / slotsPerBeat));
      e = Math.min(s + beats * slotsPerBeat, Math.floor(nextStart / slotsPerBeat) * slotsPerBeat);
    }
    return { ...n, slot: s, endSlot: e };
  });
  norm.forEach((n, i) => { for (let k = n.slot; k < n.endSlot; k++) occ[k] = i; });

  const perMeasure = slotsPerBeat * beatsPerMeasure;
  const measures = [];
  for (let m0 = 0; m0 < totalSlots; m0 += perMeasure) {
    const beats = [];
    for (let b0 = m0; b0 < m0 + perMeasure; b0 += slotsPerBeat) {
      const units = [];
      let k = b0;
      while (k < b0 + slotsPerBeat) {
        const idx = k < totalSlots ? occ[k] : -1;
        let j = k + 1;
        while (j < b0 + slotsPerBeat && (j < totalSlots ? occ[j] : -1) === idx && !(idx >= 0 && norm[idx].slot === j)) j++;
        const len = j - k;
        if (idx < 0) units.push({ type: 'rest', len });
        else if (norm[idx].slot === k) units.push({ type: 'note', midi: norm[idx].midi, len });
        else units.push({ type: 'hold', len });
        k = j;
      }
      // 連續的休止合併
      const merged = [];
      for (const u of units) {
        const last = merged[merged.length - 1];
        if (last && last.type === 'rest' && u.type === 'rest') last.len += u.len; else merged.push(u);
      }
      beats.push(merged);
    }
    measures.push({ beats });
  }
  return measures;
}

/** 音長（十六分音符格）→ 底線數與附點。 */
export function unitShape(len, slotsPerBeat = 4) {
  if (len >= slotsPerBeat) return { lines: 0, dot: false };
  if (len === 3) return { lines: 1, dot: true };
  if (len === 2) return { lines: 1, dot: false };
  return { lines: 2, dot: false };
}

const DOT_ABOVE = ['', '̇', '̈'];
const DOT_BELOW = ['', '̣', '̤'];

/** 文字版：高音用上加點、低音用下加點（Unicode 組合字元）；八分音符加「_」、十六分加「=」、附點「·」。 */
export function jianpuUnitText(u, refTonic, holeOf) {
  if (u.type === 'hold') return '-';
  const { lines, dot } = unitShape(u.len);
  let t;
  if (u.type === 'rest') t = '0';
  else {
    const d = jianpuDegree(u.midi, refTonic);
    const marks = d.octave > 0 ? DOT_ABOVE[Math.min(2, d.octave)] : DOT_BELOW[Math.min(2, -d.octave)];
    t = d.acc + d.num + marks;
    if (holeOf) t += `(${holeOf(u.midi).token})`;
  }
  return t + (lines === 1 ? '_' : lines === 2 ? '=' : '') + (dot ? '·' : '');
}

export function renderJianpuText(measures, { refTonic, holeOf, chordsPerMeasure = [], measuresPerLine = 4 } = {}) {
  const lines = [];
  for (let i = 0; i < measures.length; i += measuresPerLine) {
    const group = measures.slice(i, i + measuresPerLine);
    const cells = group.map((m) => m.beats.map((b) => b.map((u) => jianpuUnitText(u, refTonic, holeOf)).join('')).join('  '));
    const chords = group.map((_, k) => (chordsPerMeasure[i + k] || []).join(' '));
    const widths = cells.map((c, k) => Math.max([...c].filter((ch) => !/[̀-ͯ]/.test(ch)).length, chords[k].length));
    lines.push('  ' + chords.map((c, k) => c.padEnd(widths[k] + 3)).join(''));
    lines.push('| ' + cells.map((c, k) => c + ' '.repeat(widths[k] - [...c].filter((ch) => !/[̀-ͯ]/.test(ch)).length)).join(' | ') + ' |');
    lines.push('');
  }
  return lines.join('\n');
}
