// 吉他相關：和弦指法、難度、Capo 建議、和弦圖 SVG、旋律→指板位置、文字 TAB。
import { chordName, mod12, transposeChord } from './theory.js';

// 標準調音（低音 E 到高音 e）的 MIDI 音高
export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64];
export const STRING_LABELS = ['E', 'A', 'D', 'G', 'B', 'e'];

// 常用開放和弦（-1 = 不彈）。鍵為 "根音音級:型態"
const OPEN_SHAPES = {
  '0:maj': [-1, 3, 2, 0, 1, 0], // C
  '9:maj': [-1, 0, 2, 2, 2, 0], // A
  '7:maj': [3, 2, 0, 0, 0, 3], // G
  '4:maj': [0, 2, 2, 1, 0, 0], // E
  '2:maj': [-1, -1, 0, 2, 3, 2], // D
  '9:min': [-1, 0, 2, 2, 1, 0], // Am
  '4:min': [0, 2, 2, 0, 0, 0], // Em
  '2:min': [-1, -1, 0, 2, 3, 1], // Dm
  '0:7': [-1, 3, 2, 3, 1, 0], // C7
  '9:7': [-1, 0, 2, 0, 2, 0], // A7
  '7:7': [3, 2, 0, 0, 0, 1], // G7
  '4:7': [0, 2, 0, 1, 0, 0], // E7
  '2:7': [-1, -1, 0, 2, 1, 2], // D7
  '11:7': [-1, 2, 1, 2, 0, 2], // B7
  '9:m7': [-1, 0, 2, 0, 1, 0], // Am7
  '4:m7': [0, 2, 0, 0, 0, 0], // Em7
  '2:m7': [-1, -1, 0, 2, 1, 1], // Dm7
  '0:maj7': [-1, 3, 2, 0, 0, 0], // Cmaj7
  '9:maj7': [-1, 0, 2, 1, 2, 0], // Amaj7
  '7:maj7': [3, 2, 0, 0, 0, 2], // Gmaj7
  '4:maj7': [0, 2, 1, 1, 0, 0], // Emaj7
  '2:maj7': [-1, -1, 0, 2, 2, 2], // Dmaj7
  '5:maj7': [-1, -1, 3, 2, 1, 0], // Fmaj7
  '9:sus4': [-1, 0, 2, 2, 3, 0], // Asus4
  '2:sus4': [-1, -1, 0, 2, 3, 3], // Dsus4
  '4:sus4': [0, 2, 2, 2, 0, 0], // Esus4
  '9:sus2': [-1, 0, 2, 2, 0, 0], // Asus2
  '2:sus2': [-1, -1, 0, 2, 3, 0], // Dsus2
  '0:sus2': [-1, 3, 0, 0, 1, 3], // Csus2
  '7:sus2': [3, 0, 0, 2, 3, 3], // Gsus2
  '0:add9': [-1, 3, 2, 0, 3, 0], // Cadd9
  '7:add9': [3, 2, 0, 2, 0, 3], // Gadd9
  '2:add9': [-1, -1, 0, 2, 3, 0], // Dadd9
  '4:add9': [0, 2, 2, 1, 0, 2], // Eadd9
  '5:add9': [-1, -1, 3, 2, 1, 3], // Fadd9
  '9:add9': [-1, 0, 2, 4, 2, 0], // Aadd9
};

// 封閉和弦（橫按）樣板：以根音所在琴格 r 為基準的相對位移
const E_SHAPE = {
  maj: [0, 2, 2, 1, 0, 0], min: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0],
  m7: [0, 2, 0, 0, 0, 0], maj7: [0, -1, 1, 1, 0, -1], sus4: [0, 2, 2, 2, 0, 0],
};
const A_SHAPE = {
  maj: [-1, 0, 2, 2, 2, 0], min: [-1, 0, 2, 2, 1, 0], 7: [-1, 0, 2, 0, 2, 0],
  m7: [-1, 0, 2, 0, 1, 0], maj7: [-1, 0, 2, 1, 2, 0], sus4: [-1, 0, 2, 2, 3, 0],
  sus2: [-1, 0, 2, 2, 0, 0], add9: [-1, 0, 2, 4, 2, 0],
};

/**
 * 取得和弦的建議按法。
 * 回傳 { frets:[6], barre: 橫按琴格或 null, kind:'open'|'barre', difficulty }
 */
