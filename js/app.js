// 介面：讀檔、解碼、呼叫分析、呈現和弦譜 / 和弦圖 / TAB、播放同步、匯出。
import {
  analyzeSong, buildMeasures, chordCandidates, normalizeSettings, rerecognize,
  BEATS_PER_MEASURE, DEFAULT_SETTINGS, PRESETS, SLOTS_PER_BEAT,
} from './analyze.js';
import { CHORD_TYPES, CHORD_TYPE_ORDER, chordName, keyName, parseChord, transposeChord, transposeKey, noteName } from './theory.js';
import { chordDiagramSVG, chordShape, mapToFretboard, renderTabText, suggestCapo } from './guitar.js';
import { LiveChordTracker, StreamResampler, encodeWav } from './live.js';
import {
  HARMONICA_TYPES, bestOctaveShift, buildJianpu, harmonicaBase, harmonicaKeyName, holeMapper,
  jianpuDegree, jianpuTonic, referenceTonic, renderJianpuText, suggestHarmonicaKey, unitShape,
} from './harmonica.js';
import { DEMO_CHORDS, DEMO_TITLE, synthDemoSong } from './demo.js';

const ANALYSIS_SR = 22050;
const $ = (sel) => document.querySelector(sel);

const state = {
  file: null,
  result: null,
  transpose: 0,
  capo: 0,
  capoOptions: [],
  editMode: false,
  objectUrl: null,
  title: 'song',
};

// ---------- 檔案輸入 ----------
const drop = $('#drop');
const fileInput = $('#file');
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) setFile(fileInput.files[0]); });

function setFile(file) {
  state.file = file;
  state.isDemo = false;
  state.title = file.name.replace(/\.[^.]+$/, '');
  $('#file-name').textContent = `${file.name}（${(file.size / 1048576).toFixed(1)} MB）`;
  $('#analyze').disabled = false;
  setPlayerSource(file);
}

function setPlayerSource(blob) {
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(blob);
  $('#player').src = state.objectUrl;
}

$('#analyze').addEventListener('click', run);

// ---------- 範例歌曲 ----------
$('#demo-answer').textContent = `| ${DEMO_CHORDS.map((bar) => bar.map(([name]) => name).join(' ')).join(' | ')} |`;
$('#demo').addEventListener('click', async () => {
  const btn = $('#demo');
  btn.disabled = true;
  $('#analyze').disabled = true;
  try {
    setProgress(0.03, '合成範例歌曲…');
    await new Promise((r) => setTimeout(r, 30)); // 讓進度條先畫出來
    const { samples } = synthDemoSong({ sampleRate: ANALYSIS_SR });
    const file = new File([encodeWav(samples, ANALYSIS_SR)], `${DEMO_TITLE}.wav`, { type: 'audio/wav' });
    setFile(file);
    state.isDemo = true;
    state.title = DEMO_TITLE;
    $('#opt-melody').checked = true; // 範例有清楚的主旋律，順便展示 TAB 與口琴簡譜
    $('#download-rec').hidden = true;
    await analyzeSamples(samples);
  } finally {
    btn.disabled = false;
    $('#analyze').disabled = !state.file;
  }
});

function setProgress(p, stage) {
  $('#progress').hidden = false;
  $('#progress-bar').style.width = `${Math.round(p * 100)}%`;
  $('#progress-text').textContent = `${stage}（${Math.round(p * 100)}%）`;
}

async function decode(file) {
  const buf = await file.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let audio;
  try {
    audio = await ctx.decodeAudioData(buf);
  } finally {
    ctx.close();
  }
  // 重新取樣到 22.05 kHz 單聲道，分析更快
  const length = Math.ceil(audio.duration * ANALYSIS_SR);
  const off = new OfflineAudioContext(1, length, ANALYSIS_SR);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0).slice();
}

function analyzeInWorker(samples, options) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err);
      return;
    }
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') setProgress(0.1 + m.progress * 0.9, m.stage);
      else if (m.type === 'done') { worker.terminate(); resolve(m.result); }
      else if (m.type === 'error') { worker.terminate(); reject(new Error(m.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(e); };
    worker.postMessage({ samples, sampleRate: ANALYSIS_SR, options }, [samples.buffer]);
  });
}

async function run() {
  if (!state.file) return;
  const btn = $('#analyze');
  btn.disabled = true;
  try {
    setProgress(0.02, '解碼音訊…');
    let samples;
    try {
      samples = await decode(state.file);
    } catch (err) {
      showError(`無法解碼：${err.message || err}。請確認檔案是瀏覽器支援的音訊格式（mp3 / wav / m4a / ogg / flac）。`);
      return;
    }
    state.title = state.isDemo ? DEMO_TITLE : state.file.name.replace(/\.[^.]+$/, '');
    $('#download-rec').hidden = true;
    await analyzeSamples(samples);
  } finally {
    btn.disabled = false;
  }
}

function showError(msg) {
  $('#progress').hidden = true;
  $('#error').hidden = false;
  $('#error').textContent = msg;
}

/** 對已解碼的 22.05 kHz 單聲道樣本做完整分析並呈現結果（上傳與即時模式共用）。 */
async function analyzeSamples(samples) {
  $('#error').hidden = true;
  try {
    const options = { settings: state.settings, melody: $('#opt-melody').checked };
    setProgress(0.1, '開始分析…');
    let result;
    try {
      result = await analyzeInWorker(samples.slice(), options);
    } catch (err) {
      console.warn('Worker 無法使用，改在主執行緒分析：', err);
      await new Promise((r) => setTimeout(r, 30));
      result = analyzeSong(samples, ANALYSIS_SR, options, () => {});
    }
    state.result = result;
    state.edits = 0;
    state.transpose = 0;
    state.capoOptions = suggestCapo(usageOf(result));
    state.capo = state.capoOptions[0].capo;
    $('#transpose').value = '0';
    $('#progress').hidden = true;
    $('#results').hidden = false;
    $('#demo-tips').hidden = !state.isDemo;
    renderAll();
    $('#results').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    console.error(err);
    showError(`分析失敗：${err.message || err}`);
  }
}

// ---------- 和弦換算 ----------
function usageOf(result) {
  return result.beatChords.map((b, i) => ({ chord: b.chord, duration: result.grid[i].end - result.grid[i].start }));
}

/** 原始（實際音高）和弦 → 目前移調、Capo 下的「按法」和弦 */
const shapeOf = (chord) => transposeChord(chord, state.transpose - state.capo);
const soundOf = (chord) => transposeChord(chord, state.transpose);
const shapeKey = () => transposeKey(state.result.key, state.transpose - state.capo);
const soundKey = () => transposeKey(state.result.key, state.transpose);
const shapeName = (chord) => chordName(shapeOf(chord), shapeKey());
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// ---------- 呈現 ----------
function renderAll() {
  renderSummary();
  renderCapoSelect();
  renderSheet();
  renderDiagrams();
  renderTab();
  renderJianpu();
}

function renderSummary() {
  const r = state.result;
  $('#sum-key').textContent = keyName(soundKey());
  $('#sum-bpm').textContent = `${Math.round(r.bpm)}${r.beatsDetected ? '' : '（未偵測到明確節拍）'}`;
  $('#sum-dur').textContent = fmtTime(r.duration);
  const cents = Math.round(r.tuning * 100);
  $('#sum-tuning').textContent = cents === 0 ? '標準 A440' : `${cents > 0 ? '+' : ''}${cents} 音分`;
  const capoText = state.capo
    ? `Capo ${state.capo}，用 ${noteName(shapeKey().tonic, shapeKey())}${shapeKey().mode === 'minor' ? 'm' : ''} 調指法`
    : '不用 Capo';
  $('#sum-capo').textContent = capoText;
}

function renderCapoSelect() {
  const sel = $('#capo');
  sel.innerHTML = '';
  const usage = usageOf(state.result).map((u) => ({ ...u, chord: soundOf(u.chord) }));
  state.capoOptions = suggestCapo(usage);
  const bestCapo = state.capoOptions[0].capo;
  for (let c = 0; c <= 7; c++) {
    const opt = state.capoOptions.find((o) => o.capo === c);
    const o = document.createElement('option');
    o.value = String(c);
    const barre = Math.round(opt.barreRatio * 100);
    o.textContent = `${c === 0 ? '不夾' : `Capo ${c}`}${c === bestCapo ? ' ★推薦' : ''}（橫按 ${barre}%）`;
    if (c === state.capo) o.selected = true;
    sel.appendChild(o);
  }
}

function renderSheet() {
  const measures = buildMeasures(state.result);
  const sheet = $('#sheet');
  sheet.innerHTML = '';
  let prev;
  for (const m of measures) {
    const box = document.createElement('div');
    box.className = 'measure';
    box.dataset.start = m.start;
    box.dataset.end = m.end;
    box.title = `第 ${m.index + 1} 小節・${fmtTime(m.start)}`;
    const num = document.createElement('span');
    num.className = 'mnum';
    num.textContent = m.index + 1;
    box.appendChild(num);
    m.beats.forEach((b) => {
      const cell = document.createElement('div');
      cell.className = 'beat';
      if (b) {
        const name = shapeName(b.chord);
        const changed = prev === undefined || name !== prev;
        cell.textContent = changed ? name : '/';
        if (changed) cell.classList.add('change');
        if (!b.chord) cell.classList.add('nc');
        cell.dataset.gi = b.gi;
        cell.dataset.start = b.start;
        prev = name;
      } else {
        cell.classList.add('empty');
      }
      box.appendChild(cell);
    });
    sheet.appendChild(box);
  }
}

function renderDiagrams() {
  const seen = new Map();
  for (const b of state.result.beatChords) {
    if (!b.chord) continue;
    const s = shapeOf(b.chord);
    const k = `${s.root}:${s.type}`;
    seen.set(k, { chord: s, count: (seen.get(k)?.count || 0) + 1 });
  }
  const list = [...seen.values()].sort((a, b) => b.count - a.count);
  const wrap = $('#diagrams');
  wrap.innerHTML = '';
  for (const { chord } of list) {
    const div = document.createElement('div');
    div.className = 'diagram';
    div.innerHTML = chordDiagramSVG(chord, { key: shapeKey() });
    const sh = chordShape(chord);
    const tag = document.createElement('span');
    tag.className = `tag ${sh.kind}`;
    tag.textContent = sh.kind === 'open' ? '開放和弦' : '橫按';
    div.appendChild(tag);
    wrap.appendChild(div);
  }
}