export function chordShape(chord) {
  if (!chord) return null;
  const key = `${chord.root}:${chord.type}`;
  if (OPEN_SHAPES[key]) {
    return { frets: OPEN_SHAPES[key], barre: null, kind: 'open', difficulty: 1 };
  }
  let r = mod12(chord.root - 4); // 根音在低音 E 弦的琴格
  let a = mod12(chord.root - 9); // 根音在 A 弦的琴格
  if (r === 0) r = 12;
  if (a === 0) a = 12;
  const useE = r <= a && E_SHAPE[chord.type] !== undefined; // sus2、add9 只有 A 型封閉按法
  const base = useE ? r : a;
  const tpl = (useE ? E_SHAPE : A_SHAPE)[chord.type];
  const frets = tpl.map((o) => (o < 0 ? -1 : o + base));
  // 橫按：樣板中位移為 0 的弦數 ≥ 2 才算橫按
  const zeros = tpl.filter((o) => o === 0).length;
  const barre = zeros >= 2 ? base : null;
  // F、Bm 這類低把位橫按是入門門檻；高把位更難一點
  const difficulty = 3 + (base > 7 ? 0.5 : 0) + ((chord.type === 'maj7' && useE) || chord.type === 'add9' ? 0.5 : 0);
  return { frets, barre, kind: 'barre', difficulty };
}

export function chordDifficulty(chord) {
  return chord ? chordShape(chord).difficulty : 0;
}

/** 回傳按法實際發出的 MIDI 音（用於自我驗證）。 */
export function shapeNotes(frets, tuning = STANDARD_TUNING) {
  return frets.map((f, i) => (f < 0 ? null : tuning[i] + f)).filter((n) => n !== null);
}

/**
 * 依和弦使用時長，評估各 Capo 位置的彈奏難度，回傳由易到難排序的建議。
 * usage: [{ chord, duration }]
 */
export function suggestCapo(usage, { maxCapo = 7 } = {}) {
  const total = usage.reduce((s, u) => s + (u.chord ? u.duration : 0), 0) || 1;
  const options = [];
  for (let capo = 0; capo <= maxCapo; capo++) {
    let cost = 0;
    let barreTime = 0;
    for (const u of usage) {
      if (!u.chord) continue;
      const shape = chordShape(transposeChord(u.chord, -capo));
      cost += shape.difficulty * u.duration;
      if (shape.kind === 'barre') barreTime += u.duration;
    }
    options.push({ capo, score: cost / total + 0.04 * capo, barreRatio: barreTime / total });
  }
  return options.sort((x, y) => x.score - y.score);
}

/** 產生和弦圖 SVG 字串。 */
export function chordDiagramSVG(chord, { key, width = 110 } = {}) {
  const shape = chordShape(chord);
  if (!shape) return '';
  const { frets, barre } = shape;
  const played = frets.filter((f) => f > 0);
  const maxF = played.length ? Math.max(...played) : 0;
  const minF = played.length ? Math.min(...played) : 0;
  const baseFret = maxF <= 4 ? 1 : minF;
  const nFrets = 5;
  const h = width * 1.25;
  const left = 22; const right = width - 10; const top = 34; const bottom = h - 8;
  const sx = (right - left) / 5;
  const sy = (bottom - top) / nFrets;
  const x = (s) => left + s * sx;
  const name = chordName(chord, key);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" role="img" aria-label="${name} 和弦圖" class="chord-svg">`;
  svg += `<text x="${width / 2}" y="14" text-anchor="middle" class="cd-name">${name}</text>`;
  // 琴枕或起始琴格
  if (baseFret === 1) svg += `<rect x="${left - 1}" y="${top - 4}" width="${right - left + 2}" height="4" class="cd-nut"/>`;
  else svg += `<text x="${left - 6}" y="${top + sy * 0.65}" text-anchor="end" class="cd-fretno">${baseFret}fr</text>`;
  for (let f = 0; f <= nFrets; f++) svg += `<line x1="${left}" y1="${top + f * sy}" x2="${right}" y2="${top + f * sy}" class="cd-fret"/>`;
  for (let s = 0; s < 6; s++) svg += `<line x1="${x(s)}" y1="${top}" x2="${x(s)}" y2="${bottom}" class="cd-string"/>`;
  if (barre) {
    const strs = frets.map((f, i) => (f === barre ? i : -1)).filter((i) => i >= 0);
    const y = top + (barre - baseFret + 0.5) * sy;
    svg += `<rect x="${x(strs[0]) - 5}" y="${y - 5}" width="${x(strs[strs.length - 1]) - x(strs[0]) + 10}" height="10" rx="5" class="cd-dot"/>`;
  }
  frets.forEach((f, s) => {
    if (f < 0) svg += `<text x="${x(s)}" y="${top - 9}" text-anchor="middle" class="cd-mute">×</text>`;
    else if (f === 0) svg += `<circle cx="${x(s)}" cy="${top - 13}" r="3.6" class="cd-open"/>`;
    else if (f !== barre) svg += `<circle cx="${x(s)}" cy="${top + (f - baseFret + 0.5) * sy}" r="5.5" class="cd-dot"/>`;
  });
  svg += '</svg>';
  return svg;
}