/** 產生 TAB 所需的小節資料（含和弦名稱與旋律音符位置）。 */
function tabMeasures() {
  const r = state.result;
  const measures = buildMeasures(r);
  const pad = measures.length ? measures[0].pad : 0;
  const notes = r.notes.map((n) => ({ ...n, midi: n.midi + state.transpose }));
  const pos = mapToFretboard(notes.map((n) => n.midi), { capo: state.capo });
  const out = measures.map(() => ({ chords: [], notes: [] }));
  let prev;
  measures.forEach((m, mi) => {
    m.beats.forEach((b, bi) => {
      if (!b) return;
      const name = shapeName(b.chord);
      if (name !== prev) out[mi].chords.push({ beat: bi, name });
      prev = name;
    });
  });
  const perMeasure = BEATS_PER_MEASURE * SLOTS_PER_BEAT;
  notes.forEach((n, i) => {
    const g = n.slot + pad * SLOTS_PER_BEAT;
    const mi = Math.floor(g / perMeasure);
    if (out[mi] && pos[i]) out[mi].notes.push({ slot: g % perMeasure, string: pos[i].string, fret: pos[i].fret });
  });
  return out;
}

function renderTab() {
  const r = state.result;
  const section = $('#tab-section');
  if (!r.notes.length) {
    section.hidden = false;
    $('#tab').textContent = '（沒有擷取到旋律。勾選「擷取旋律」後重新分析；旋律擷取在人聲或單一樂器清楚的音檔效果最好。）';
    return;
  }
  section.hidden = false;
  const pre = $('#tab');
  // 依容器寬度決定每行幾小節（每小節約 36 個等寬字元）
  const probe = document.createElement('span');
  probe.textContent = '0'.repeat(40);
  probe.style.visibility = 'hidden';
  pre.textContent = '';
  pre.appendChild(probe);
  const charW = probe.getBoundingClientRect().width / 40 || 8;
  const perLine = Math.max(1, Math.min(4, Math.floor((pre.clientWidth - 40) / (charW * 36))));
  pre.textContent = renderTabText(tabMeasures(), { measuresPerLine: perLine });
}

// ---------- 口琴簡譜 ----------
const HARP_KEY = 'songtoguitar.harmonica.v1';
const harp = (() => {
  try { return { type: 'diatonic', key: 'auto', octave: 'auto', ...JSON.parse(localStorage.getItem(HARP_KEY) || '{}') }; } catch { return { type: 'diatonic', key: 'auto', octave: 'auto' }; }
})();
if (!HARMONICA_TYPES[harp.type]) harp.type = 'diatonic';

function buildHarpUI() {
  const typeSel = $('#harp-type');
  for (const [k, v] of Object.entries(HARMONICA_TYPES)) typeSel.add(new Option(v.label, k));
  const keySel = $('#harp-key');
  keySel.add(new Option('自動（跟歌曲同調）', 'auto'));
  for (let k = 0; k < 12; k++) keySel.add(new Option(`${harmonicaKeyName(k)} 調`, String(k)));
  typeSel.value = harp.type;
  keySel.value = harp.key;
  $('#harp-octave').value = harp.octave;
  for (const [id, field] of [['#harp-type', 'type'], ['#harp-key', 'key'], ['#harp-octave', 'octave']]) {
    $(id).addEventListener('change', (e) => {
      harp[field] = e.target.value;
      try { localStorage.setItem(HARP_KEY, JSON.stringify(harp)); } catch { /* 無痕模式等 */ }
      if (state.result) renderJianpu();
    });
  }
}
buildHarpUI();

/** 依目前設定整理出簡譜需要的所有資料（畫面與文字匯出共用）。 */
function jianpuData() {
  const r = state.result;
  const measures = buildMeasures(r);
  const pad = measures.length ? measures[0].pad : 0;
  const perMeasure = BEATS_PER_MEASURE * SLOTS_PER_BEAT;
  const key = soundKey();
  const tonicPc = jianpuTonic(key);
  const harpKey = harp.key === 'auto' ? suggestHarmonicaKey(key) : Number(harp.key);
  const type = harp.type;
  const raw = r.notes.map((n) => n.midi + state.transpose);
  const shift = harp.octave === 'auto' ? bestOctaveShift(raw, type, harpKey) : Number(harp.octave);
  const notes = r.notes.map((n, i) => ({
    slot: n.slot + pad * SLOTS_PER_BEAT,
    endSlot: (n.endSlot ?? n.slot + 1) + pad * SLOTS_PER_BEAT,
    midi: raw[i] + shift,
  }));
  const jm = buildJianpu(notes, measures.length * perMeasure);
  // 「1」放在哪個八度：口琴以中間第 4 孔附近為不加點的音（實際口琴譜的慣例）；只看簡譜則以旋律中位數為準
  let refTonic;
  if (type === 'jianpu') refTonic = referenceTonic(notes.map((n) => n.midi), tonicPc);
  else {
    const mid = harmonicaBase(harpKey) + 12;
    refTonic = tonicPc + 12 * Math.round((mid - tonicPc) / 12);
  }
  const holeOf = type === 'jianpu' ? null : holeMapper(type, harpKey, 0);
  // 每拍的和弦（實際發聲的和弦名，口琴不受 Capo 影響）
  let prev;
  const chords = measures.map((m) => m.beats.map((b) => {
    if (!b) return '';
    const name = chordName(soundOf(b.chord), key);
    const out = name !== prev ? name : '';
    prev = name;
    return out;
  }));
  const bad = holeOf ? notes.filter((n) => holeOf(n.midi).token === '✕').length : 0;
  return { measures, jm, chords, refTonic, holeOf, tonicPc, harpKey, shift, type, key, bad, count: notes.length };
}

function jianpuUnitHTML(u, refTonic, holeOf) {
  const { lines, dot } = unitShape(u.len);
  const cls = ['ju', lines ? `l${lines}` : '', u.type !== 'note' ? u.type : ''].filter(Boolean).join(' ');
  if (u.type === 'hold') return `<span class="${cls}"><span class="up"></span><span class="n">–</span><span class="dn"></span>${holeOf ? '<span class="h">&nbsp;</span>' : ''}</span>`;
  if (u.type === 'rest') return `<span class="${cls}"><span class="up"></span><span class="n">0${dot ? '<span class="dotted">·</span>' : ''}</span><span class="dn"></span>${holeOf ? '<span class="h">&nbsp;</span>' : ''}</span>`;
  const d = jianpuDegree(u.midi, refTonic);
  const acc = d.acc ? `<sup>${d.acc === '#' ? '♯' : '♭'}</sup>` : '';
  const up = d.octave > 0 ? '•'.repeat(Math.min(2, d.octave)) : '';
  const dn = d.octave < 0 ? '•'.repeat(Math.min(2, -d.octave)) : '';
  let hole = '';
  if (holeOf) {
    const t = holeOf(u.midi).token;
    hole = `<span class="h${t === '✕' ? ' bad' : ''}">${t}</span>`;
  }
  return `<span class="${cls}"><span class="up">${up}</span><span class="n">${acc}${d.num}${dot ? '<span class="dotted">·</span>' : ''}</span><span class="dn">${dn}</span>${hole}</span>`;
}

function renderJianpu() {
  const r = state.result;
  const section = $('#jianpu-section');
  section.hidden = false;
  const box = $('#jianpu');
  const info = $('#jianpu-info');
  if (!r.notes.length) {
    box.innerHTML = '';
    info.textContent = '（沒有擷取到旋律。勾選「擷取旋律」後重新分析；旋律擷取在人聲或單一樂器清楚的音檔效果最好。）';
    return;
  }
  const d = jianpuData();
  const tonicName = noteName(d.tonicPc, { tonic: d.tonicPc, mode: 'major' });
  const parts = [`1 = ${tonicName}（歌曲是 ${noteName(d.key.tonic, d.key)} ${d.key.mode === 'minor' ? '小調' : '大調'}${d.key.mode === 'minor' ? '，以關係大調記譜，主音是 6' : ''}）`];
  if (d.type !== 'jianpu') {
    const hk = harmonicaKeyName(d.harpKey);
    parts.push(`用 ${hk} 調${d.type === 'diatonic' ? '10 孔' : '半音階'}口琴${d.harpKey !== d.tonicPc ? '（與歌曲不同調，孔位照實際音高換算）' : ''}`);
  }
  if (d.shift) parts.push(`旋律整體${d.shift > 0 ? '移高' : '移低'} ${Math.abs(d.shift) / 12} 個八度比較好吹`);
  if (d.bad) parts.push(`有 ${d.bad} 個音這把口琴吹不出來（標 ✕），可換口琴調或八度試試`);
  if (state.capo) parts.push('簡譜上方是實際發聲的和弦（不受 Capo 影響）');
  info.textContent = parts.join('；') + '。';

  box.innerHTML = d.jm.map((m, mi) => {
    const beats = m.beats.map((b, bi) => `<div class="jp-beat"><span class="jp-chord">${d.chords[mi]?.[bi] || ''}</span><span class="jp-units">${b.map((u) => jianpuUnitHTML(u, d.refTonic, d.holeOf)).join('')}</span></div>`).join('');
    const start = d.measures[mi]?.start ?? 0;
    return `<div class="jp-measure" data-start="${start}">${beats}</div>`;
  }).join('');
}

$('#jianpu').addEventListener('click', (e) => {
  const m = e.target.closest('.jp-measure');
  if (!m) return;
  const player = $('#player');
  player.currentTime = Number(m.dataset.start);
  player.play();
});