/**
 * 將一串 MIDI 音高對應到指板位置，用動態規劃讓左手移動最少。
 * 回傳 [{ string, fret }]，string 0 = 低音 E 弦；fret 為相對於 Capo 的琴格。
 */
export function mapToFretboard(midis, { capo = 0, maxFret = 15, tuning = STANDARD_TUNING } = {}) {
  const open = tuning.map((t) => t + capo);
  const lo = open[0];
  const hi = open[5] + maxFret;
  const cands = midis.map((m) => {
    let n = m;
    while (n < lo) n += 12;
    while (n > hi) n -= 12;
    const list = [];
    for (let s = 0; s < 6; s++) {
      const f = n - open[s];
      if (f >= 0 && f <= maxFret) list.push({ string: s, fret: f });
    }
    return list;
  });
  if (!cands.length) return [];
  // 以「手的把位」為狀態做動態規劃：把位 p 時食指在第 p 格，可按 p..p+3 格與空弦。
  const positions = [];
  for (let p = 1; p <= maxFret - 3; p++) positions.push(p);
  const pick = (list, p) => {
    const fretted = list.filter((c) => c.fret >= p && c.fret <= p + 3);
    if (fretted.length) return fretted[0];
    return list.find((c) => c.fret === 0) || null;
  };
  const P = positions.length;
  let cost = positions.map((p) => (pick(cands[0], p) ? 0.04 * p : Infinity));
  const back = [];
  for (let i = 1; i < cands.length; i++) {
    const nc = new Array(P); const nb = new Array(P);
    for (let a = 0; a < P; a++) {
      const choice = pick(cands[i], positions[a]);
      if (!choice) { nc[a] = Infinity; nb[a] = 0; continue; }
      let best = Infinity; let arg = 0;
      for (let b = 0; b < P; b++) {
        const d = Math.abs(positions[a] - positions[b]);
        const c = cost[b] + (d === 0 ? 0 : 1 + 0.15 * d);
        if (c < best) { best = c; arg = b; }
      }
      nc[a] = best + 0.04 * positions[a];
      nb[a] = arg;
    }
    cost = nc; back.push(nb);
  }
  let idx = cost.indexOf(Math.min(...cost));
  const out = new Array(cands.length);
  for (let i = cands.length - 1; i >= 0; i--) {
    out[i] = pick(cands[i], positions[idx]);
    if (i > 0) idx = back[i - 1][idx];
  }
  return out;
}

/**
 * 產生文字版 TAB。
 * measures: [{ chords: [{ beat, name }], notes: [{ slot, string, fret }] }]
 * slotsPerMeasure：每小節格數（4/4 拍、十六分音符 = 16）
 */
export function renderTabText(measures, { slotsPerMeasure = 16, measuresPerLine = 4, slotsPerBeat = 4 } = {}) {
  const lines = [];
  for (let m0 = 0; m0 < measures.length; m0 += measuresPerLine) {
    const group = measures.slice(m0, m0 + measuresPerLine);
    const rows = Array.from({ length: 6 }, () => []);
    const chordRow = [];
    for (const meas of group) {
      // 每格寬度：該格最大琴格位數 + 1
      const width = new Array(slotsPerMeasure).fill(2);
      for (const n of meas.notes) width[n.slot] = Math.max(width[n.slot], String(n.fret).length + 1);
      const cells = Array.from({ length: 6 }, () => new Array(slotsPerMeasure).fill(null));
      for (const n of meas.notes) cells[5 - n.string][n.slot] = String(n.fret);
      for (let r = 0; r < 6; r++) {
        rows[r].push('|');
        for (let s = 0; s < slotsPerMeasure; s++) {
          const v = cells[r][s] ?? '';
          rows[r].push('-' + v.padEnd(width[s] - 1, '-'));
        }
      }
      const slotStart = [];
      let pos = 1;
      for (let s = 0; s < slotsPerMeasure; s++) { slotStart.push(pos); pos += width[s]; }
      let cr = ' '.repeat(pos);
      for (const c of meas.chords) {
        const p = slotStart[Math.min(slotsPerMeasure - 1, c.beat * slotsPerBeat)] + 1;
        cr = cr.slice(0, p) + c.name + cr.slice(p + c.name.length);
      }
      chordRow.push(cr.slice(0, pos));
    }
    lines.push('  ' + chordRow.join(''));
    const labels = ['e', 'B', 'G', 'D', 'A', 'E'];
    rows.forEach((r, i) => lines.push(labels[i] + ' ' + r.join('') + '|'));
    lines.push('');
  }
  return lines.join('\n');
}