function jianpuText() {
  const d = jianpuData();
  const chordsPerMeasure = d.chords.map((row) => row.filter(Boolean));
  const head = [`1 = ${noteName(d.tonicPc, { tonic: d.tonicPc, mode: 'major' })}　4/4`];
  if (d.type !== 'jianpu') head.push(`${HARMONICA_TYPES[d.type].label}，${harmonicaKeyName(d.harpKey)} 調；括號內為孔位（+ 吹、- 吸、' 壓音、< 按鍵、✕ 吹不出來）`);
  if (d.shift) head.push(`旋律已整體${d.shift > 0 ? '移高' : '移低'} ${Math.abs(d.shift) / 12} 個八度`);
  head.push('數字上方點＝高八度、下方點＝低八度；_ 八分音符、= 十六分音符、· 附點、- 延長一拍、0 休止');
  return head.join('\n') + '\n\n' + renderJianpuText(d.jm, { refTonic: d.refTonic, holeOf: d.holeOf, chordsPerMeasure, measuresPerLine: 2 });
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.result) renderTab(); }, 200);
});

// ---------- 文字匯出 ----------
function chordSheetText() {
  const measures = buildMeasures(state.result);
  const lines = [];
  let prev;
  let row = [];
  measures.forEach((m, i) => {
    const cells = m.beats.map((b) => {
      if (!b) return ' ';
      const n = shapeName(b.chord);
      const out = n !== prev ? n : '/';
      prev = n;
      return out;
    });
    row.push(cells.map((c) => c.padEnd(5)).join(''));
    if (row.length === 4 || i === measures.length - 1) {
      lines.push(`| ${row.join('| ')}|`);
      row = [];
    }
  });
  return lines.join('\n');
}

function exportText() {
  const r = state.result;
  const title = state.title || 'song';
  const head = [
    title,
    `調性：${keyName(soundKey())}　速度：約 ${Math.round(r.bpm)} BPM　拍號：4/4`,
    state.capo ? `Capo：第 ${state.capo} 格（以下為按法和弦）` : 'Capo：不用',
    state.transpose ? `移調：${state.transpose > 0 ? '+' : ''}${state.transpose} 半音` : '',
    '',
    '【和弦譜】（/ 表示延續前一個和弦，每格一拍）',
    chordSheetText(),
    '',
  ].filter((l, i) => l !== '' || i > 3);
  if (r.notes.length) head.push('【旋律 TAB】', renderTabText(tabMeasures()), '【口琴簡譜】', jianpuText());
  head.push('', '由 SongtoGuitar 自動產生，僅供參考，請以耳朵校正。');
  const blob = new Blob([head.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title}-吉他譜.txt`;
  document.body.appendChild(a); // 部分瀏覽器（Firefox、部分 Chromium）要放進頁面才會套用檔名
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 控制項 ----------
$('#transpose').addEventListener('change', (e) => {
  state.transpose = Number(e.target.value);
  // 移調後重新推薦 Capo
  const usage = usageOf(state.result).map((u) => ({ ...u, chord: soundOf(u.chord) }));
  state.capo = suggestCapo(usage)[0].capo;
  renderAll();
});
$('#capo').addEventListener('change', (e) => {
  state.capo = Number(e.target.value);
  renderAll();
});
$('#export').addEventListener('click', exportText);
$('#print').addEventListener('click', () => window.print());
$('#edit-mode').addEventListener('change', (e) => {
  state.editMode = e.target.checked;
  $('#sheet').classList.toggle('editing', state.editMode);
});

// 點小節：跳到該處播放；編輯模式下點拍子：修改和弦
$('#sheet').addEventListener('click', (e) => {
  const cell = e.target.closest('.beat');
  const box = e.target.closest('.measure');
  if (!box) return;
  if (state.editMode && cell && cell.dataset.gi !== undefined) {
    openEditDialog(Number(cell.dataset.gi), box);
    return;
  }
  const player = $('#player');
  const t = cell && cell.dataset.start ? Number(cell.dataset.start) : Number(box.dataset.start);
  player.currentTime = t;
  player.play();
});

// 播放時高亮目前小節與拍子
let lastActive = null;
let lastJianpu = null;
function tick() {
  const player = $('#player');
  if (state.result && !player.paused) {
    const t = player.currentTime;
    const cells = document.querySelectorAll('#sheet .beat[data-start]');
    let active = null;
    for (const c of cells) {
      if (Number(c.dataset.start) <= t) active = c; else break;
    }
    if (active !== lastActive) {
      lastActive?.classList.remove('now');
      lastActive?.closest('.measure').classList.remove('playing');
      if (active) {
        active.classList.add('now');
        const box = active.closest('.measure');
        box.classList.add('playing');
        if ($('#follow').checked) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      lastActive = active;
    }
    let jp = null;
    for (const m of document.querySelectorAll('#jianpu .jp-measure')) {
      if (Number(m.dataset.start) <= t) jp = m; else break;
    }
    if (jp !== lastJianpu) {
      lastJianpu?.classList.remove('playing');
      jp?.classList.add('playing');
      lastJianpu = jp;
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------- 模式切換 ----------
function setMode(mode) {
  const live = mode === 'live';
  $('#tab-file').setAttribute('aria-selected', String(!live));
  $('#tab-live').setAttribute('aria-selected', String(live));
  $('#panel-file').hidden = live;
  $('#panel-live').hidden = !live;
  $('#analyze').hidden = live;
  $('#live-start').hidden = !live || !!liveSession;
  $('#live-stop').hidden = !live || !liveSession;
  $('#live-capo-wrap').hidden = !live;
}
$('#tab-file').addEventListener('click', () => { if (!liveSession) setMode('file'); });
$('#tab-live').addEventListener('click', () => setMode('live'));
if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
  const el = $('#source-tab');
  el.classList.add('disabled');
  el.querySelector('input').disabled = true;
  el.querySelector('span').textContent = '這個瀏覽器不支援分享分頁音訊（行動裝置請改用麥克風）';
}

// ---------- 邊聽邊扒譜 ----------
const LIVE_MAX_SECONDS = 15 * 60;
let liveSession = null;

async function openStream(source) {
  if (!navigator.mediaDevices) throw new Error('瀏覽器不允許取得音訊：請用 https 網址或 localhost 開啟本工具');
  const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  if (source === 'mic') return navigator.mediaDevices.getUserMedia({ audio: raw });
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: raw, systemAudio: 'include' });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('沒有收到音訊：分享時請選擇播放音樂的分頁，並勾選「分享分頁音訊」');
  }
  return stream;
}

async function startLive() {
  $('#error').hidden = true;
  const source = document.querySelector('input[name=src]:checked').value;
  let stream;
  try {
    stream = await openStream(source);
  } catch (err) {
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    showError(denied ? '沒有取得收音權限。請在瀏覽器網址列旁允許麥克風／螢幕分享後再試一次。' : `無法開始聆聽：${err.message || err}`);
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  await ctx.resume();
  const src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  // 先低通濾波再降取樣，避免高頻（鈸、齒音）疊頻進和弦頻段
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 9000;
  src.connect(lp);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  mute.connect(ctx.destination);

  const session = {
    stream, ctx, chunks: [], samples: 0, source,
    resampler: new StreamResampler(ctx.sampleRate, ANALYSIS_SR),
    tracker: new LiveChordTracker({
      sampleRate: ANALYSIS_SR,
      settings: state.settings,
      onChange: () => { session.dirty = true; },
    }),
    dirty: true,
  };
  const onAudio = (block) => {
    if (liveSession !== session) return;
    const y = session.resampler.process(block);
    if (!y.length) return;
    session.chunks.push(y);
    session.samples += y.length;
    session.tracker.push(y);
    if (session.samples >= LIVE_MAX_SECONDS * ANALYSIS_SR) stopLive();
  };
  try {
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    const node = new AudioWorkletNode(ctx, 'capture-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = (e) => onAudio(e.data);
    lp.connect(node);
    node.connect(mute);
    session.node = node;
  } catch (err) {
    // 不支援 AudioWorklet 的舊瀏覽器
    console.warn('AudioWorklet 無法使用，改用 ScriptProcessor：', err);
    const sp = ctx.createScriptProcessor(4096, 1, 1);
    sp.onaudioprocess = (e) => onAudio(Float32Array.from(e.inputBuffer.getChannelData(0)));
    lp.connect(sp);
    sp.connect(mute);
    session.node = sp;
  }
  stream.getAudioTracks()[0].addEventListener('ended', () => { if (liveSession === session) stopLive(); });

  liveSession = session;
  $('#live-view').hidden = false;
  $('#live-timeline').innerHTML = '';
  $('#live-chord').textContent = '…';
  $('#live-sound').textContent = '';
  $('#live-diagram').innerHTML = '';
  $('#tab-file').disabled = true;
  document.querySelectorAll('input[name=src]').forEach((r) => { r.disabled = true; });
  setMode('live');
  requestAnimationFrame(liveTick);
}

function liveShape(chord) {
  return transposeChord(chord, -Number($('#live-capo').value));
}

function liveTick() {
  const s = liveSession;
  if (!s) return;
  const t = s.tracker;
  $('#live-time').textContent = fmtTime(s.samples / ANALYSIS_SR);
  $('#live-level').style.width = `${Math.min(100, Math.sqrt(t.level) * 260)}%`;
  $('#live-hint').textContent = t.level < t.silenceRms
    ? (s.source === 'mic' ? '幾乎沒有聲音：請把喇叭靠近一點或調大音量' : '目前沒有聲音：請在分享的分頁播放音樂')
    : '';
  if (s.dirty) {
    s.dirty = false;
    renderLive(s);
  }
  requestAnimationFrame(liveTick);
}

function renderLive(s) {
  const segs = s.tracker.segments;
  const cur = segs[segs.length - 1];
  if (cur) {
    const capo = Number($('#live-capo').value);
    const shape = liveShape(cur.chord);
    $('#live-chord').textContent = chordName(shape);
    $('#live-sound').textContent = cur.chord && capo ? `實際音高 ${chordName(cur.chord)}・Capo ${capo}` : '';
    $('#live-diagram').innerHTML = cur.chord ? chordDiagramSVG(shape, { width: 96 }) : '';
  }
  // 只顯示最近 48 段，忽略極短的雜訊段
  const box = $('#live-timeline');
  box.innerHTML = '';
  const shown = [];
  segs.forEach((g, i) => {
    if (i !== segs.length - 1 && g.end - g.start < 0.3) return;
    const last = shown[shown.length - 1];
    // 濾掉極短片段後，相鄰的同名和弦合併成一格
    if (last && chordName(last.chord) === chordName(g.chord)) { if (g === cur) last.isCurrent = true; return; }
    shown.push({ ...g, isCurrent: g === cur });
  });
  for (const g of shown.slice(-48)) {
    const chip = document.createElement('span');
    chip.className = `chip${g.isCurrent ? ' now' : ''}${g.chord ? '' : ' nc'}`;
    chip.innerHTML = `<b></b><small>${fmtTime(g.start)}</small>`;
    chip.querySelector('b').textContent = chordName(liveShape(g.chord));
    box.appendChild(chip);
  }
  box.scrollLeft = box.scrollWidth;
}

async function stopLive() {
  const s = liveSession;
  if (!s) return;
  liveSession = null;
  s.stream.getTracks().forEach((t) => t.stop());
  try { s.node.disconnect(); } catch { /* 已中斷 */ }
  s.ctx.close();
  $('#tab-file').disabled = false;
  document.querySelectorAll('input[name=src]').forEach((r) => { r.disabled = false; });
  setMode('live');
  const total = s.samples;
  if (total < ANALYSIS_SR * 5) {
    showError('聆聽時間太短（少於 5 秒），無法產生完整的譜。');
    return;
  }
  const samples = new Float32Array(total);
  let p = 0;
  for (const c of s.chunks) { samples.set(c, p); p += c.length; }
  const stamp = new Date();
  state.title = `即時聆聽-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}`;
  const wav = new Blob([encodeWav(samples, ANALYSIS_SR)], { type: 'audio/wav' });
  state.recording = wav;
  state.isDemo = false;
  setPlayerSource(wav);
  $('#download-rec').hidden = false;
  $('#live-start').disabled = true;
  try {
    await analyzeSamples(samples);
  } finally {
    $('#live-start').disabled = false;
  }
}

$('#live-start').addEventListener('click', startLive);
$('#live-stop').addEventListener('click', stopLive);
$('#live-capo').addEventListener('change', () => { if (liveSession) renderLive(liveSession); });
$('#download-rec').addEventListener('click', () => {
  if (!state.recording) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(state.recording);
  a.download = `${state.title}.wav`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- 編輯對話框（列出候選和弦） ----------
const sameChord = (a, b) => (a && b ? a.root === b.root && a.type === b.type : a === b);
let editing = null;

function openEditDialog(gi, box) {
  const r = state.result;
  const current = r.beatChords[gi].chord;
  editing = { gi };
  const measure = box.querySelector('.mnum').textContent;
  const beatInMeasure = [...box.querySelectorAll('.beat')].findIndex((c) => Number(c.dataset.gi) === gi) + 1;
  $('#edit-title').textContent = `修改第 ${measure} 小節第 ${beatInMeasure} 拍的和弦（目前：${shapeName(current)}）`;
  $('#edit-name').value = '';
  $('#edit-all').checked = false;
  $('#edit-error').hidden = true;
  const cands = chordCandidates(r, gi, 8, state.settings);
  const top = cands[0].score;
  const low = cands[cands.length - 1].score;
  const wrap = $('#edit-cands');
  wrap.innerHTML = '';
  const list = [...cands.map((c) => c.chord), null];
  list.forEach((chord, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `cand${sameChord(chord, current) ? ' current' : ''}`;
    const pct = chord ? 25 + (75 * (cands[i].score - low)) / ((top - low) || 1) : 0;
    b.innerHTML = `<b></b><span class="cbar"><span style="width:${pct.toFixed(0)}%"></span></span>`;
    b.querySelector('b').textContent = shapeName(chord);
    b.addEventListener('click', () => { $('#edit-name').value = shapeName(chord); });
    b.addEventListener('dblclick', () => { $('#edit-name').value = shapeName(chord); $('#edit-ok').click(); });
    wrap.appendChild(b);
  });
  $('#edit-dialog').showModal();
}

$('#edit-dialog').addEventListener('close', () => {
  if ($('#edit-dialog').returnValue !== 'ok' || !editing) return;
  const text = $('#edit-name').value.trim();
  if (!text) return;
  let parsed;
  try {
    parsed = parseChord(text);
  } catch {
    $('#edit-error').hidden = false;
    $('#edit-error').textContent = `看不懂「${text}」。支援：${CHORD_TYPE_ORDER.map((t) => `C${CHORD_TYPES[t].suffix}`).join('、')}（根音可加 # 或 b），或 N.C.`;
    $('#edit-dialog').showModal();
    return;
  }
  const original = transposeChord(parsed, -(state.transpose - state.capo));
  const bc = state.result.beatChords;
  const old = bc[editing.gi].chord;
  if ($('#edit-all').checked) {
    for (let i = 0; i < bc.length; i++) if (sameChord(bc[i].chord, old)) bc[i] = { chord: original, confidence: 1 };
  } else {
    for (let i = editing.gi; i < bc.length && sameChord(bc[i].chord, old); i++) bc[i] = { chord: original, confidence: 1 };
  }
  state.edits = (state.edits || 0) + 1;
  editing = null;
  renderAll();
});

// ---------- 和弦辨識設定 ----------
const SETTINGS_KEY = 'songtoguitar.settings.v1';
const TYPE_EXAMPLES = { maj: 'C', min: 'Cm', 7: 'C7', m7: 'Cm7', maj7: 'Cmaj7', sus4: 'Csus4', sus2: 'Csus2', add9: 'Cadd9' };
const SLIDERS = [
  { id: 'set-complexity', out: 'out-complexity', key: 'complexity', fmt: (v) => v.toFixed(3) },
  { id: 'set-harmonics', out: 'out-harmonics', key: 'harmonics', fmt: (v) => v.toFixed(2) },
  { id: 'set-bass', out: 'out-bass', key: 'bassWeight', fmt: (v) => v.toFixed(2) },
  { id: 'set-switch', out: 'out-switch', key: 'switchPenalty', fmt: (v) => v.toFixed(2) },
];

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (saved) return normalizeSettings({ ...saved, types: saved.types?.filter((t) => CHORD_TYPES[t]) });
  } catch { /* 忽略損毀的設定 */ }
  return normalizeSettings(DEFAULT_SETTINGS);
}
state.settings = loadSettings();

function presetMatching(st) {
  return Object.keys(PRESETS).find((k) => {
    const p = PRESETS[k];
    return SLIDERS.every((sl) => Math.abs(p[sl.key] - st[sl.key]) < 1e-9)
      && p.types.length === st.types.length && p.types.every((t) => st.types.includes(t));
  });
}

function buildSettingsUI() {
  const sel = $('#set-preset');
  sel.innerHTML = '';
  for (const [k, p] of Object.entries(PRESETS)) {
    const o = document.createElement('option');
    o.value = k; o.textContent = p.label;
    sel.appendChild(o);
  }
  const custom = document.createElement('option');
  custom.value = 'custom'; custom.textContent = '自訂';
  sel.appendChild(custom);
  const box = $('#set-types');
  box.innerHTML = '';
  for (const t of CHORD_TYPE_ORDER) {
    const info = CHORD_TYPES[t];
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" value="${t}"> ${TYPE_EXAMPLES[t]}<small>（${info.label}）</small>`;
    box.appendChild(l);
  }
}

function syncSettingsUI() {
  const st = state.settings;
  $('#set-preset').value = presetMatching(st) || 'custom';
  document.querySelectorAll('#set-types input').forEach((c) => { c.checked = st.types.includes(c.value); });
  for (const sl of SLIDERS) {
    $(`#${sl.id}`).value = String(st[sl.key]);
    $(`#${sl.out}`).textContent = sl.fmt(st[sl.key]);
  }
  const preset = presetMatching(st);
  const typeNames = CHORD_TYPE_ORDER.filter((t) => st.types.includes(t))
    .map((t) => (t === 'maj' ? '大三' : t === 'min' ? '小三' : CHORD_TYPES[t].suffix));
  $('#settings-summary').textContent = `目前：${preset ? PRESETS[preset].label : '自訂'}・${typeNames.join(' ')}`;
}

let applyTimer;
function setSettings(next, { immediate = false } = {}) {
  state.settings = normalizeSettings(next);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  syncSettingsUI();
  if (liveSession) liveSession.tracker.setSettings(state.settings);
  clearTimeout(applyTimer);
  applyTimer = setTimeout(applySettingsToResult, immediate ? 0 : 120);
}

function applySettingsToResult() {
  const r = state.result;
  if (!r || !r.beatFeatures) return;
  if (state.edits && !confirm('重新辨識會清除你手動修改過的和弦，確定要套用新設定嗎？')) {
    $('#settings-status').textContent = '已保留手動修改，新設定會在下次分析時使用。';
    return;
  }
  const before = r.beatChords;
  state.result = rerecognize(r, state.settings);
  state.edits = 0;
  const changed = state.result.beatChords.filter((b, i) => !sameChord(b.chord, before[i].chord)).length;
  renderAll();
  const kinds = new Set(state.result.beatChords.filter((b) => b.chord).map((b) => chordName(b.chord))).size;
  $('#settings-status').textContent = `已重新辨識：${changed} 拍的和弦改變，整首共用到 ${kinds} 種和弦。`;
}

buildSettingsUI();
syncSettingsUI();
$('#set-preset').addEventListener('change', (e) => {
  const p = PRESETS[e.target.value];
  if (p) setSettings({ ...p }, { immediate: true });
});
$('#set-reset').addEventListener('click', () => setSettings({ ...DEFAULT_SETTINGS }, { immediate: true }));
$('#set-types').addEventListener('change', () => {
  const types = [...document.querySelectorAll('#set-types input:checked')].map((c) => c.value);
  if (!types.length) {
    $('#settings-status').textContent = '至少要選一種和弦。';
    syncSettingsUI();
    return;
  }
  setSettings({ ...state.settings, types }, { immediate: true });
});
for (const sl of SLIDERS) {
  $(`#${sl.id}`).addEventListener('input', (e) => setSettings({ ...state.settings, [sl.key]: Number(e.target.value) }));
}
